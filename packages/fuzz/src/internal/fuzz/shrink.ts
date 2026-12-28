import * as Effect from "effect/Effect"
import type * as Fuzz from "../../Fuzz.ts"
import * as Model from "../arbitrary/model.ts"
import { describe, evaluate, type FuzzError, fuzzError, locate, signatureOf } from "./evaluate.ts"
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

/**
 * How long shrinking one finding may go on past the end of `duration`. A Vitest session allows 30 seconds past it, so
 * this leaves 10 to confirm and save.
 */
const graceMillis = 20_000

/**
 * The smallest failing candidate so far. The caller creates it from the original failure and {@link shrink} updates it,
 * so a shrink that is interrupted or raises an error still leaves the best candidate behind.
 *
 * @internal
 */
export interface Shrinking<A, E> {
  sample: Model.Sample<A>
  failure: Fuzz.Failure<E>
  schedule: ReadonlyArray<number>
  readonly path: Array<number>
  /** Accepted schedule changes. */
  zeroed: number
}

/** @internal */
export const shrink = Effect.fnUntraced(
  function*<A, E, R>(
    best: Shrinking<A, E>,
    input: Format.Input,
    property: (value: A) => boolean | Effect.Effect<boolean, E, R>,
    options: Resolved
  ): Effect.fn.Return<void, FuzzError, R> {
    // The first-failing-child walk of `checkEffect`, accepting a candidate only when it keeps the failure signature.
    const signature = signatureOf(best.failure)
    // A run without a `duration` has no deadline, so its shrinking stays independent of the machine's speed.
    const until = Math.max(options.deadline, Date.now() + graceMillis)
    let inspected = 0
    const spent = () => inspected >= options.maxShrinks || (options.deadline !== Infinity && Date.now() >= until)
    while (!spent() && best.sample.shrinks !== undefined) {
      let index = 0
      let found = false
      while (!spent()) {
        const candidate = yield* pullNext(best.sample.shrinks)
        if (candidate === undefined) break
        inspected++
        if (candidate._tag === "Discarded") continue
        const measured = yield* evaluate(property, candidate.value, input, options, []).pipe(
          locate(input, [...best.path, index])
        )
        if (signatureOf(measured.outcome) === signature) {
          found = true
          best.sample = candidate
          best.failure = measured.outcome as Fuzz.Failure<E>
          best.path.push(index)
          break
        }
        index++
      }
      if (!found) break
    }
    // Then make the schedule more sequential: zero blocks of schedule words, largest first. Word 0 means "no preemption".
    const words = best.schedule.length
    for (let block = 2 ** Math.floor(Math.log2(words || 1)); block >= 1 && best.schedule.length > 0; block >>= 1) {
      for (let start = 0; start < best.schedule.length && !spent(); start += block) {
        if (best.schedule.slice(start, start + block).every((word) => word === 0)) continue
        const schedule = best.schedule.map((word, index) => index >= start && index < start + block ? 0 : word)
        const candidate = { ...input, schedule }
        inspected++
        const measured = yield* evaluate(property, best.sample.value, candidate, options, []).pipe(
          locate(candidate, best.path)
        )
        if (signatureOf(measured.outcome) === signature) {
          best.schedule = measured.schedule
          best.failure = measured.outcome as Fuzz.Failure<E>
          best.zeroed++
        }
      }
    }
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
