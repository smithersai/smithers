import { assert, describe, it } from "@effect/vitest"
import { Arbitrary, Clock, Effect, Exit, type Fiber, Random, Ref, Schedule, Schema } from "effect"
import { Fuzz, FuzzSimulation } from "../src/index.ts"
import * as Simulation from "../src/internal/fuzz/simulation.ts"
import * as Tape from "../src/internal/fuzz/tape.ts"
import { type Timer, Timers } from "../src/internal/fuzz/timers.ts"

/** A tape that repeats `words` and counts how many were read. */
const counted = (...words: ReadonlyArray<number>) => {
  const tape = { reads: 0, next: () => words[tape.reads++ % words.length]! }
  return tape
}

describe("schedule words", () => {
  it.effect("every slice of a preempted fiber reads its own word", () =>
    Effect.gen(function*() {
      const updates = 300
      const work = Effect.gen(function*() {
        const ref = yield* Ref.make(0)
        for (let index = 0; index < updates; index++) yield* Ref.update(ref, (n) => n + 1)
        return yield* Ref.get(ref)
      })
      // Word 1 preempts after three run-loop operations, two of which resume the fiber: one update a slice.
      const tape = counted(1)
      const result = yield* FuzzSimulation.execution().run(Effect.exit(work), tape)
      assert.deepStrictEqual(result, { _tag: "Completed", exit: Exit.succeed(updates) })
      assert.isAtLeast(tape.reads, updates)
    }))

  it("a slice that ended is over, even when the fiber resumes past operation one", () => {
    // Effect 4.1.4 and later count the resumption of a preempted fiber, so its next slice is first seen at three.
    const tape = counted(0xffffffff, 1, 0)
    const world = new Simulation.World(tape, 100, 2048)
    const ends = (fiber: { currentOpCount: number }, count: number) => {
      fiber.currentOpCount = count
      return world.scheduler.shouldYield(fiber as Fiber.Fiber<unknown, unknown>)
    }
    const fiber = { currentOpCount: 0 }
    assert.deepStrictEqual([ends(fiber, 1), ends(fiber, 31), tape.reads], [false, false, 1])
    assert.deepStrictEqual([ends(fiber, 32), tape.reads], [true, 1])
    // Word 1 is a slice of three.
    assert.deepStrictEqual([ends(fiber, 3), tape.reads], [true, 2])
    // Word 0 is the ordinary slice.
    assert.deepStrictEqual([ends(fiber, 3), ends(fiber, 2047), ends(fiber, 2048), tape.reads], [false, false, true, 3])
    // A fiber that suspended before its slice ended starts a new one at one.
    assert.deepStrictEqual([ends(fiber, 1), ends(fiber, 1), tape.reads], [false, false, 5])
  })

  it.effect("the tape reaches many interleavings of two fibers", () =>
    Effect.gen(function*() {
      const interleavings = new Set<string>()
      const steps = (name: string, log: Array<string>) =>
        Effect.gen(function*() {
          for (let index = 0; index < 12; index++) yield* Effect.sync(() => log.push(name))
        })
      yield* Fuzz.run(Arbitrary.Constant(0), () =>
        Effect.suspend(() => {
          const log: Array<string> = []
          return Effect.map(
            Effect.all([steps("a", log), steps("b", log)], { concurrency: 2 }),
            () => interleavings.add(log.join("")) !== undefined
          )
        }), { seed: 1, executions: 3_000, execution: FuzzSimulation.execution() })
      // With one word a fiber, as before the fix on Effect 4.2.2, 5,000 executions reach 42.
      assert.isAbove(interleavings.size, 100)
    }))
})

