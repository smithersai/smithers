import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Formatter from "effect/Formatter"
import type * as Fuzz from "../../Fuzz.ts"
import * as Random from "effect/Random"
import * as Scheduler from "effect/Scheduler"
import type * as Model from "../arbitrary/model.ts"
import { Corpus, storeCall } from "./corpus.ts"
import { confirm, describe, evaluate, FuzzError, fuzzError, type Outcome, signatureOf } from "./evaluate.ts"
import * as Format from "./format.ts"
import { resolve, type Resolved } from "./options.ts"
import { makeSearch } from "./search.ts"
import { follow, generate, shrink } from "./shrink.ts"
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
  const generator = target.arbitrary.gen
  const property = target.property
  const codec = target.codec
  if (options?.replay !== undefined) return yield* replay(target, options.replay, resolved)

  const store = yield* Corpus
  if (store !== undefined && target.anonymous) {
    return yield* Effect.fail(fuzzError("Configuration", "a corpus store needs a target with an id and a revision"))
  }
  const seed = resolved.seed ?? (yield* Random.nextInt)
  const rng = Tape.makeRng(seed)
  const maxOpsBeforeYield = yield* Scheduler.MaxOpsBeforeYield

  // Only confirmed findings deduplicate a signature. A flaky candidate must not hide a later real failure.
  const findings = new Map<string, Fuzz.Finding<A, E>>()
  const flaky = new Map<string, Fuzz.FlakyFinding<A, E>>()
  const search = makeSearch(rng, resolved.size)
  let executions = 0
  let discards = 0
  let regressions = 0
  let stale = 0
  let sinceProgress = 0

  const save = (kind: Fuzz.StoredEntry["kind"], key: string, text: string) =>
    store === undefined
      ? Effect.void
      : storeCall(`saving ${kind} ${key}`, () => store.save(target.id, { kind, key, text }))

  const replayToken = (input: Format.Input, path: ReadonlyArray<number>, signature: string) =>
    Format.encodeReplay({ input, path, signature })

  // Encode only confirmed failures with a store. An unencodable value still has its tape and replay token.
  const saveFailure = Effect.fnUntraced(function*(
    input: Format.Input,
    signature: string,
    path: ReadonlyArray<number>,
    value: A
  ): Effect.fn.Return<
    { readonly saved: Fuzz.Finding<A, E>["saved"]; readonly codecError?: string | undefined },
    FuzzError
  > {
    if (store === undefined) return { saved: "None" }
    let encoded: { readonly codec: string; readonly value: string } | undefined
    let codecError: string | undefined
    if (codec !== undefined) {
      try {
        const text = codec.encode(value)
        // JSON.stringify(undefined), for example, returns undefined despite its string return type.
        if (typeof text !== "string") throw new TypeError("expected the codec to return a string")
        encoded = { codec: codec.id, value: text }
      } catch (error) {
        codecError = `the ${codec.id} codec cannot encode a value: ${describe(error)}`
      }
    }
    const content = encoded === undefined
      ? `${target.revision}\u0000${replayToken(input, path, signature)}`
      : `${encoded.codec}\u0000${encoded.value}`
    yield* save(
      "Failure",
      Tape.hashHex(`failure\u0000${signature}\u0000${content}`),
      Format.encodeEntry(
        encoded === undefined
          ? {
            kind: "failure",
            revision: target.revision,
            input,
            signature,
            path,
            note: `${signature}\n${Formatter.format(value)}`
          }
          : {
            kind: "failure",
            revision: target.revision,
            input,
            signature,
            path,
            codec: encoded.codec,
            value: encoded.value,
            note: `${signature}\n${encoded.value}`
          }
      )
    )
    return { saved: encoded === undefined ? "Tape" : "Value", codecError }
  })

  const finding = (
    signature: string,
    failure: Fuzz.Failure<E>,
    input: A,
    initialInput: A,
    shrinks: number,
    execution: number,
    replay: string | undefined,
    recheck: Outcome<E> | undefined,
    persistence: { readonly saved: Fuzz.Finding<A, E>["saved"]; readonly codecError?: string | undefined }
  ) => {
    const found: Fuzz.Finding<A, E> = {
      signature,
      failure,
      input,
      initialInput,
      shrinks,
      execution,
      replay,
      ...persistence
    }
    if (recheck === undefined) {
      findings.set(signature, found)
      sinceProgress = 0
    } else if (!flaky.has(signature)) {
      flaky.set(signature, { ...found, recheck })
      sinceProgress = 0
    }
  }

  const onFailure = Effect.fnUntraced(function*(input: Format.Input, failure: Fuzz.Failure<E>) {
    const signature = signatureOf(failure)
    if (findings.has(signature)) return
    const regenerated = yield* generate(generator, input, true)
    if (regenerated.attempt._tag === "Discarded") {
      return yield* Effect.fail(fuzzError("Generation", "the generator is not deterministic: a failing tape discarded"))
    }
    const shrunk = yield* shrink(regenerated.attempt, failure, input, property, resolved)
    const final = { ...input, schedule: shrunk.schedule }
    const recheck = yield* confirm(property, shrunk.sample.value, final, resolved, signature)
    const persistence = recheck === undefined
      ? yield* saveFailure(final, signature, shrunk.path, shrunk.sample.value)
      : { saved: "None" as const }
    finding(
      signature,
      shrunk.failure,
      shrunk.sample.value,
      regenerated.attempt.value,
      shrunk.shrinks,
      executions,
      replayToken(final, shrunk.path, signature),
      recheck,
      persistence
    )
  })

  // 1. Saved failures run first. A value fixture outlives the generator; a tape only lives as long as its revision.
  const loaded: Array<Format.Entry> = []
  if (store !== undefined) {
    for (const stored of yield* storeCall("loading", () => store.load(target.id))) {
      loaded.push(
        yield* Effect.try({
          try: () => Format.decodeEntry(stored.text),
          catch: (error) => fuzzError("Corpus", `cannot read ${stored.kind} ${stored.key}: ${describe(error)}`, error)
        })
      )
    }
  }
  for (const entry of loaded) {
    if (entry.kind !== "failure") continue
    let value: A
    if (entry.codec !== undefined) {
      if (codec?.id !== entry.codec) {
        return yield* Effect.fail(
          fuzzError("Codec", `a saved failure uses the ${entry.codec} codec, but the target has ${codec?.id ?? "none"}`)
        )
      }
      value = yield* Effect.try({
        try: () => codec.decode(entry.value),
        catch: (error) =>
          fuzzError("Codec", `the ${entry.codec} codec cannot decode a saved value: ${describe(error)}`, error)
      })
    } else {
      const generated = entry.revision === target.revision
        ? yield* generate(generator, entry.input, true)
        : undefined
      const sample = generated?.attempt._tag === "Generated"
        ? yield* follow(generated.attempt, entry.path)
        : undefined
      if (sample === undefined) {
        stale++
        continue
      }
      value = sample.value
    }
    regressions++
    const measured = yield* evaluate(property, value, entry.input, resolved, [])
    if (measured.outcome._tag === "Passed") continue
    if (measured.outcome._tag === "Limited") {
      return yield* Effect.fail(
        fuzzError("Execution", `the ${resolved.execution.name} execution reached its step limit while replaying a saved failure`)
      )
    }
    const signature = signatureOf(measured.outcome)
    finding(
      signature,
      measured.outcome,
      value,
      value,
      0,
      0,
      entry.revision === target.revision ? replayToken(entry.input, entry.path, signature) : undefined,
      yield* confirm(property, value, entry.input, resolved, signature),
      { saved: entry.codec === undefined ? "Tape" : "Value" }
    )
  }

  // 2. The search. Saved inputs with this revision rebuild the feature map first.
  const pending: Array<Format.Input> = []
  if (resolved.executions > 0) {
    for (const entry of loaded) {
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
    if (executions >= resolved.executions) {
      stoppedBy = "Executions"
      break
    }
    // Only `executions` and findings stop a run short of its floor: the seeded first executions run on any machine.
    const floored = executions < resolved.minExecutions
    if (sinceProgress >= resolved.plateau && !floored) {
      stoppedBy = "Plateau"
      break
    }
    if (Date.now() >= resolved.deadline && !floored) {
      stoppedBy = "Duration"
      break
    }
    executions++
    sinceProgress++
    if (executions % maxOpsBeforeYield === 0) yield* Effect.yieldNow
    const proposed = pending.shift() ?? search.choose(executions)
    const generated = yield* generate(generator, proposed, false)
    if (generated.attempt._tag === "Discarded") {
      discards++
      continue
    }
    const value = generated.attempt.value
    const input = { ...proposed, words: generated.words }
    const measured = yield* evaluate(property, value, input, resolved, resolved.feedback)
    const canonical = { ...input, schedule: measured.schedule }
    if (measured.outcome._tag === "Limited") {
      discards++
      continue
    }
    if (search.admit(canonical, measured)) {
      sinceProgress = 0
      const text = Format.encodeEntry({ kind: "input", revision: target.revision, input: canonical, path: [] })
      yield* save("Input", Tape.hashHex(text), text)
    }
    if (measured.outcome._tag !== "Passed") yield* onFailure(canonical, measured.outcome)
  }

  const stats: Fuzz.Stats = {
    seed,
    executions,
    discards,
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
  if (measured.outcome._tag === "Passed") return { _tag: "Passed", stats }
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
