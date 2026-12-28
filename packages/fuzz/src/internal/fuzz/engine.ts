import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Formatter from "effect/Formatter"
import type * as Fuzz from "../../Fuzz.ts"
import * as Random from "effect/Random"
import * as Scheduler from "effect/Scheduler"
import type * as Model from "../arbitrary/model.ts"
import { Corpus, storeCall } from "./corpus.ts"
import {
  confirm,
  describe,
  evaluate,
  FuzzError,
  fuzzError,
  locate,
  missesDriver,
  type Outcome,
  signatureOf
} from "./evaluate.ts"
import { type FailingInput, replayFixture, saveFailure } from "./fixtures.ts"
import * as Format from "./format.ts"
import { resolve, type Resolved } from "./options.ts"
import { makeSearch } from "./search.ts"
import { follow, generate, shrink, type Shrinking } from "./shrink.ts"
import * as Tape from "./tape.ts"
import type { TargetImpl } from "./target.ts"

/** @internal */
export const runTarget = Effect.fnUntraced(function*<A, E, R>(
  self: Fuzz.Target<A, E, R>,
  options?: Fuzz.Options
): Effect.fn.Return<Fuzz.Report<A, E>, FuzzError, R> {
  const target = self as TargetImpl<A, E, R>
  const resolved = yield* Effect.try({
    try: () => resolve(options),
    catch: (error) => error instanceof FuzzError ? error : fuzzError("Configuration", describe(error), error)
  })
  if (options?.replay !== undefined) return yield* replay(target, options.replay, resolved)

  const store = yield* Corpus
  if (store !== undefined && target.anonymous) {
    return yield* Effect.fail(fuzzError("Configuration", "a corpus store needs a target with an id and a revision"))
  }
  const seed = resolved.seed ?? (yield* Random.nextInt)
  const progress: Progress<A, E> = { executions: 0, findings: new Map() }
  return yield* fuzz(target, resolved, store, seed, progress).pipe(
    Effect.mapError((error) => inContext(error, seed, progress))
  )
})

/** What a run has done so far. An error that ends the run reports it. */
interface Progress<A, E> {
  executions: number
  // Only confirmed findings deduplicate a signature. A flaky candidate must not hide a later real failure.
  readonly findings: Map<string, Fuzz.Finding<A, E>>
}

const replayToken = (failing: Omit<FailingInput<unknown>, "value">): string =>
  Format.encodeReplay({ input: failing.input, path: failing.path, signature: failing.signature })

/** An infrastructure error ends the run without a report, so it carries what the report would have said. */
const inContext = <A, E>(error: FuzzError, seed: string | number, progress: Progress<A, E>): FuzzError => {
  if (progress.executions === 0 && progress.findings.size === 0) return error
  const findings = Array.from(progress.findings.values())
  const lines = [error.message]
  if (progress.executions > 0) lines.push(`  Execution ${progress.executions} (seed ${Formatter.format(seed)})`)
  if (error.replay !== undefined) lines.push(`  Replay: ${error.replay}`)
  for (const found of findings) {
    lines.push(`  Found before this error: ${found.signature}${found.replay === undefined ? "" : ` ${found.replay}`}`)
  }
  return new FuzzError({
    reason: error.reason,
    message: lines.join("\n"),
    cause: error.cause,
    replay: error.replay,
    findings
  })
}

