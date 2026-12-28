import { assert, describe, it } from "@effect/vitest"
import { Arbitrary, Cause, Data, Deferred, Effect, Exit, Fiber, Logger, Schema } from "effect"
import { Fuzz, FuzzSimulation } from "../src/index.ts"
import * as Format from "../src/internal/fuzz/format.ts"

class Boom extends Data.TaggedError("Boom")<{}> {}

const json: Fuzz.Codec<number> = { id: "json", encode: JSON.stringify, decode: JSON.parse }
const stored = (store: Fuzz.Store) => Effect.provideService(Fuzz.Corpus, store)
const findings = <A, E>(report: Fuzz.Report<A, E>): ReadonlyArray<Fuzz.Finding<A, E>> => {
  assert.strictEqual(report._tag, "Falsified", Fuzz.formatReport(report))
  return (report as Fuzz.Falsified<A, E>).findings
}
const drivers: ReadonlyArray<readonly [string, Fuzz.Execution | undefined]> = [
  ["live", undefined],
  ["simulation", FuzzSimulation.execution()]
]
const stuck = Effect.as(Effect.uninterruptible(Effect.never), true)

/** Interrupts a child that runs `finalizer`, then joins it. */
const joinInterrupted = (finalizer: Effect.Effect<void> = Effect.void) =>
  Effect.gen(function*() {
    const child = yield* Effect.forkChild(Effect.ensuring(Effect.never, finalizer))
    yield* Effect.yieldNow
    yield* Fiber.interrupt(child)
    return yield* Fiber.join(child)
  })

describe("a property that ends interrupted", () => {
  for (const [name, execution] of drivers) {
    it.effect(`${name}: is an Interrupted finding with a token and a fixture`, () =>
      Effect.gen(function*() {
        const store = Fuzz.memoryCorpus()
        const schema = Schema.Literal(1)
        const target = Fuzz.target(schema, () => joinInterrupted(), { id: "interrupted", revision: "1" })
        const report = yield* Fuzz.runTarget(target, { seed: 1, executions: 5, execution }).pipe(stored(store))
        const [found] = findings(report)
        assert.deepStrictEqual([found!.signature, found!.failure], ["Interrupted", { _tag: "Interrupted" }])
        assert.include(Fuzz.formatReport(report)!, "ended interrupted")
        const replayed = yield* Fuzz.runTarget(target, { replay: found!.replay, execution })
        assert.strictEqual(findings(replayed)[0]!.signature, "Interrupted")
        const saved = yield* Fuzz.runTarget(target, { executions: 0, execution }).pipe(stored(store))
        assert.deepStrictEqual([findings(saved)[0]!.signature, saved.stats.regressions], ["Interrupted", 1])
      }))

    it.effect(`${name}: a crash or a typed error beside the interruption is the finding`, () =>
      Effect.gen(function*() {
        const crash = () => joinInterrupted(Effect.die(new RangeError("finalizer crash")))
        const died = yield* Fuzz.run(Arbitrary.Constant(0), crash, { seed: 1, executions: 5, execution })
        assert.strictEqual(findings(died)[0]!.signature, "Died:RangeError")
        const mixed = Effect.failCause(Cause.combine(Cause.interrupt(1), Cause.fail(new Boom())))
        const failed = yield* Fuzz.run(Arbitrary.Constant(0), () => mixed, { seed: 1, executions: 5, execution })
        assert.strictEqual(findings(failed)[0]!.signature, "PropertyError:Boom")
      }))

    it.effect(`${name}: does not discard the other findings of the run`, () =>
      Effect.gen(function*() {
        const report = yield* Fuzz.run(
          Arbitrary.schema(Schema.Literals(["boom", "interrupted"])),
          (kind) => kind === "boom" ? Effect.fail(new Boom()) : joinInterrupted(),
          { seed: 1, executions: 100, maxFindings: 2, execution }
        )
        assert.deepStrictEqual(findings(report).map((found) => found.signature).sort(), [
          "Interrupted",
          "PropertyError:Boom"
        ])
      }))

    it.live(`${name}: interrupting the run itself still ends it, inside an uninterruptible region too`, () =>
      Effect.gen(function*() {
        for (const region of [Effect.interruptible, Effect.uninterruptible]) {
          const started = yield* Deferred.make<void>()
          const hang = Effect.andThen(Deferred.succeed(started, undefined), Effect.never)
          const fiber = yield* Effect.forkChild(region(
            Fuzz.run(Arbitrary.Constant(0), () =>
              // The simulation finds a deadlock here, so it only hangs in real time.
              execution === undefined ? Effect.interruptible(hang) : Effect.forever(
                Effect.andThen(Deferred.succeed(started, undefined), Effect.yieldNow)
              ), { seed: 1, executions: 1, execution: execution && FuzzSimulation.execution({ maxSteps: 200_000 }) })
          ))
          yield* Deferred.await(started)
          yield* Fiber.interrupt(fiber)
          const exit = yield* Fiber.await(fiber)
          assert.isTrue(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause), String(exit))
        }
      }))
  }
})