describe("randomness", () => {
  const execution = FuzzSimulation.execution()
  const unlucky = () => Effect.map(Random.nextIntBetween(0, 4), (n) => n !== 0)

  it.effect("a failure that depends on Random is confirmed and replays", () =>
    Effect.gen(function*() {
      for (let seed = 0; seed < 40; seed++) {
        const report = yield* Fuzz.run(Arbitrary.Constant(0), unlucky, { seed, executions: 200, execution })
        assert.strictEqual(report._tag, "Falsified", `seed ${seed}`)
        if (report._tag !== "Falsified") return
        const { replay } = report.findings[0]
        const again = yield* Fuzz.run(Arbitrary.Constant(0), unlucky, { replay, execution })
        assert.strictEqual(again._tag, "Falsified", `seed ${seed}`)
      }
    }))

  it.effect("a jittered retry ends at the same virtual time for the same tape", () =>
    Effect.gen(function*() {
      const retry = Effect.gen(function*() {
        yield* Effect.exit(Effect.retry(Effect.fail("down"), {
          schedule: Schedule.exponential("100 millis").pipe(Schedule.jittered),
          times: 4
        }))
        return yield* Clock.currentTimeMillis
      })
      const end = (word: number) =>
        Effect.map(
          execution.run(Effect.exit(retry), counted(word)),
          (result) => result._tag === "Completed" && Exit.isSuccess(result.exit) ? Number(result.exit.value) : NaN
        )
      const times = [yield* end(7), yield* end(7), yield* end(7)]
      assert.isAbove(times[0]!, 0)
      assert.deepStrictEqual(times, [times[0], times[0], times[0]])
      assert.notStrictEqual(yield* end(0x7fffffff), times[0])
    }))

  it.effect("draws stay in range, and a program that never draws reads no word for them", () =>
    Effect.gen(function*() {
      const draws = Effect.gen(function*() {
        const values: Array<readonly [number, number]> = []
        for (let index = 0; index < 1_000; index++) values.push([yield* Random.next, yield* Random.nextInt])
        return values
      })
      const result = yield* execution.run(Effect.exit(draws), counted(0))
      assert.isTrue(result._tag === "Completed" && Exit.isSuccess(result.exit))
      if (result._tag !== "Completed" || !Exit.isSuccess(result.exit)) return
      const values = result.exit.value as ReadonlyArray<readonly [number, number]>
      assert.isTrue(values.every(([double, int]) => double >= 0 && double < 1 && Number.isSafeInteger(int)))
      assert.isAbove(new Set(values.map(([double]) => double)).size, 990)
      assert.isTrue(values.some(([, int]) => int < 0) && values.some(([, int]) => int > 0))
      const words = (program: Effect.Effect<unknown>) =>
        Effect.gen(function*() {
          const tape = counted(0)
          yield* execution.run(Effect.exit(program), tape)
          return tape.reads
        })
      assert.strictEqual(yield* words(Random.next), (yield* words(Effect.sync(() => 0))) + 1)
    }))
})

describe("timers", () => {
  it("leave in deadline then registration order, whatever is withdrawn", () => {
    const rng = Tape.makeRng(1)
    for (let round = 0; round < 200; round++) {
      const timers = new Timers()
      const model: Array<Timer> = []
      const order = (left: Timer, right: Timer) =>
        left.deadline === right.deadline ? left.sequence - right.sequence : left.deadline < right.deadline ? -1 : 1
      for (let sequence = 0; sequence < 60; sequence++) {
        if (model.length > 0 && rng.below(3) === 0) {
          const [gone] = model.splice(rng.below(model.length), 1)
          timers.remove(gone!)
          // A timer that has left stays out.
          timers.remove(gone!)
        } else {
          const timer: Timer = { deadline: BigInt(rng.below(8)), sequence, wake: () => {} }
          model.push(timer)
          timers.push(timer)
        }
        assert.strictEqual(timers.peek(), [...model].sort(order)[0])
      }
      const drained: Array<number> = []
      for (let next = timers.peek(); next !== undefined; next = timers.peek()) {
        drained.push(next.sequence)
        timers.remove(next)
      }
      assert.deepStrictEqual(drained, model.sort(order).map((timer) => timer.sequence))
      timers.remove({ deadline: 0n, sequence: 0, wake: () => {} })
      assert.isUndefined(timers.peek())
    }
  })

  it.effect("interrupting many sleepers withdraws every one", () =>
    Effect.gen(function*() {
      const sleepers = Effect.forEach(
        Array.from({ length: 5_000 }, (_, index) => index),
        (index) => Effect.exit(Effect.timeout(Effect.sleep(`${index + 2} seconds`), "1 second")),
        { concurrency: "unbounded", discard: true }
      )
      const result = yield* FuzzSimulation.execution().run(
        Effect.exit(Effect.andThen(sleepers, Clock.currentTimeMillis)),
        { next: () => 0 }
      )
      assert.deepStrictEqual(result, { _tag: "Completed", exit: Exit.succeed(1_000) })
    }))
})

describe("step limits", () => {
  it.effect("are counted apart from the generator's discards", () =>
    Effect.gen(function*() {
      const execution = FuzzSimulation.execution({ maxSteps: 50 })
      const spin = Effect.as(Effect.forever(Effect.yieldNow), true)
      const even = Arbitrary.filter(Arbitrary.schema(Schema.Int), (n) => n % 2 === 0)
      const some = yield* Fuzz.run(even, (n) => n % 4 === 0 ? spin : Effect.succeed(true), {
        seed: 1,
        executions: 200,
        execution
      })
      assert.strictEqual(some._tag, "Passed")
      assert.isAbove(some.stats.limited, 0)
      assert.isAbove(some.stats.discards, some.stats.limited)
      const all = yield* Fuzz.run(Arbitrary.Constant(0), () => spin, { seed: 1, executions: 20, execution })
      assert.include(Fuzz.formatReport(all)!, "all 20 executions were discarded, 20 at the step limit")
    }))
})
