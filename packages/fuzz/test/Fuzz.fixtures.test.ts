import { assert, describe, it } from "@effect/vitest"
import { Arbitrary, Effect, Ref, Schema } from "effect"
import { Fuzz, FuzzSimulation } from "../src/index.ts"
import * as Format from "../src/internal/fuzz/format.ts"

const json: Fuzz.Codec<number> = { id: "json", encode: JSON.stringify, decode: JSON.parse }
const stored = (store: Fuzz.Store) => Effect.provideService(Fuzz.Corpus, store)
const first = <A, E>(report: Fuzz.Report<A, E>): Fuzz.Finding<A, E> => {
  assert.strictEqual(report._tag, "Falsified", Fuzz.formatReport(report))
  return (report as Fuzz.Falsified<A, E>).findings[0]
}
const failures = (store: Fuzz.Store, id: string) =>
  Effect.map(store.load(id), (entries) => entries.filter((entry) => entry.kind === "Failure"))

// Two fibers read, then write: without a preemption between, no update is lost.
const lostUpdate = () =>
  Effect.gen(function*() {
    const ref = yield* Ref.make(0)
    const bump = Effect.flatMap(Ref.get(ref), (n) => Ref.set(ref, n + 1))
    yield* Effect.all([bump, bump], { concurrency: 2 })
    return (yield* Ref.get(ref)) === 2
  })

describe("saved failures", () => {
  it.effect("a record whose null prototype JSON drops keeps failing until the bug is fixed", () =>
    Effect.gen(function*() {
      const store = Fuzz.memoryCorpus()
      const schema = Schema.Record(Schema.String, Schema.Int)
      const options = { id: "null-prototype", revision: "1" }
      const buggy = Fuzz.target(schema, (record) => {
        record.hasOwnProperty("x")
        return true
      }, options)
      const report = yield* Fuzz.runTarget(buggy, { seed: 1, executions: 5_000 }).pipe(stored(store))
      const found = first(report)
      assert.deepStrictEqual([found.signature, found.saved], ["Died:TypeError", "Tape"])
      assert.include(found.codecError, "the value decoded by the json codec does not fail the same way")
      assert.include(Fuzz.formatReport(report)!, "saved the generator tape instead")
      const replayed = yield* Fuzz.runTarget(buggy, { executions: 0 }).pipe(stored(store))
      assert.deepStrictEqual([first(replayed).signature, replayed.stats.regressions], ["Died:TypeError", 1])
      const fixed = Fuzz.target(schema, (record) => !Object.hasOwn(record, "\0"), options)
      const passing = yield* Fuzz.runTarget(fixed, { executions: 0 }).pipe(stored(store))
      assert.deepStrictEqual([passing._tag, passing.stats.regressions], ["Passed", 1])
    }))

  it.effect("a codec that cannot carry the failure falls back to the tape, whatever the reason", () =>
    Effect.gen(function*() {
      const cases: ReadonlyArray<readonly [number, (text: string) => number, string]> = [
        [-0, JSON.parse, "does not fail the same way"],
        [1, () => {
          throw new Error("no way back")
        }, "cannot decode the value it encoded: no way back"],
        // The decoded value hangs in a way the driver cannot clean up: an infrastructure error, not a failure.
        [1, () => 2, "cleanup deadlocked"]
      ]
      for (const [value, decode, reason] of cases) {
        const store = Fuzz.memoryCorpus()
        const target = Fuzz.target(
          Arbitrary.Constant(value),
          (n) =>
            n === 2
              ? Effect.as(Effect.uninterruptible(Effect.never), true)
              : Effect.succeed(!Object.is(n, value)),
          { id: "lossy", revision: "1", codec: { ...json, decode } }
        )
        const options = { seed: 1, execution: FuzzSimulation.execution() }
        const found = first(yield* Fuzz.runTarget(target, { ...options, executions: 1 }).pipe(stored(store)))
        assert.strictEqual(found.saved, "Tape")
        assert.include(found.codecError, reason)
        const replayed = first(yield* Fuzz.runTarget(target, { ...options, executions: 0 }).pipe(stored(store)))
        assert.isTrue(Object.is(replayed.input, value))
      }
    }))

  it.effect("a saved value replays without its generator", () =>
    Effect.gen(function*() {
      const options = { id: "value", revision: "1", codec: json }
      const store = Fuzz.memoryCorpus()
      yield* Fuzz.runTarget(Fuzz.target(Arbitrary.Constant(7), () => false, options), { seed: 1, executions: 1 }).pipe(
        stored(store)
      )
      const broken = Arbitrary.map(Arbitrary.Constant(7), (): number => {
        throw new Error("the generator ran")
      })
      const seen: Array<number> = []
      const fixed = yield* Fuzz.runTarget(Fuzz.target(broken, (n) => seen.push(n) > 0, options), { executions: 0 }).pipe(
        stored(store)
      )
      assert.deepStrictEqual([fixed._tag, fixed.stats.regressions, seen], ["Passed", 1, [7]])
    }))

  it.effect("a finding names every saved failure it stands for", () =>
    Effect.gen(function*() {
      const store = Fuzz.memoryCorpus()
      const options = { id: "many", revision: "1", codec: json }
      for (const value of [1, 2, 3]) {
        yield* Fuzz.runTarget(Fuzz.target(Arbitrary.Constant(value), (n) => n !== value, options), {
          executions: 1
        }).pipe(stored(store))
      }
      const keys = (yield* failures(store, "many")).map((entry) => entry.key)
      assert.strictEqual(keys.length, 3)
      const broken = yield* Fuzz.runTarget(Fuzz.target(Arbitrary.Constant(0), () => false, options), {
        executions: 0
      }).pipe(stored(store))
      assert.deepStrictEqual([first(broken).input, first(broken).fixtures], [1, keys])
      assert.include(Fuzz.formatReport(broken)!, `Saved failures: 3 (${keys.join(", ")})`)

      let calls = 0
      const flaky = yield* Fuzz.runTarget(Fuzz.target(Arbitrary.Constant(0), () => ++calls % 2 === 0, options), {
        executions: 0
      }).pipe(stored(store))
      assert.strictEqual(flaky._tag, "Flaky")
      if (flaky._tag !== "Flaky") return
      assert.deepStrictEqual([flaky.flaky.length, flaky.flaky[0].fixtures], [1, keys])
      assert.deepStrictEqual(flaky.flaky[0].recheck, { _tag: "Passed" })
    }))

  it.effect("an unreadable search input is skipped; an unreadable failure is an error", () =>
    Effect.gen(function*() {
      const store = Fuzz.memoryCorpus()
      const target = Fuzz.target(Arbitrary.Constant(1), (n) => n !== 1, { id: "torn", revision: "1", codec: json })
      yield* Fuzz.runTarget(target, { seed: 1, executions: 1 }).pipe(stored(store))
      yield* store.save("torn", { kind: "Input", key: "half", text: "effect-fuzz 2\nkind inp" })
      const replayed = yield* Fuzz.runTarget(target, { executions: 0 }).pipe(stored(store))
      assert.deepStrictEqual([first(replayed).input, replayed.stats.stale], [1, 0])
      const fixed = Fuzz.target(Arbitrary.Constant(1), () => true, { id: "torn", revision: "1", codec: json })
      const searched = yield* Fuzz.runTarget(fixed, { seed: 1, executions: 5 }).pipe(stored(store))
      assert.deepStrictEqual([searched._tag, searched.stats.executions, searched.stats.stale], ["Passed", 5, 1])
      yield* store.save("torn", { kind: "Failure", key: "lost", text: "not an entry" })
      const error = yield* Effect.flip(Fuzz.runTarget(fixed, { executions: 5 }).pipe(stored(store)))
      assert.strictEqual(error.reason, "Corpus")
      assert.include(error.message, "cannot read Failure lost")
    }))

  it.effect("an error while replaying a fixture names it", () =>
    Effect.gen(function*() {
      const store = Fuzz.memoryCorpus()
      const options = { id: "stuck", revision: "1", codec: json }
      yield* Fuzz.runTarget(Fuzz.target(Arbitrary.Constant(1), () => false, options), { executions: 1 }).pipe(
        stored(store)
      )
      const [saved] = yield* failures(store, "stuck")
      const stuck = Fuzz.target(Arbitrary.Constant(1), () => Effect.as(Effect.uninterruptible(Effect.never), true), options)
      const error = yield* Effect.flip(
        Fuzz.runTarget(stuck, { executions: 0, execution: FuzzSimulation.execution() }).pipe(stored(store))
      )
      assert.strictEqual(error.reason, "Execution")
      assert.include(error.message, `while replaying saved failure ${saved!.key}`)
    }))
})