/**
 * Moves the engine's wall clock without waiting: `Date.now` is the only clock its budget reads, because a test's
 * `Clock` stands still.
 */
const withWallClock = <A, E, R>(use: (advance: (millis: number) => void) => Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const original = Date.now
      let skew = 0
      Date.now = () => original() + skew
      return { original, advance: (millis: number) => void (skew += millis) }
    }),
    ({ advance }) => use(advance),
    ({ original }) =>
      Effect.sync(() => {
        Date.now = original
      })
  )

// Every candidate fails, so only a budget ends its shrinking.
const endless = Arbitrary.schema(Schema.Int, { shrink: (n) => [n - 1] })

describe("shrinking under a time budget", () => {
  it.effect("stops 20 seconds after duration, and still confirms, reports and saves the finding", () =>
    withWallClock((advance) =>
      Effect.gen(function*() {
        const store = Fuzz.memoryCorpus()
        let calls = 0
        const target = Fuzz.target(endless, () => {
          calls++
          advance(1_000)
          return false
        }, { id: "slow", revision: "1" })
        const report = yield* Fuzz.runTarget(target, { seed: 1, duration: "1 second" }).pipe(stored(store))
        const [found] = findings(report)
        assert.isAtLeast(found!.shrinks, 10)
        assert.isAtMost(found!.shrinks, 20)
        assert.strictEqual(found!.input, found!.initialInput - found!.shrinks)
        assert.isAtMost(calls, 22)
        assert.strictEqual((yield* store.load("slow")).filter((entry) => entry.kind === "Failure").length, 1)
      })
    ))

  it.effect("goes on until a longer duration ends", () =>
    withWallClock((advance) =>
      Effect.gen(function*() {
        const report = yield* Fuzz.run(endless, () => {
          advance(1_000)
          return false
        }, { seed: 1, duration: "100 seconds" })
        assert.isAtLeast(findings(report)[0]!.shrinks, 90)
        assert.isAtMost(findings(report)[0]!.shrinks, 100)
      })
    ))

  it.effect("does not depend on the clock without a duration", () =>
    withWallClock((advance) =>
      Effect.gen(function*() {
        const report = yield* Fuzz.run(endless, () => {
          advance(3_600_000)
          return false
        }, { seed: 1, executions: 1, maxShrinks: 100 })
        assert.strictEqual(findings(report)[0]!.shrinks, 100)
      })
    ))
})

describe("a run that ends while shrinking", () => {
  const capture = () => {
    const lines: Array<string> = []
    const logger = Logger.make((options) => void lines.push(String(options.message)))
    return { lines, layer: Logger.layer([logger]) }
  }

  for (const withStore of [true, false]) {
    it.live(`by interruption keeps the smallest failing input ${withStore ? "in the store" : "in the log"}`, () =>
      Effect.gen(function*() {
        const hung = yield* Deferred.make<void>()
        const { layer, lines } = capture()
        const store = Fuzz.memoryCorpus()
        const seen: Array<number> = []
        // The fifth evaluation is a shrink candidate that never answers.
        const target = Fuzz.target(
          endless,
          (n) =>
            seen.push(n) === 5
              ? Effect.andThen(Deferred.succeed(hung, undefined), Effect.never)
              : Effect.succeed(false),
          { id: "hung", revision: "1", codec: json }
        )
        const fiber = yield* Fuzz.runTarget(target, { seed: 1, duration: "1 minute" }).pipe(
          Effect.provideService(Fuzz.Corpus, withStore ? store : undefined),
          Effect.provide(layer),
          Effect.forkChild
        )
        yield* Deferred.await(hung)
        yield* Fiber.interrupt(fiber)
        const exit = yield* Fiber.await(fiber)
        assert.isTrue(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause))
        const smallest = seen[3]!
        assert.strictEqual(lines.length, 1)
        assert.include(lines[0], "Fuzzing stopped while shrinking ReturnedFalse")
        const replay = /fuzz1:\S+/.exec(lines[0]!)![0]
        const replayed = yield* Fuzz.run(endless, () => false, { replay })
        assert.strictEqual(findings(replayed)[0]!.input, smallest)
        const saved = (yield* store.load("hung")).filter((entry) => entry.kind === "Failure")
        assert.strictEqual(saved.length, withStore ? 1 : 0)
        if (!withStore) return
        assert.include(saved[0]!.text, "# unconfirmed: the run ended while shrinking")
        const regression = yield* Fuzz.runTarget(target, { executions: 0 }).pipe(stored(store))
        assert.deepStrictEqual([findings(regression)[0]!.input, regression.stats.regressions], [smallest, 1])
      }))
  }

  it.effect("by an infrastructure error keeps it too, and the error replays", () =>
    Effect.gen(function*() {
      const store = Fuzz.memoryCorpus()
      const execution = FuzzSimulation.execution()
      const seen: Array<number> = []
      const property = (n: number) => {
        if (!seen.includes(n)) seen.push(n)
        return n === seen[3] ? stuck : Effect.succeed(false)
      }
      const target = Fuzz.target(endless, property, { id: "broken", revision: "1", codec: json })
      const error = yield* Effect.flip(
        Fuzz.runTarget(target, { seed: 1, executions: 10, execution }).pipe(stored(store))
      )
      assert.strictEqual(error.reason, "Execution")
      const saved = (yield* store.load("broken")).filter((entry) => entry.kind === "Failure")
      assert.deepStrictEqual(saved.map((entry) => Format.decodeEntry(entry.text).value), [String(seen[2])])
      const again = yield* Effect.flip(Fuzz.runTarget(target, { replay: error.replay, execution }))
      assert.deepStrictEqual([again.reason, again.message.includes("cleanup deadlocked")], ["Execution", true])
    }))
})