const fuzz = Effect.fnUntraced(function*<A, E, R>(
  target: TargetImpl<A, E, R>,
  resolved: Resolved,
  store: Fuzz.Store | undefined,
  seed: string | number,
  progress: Progress<A, E>
): Effect.fn.Return<Fuzz.Report<A, E>, FuzzError, R> {
  const generator = target.arbitrary.gen
  const property = target.property
  const rng = Tape.makeRng(seed)
  const maxOpsBeforeYield = yield* Scheduler.MaxOpsBeforeYield

  const { findings } = progress
  const flaky = new Map<string, Fuzz.FlakyFinding<A, E>>()
  const search = makeSearch(rng, resolved.size)
  let discards = 0
  let limited = 0
  let regressions = 0
  let stale = 0
  let sinceProgress = 0

  const record = (found: Fuzz.Finding<A, E>, recheck: Outcome<E> | undefined) => {
    if (recheck === undefined) findings.set(found.signature, found)
    else flaky.set(found.signature, { ...found, recheck })
    sinceProgress = 0
  }

  const onFailure = Effect.fnUntraced(function*(input: Format.Input, failure: Fuzz.Failure<E>) {
    const signature = signatureOf(failure)
    if (findings.has(signature)) return
    const regenerated = yield* locate(input, [])(generate(generator, input, true))
    if (regenerated.attempt._tag === "Discarded") {
      return yield* Effect.fail(fuzzError("Generation", "the generator is not deterministic: a failing tape discarded"))
    }
    const best: Shrinking<A, E> = {
      sample: regenerated.attempt,
      failure,
      schedule: input.schedule,
      path: [],
      zeroed: 0
    }
    const failing = (): FailingInput<A> => ({
      input: { ...input, schedule: best.schedule },
      path: best.path,
      signature,
      value: best.sample.value
    })
    const recheck = yield* shrink(best, input, property, resolved).pipe(
      Effect.andThen(Effect.suspend(() => {
        const final = failing()
        return locate(final.input, final.path)(confirm(property, final.value, final.input, resolved, signature))
      })),
      // An interruption or an infrastructure error ends the run without a report. Keep what it was shrinking.
      Effect.onError(() => abandon(failing()))
    )
    const final = failing()
    const found: Fuzz.Finding<A, E> = {
      signature,
      failure: best.failure,
      input: final.value,
      initialInput: regenerated.attempt.value,
      shrinks: best.path.length + best.zeroed,
      execution: progress.executions,
      replay: replayToken(final),
      saved: "None"
    }
    if (recheck !== undefined) {
      if (!flaky.has(signature)) record(found, recheck)
      return
    }
    // Recorded before it is saved, so an error from the store cannot lose it.
    record(found, undefined)
    if (store !== undefined) {
      record({ ...found, ...yield* saveFailure(target, store, resolved, final, true) }, undefined)
    }
  })

  const abandon = (final: FailingInput<A>) =>
    Effect.logWarning(`Fuzzing stopped while shrinking ${final.signature}. Replay it with ${replayToken(final)}`).pipe(
      Effect.andThen(store === undefined ? Effect.void : saveFailure(target, store, resolved, final, false)),
      Effect.ignore
    )

  // 1. Saved failures run first. A value fixture outlives the generator; a tape only lives as long as its revision.
  const loaded: Array<readonly [key: string, entry: Format.Entry]> = []
  let unreadable = 0
  if (store !== undefined) {
    for (const stored of yield* storeCall("loading", () => store.load(target.id))) {
      try {
        loaded.push([stored.key, Format.decodeEntry(stored.text)])
      } catch (error) {
        // A search input is a cache entry: losing one costs time. Losing a failure would hide a regression.
        if (stored.kind === "Failure") {
          return yield* Effect.fail(
            fuzzError("Corpus", `cannot read Failure ${stored.key}: ${describe(error)}`, error)
          )
        }
        unreadable++
      }
    }
  }
  for (const [key, entry] of loaded) {
    if (entry.kind !== "failure") continue
    const replayed = yield* replayFixture(target, resolved, key, entry)
    if (replayed === undefined) {
      stale++
      continue
    }
    regressions++
    const { outcome, saved, value } = replayed
    if (outcome._tag === "Passed") continue
    const signature = signatureOf(outcome)
    const recheck = yield* confirm(property, value, entry.input, resolved, signature)
    const known = (recheck === undefined ? findings : flaky).get(signature)
    if (known !== undefined) {
      // One finding stands for every fixture that fails the same way, and names them all.
      record({ ...known, fixtures: [...known.fixtures!, key] }, (known as Fuzz.FlakyFinding<A, E>).recheck)
      continue
    }
    record({
      signature,
      failure: outcome,
      input: value,
      initialInput: value,
      shrinks: 0,
      execution: 0,
      replay: entry.revision === target.revision
        ? replayToken({ input: entry.input, path: entry.path, signature })
        : undefined,
      saved,
      fixtures: [key]
    }, recheck)
  }

  // 2. The search. Saved inputs with this revision rebuild the feature map first.
  const pending: Array<Format.Input> = []
  if (resolved.executions > 0) {
    stale += unreadable
    for (const [, entry] of loaded) {
      if (entry.kind !== "input") continue
      if (entry.revision === target.revision) pending.push(entry.input)
      else stale++
    }
  }

  let stoppedBy: Fuzz.Stats["stoppedBy"]
  while (true) {
    // Only confirmed findings stop the search; a flaky one is kept, and the search goes on.
    if (findings.size >= resolved.maxFindings) {
      stoppedBy = "Findings"
      break
    }
    if (progress.executions >= resolved.executions) {
      stoppedBy = "Executions"
      break
    }
    // Only `executions` and findings stop a run short of its floor: the seeded first executions run on any machine.
    const floored = progress.executions < resolved.minExecutions
    if (sinceProgress >= resolved.plateau && !floored) {
      stoppedBy = "Plateau"
      break
    }
    if (Date.now() >= resolved.deadline && !floored) {
      stoppedBy = "Duration"
      break
    }
    progress.executions++
    sinceProgress++
    if (progress.executions % maxOpsBeforeYield === 0) yield* Effect.yieldNow
    const proposed = pending.shift() ?? search.choose(progress.executions)
    const generated = yield* locate(proposed, [])(generate(generator, proposed, false))
    if (generated.attempt._tag === "Discarded") {
      discards++
      continue
    }
    const value = generated.attempt.value
    const input = { ...proposed, words: generated.words }
    const measured = yield* locate(input, [])(evaluate(property, value, input, resolved, resolved.feedback))
    const canonical = { ...input, schedule: measured.schedule }
    if (measured.outcome._tag === "Limited") {
      discards++
      limited++
      continue
    }
    if (search.admit(canonical, measured)) {
      sinceProgress = 0
      if (store !== undefined) {
        const text = Format.encodeEntry({ kind: "input", revision: target.revision, input: canonical, path: [] })
        const key = Tape.hashHex(text)
        yield* storeCall(`saving Input ${key}`, () => store.save(target.id, { kind: "Input", key, text }))
      }
    }
    if (measured.outcome._tag !== "Passed") yield* onFailure(canonical, measured.outcome)
  }

  const stats: Fuzz.Stats = {
    seed,
    executions: progress.executions,
    discards,
    limited,
    corpus: search.entries.length,
    features: search.features,
    regressions,
    stale,
    stoppedBy
  }
  return report([...findings.values(), ...flaky.values()], stats)
})