describe("schedules need their driver", () => {
  const arbitrary = Arbitrary.Constant(0)
  const execution = FuzzSimulation.execution()

  it.effect("a race replayed without the driver is a Configuration error, never Passed", () =>
    Effect.gen(function*() {
      const store = Fuzz.memoryCorpus()
      const target = Fuzz.target(arbitrary, lostUpdate, { id: "race", revision: "1", codec: json })
      const report = yield* Fuzz.runTarget(target, { seed: 1, executions: 5_000, execution }).pipe(stored(store))
      const { replay } = first(report)
      assert.include(Fuzz.formatReport(report)!, "Replay it with the same `execution`")
      assert.strictEqual(first(yield* Fuzz.runTarget(target, { replay, execution })).signature, "ReturnedFalse")
      const token = yield* Effect.flip(Fuzz.runTarget(target, { replay }))
      assert.strictEqual(token.reason, "Configuration")
      assert.include(token.message, "set `execution`")
      const fixture = yield* Effect.flip(Fuzz.runTarget(target, { executions: 0 }).pipe(stored(store)))
      assert.strictEqual(fixture.reason, "Configuration")
      assert.include(fixture.message, (yield* failures(store, "race"))[0]!.key)
    }))

  it.effect("a failure that needs no interleaving still replays without the driver", () =>
    Effect.gen(function*() {
      const { replay } = first(yield* Fuzz.run(arbitrary, () => false, { seed: 1, executions: 1, execution }))
      assert.strictEqual(first(yield* Fuzz.run(arbitrary, () => false, { replay })).signature, "ReturnedFalse")
    }))
})