describe("an error that ends a run", () => {
  it.effect("names the seed, the execution, its replay token and the earlier findings", () =>
    Effect.gen(function*() {
      const execution = FuzzSimulation.execution()
      const arbitrary = Arbitrary.schema(Schema.Literals(["boom", "stuck"]))
      const property = (kind: string) => kind === "boom" ? Effect.fail(new Boom()) : stuck
      // An execution that starts with the crash, so the error comes second.
      let error: Fuzz.FuzzError | undefined
      for (let seed = 0; seed < 50 && !error?.findings?.length; seed++) {
        error = yield* Effect.flip(Fuzz.run(arbitrary, property, { seed, executions: 100, maxFindings: 2, execution }))
      }
      if (error === undefined) return assert.fail("no run ended with an error")
      assert.strictEqual(error.reason, "Execution")
      assert.match(error.message, /\n {2}Execution \d+ \(seed \d+\)\n {2}Replay: fuzz1:\S+\n/)
      assert.deepStrictEqual(error.findings!.map((found) => found.signature), ["PropertyError:Boom"])
      assert.include(error.message, `Found before this error: PropertyError:Boom ${error.findings![0]!.replay}`)
      const again = yield* Effect.flip(Fuzz.run(arbitrary, property, { replay: error.replay, execution }))
      assert.deepStrictEqual([again.reason, again.message.includes("cleanup deadlocked")], ["Execution", true])
      // Once the property is fixed, the token passes; a different failure says what the token expected.
      const fixed = yield* Fuzz.run(arbitrary, () => true, { replay: error.replay, execution })
      assert.strictEqual(fixed._tag, "Passed")
      const changed = yield* Fuzz.run(arbitrary, () => false, { replay: error.replay, execution })
      assert.include(Fuzz.formatReport(changed)!, "Replay expected FuzzError:Execution, got ReturnedFalse")
    }))

  it.effect("replays a generator that died", () =>
    Effect.gen(function*() {
      const broken = Arbitrary.map(Arbitrary.schema(Schema.Int), (n) => {
        if (n % 3 === 0) throw new Error("map bug")
        return n
      })
      const error = yield* Effect.flip(Fuzz.run(broken, () => true, { seed: 1, executions: 100 }))
      assert.strictEqual(error.reason, "Generation")
      const again = yield* Effect.flip(Fuzz.run(broken, () => true, { replay: error.replay }))
      assert.deepStrictEqual([again.reason, again.message.includes("map bug")], ["Generation", true])
    }))

  it.effect("keeps a finding that the store could not save", () =>
    Effect.gen(function*() {
      const store: Fuzz.Store = {
        load: () => Effect.succeed([]),
        save: (_, entry) =>
          entry.kind === "Input"
            ? Effect.void
            : Effect.fail(new Fuzz.FuzzError({ reason: "Corpus", message: "disk full" }))
      }
      const target = Fuzz.target(Schema.Int, () => false, { id: "full", revision: "1" })
      const error = yield* Effect.flip(Fuzz.runTarget(target, { seed: 1, executions: 5 }).pipe(stored(store)))
      assert.strictEqual(error.reason, "Corpus")
      assert.include(error.message, "disk full")
      assert.deepStrictEqual(error.findings!.map((found) => [found.signature, found.saved]), [["ReturnedFalse", "None"]])
    }))

  it.effect("names earlier failing fixtures when a later one breaks the run", () =>
    Effect.gen(function*() {
      const store = Fuzz.memoryCorpus()
      const options = { id: "second", codec: json }
      for (const value of [1, 2]) {
        yield* Fuzz.runTarget(
          Fuzz.target(Arbitrary.Constant(value), (n) => n !== value, { ...options, revision: String(value) }),
          { executions: 1 }
        ).pipe(stored(store))
      }
      const target = Fuzz.target(Arbitrary.Constant(0), (n) => n === 1 ? Effect.succeed(false) : stuck, {
        ...options,
        revision: "3"
      })
      const error = yield* Effect.flip(
        Fuzz.runTarget(target, { executions: 0, execution: FuzzSimulation.execution() }).pipe(stored(store))
      )
      assert.notInclude(error.message, "seed")
      assert.match(error.message, /\n {2}Found before this error: ReturnedFalse$/)
      assert.strictEqual(error.findings![0]!.input, 1)
    }))
})