const report = <A, E>(
  all: ReadonlyArray<Fuzz.Finding<A, E> & { readonly recheck?: Outcome<E> | undefined }>,
  stats: Fuzz.Stats
): Fuzz.Report<A, E> => {
  const findings: Array<Fuzz.Finding<A, E>> = []
  const flaky: Array<Fuzz.FlakyFinding<A, E>> = []
  for (const found of all) {
    if (found.recheck === undefined) findings.push(found)
    else flaky.push(found as Fuzz.FlakyFinding<A, E>)
  }
  if (Arr.isArrayNonEmpty(findings)) return { _tag: "Falsified", findings, flaky, stats }
  if (Arr.isArrayNonEmpty(flaky)) return { _tag: "Flaky", flaky, stats }
  if (stats.executions > 0 && stats.discards === stats.executions) return { _tag: "Exhausted", stats }
  return { _tag: "Passed", stats }
}

const replay = Effect.fnUntraced(function*<A, E, R>(
  target: TargetImpl<A, E, R>,
  token: string,
  options: Resolved
): Effect.fn.Return<Fuzz.Report<A, E>, FuzzError, R> {
  const data = yield* Effect.try({
    try: () => Format.decodeReplay(token),
    catch: (error) => fuzzError("Configuration", `invalid replay token: ${describe(error)}`, error)
  })
  const stats: Fuzz.Stats = {
    seed: "replay",
    executions: 1,
    discards: 0,
    limited: 0,
    corpus: 0,
    features: {},
    regressions: 0,
    stale: 0,
    stoppedBy: "Replay"
  }
  const generated = yield* generate(target.arbitrary.gen, data.input, true)
  const sample = generated.attempt._tag === "Generated" ? yield* follow(generated.attempt, data.path) : undefined
  if (sample === undefined) return { _tag: "ReplayMismatch", stats: { ...stats, stale: 1 } }
  const measured = yield* evaluate(target.property, sample.value, data.input, options, [])
  if (measured.outcome._tag === "Passed") {
    if (!missesDriver(data.input, options)) return { _tag: "Passed", stats }
    return yield* Effect.fail(fuzzError(
      "Configuration",
      "the replay token holds a fiber schedule, so it needs the execution driver that found it: set `execution`"
    ))
  }
  if (measured.outcome._tag === "Limited") {
    return yield* Effect.fail(
      fuzzError("Execution", `the ${options.execution.name} execution reached its step limit during replay`)
    )
  }
  const signature = signatureOf(measured.outcome)
  const finding: Fuzz.Finding<A, E> = {
    signature,
    failure: measured.outcome,
    input: sample.value,
    initialInput: (generated.attempt as Model.Sample<A>).value,
    shrinks: data.path.length,
    execution: 1,
    replay: token,
    saved: "None"
  }
  const recheck = yield* confirm(target.property, sample.value, data.input, options, signature)
  return report([recheck === undefined ? finding : { ...finding, recheck }], stats)
})
