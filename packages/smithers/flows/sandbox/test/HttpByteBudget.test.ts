import { Deferred, Effect, Result, Stream } from "effect"
import { describe, expect, it } from "vitest"
import { byteBudget } from "../src/HttpSandbox/bytes.ts"

const exceeded = new Error("output too large")

// Every word of length 0, 1 or 2 over four chunks. This includes
// the same bytes split across pulls, as well as empty chunks and EOF.
const outputs = (a: number, b: number) => {
  const chunks = [[], [a], [b], [a, b]]
  return [[], ...chunks.map((x) => [x]), ...chunks.flatMap((x) => chunks.map((y) => [x, y]))]
}

const streamOf = (chunks: ReadonlyArray<ReadonlyArray<number>>) =>
  Stream.fromIterable(chunks.map((chunk) => Uint8Array.from(chunk)), { chunkSize: 1 })

describe("HttpSandbox byte budget", () => {
  it("shares one inclusive limit across stdout and stderr while keeping their bytes separate", async () => {
    // The model flattens both complete transcripts first. It knows nothing
    // about buffer growth, pull order or how the collector charges a chunk.
    let cases = 0
    for (const stdout of outputs(0, 255)) {
      for (const stderr of outputs(10, 13)) {
        const out = stdout.flat()
        const err = stderr.flat()
        for (let limit = 0; limit <= 8; limit++) {
          const collect = byteBudget(limit, exceeded)
          const both = Effect.all([collect(streamOf(stdout)), collect(streamOf(stderr))], {
            concurrency: "unbounded"
          })
          const actual = Result.merge(await Effect.runPromise(Effect.result(both)))
          const context = JSON.stringify({ stdout, stderr, limit })
          if (out.length + err.length > limit) {
            expect(actual, context).toBe(exceeded)
          } else {
            expect(actual, context).toEqual([Uint8Array.from(out), Uint8Array.from(err)])
          }
          cases++
        }
      }
    }
    expect(cases).toBe(21 * 21 * 9)
  })

  it("charges stdout before EOF and releases its pending pull when stderr crosses the limit", async () => {
    let released = false
    const failure = await Effect.runPromise(Effect.gen(function*() {
      const waiting = yield* Deferred.make<void>()
      const stdout = Stream.make(Uint8Array.of(1, 2)).pipe(
        Stream.concat(Stream.fromEffect(Effect.andThen(Deferred.succeed(waiting, undefined), Effect.never))),
        Stream.ensuring(Effect.sync(() => {
          released = true
        }))
      )
      // Neither stream is too large alone. A collector that waits for EOF
      // to account for stdout will reach this later read error instead.
      const stderr = Stream.fromEffect(Effect.as(Deferred.await(waiting), Uint8Array.of(3, 4))).pipe(
        Stream.concat(Stream.fail(new Error("read past the limit")))
      )
      const collect = byteBudget(3, exceeded)
      return yield* Effect.flip(Effect.all([collect(stdout), collect(stderr)], { concurrency: "unbounded" }))
    }))
    expect(failure).toBe(exceeded)
    expect(released).toBe(true)
  })

  it("copies reused one-byte views across buffer growth boundaries", async () => {
    const expected = Uint8Array.from({ length: 1025 }, (_, index) => (index * 37 + 11) % 251)
    function* fragments() {
      const scratch = new Uint8Array([17, 0, 19])
      for (const byte of expected) {
        scratch[1] = byte
        yield scratch.subarray(1, 2)
      }
      scratch.fill(0)
    }
    const bytes = Stream.fromIterable(fragments(), { chunkSize: 1 })
    expect(await Effect.runPromise(byteBudget(expected.length, exceeded)(bytes))).toEqual(expected)
  })

  it("keeps the prefix when one pull more than doubles the accumulated buffer", async () => {
    const expected = Uint8Array.from({ length: 1027 }, (_, index) => index % 251)
    const bytes = Stream.make(expected.subarray(0, 255), expected.subarray(255, 1026), expected.subarray(1026))
    expect(await Effect.runPromise(byteBudget(2048, exceeded)(bytes))).toEqual(expected)
  })

  it("cancels an overflowing body without pulling again, but propagates a read error at the exact limit", async () => {
    const lost = new Error("body disconnected")
    for (const limit of [2, 3]) {
      let pulls = 0
      let cancellations = 0
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          pulls++
          if (pulls === 1) controller.enqueue(Uint8Array.of(1, 2))
          else if (pulls === 2) controller.enqueue(Uint8Array.of(3))
          else controller.error(lost)
        },
        cancel() {
          cancellations++
        }
      }, { highWaterMark: 0 })
      const bytes = Stream.fromReadableStream({ evaluate: () => body, onError: (error) => error })
      const failure = await Effect.runPromise(Effect.flip(byteBudget(limit, exceeded)(bytes)))
      expect(failure).toBe(limit === 2 ? exceeded : lost)
      expect([pulls, cancellations]).toEqual(limit === 2 ? [2, 1] : [3, 0])
    }
  })
})
