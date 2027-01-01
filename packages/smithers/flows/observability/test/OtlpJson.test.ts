import { Cause, Deferred, Effect, Exit, Fiber, Stream } from "effect"
import { describe, expect, it } from "vitest"
import { readText } from "../src/internal/otlpJson.ts"

const encoder = new TextEncoder()
const result = (read: Effect.Effect<string, number>) =>
  Effect.runPromise(Effect.match(read, { onFailure: (status) => status, onSuccess: (text) => text }))

describe("OTLP streaming body reader", () => {
  it("decodes the same text or refuses the same byte budget under every chunking", async () => {
    // One character of each UTF-8 width. Each of the nine gaps independently
    // ends a chunk or continues it, giving 512 partitions and 12 byte limits.
    const text = "a¢雪😀"
    const bytes = encoder.encode(text)
    for (let mask = 0; mask < 2 ** (bytes.length - 1); mask++) {
      const chunks: Array<Uint8Array> = []
      let start = 0
      for (let end = 1; end < bytes.length; end++) {
        if ((mask & (1 << (end - 1))) === 0) continue
        chunks.push(bytes.subarray(start, end))
        start = end
      }
      chunks.push(bytes.subarray(start))
      const stream = Stream.fromArray(chunks)
      for (let limit = 0; limit <= bytes.length + 1; limit++) {
        const expected = limit < bytes.length ? 413 : text
        expect(await result(readText(stream, limit)), `mask=${mask}, limit=${limit}`).toBe(expected)
      }
    }
  })

  it("discards a failed read's pending bytes and flushes an incomplete character only at EOF", async () => {
    const bytes = encoder.encode("ok😀")
    const empty = new Uint8Array()
    const truncated = Stream.make(empty, bytes.subarray(0, 3), empty, bytes.subarray(3, 5), empty)
    let attempts = 0
    const stream = Stream.suspend(() =>
      ++attempts === 1 ? Stream.concat(truncated, Stream.fail("reset")) : truncated
    )
    const read = readText(stream, 5)
    expect(await result(read)).toBe(400)
    expect(await result(read)).toBe("ok\uFFFD")
    expect(await result(readText(truncated, 4))).toBe(413)
    expect(await result(readText(Stream.empty, 0))).toBe("")
  })

  it("stops at the first excess byte and closes the stream before a later transport failure", async () => {
    const events: Array<string> = []
    const bytes = encoder.encode("雪")
    const stream = Stream.make(bytes.subarray(0, 2), bytes.subarray(2)).pipe(
      Stream.concat(Stream.suspend(() => {
        events.push("read tail")
        return Stream.fail(new Error("connection reset"))
      })),
      Stream.ensuring(Effect.sync(() => {
        events.push("closed")
      }))
    )
    expect(await result(readText(stream, 2))).toBe(413)
    expect(events).toEqual(["closed"])
    expect(await result(readText(stream, 3))).toBe(400)
    expect(events).toEqual(["closed", "read tail", "closed"])
  })

  it("releases a stalled body on cancellation without turning interruption into a transport error", async () => {
    await Effect.runPromise(Effect.gen(function*() {
      const waiting = yield* Deferred.make<void>()
      const closed = yield* Deferred.make<void>()
      const tail = Deferred.succeed(waiting, undefined).pipe(Effect.andThen(Effect.never))
      const stream = Stream.make(encoder.encode("雪").subarray(0, 2)).pipe(
        Stream.concat(Stream.fromEffect(tail)),
        Stream.ensuring(Deferred.succeed(closed, undefined))
      )
      const fiber = yield* Effect.forkChild(readText(stream, 3))
      yield* Deferred.await(waiting)
      expect(yield* Deferred.isDone(closed)).toBe(false)
      yield* Fiber.interrupt(fiber)
      const exit = yield* Fiber.await(fiber)
      expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true)
      expect(yield* Deferred.isDone(closed)).toBe(true)
    }))
  })
})
