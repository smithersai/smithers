import { Cause, Effect, Exit, Fiber } from "effect"
import { HttpServerRequest } from "effect/http"
import { expect, test } from "vitest"
import { boundedJson } from "../src/internal/BoundedJson.ts"

const limit = 2 * 1024 * 1024
const encode = (text: string) => new TextEncoder().encode(text)

const read = (body: ReadableStream<Uint8Array>, length?: string) => {
  const init = {
    method: "POST",
    headers: length === undefined ? {} : { "content-length": length },
    body,
    duplex: "half" as const
  }
  return boundedJson(HttpServerRequest.fromWeb(new Request("http://host.test/", init)))
}

// Each bit chooses whether to cut after one byte. Use views so that the
// reader also has to respect nonzero offsets into a shared backing store.
const partition = (bytes: Uint8Array, cuts: number) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      let start = 0
      for (let end = 1; end < bytes.length; end++) {
        if ((cuts & (1 << (end - 1))) === 0) continue
        controller.enqueue(bytes.subarray(start, end))
        start = end
      }
      controller.enqueue(bytes.subarray(start))
      controller.close()
    }
  })

test("every partition of a two-symbol JSON string decodes according to its symbols", async () => {
  // No symbol begins with a continuation byte, so a truncated lead byte
  // cannot be repaired by its neighbour. A literal LF is invalid inside quotes.
  const alphabet = [
    [encode("a"), "a"],
    [encode("é"), "é"],
    // A genuine replacement character is a valid three-byte scalar.
    [encode("\ufffd"), "\ufffd"],
    [encode("🍐"), "🍐"],
    [encode("\\n"), "\n"],
    [Uint8Array.of(0xc3), undefined],
    [Uint8Array.of(0x0a), undefined]
  ] as const
  let checked = 0
  for (const [left, a] of alphabet) {
    for (const [right, b] of alphabet) {
      const bytes = Uint8Array.of(0x22, ...left, ...right, 0x22)
      const expected = a === undefined || b === undefined ? undefined : a + b
      for (let cuts = 0; cuts < 2 ** (bytes.length - 1); cuts++) {
        const actual = await Effect.runPromise(read(partition(bytes, cuts)))
        expect(actual, `bytes=${bytes} cuts=${cuts}`).toBe(expected)
        checked++
      }
    }
  }
  expect(checked).toBe(2_888)
})

test.each(["-1", "NaN", "Infinity", String(limit + 1)])(
  "rejects declared length %s before pulling even one byte of valid JSON",
  async (length) => {
    let pulls = 0
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls++
        controller.enqueue(encode("0"))
        controller.close()
      }
    }, { highWaterMark: 0 })
    expect(await Effect.runPromise(read(body, length))).toBeUndefined()
    expect(pulls).toBe(0)
  }
)

test("admits exactly two MiB including a split UTF-8 scalar and empty chunks", async () => {
  const value = encode("\"🍐\"")
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(limit - value.length).fill(0x20))
      controller.enqueue(value.subarray(0, 3))
      controller.enqueue(new Uint8Array())
      controller.enqueue(value.subarray(3))
      controller.close()
    }
  })
  expect(await Effect.runPromise(read(body, String(limit)))).toBe("🍐")
})

test("one extra byte cancels an understated body even when the complete prefix is valid JSON", async () => {
  // The quotes and é occupy four bytes. Even the extra space still fits
  // if the reader mistakenly counts decoded characters instead of bytes.
  const prefix = encode("\"é\"" + " ".repeat(limit - 4))
  let pulls = 0
  let cancellations = 0
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulls++
      if (pulls === 1) controller.enqueue(prefix)
      else if (pulls === 2) controller.enqueue(encode(" "))
      else controller.close()
    },
    cancel() {
      cancellations++
    }
  }, { highWaterMark: 0 })
  expect(await Effect.runPromise(read(body, "1"))).toBeUndefined()
  expect({ pulls, cancellations }).toEqual({ pulls: 2, cancellations: 1 })
})

test.each(["end", "another value", "read error"])(
  "a split BOM and JSON null are followed by %s",
  async (tail) => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(Uint8Array.of(0xef))
        controller.enqueue(Uint8Array.of(0xbb, 0xbf))
        controller.enqueue(encode("null"))
      },
      pull(controller) {
        if (tail === "read error") return controller.error(new Error("body interrupted by transport"))
        if (tail === "another value") controller.enqueue(encode(" 1"))
        controller.close()
      }
    }, { highWaterMark: 0 })
    // Only clean EOF can distinguish a complete null from a rejected request.
    expect(await Effect.runPromise(read(body))).toBe(tail === "end" ? null : undefined)
  }
)

test("interrupting a read after valid JSON cancels the stream without accepting the prefix", async () => {
  let waiting!: () => void
  const nextRead = new Promise<void>((resolve) => {
    waiting = resolve
  })
  let cancelled = false
  const body = new ReadableStream<Uint8Array>({
    start: (controller) => controller.enqueue(encode("true")),
    pull: () => waiting(),
    cancel() {
      cancelled = true
    }
  }, { highWaterMark: 0 })
  const fiber = Effect.runFork(read(body))
  await nextRead
  await Effect.runPromise(Fiber.interrupt(fiber))
  const exit = await Effect.runPromise(Fiber.await(fiber))
  expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true)
  expect(cancelled).toBe(true)
})
