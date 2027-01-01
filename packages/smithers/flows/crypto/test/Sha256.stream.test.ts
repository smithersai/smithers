import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Stream from "effect/Stream"
import { createHash } from "node:crypto"
import { describe, expect, it } from "vitest"
import { digestStream, Sha256Error } from "../src/Sha256.ts"

const expected = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex")

describe("digestStream", () => {
  it("equals SHA-256 of the concatenated chunks across every block boundary", () => {
    const bytes = Uint8Array.from({ length: 300 }, (_, index) => (index * 31) & 0xff)
    for (let length = 0; length <= bytes.length; length += 7) {
      const input = bytes.subarray(0, length)
      for (const size of [1, 13, 64, 65, 300]) {
        const chunks: Array<Uint8Array> = []
        for (let offset = 0; offset < input.length; offset += size) chunks.push(input.slice(offset, offset + size))
        expect(Effect.runSync(digestStream(Stream.fromIterable(chunks)))).toBe(expected(input))
      }
    }
  })

  it("restarts from an empty state each time the Effect runs", () => {
    const hash = digestStream(Stream.make(new Uint8Array([1, 2, 3])))
    expect(Effect.runSync(hash)).toBe(Effect.runSync(hash))
  })

  it("consumes each view before the producer reuses its buffer across padding and block boundaries", () => {
    const lengths = [0, 1, 55, 56, 63, 64, 65]
    const bytes = Uint8Array.from({ length: 3 * 65 }, (_, index) => (37 * index + 11) & 0xff)
    function* views(sizes: ReadonlyArray<number>) {
      const buffer = new Uint8Array(67)
      let offset = 0
      for (const size of sizes) {
        buffer.fill(0xff)
        buffer.set(bytes.subarray(offset, offset + size), 1)
        offset += size
        yield buffer.subarray(1, 1 + size)
      }
      buffer.fill(0)
    }

    for (const a of lengths) {
      for (const b of lengths) {
        for (const c of lengths) {
          // One view per pull, so the producer can overwrite the previous view.
          const chunks = Stream.fromIterable(views([a, b, c]), { chunkSize: 1 })
          const actual = Effect.runSync(digestStream(chunks))
          expect(actual, `chunk lengths ${a}, ${b}, ${c}`).toBe(expected(bytes.subarray(0, a + b + c)))
        }
      }
    }
  })

  it("stops pulling on a bad chunk, closes each run and discards partial state before replay", () => {
    const prefix = new Uint8Array(65).fill(7)
    const detached = new Uint8Array(1)
    structuredClone(detached.buffer, { transfer: [detached.buffer] })
    const tail = new Uint8Array([8, 9])
    const upstreamError = { reason: "read failed" }
    let runs = 0
    let closes = 0
    let tailReads = 0
    const chunks = Stream.suspend(() => {
      runs++
      if (runs === 1) return Stream.concat(Stream.make(prefix), Stream.fail(upstreamError))
      return Stream.concat(
        runs === 2 ? Stream.make(prefix, detached) : Stream.make(prefix),
        Stream.fromEffect(Effect.sync(() => {
          tailReads++
          return tail
        }))
      )
    }).pipe(Stream.ensuring(Effect.sync(() => closes++)))
    const hash = digestStream(chunks)

    expect(Effect.runSync(Effect.flip(hash))).toBe(upstreamError)
    expect([runs, closes, tailReads]).toEqual([1, 1, 0])
    expect(Effect.runSync(Effect.flip(hash))).toMatchObject({ code: "invalid_input" })
    expect([runs, closes, tailReads]).toEqual([2, 2, 0])
    expect(Effect.runSync(hash)).toBe(expected(new Uint8Array([...prefix, ...tail])))
    expect([runs, closes, tailReads]).toEqual([3, 3, 1])
  })

  it("isolates overlapping runs and releases a blocked producer on interruption", async () => {
    await Effect.runPromise(Effect.gen(function*() {
      const waiting = yield* Deferred.make<void>()
      const payload = new Uint8Array([1, 2, 3])
      let first = true
      let released = 0
      const hash = digestStream(Stream.suspend(() => {
        if (!first) return Stream.make(payload)
        first = false
        const blocked = Effect.andThen(Deferred.succeed(waiting, undefined), Effect.never)
        return Stream.concat(Stream.make(new Uint8Array(65).fill(42)), Stream.fromEffect(blocked)).pipe(
          Stream.ensuring(Effect.sync(() => released++))
        )
      }))

      const pending = yield* Effect.forkChild(hash)
      yield* Deferred.await(waiting)
      expect(yield* hash).toBe(expected(payload))
      expect(released).toBe(0)
      yield* Fiber.interrupt(pending)
      expect(Exit.hasInterrupts(yield* Fiber.await(pending))).toBe(true)
      expect(released).toBe(1)
    }))
  })

  it("passes stream failures through unchanged", () => {
    const failure = Effect.runSync(Effect.flip(digestStream(Stream.fail("unreadable" as const))))
    expect(failure).toBe("unreadable")
  })

  it("refuses a chunk that is not a Uint8Array as invalid_input", () => {
    const chunks = Stream.make("text" as unknown as Uint8Array)
    const failure = Effect.runSync(Effect.flip(digestStream(chunks)))
    expect(failure).toBeInstanceOf(Sha256Error)
    expect(failure).toMatchObject({ code: "invalid_input" })
  })
})

it("hashes only the selected bytes of chunks with nonzero offsets", () => {
  const backing = new Uint8Array([99, 1, 2, 3, 4, 88])
  const chunks = Stream.make(backing.subarray(1, 3), backing.subarray(3, 5))
  expect(Effect.runSync(digestStream(chunks))).toBe(expected(new Uint8Array([1, 2, 3, 4])))
})
