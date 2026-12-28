import * as Effect from "effect/Effect"
import type * as Fuzz from "../../Fuzz.ts"
import * as Model from "../arbitrary/model.ts"
import { describe, evaluate, type FuzzError, fuzzError, signatureOf } from "./evaluate.ts"
import type * as Format from "./format.ts"
import type { Resolved } from "./options.ts"
import * as Tape from "./tape.ts"

// -----------------------------------------------------------------------------
// generation
// -----------------------------------------------------------------------------

/** @internal */
export interface Generated<A> {
  readonly attempt: Model.Attempt<A>
  readonly words: ReadonlyArray<number>
}

/** @internal */
export const generate = <A>(
  generator: Model.Generator<A>,
  input: Format.Input,
  shrinks: boolean
): Effect.Effect<Generated<A>, FuzzError> => {
  const used: Tape.Used = { max: 0 }
  return Effect.suspend(() =>
    Model.toEffectGeneration(generator.generate({
      size: input.size,
      shrinks,
      biasFactor: input.bias,
      nullPrototype: input.nullPrototype,
      random: Tape.makeTapeRandom(input.words, input.key, used, 0),
      budget: { remaining: generator.minCost + input.size }
    }))
  ).pipe(
    Effect.map((attempt) => ({ attempt, words: Tape.materialize(input.words, input.key, used.max) })),
    Effect.catchDefect((defect) =>
      Effect.fail(fuzzError("Generation", `the generator died: ${describe(defect)}`, defect))
    )
  )
}

// -----------------------------------------------------------------------------
// shrinking
// -----------------------------------------------------------------------------

const pullNext = <A>(pull: Model.ShrinkPull<Model.Attempt<A>>): Effect.Effect<Model.Attempt<A> | undefined> =>
  Effect.catchCause(pull, Model.onTypedFailure(() => Effect.succeed(undefined)))

/** @internal */
export interface Shrunk<A, E> {
  readonly sample: Model.Sample<A>
  readonly failure: Fuzz.Failure<E>
  readonly schedule: ReadonlyArray<number>
  readonly path: ReadonlyArray<number>
  readonly shrinks: number
}

/** @internal */
export const shrink = Effect.fnUntraced(
  function*<A, E, R>(
    initial: Model.Sample<A>,
    failure: Fuzz.Failure<E>,
    input: Format.Input,
    property: (value: A) => boolean | Effect.Effect<boolean, E, R>,
    options: Resolved
  ): Effect.fn.Return<Shrunk<A, E>, FuzzError, R> {
    // The first-failing-child walk of `checkEffect`, accepting a candidate only when it keeps the failure signature.
    const signature = signatureOf(failure)
    let current = initial
    let best = failure
    let inspected = 0
    const path: Array<number> = []
    while (inspected < options.maxShrinks && current.shrinks !== undefined) {
      let index = 0
      let found: Model.Sample<A> | undefined
      while (inspected < options.maxShrinks) {
        const candidate = yield* pullNext(current.shrinks)
        if (candidate === undefined) break
        inspected++
        if (candidate._tag === "Discarded") continue
        const measured = yield* evaluate(property, candidate.value, input, options, [])
        if (signatureOf(measured.outcome) === signature) {
          found = candidate
          best = measured.outcome as Fuzz.Failure<E>
          path.push(index)
          break
        }
        index++
      }
      if (found === undefined) break
      current = found
    }
    // Then make the schedule more sequential: zero blocks of schedule words, largest first. Word 0 means "no preemption".
    let schedule = input.schedule
    let zeroed = 0
    for (let block = 2 ** Math.floor(Math.log2(schedule.length || 1)); block >= 1 && schedule.length > 0; block >>= 1) {
      for (let start = 0; start < schedule.length && inspected < options.maxShrinks; start += block) {
        if (schedule.slice(start, start + block).every((word) => word === 0)) continue
        const candidate = schedule.map((word, index) => index >= start && index < start + block ? 0 : word)
        inspected++
        const measured = yield* evaluate(property, current.value, { ...input, schedule: candidate }, options, [])
        if (signatureOf(measured.outcome) === signature) {
          schedule = measured.schedule
          best = measured.outcome as Fuzz.Failure<E>
          zeroed++
        }
      }
    }
    return { sample: current, failure: best, schedule, path, shrinks: path.length + zeroed }
  },
  (effect) =>
    Effect.catchDefect(
      effect,
      (defect) => Effect.fail(fuzzError("Generation", `a shrink candidate died: ${describe(defect)}`, defect))
    )
)

/** @internal */
export const follow = Effect.fnUntraced(
  function*<A>(initial: Model.Sample<A>, path: ReadonlyArray<number>) {
    let current = initial
    for (const target of path) {
      let index = 0
      let selected: Model.Sample<A> | undefined
      while (selected === undefined) {
        const candidate = current.shrinks === undefined ? undefined : yield* pullNext(current.shrinks)
        if (candidate === undefined) return undefined
        if (candidate._tag === "Discarded") continue
        if (index++ === target) selected = candidate
      }
      current = selected
    }
    return current
  },
  (effect) =>
    Effect.catchDefect(
      effect,
      (defect) => Effect.fail(fuzzError("Generation", `a shrink candidate died: ${describe(defect)}`, defect))
    )
)
