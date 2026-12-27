import { assert, describe, it } from "@effect/vitest"
import { Arbitrary, Clock, Duration, Effect, Exit, Schema } from "effect"
import { Fuzz, FuzzSimulation } from "../src/index.ts"
import * as Format from "../src/internal/fuzz/format.ts"

describe("simulation and replay boundaries", () => {
  it.effect("an elapsed deadline never rewinds the virtual clocks", () =>
    Effect.gen(function*() {
      const program = Effect.gen(function*() {
        const clock = yield* Clock.Clock
        yield* clock.sleep(Duration.millis(100))
        yield* clock.sleep(Duration.millis(-50))
        yield* clock.sleep(Duration.nanos(-1n))
        return [yield* Clock.currentTimeMillis, yield* Clock.currentTimeNanos, yield* Clock.monotonicTimeNanos]
      })
      const result = yield* FuzzSimulation.execution().run(Effect.exit(program), { next: () => 0 })
      assert.deepStrictEqual(result, { _tag: "Completed", exit: Exit.succeed([100, 100_000_000n, 100_000_000n]) })
    }))

  it.effect("only positive infinity suspends the virtual clock indefinitely", () =>
    Effect.gen(function*() {
      const execution = FuzzSimulation.execution()
      const run = (delay: Duration.Duration) =>
        execution.run(Effect.exit(Effect.flatMap(Clock.Clock, (clock) => clock.sleep(delay))), { next: () => 0 })
      assert.strictEqual((yield* run(Duration.negativeInfinity))._tag, "Completed")
      assert.strictEqual((yield* run(Duration.infinity))._tag, "Deadlock")
    }))

  for (
    const [option, invalid] of [
      ["maxSteps", [NaN, -1, 2.5, Infinity, Number.MAX_SAFE_INTEGER + 1]],
      ["maxOpsBeforeYield", [NaN, -1, 0, 1, 2, 3.5, Infinity, Number.MAX_SAFE_INTEGER + 1]]
    ] as const
  ) {
    for (const value of invalid) {
      it.effect(`rejects ${option} = ${value} before running the property`, () =>
        Effect.gen(function*() {
          const execution = FuzzSimulation.execution({ maxSteps: 12, [option]: value })
          let ran = false
          const error = yield* Effect.flip(Fuzz.run(Arbitrary.Constant(0), () => {
            ran = true
            return true
          }, { seed: 1, executions: 1, execution }))
          assert.strictEqual(error.reason, "Execution")
          assert.include(error.message, `${option} must be a safe integer`)
          assert.isFalse(ran)
        }))
    }
  }

  it.effect("accepts the minimum step budget and smallest progressing slice", () =>
    Effect.gen(function*() {
      for (const options of [{ maxSteps: 0 }, { maxOpsBeforeYield: 3 }]) {
        const execution = FuzzSimulation.execution(options)
        const result = yield* execution.run(Effect.exit(Effect.succeed(1)), { next: () => 0 })
        assert.strictEqual(result._tag, "Completed")
      }
    }))

  it.effect("an encoder returning undefined saves a replayable tape", () =>
    Effect.gen(function*() {
      const target = Fuzz.target(Arbitrary.Constant(undefined), () => false, {
        id: "undefined",
        revision: "1",
        codec: { id: "json", encode: JSON.stringify, decode: JSON.parse }
      })
      const store = Fuzz.memoryCorpus()
      const run = (executions: number) =>
        Fuzz.runTarget(target, { seed: 1, executions }).pipe(Effect.provideService(Fuzz.Corpus, store))
      const report = yield* run(1)
      assert.strictEqual(report._tag, "Falsified")
      if (report._tag !== "Falsified") return
      assert.strictEqual(report.findings[0].saved, "Tape")
      assert.include(report.findings[0].codecError ?? "", "string")
      const replay = yield* run(0)
      assert.strictEqual(replay._tag, "Falsified")
      assert.strictEqual(replay.stats.regressions, 1)
    }))

  it("decodes CRLF fixtures without changing encoded whitespace", () => {
    const source = Format.encodeEntry({
      kind: "failure",
      revision: "test",
      signature: "ReturnedFalse",
      path: [],
      codec: "text",
      value: "a\r\nb  ",
      input: { size: 1, bias: 2, nullPrototype: false, key: 1, words: [], scheduleKey: 2, schedule: [] }
    })
    const crlf = source.replaceAll("\n", "\r\n")
    assert.deepStrictEqual(Format.decodeEntry(crlf), Format.decodeEntry(source))
  })

  it.effect("counts distinct hit buckets for a single observation", () =>
    Effect.gen(function*() {
      const report = yield* Fuzz.run(Arbitrary.schema(Schema.Literals([0, 1])), (n) =>
        Effect.gen(function*() {
          yield* Fuzz.observe("same")
          if (n === 1) yield* Fuzz.observe("same")
          return true
        }), { seed: 1, executions: 30, feedback: [] })
      assert.strictEqual(report.stats.features.observations, 2)
    }))
})
