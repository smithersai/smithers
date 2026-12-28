import * as Effect from "effect/Effect"
import * as Formatter from "effect/Formatter"
import type * as Fuzz from "../../Fuzz.ts"
import { storeCall } from "./corpus.ts"
import { describe, evaluate, type FuzzError, fuzzError, missesDriver, type Outcome, signatureOf } from "./evaluate.ts"
import * as Format from "./format.ts"
import type { Resolved } from "./options.ts"
import { follow, generate } from "./shrink.ts"
import * as Tape from "./tape.ts"
import type { TargetImpl } from "./target.ts"

/**
 * How a store keeps a finding.
 *
 * @internal
 */
export interface Persistence {
  readonly saved: "Value" | "Tape" | "None"
  readonly codecError?: string | undefined
}

/**
 * One failing input: the tapes and shrink path that regenerate it, and the value itself.
 *
 * @internal
 */
export interface FailingInput<A> {
  readonly input: Format.Input
  readonly path: ReadonlyArray<number>
  readonly signature: string
  readonly value: A
}

/**
 * Saves a failure as a value when its codec keeps what makes it fail, else as a generator tape. A codec can encode a
 * value and still lose the failure: JSON has no null prototype and no -0. So the decoded value is evaluated before it
 * becomes the fixture. An unconfirmed failure comes from a run that is ending, which can evaluate nothing more.
 *
 * @internal
 */
export const saveFailure = Effect.fnUntraced(function*<A, E, R>(
  target: TargetImpl<A, E, R>,
  store: Fuzz.Store,
  options: Resolved,
  failure: FailingInput<A>,
  confirmed: boolean
): Effect.fn.Return<Persistence, FuzzError, R> {
  const { input, path, signature, value } = failure
  const codec = target.codec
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
    if (encoded !== undefined && confirmed) {
      const text = encoded.value
      codecError = yield* Effect.try({
        try: () => codec.decode(text),
        catch: (error) => `the ${codec.id} codec cannot decode the value it encoded: ${describe(error)}`
      }).pipe(
        Effect.flatMap((decoded) =>
          Effect.mapError(evaluate(target.property, decoded, input, options, []), (error) => error.message)
        ),
        Effect.match({
          onFailure: (message) => message,
          onSuccess: (measured) =>
            signatureOf(measured.outcome) === signature
              ? undefined
              : `the value decoded by the ${codec.id} codec does not fail the same way`
        })
      )
      if (codecError !== undefined) encoded = undefined
    }
  }
  const content = encoded === undefined
    ? `${target.revision}\u0000${Format.encodeReplay({ input, path, signature })}`
    : `${encoded.codec}\u0000${encoded.value}`
  const key = Tape.hashHex(`failure\u0000${signature}\u0000${content}`)
  const text = Format.encodeEntry({
    kind: "failure",
    revision: target.revision,
    input,
    signature,
    path,
    ...(encoded === undefined ? { codec: undefined, value: undefined } : encoded),
    note: `${signature}\n${encoded === undefined ? Formatter.format(value) : encoded.value}${
      confirmed ? "" : "\nunconfirmed: the run ended while shrinking"
    }`
  })
  yield* storeCall(`saving Failure ${key}`, () => store.save(target.id, { kind: "Failure", key, text }))
  return { saved: encoded === undefined ? "Tape" : "Value", codecError }
})

/** @internal */
export interface ReplayedFixture<A, E> {
  readonly saved: "Value" | "Tape"
  readonly value: A
  readonly outcome: Exclude<Outcome<E>, { readonly _tag: "Limited" }>
}

/**
 * Replays one saved failure. Answers nothing when its tape is stale. A saved value never runs the generator: the tape
 * beside it may belong to an older one, and regenerating a large value with its shrink tree can exhaust memory.
 *
 * @internal
 */
export const replayFixture = Effect.fnUntraced(function*<A, E, R>(
  target: TargetImpl<A, E, R>,
  options: Resolved,
  key: string,
  entry: Format.Entry
): Effect.fn.Return<ReplayedFixture<A, E> | undefined, FuzzError, R> {
  const run = Effect.fnUntraced(function*(value: A) {
    const { outcome } = yield* evaluate(target.property, value, entry.input, options, []).pipe(
      Effect.mapError((error) =>
        fuzzError(error.reason, `${error.message}, while replaying saved failure ${key}`, error.cause)
      )
    )
    if (outcome._tag === "Limited") {
      return yield* Effect.fail(fuzzError(
        "Execution",
        `the ${options.execution.name} execution reached its step limit while replaying saved failure ${key}`
      ))
    }
    if (outcome._tag === "Passed" && missesDriver(entry.input, options)) {
      return yield* Effect.fail(fuzzError(
        "Configuration",
        `saved failure ${key} holds a fiber schedule, so it needs the execution driver that found it: set \`execution\``
      ))
    }
    return outcome
  })
  if (entry.codec === undefined) {
    if (entry.revision !== target.revision) return undefined
    const generated = yield* generate(target.arbitrary.gen, entry.input, true)
    const sample = generated.attempt._tag === "Generated" ? yield* follow(generated.attempt, entry.path) : undefined
    return sample === undefined
      ? undefined
      : { value: sample.value, outcome: yield* run(sample.value), saved: "Tape" }
  }
  const codec = target.codec
  if (codec?.id !== entry.codec) {
    return yield* Effect.fail(fuzzError(
      "Codec",
      `saved failure ${key} uses the ${entry.codec} codec, but the target has ${codec?.id ?? "none"}`
    ))
  }
  const value = yield* Effect.try({
    try: () => codec.decode(entry.value),
    catch: (error) =>
      fuzzError("Codec", `the ${codec.id} codec cannot decode saved failure ${key}: ${describe(error)}`, error)
  })
  return { value, outcome: yield* run(value), saved: "Value" }
})
