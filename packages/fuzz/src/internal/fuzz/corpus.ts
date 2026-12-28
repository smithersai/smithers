import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import type * as Fuzz from "../../Fuzz.ts"
import { describe, type FuzzError, fuzzError } from "./evaluate.ts"

/** @internal */
export const Corpus = Context.Reference<Fuzz.Store | undefined>("effect/Fuzz/Corpus", {
  defaultValue: () => undefined
})

/** @internal */
export const memoryCorpus = (): Fuzz.Store => {
  const targets = new Map<string, Map<string, Fuzz.StoredEntry>>()
  return {
    load: (target) => Effect.sync(() => Array.from(targets.get(target)?.values() ?? [])),
    save: (target, entry) =>
      Effect.sync(() => {
        let entries = targets.get(target)
        if (entries === undefined) targets.set(target, entries = new Map())
        entries.set(`${entry.kind}/${entry.key}`, entry)
      })
  }
}

/**
 * Calls a store method behind a defect boundary: a store that throws or dies is a `Corpus` error, like one that fails.
 *
 * @internal
 */
export const storeCall = <A>(what: string, call: () => Effect.Effect<A, FuzzError>): Effect.Effect<A, FuzzError> =>
  Effect.suspend(call).pipe(
    Effect.catchDefect((defect) =>
      Effect.fail(fuzzError("Corpus", `the corpus store died while ${what}: ${describe(defect)}`, defect))
    )
  )
