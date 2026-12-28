/**
 * Searches for inputs that falsify a property, guided by feedback, and keeps what it learns.
 *
 * `Fuzz` runs the same `Arbitrary` and the same property as `Arbitrary.checkEffect`, but drives generation from a
 * mutable tape of random words instead of a seed. It keeps tapes that produced new feedback, mutates them, and turns
 * each distinct failure into a shrunk, deduplicated, replayable finding. Feedback is Effect-native: cause shapes, span
 * edges from `Effect.fn` and `Effect.withSpan`, and explicit {@link observe} and {@link score} calls. Platform feedback
 * implements {@link Feedback}: `FuzzV8Coverage` in `@smthrs/testing` does for V8 coverage on Node.
 *
 * @stability unstable
 * @since 4.0.0
 */
import * as Arbitrary from "effect/Arbitrary"
import type * as Arr from "effect/Array"
import * as Cause from "effect/Cause"
import type * as Context from "effect/Context"
import type * as Duration from "effect/Duration"
import type * as Effect from "effect/Effect"
import type * as Exit from "effect/Exit"
import * as Formatter from "effect/Formatter"
import * as Stored from "./internal/fuzz/corpus.ts"
import * as Internal from "./internal/fuzz/engine.ts"
import * as Evaluate from "./internal/fuzz/evaluate.ts"
import * as Format from "./internal/fuzz/format.ts"
import * as Targets from "./internal/fuzz/target.ts"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import type * as Types from "effect/Types"

/**
 * Represents a property and the identity under which a corpus stores what fuzzing learns about it.
 *
 * **When to use**
 *
 * Use with {@link runTarget} when saved failures and search inputs must survive between runs. For in-memory fuzzing,
 * {@link run} needs no target.
 *
 * @stability unstable
 * @category models
 * @since 4.0.0
 */
export interface Target<in out A, out E = never, out R = never> {
  readonly "~effect/Fuzz/Target": "~effect/Fuzz/Target"
  readonly id: string
  readonly revision: string
  readonly "~A": Types.Invariant<A>
  readonly "~E": Types.Covariant<E>
  readonly "~R": Types.Covariant<R>
}

/**
 * Converts generated values to text and back, so a saved failure replays as a value instead of a generator tape.
 *
 * **Details**
 *
 * `id` names the wire format. A saved value with another codec id is a `FuzzError` with reason `"Codec"`, never a
 * silently skipped fixture. `encode` and `decode` are synchronous and may throw. An error while decoding a fixture is a
 * `"Codec"` error. Before a finding is saved as a value, the encoded text is decoded and evaluated once. If encoding
 * throws or returns a non-string, or the decoded value does not fail the same way, the finding falls back to a generator
 * tape and records the problem in {@link Finding.codecError}. JSON, for example, loses `-0` and null prototypes.
 *
 * @stability unstable
 * @category models
 * @since 4.0.0
 */
export interface Codec<A> {
  readonly id: string
  readonly encode: (value: A) => string
  readonly decode: (text: string) => A
}

/**
 * Configures a {@link Target}.
 *
 * **Details**
 *
 * `id` is the stable name of the corpus. `revision` declares generator compatibility: change it when the Arbitrary
 * changes, and saved tapes from other revisions stop being replayed. Saved values encoded by `codec` survive every
 * revision.
 *
 * @stability unstable
 * @category models
 * @since 4.0.0
 */
export interface TargetOptions<A> {
  readonly id: string
  readonly revision: string
  readonly codec?: Codec<A> | undefined
}

/**
 * Creates a {@link Target} from a Schema or an Arbitrary.
 *
 * **When to use**
 *
 * Use when fuzzing with a corpus store, so findings become regression fixtures.
 *
 * **Details**
 *
 * A Schema input is compiled with `Arbitrary.schema` and gets a value codec from `Schema.toCodecJson` unless
 * `options.codec` is defined. An Arbitrary input has no codec unless one is given; its failures are saved as tapes,
 * which replay only while `revision` is unchanged.
 *
 * @stability unstable
 * @category constructors
 * @since 4.0.0
 */
export const target: {
  <S extends Schema.Constraint, E = never, R = never>(
    schema: S,
    property: (value: S["Type"]) => boolean | Effect.Effect<boolean, E, R>,
    options: TargetOptions<S["Type"]>
  ): Target<S["Type"], E, R>
  <A, E = never, R = never>(
    arbitrary: Arbitrary.Arbitrary<A>,
    property: (value: A) => boolean | Effect.Effect<boolean, E, R>,
    options: TargetOptions<A>
  ): Target<A, E, R>
} = <A, E, R>(
  input: Schema.Constraint | Arbitrary.Arbitrary<A>,
  property: (value: A) => boolean | Effect.Effect<boolean, E, R>,
  options: TargetOptions<A>
): Target<A, E, R> => {
  if (Arbitrary.isArbitrary(input)) return Targets.makeTarget(input, property, options)
  // The Schema overload ties `A` to the Schema's own `Type`.
  const schema = input as Schema.Codec<A, unknown>
  const codec = Schema.toCodecJson(schema)
  return Targets.makeTarget(Arbitrary.schema(schema), property, {
    ...options,
    codec: options.codec ?? Targets.jsonCodec(Schema.encodeSync(codec), Schema.decodeUnknownSync(codec))
  })
}

/**
 * Configures a fuzz run.
 *
 * **Details**
 *
 * - `duration`, `executions` and `plateau` are the budget; the first one reached stops the run. Without any of them
 *   the run lasts 10 seconds. `executions` counts exploratory executions, including saved inputs replayed to rebuild
 *   the feature map. `executions: 0` only replays saved failures, which is the regression mode used by test runners.
 *   `plateau` stops after that many executions without new feedback or a new finding. If every exploratory execution
 *   is discarded, the report is `Exhausted`.
 * - `duration` covers replaying saved failures and the search. It must be positive, or zero with `minExecutions` or
 *   `executions: 0`. Shrinking a finding stops at the end of `duration` or after 20 seconds, whichever is later, so with
 *   a `duration` the shrunk input can depend on the machine's speed. One evaluation is never cut short.
 * - `minExecutions` keeps the run going past `duration` and `plateau` until that many exploratory executions have run,
 *   default 0; `executions` and `maxFindings` still stop it. With a fixed `seed` those first executions are the same on
 *   every machine, however slow, so a time-budgeted run still covers a known prefix. Set it when replaying saved
 *   failures can use up `duration`.
 * - `seed` fixes the fuzzer's choices for an empty or identical ordered corpus, with the same generator, property,
 *   feedback and execution driver. Different saved inputs consume executions and can change the search.
 *   `duration` only decides how many executions happen.
 * - `size` is the maximum generation size, default 100. `maxShrinks`, default 1000, bounds shrink candidates per
 *   finding. `maxFindings`, default 1, is the number of distinct failure signatures to collect.
 * - `feedback` replaces the injected feedback sources, default `[Fuzz.spans]`. Structural features, cause shapes and
 *   {@link observe} / {@link score} are always collected.
 * - `execution` runs each property evaluation, for example under `FuzzSimulation.execution()`.
 * - `replay` replays one finding; every other option except `execution` is ignored. A finding from an execution driver
 *   needs the same `execution`: without one, an input that passes is a `Configuration` error, not `Passed`.
 *
 * @stability unstable
 * @category models
 * @since 4.0.0
 */
export interface Options {
  readonly seed?: string | number | undefined
  readonly duration?: Duration.Input | undefined
  readonly executions?: number | undefined
  readonly minExecutions?: number | undefined
  readonly plateau?: number | undefined
  readonly size?: number | undefined
  readonly maxShrinks?: number | undefined
  readonly maxFindings?: number | undefined
  readonly feedback?: ReadonlyArray<Feedback> | undefined
  readonly execution?: Execution | undefined
  readonly replay?: Replay | undefined
}

/**
 * Opaque token that replays one finding: the generator tape, the schedule tape, the shrink path and the failure
 * signature.
 *
 * **Gotchas**
 *
 * A token is tied to the generator that produced it. `Arbitrary.checkEffect` does not accept it.
 *
 * @stability unstable
 * @category models
 * @since 4.0.0
 */
export type Replay = string

/**
 * Identifies a property whose evaluation died or failed with an empty cause.
 *
 * **Details**
 *
 * Unlike `checkEffect`, fuzzing reports a defect raised by the property under test as a finding: a crash is what
 * fuzzing exists to find. Defects raised by generation, feedback, the corpus store or the execution driver are a
 * {@link FuzzError} instead.
 *
 * An empty failure cause has no typed error. Its `defect` is tagged `EmptyCause` and retains the original cause in
 * `cause`.
 *
 * @stability unstable
 * @category models
 * @since 4.0.0
 */
export interface Died {
  readonly _tag: "Died"
  readonly defect: unknown
}

/**
 * Identifies a simulated execution that stopped with runnable work exhausted while the property was still running.
 *
 * @stability unstable
 * @category models
 * @since 4.0.0
 */
export interface Deadlock {
  readonly _tag: "Deadlock"
}

/**
 * Identifies a property that ended interrupted, for example because it joined a fiber that it had interrupted.
 *
 * **Details**
 *
 * Unlike `checkEffect`, fuzzing reports this as a finding. Interrupting the fuzz run itself still ends the run. A cause
 * that also holds a defect or a typed error is `Died` or `PropertyError`.
 *
 * @stability unstable
 * @category models
 * @since 4.0.0
 */
export interface Interrupted {
  readonly _tag: "Interrupted"
}

/**
 * Represents why a property was falsified.
 *
 * @stability unstable
 * @category models
 * @since 4.0.0
 */
export type Failure<E> = Arbitrary.ReturnedFalse | Arbitrary.PropertyError<E> | Died | Deadlock | Interrupted

/**
 * Represents the outcome of one property evaluation: a failure, a pass, or a simulated execution that reached its
 * step limit.
 *
 * @stability unstable
 * @category models
 * @since 4.0.0
 */
export type Outcome<E> = Failure<E> | { readonly _tag: "Passed" } | { readonly _tag: "Limited" }

/**
 * One distinct failure.
 *
 * **Details**
 *
 * `signature` is the deduplication key: `ReturnedFalse`, `PropertyError:<name>`, `Died:<name>`, `Deadlock` or
 * `Interrupted`.
 * The name is the error's or defect's `_tag`, else its constructor name, else its `typeof`. An empty failure cause uses
 * `Died:EmptyCause`, independently of its constructor name. Shrinking keeps the signature.
 * `execution` is the exploratory execution that found the failure, `0` for a saved failure that still fails, or `1`
 * for a replay token.
 * `saved` says how a corpus store kept it: `"Value"` survives generator changes, `"Tape"` replays only while the
 * target `revision` is unchanged, `"None"` means this finding was not saved. `codecError`, when present, explains why
 * the value could not be used and a tape was. `fixtures` holds the store keys of every saved failure that this finding
 * stands for: all that still fail with its signature. `input` is the first one's.
 *
 * Before a finding is reported, its final input is evaluated once more. A finding in `Falsified.findings` failed the
 * same way both times; one that did not is a {@link FlakyFinding}.
 *
 * @stability unstable
 * @category models
 * @since 4.0.0
 */
export interface Finding<out A, out E> {
  readonly signature: string
  readonly failure: Failure<E>
  readonly input: A
  readonly initialInput: A
  readonly shrinks: number
  readonly execution: number
  readonly replay: Replay | undefined
  readonly saved: "Value" | "Tape" | "None"
  readonly codecError?: string | undefined
  readonly fixtures?: ReadonlyArray<string> | undefined
}

/**
 * A failure that did not fail the same way when its final input was evaluated again.
 *
 * **Details**
 *
 * `failure` is the first outcome and `recheck` the second, on the same input and, under a simulation, the same
 * schedule. A flaky finding indicates nondeterminism in the property or execution driver, for example shared state,
 * real time, or a mutated input. It does not stop the search or deduplicate later confirmed failures of the same signature.
 * New flaky candidates are not persisted as regression fixtures. A flaky recheck of an existing fixture leaves that
 * fixture in the store.
 *
 * @stability unstable
 * @category models
 * @since 4.0.0
 */
export interface FlakyFinding<out A, out E> extends Finding<A, E> {
  readonly recheck: Outcome<E>
}

/**
 * Counts what a fuzz run did.
 *
 * **Details**
 *
 * `features` counts distinct (feature, hit bucket) pairs per feedback source. Seeing only `structural` and
 * `causes` means the search explored generator choices and outcome shapes. `regressions` counts saved failures
 * replayed and `stale` counts saved tapes skipped because their revision differs, they no longer regenerate or, for
 * search inputs, they are unreadable. It includes replay tokens. `limited` counts the discards where the execution
 * driver reached its step limit: a program that never ends shows up only here.
 *
 * @stability unstable
 * @category models
 * @since 4.0.0
 */
export interface Stats {
  readonly seed: string | number
  readonly executions: number
  readonly discards: number
  readonly limited: number
  readonly corpus: number
  readonly features: Readonly<Record<string, number>>
  readonly regressions: number
  readonly stale: number
  readonly stoppedBy: "Duration" | "Executions" | "Plateau" | "Findings" | "Replay"
}

/**
 * Reports a run without findings.
 *
 * @stability unstable
 * @category models
 * @since 4.0.0
 */
export interface Passed {
  readonly _tag: "Passed"
  readonly stats: Stats
}

/**
 * Reports a search in which every execution was discarded, so no exploratory property evaluation completed.
 *
 * @stability unstable
 * @category models
 * @since 4.0.0
 */
export interface Exhausted {
  readonly _tag: "Exhausted"
  readonly stats: Stats
}

/**
 * Reports a replay token whose generator tape discarded or whose shrink path no longer exists.
 *
 * @stability unstable
 * @category models
 * @since 4.0.0
 */
export interface ReplayMismatch {
  readonly _tag: "ReplayMismatch"
  readonly stats: Stats
}

/**
 * Reports the distinct failures a run found.
 *
 * @stability unstable
 * @category models
 * @since 4.0.0
 */
export interface Falsified<out A, out E> {
  readonly _tag: "Falsified"
  readonly findings: Arr.NonEmptyReadonlyArray<Finding<A, E>>
  readonly flaky: ReadonlyArray<FlakyFinding<A, E>>
  readonly stats: Stats
}

/**
 * Reports a run whose every failure was flaky: none failed the same way when evaluated again.
 *
 * @stability unstable
 * @category models
 * @since 4.0.0
 */
export interface Flaky<out A, out E> {
  readonly _tag: "Flaky"
  readonly flaky: Arr.NonEmptyReadonlyArray<FlakyFinding<A, E>>
  readonly stats: Stats
}

/**
 * Represents the result of a fuzz run.
 *
 * @stability unstable
 * @category models
 * @since 4.0.0
 */
export type Report<A, E> = Passed | Falsified<A, E> | Flaky<A, E> | Exhausted | ReplayMismatch

/**
 * Reports a failure of the fuzzing infrastructure rather than of the property.
 *
 * **Details**
 *
 * - `Configuration`: invalid options, an invalid replay token, a schedule replayed without its execution driver, or a
 *   corpus store used without a {@link Target}.
 * - `Corpus`: the store failed or holds an unreadable failure.
 * - `Generation`: the Arbitrary died or is not deterministic.
 * - `Feedback`: a feedback source died.
 * - `Execution`: the execution driver died, or a replay token or saved failure reached its step limit.
 * - `Codec`: a saved value could not be decoded or uses another codec. Encoding errors fall back to tapes.
 *
 * An error during the search ends the run without a report, so `message` names the seed and the execution, `replay`
 * reproduces the evaluation that raised it, and `findings` holds the failures confirmed before it.
 *
 * @stability unstable
 * @category errors
 * @since 4.0.0
 */
export interface FuzzError extends Cause.YieldableError {
  readonly _tag: "FuzzError"
  readonly reason: "Configuration" | "Corpus" | "Generation" | "Feedback" | "Execution" | "Codec"
  readonly message: string
  readonly cause?: unknown
  readonly replay?: Replay | undefined
  readonly findings?: ReadonlyArray<Finding<unknown, unknown>> | undefined
}

/**
 * Constructs a {@link FuzzError}, for example in a {@link Store} adapter.
 *
 * @stability unstable
 * @category errors
 * @since 4.0.0
 */
export const FuzzError: new(args: {
  readonly reason: FuzzError["reason"]
  readonly message: string
  readonly cause?: unknown
  readonly replay?: Replay | undefined
  readonly findings?: ReadonlyArray<Finding<unknown, unknown>> | undefined
}) => FuzzError = Evaluate.FuzzError

/**
 * Receives the features one execution produced.
 *
 * @stability unstable
 * @category models
 * @since 4.0.0
 */
export interface Sink {
  readonly feature: (key: string | number) => void
}

/**
 * A source of feedback that wraps one execution.
 *
 * **When to use**
 *
 * Use to plug platform instrumentation, such as V8 coverage, into the search.
 *
 * **Details**
 *
 * `measure` wraps the execution of one property evaluation and reports features to `sink`. The same feature reported
 * several times counts hits, bucketed as 1, 2, 3, 4-7, 8-15, 16-31, 32-127 and 128 or more. Features are namespaced
 * by `name`, which also labels them in {@link Stats.features}.
 *
 * **Gotchas**
 *
 * `measure` must return the wrapped execution's result unchanged. A defect raised by `measure` is a `FuzzError` with
 * reason `"Feedback"`, never a finding.
 *
 * @stability unstable
 * @category models
 * @since 4.0.0
 */
export interface Feedback {
  readonly name: string
  readonly measure: <A, E, R>(self: Effect.Effect<A, E, R>, sink: Sink) => Effect.Effect<A, E, R>
}

/**
 * Reports `(parent span, span)` edges for every span the execution starts.
 *
 * **Details**
 *
 * Code written with `Effect.fn("name")` or `Effect.withSpan` is already instrumented for this feedback. The installed
 * tracer still receives every span.
 *
 * **Gotchas**
 *
 * Span names built from data, such as ids, make every execution look new. Remove this source from `feedback` for such
 * programs.
 *
 * @stability unstable
 * @category feedback
 * @since 4.0.0
 */
export const spans: Feedback = Evaluate.spans

/**
 * Records a categorical observation for the current fuzz execution.
 *
 * **When to use**
 *
 * Use to tell the fuzzer that an execution reached a stage worth exploring further, such as a parsed header.
 *
 * **Details**
 *
 * Outside a fuzz execution this does nothing, so it can stay in production code. Repeated calls count hits.
 *
 * @stability unstable
 * @category feedback
 * @since 4.0.0
 */
export const observe: (label: string) => Effect.Effect<void> = Evaluate.observe

/**
 * Records a score that the fuzzer maximizes for `label`.
 *
 * **When to use**
 *
 * Use to steer the search toward a goal it cannot see, such as queue depth or the length of a matched prefix. Report
 * the negative of a distance to minimize it.
 *
 * **Details**
 *
 * An execution that beats the best score seen for a label joins the corpus. Within one execution the maximum counts.
 * `NaN` is ignored.
 * Outside a fuzz execution this does nothing.
 *
 * @stability unstable
 * @category feedback
 * @since 4.0.0
 */
export const score: (label: string, value: number) => Effect.Effect<void> = Evaluate.score

/**
 * One stored corpus entry. The engine owns the text format; a store keeps the text by kind and key.
 *
 * **Details**
 *
 * `"Failure"` entries are regression fixtures to commit. `"Input"` entries are a search cache.
 *
 * @stability unstable
 * @category corpus
 * @since 4.0.0
 */
export interface StoredEntry {
  readonly kind: "Input" | "Failure"
  readonly key: string
  readonly text: string
}

/**
 * Persists corpus entries per target id.
 *
 * **Details**
 *
 * `save` replaces an entry with the same target, kind and key. New failure keys include the signature and encoded
 * value or final tape, so later failures preserve fixed regressions. Failures are saved after shrinking and
 * confirmation, or unconfirmed when the run ends while shrinking.
 *
 * @stability unstable
 * @category corpus
 * @since 4.0.0
 */
export interface Store {
  readonly load: (target: string) => Effect.Effect<ReadonlyArray<StoredEntry>, FuzzError>
  readonly save: (target: string, entry: StoredEntry) => Effect.Effect<void, FuzzError>
}

/**
 * The corpus store used by {@link runTarget}. The default is no store: the corpus lives in memory for one run.
 *
 * @stability unstable
 * @category corpus
 * @since 4.0.0
 */
export const Corpus: Context.Reference<Store | undefined> = Stored.Corpus

/**
 * Creates a store that keeps entries in memory, shared by every run that uses it.
 *
 * @stability unstable
 * @category corpus
 * @since 4.0.0
 */
export const memoryCorpus: () => Store = Stored.memoryCorpus

/**
 * Supplies schedule choices to an {@link Execution}. Each call returns the next 32-bit word.
 *
 * @stability unstable
 * @category execution
 * @since 4.0.0
 */
export interface ScheduleTape {
  readonly next: () => number
}

/**
 * Reports how an {@link Execution} ended.
 *
 * **Details**
 *
 * `Deadlock` becomes a finding. `Limited` means the driver hit its own resource cap. During search the execution
 * counts as a discard; replaying a token or saved failure raises an `Execution` error. A limited confirmation
 * recheck makes the finding flaky.
 *
 * @stability unstable
 * @category execution
 * @since 4.0.0
 */
export type ExecutionResult =
  | { readonly _tag: "Completed"; readonly exit: Exit.Exit<unknown, unknown> }
  | { readonly _tag: "Deadlock" }
  | { readonly _tag: "Limited" }

/**
 * Runs one property evaluation, optionally reading schedule choices.
 *
 * **Details**
 *
 * The default runs the evaluation as is. `FuzzSimulation.execution()` runs it under a scheduler and a virtual clock
 * driven by the schedule tape, which makes fiber interleavings part of the fuzzed input.
 *
 * @stability unstable
 * @category execution
 * @since 4.0.0
 */
export interface Execution {
  readonly name: string
  readonly run: <R>(
    self: Effect.Effect<Exit.Exit<unknown, unknown>, never, R>,
    schedule: ScheduleTape
  ) => Effect.Effect<ExecutionResult, never, R>
}

/**
 * Fuzzes a property with an in-memory corpus.
 *
 * **When to use**
 *
 * Use to search an existing `Arbitrary` for a falsifying input far deeper than random checking, with no setup.
 *
 * **Details**
 *
 * The property contract is the one of `Arbitrary.checkEffect`: return `true`, or an Effect of `true`, to pass.
 * Returning anything else, failing, dying, or ending interrupted is a finding. Interrupting the run itself propagates.
 * Without `duration`, `executions` or `plateau`, the budget is 10 seconds of wall time. In a test with a shorter timeout, pass an explicit execution
 * budget or raise the test timeout, as in the bounded example below.
 *
 * **Gotchas**
 *
 * The property may run many times on equal inputs and must give the same outcome for the same input. Do not mutate
 * the input: the engine evaluates the same value again to shrink and to confirm a finding, and generated values share
 * parts with their shrink candidates. Copy the input before passing it to an API that mutates it, and build mutable
 * fixtures inside the property. A finding whose second evaluation differs is reported as a {@link FlakyFinding}. A
 * corpus store needs {@link target} and {@link runTarget}.
 *
 * **Example** (Finding a magic header)
 *
 * ```ts
 * import { Arbitrary, Effect, Schema } from "effect"
 * import { Fuzz } from "@smthrs/fuzz"
 *
 * const byte = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 255 }))
 * const parse = (bytes: ReadonlyArray<number>) =>
 *   Effect.gen(function*() {
 *     if (bytes[0] !== 0x7f) return true
 *     yield* Fuzz.observe("magic 1")
 *     if (bytes[1] !== 0x45) return true
 *     yield* Fuzz.observe("magic 2")
 *     return bytes[2] !== 0x4c
 *   })
 *
 * const report = await Effect.runPromise(
 *   Fuzz.run(Arbitrary.schema(Schema.Array(byte)), parse, { seed: 1, executions: 200_000 })
 * )
 * report._tag // => "Falsified"
 * ```
 *
 * @stability unstable
 * @category running
 * @since 4.0.0
 */
export const run = <A, E = never, R = never>(
  arbitrary: Arbitrary.Arbitrary<A>,
  property: (value: A) => boolean | Effect.Effect<boolean, E, R>,
  options?: Options
): Effect.Effect<Report<A, E>, FuzzError, R> =>
  Internal.runTarget(Targets.makeTarget(arbitrary, property, { id: "", revision: "", anonymous: true }), options)

/**
 * Fuzzes a {@link Target}, replaying its saved failures and inputs from the {@link Corpus} store first.
 *
 * **When to use**
 *
 * Use when findings must persist, for example in a test suite where saved failures replay on every run.
 *
 * **Details**
 *
 * Saved failures run first: a saved value through the target codec, otherwise its tape and shrink path when the
 * revision matches. Saved failures that still fail are findings with `execution: 0`, one per signature. Then saved inputs of the same
 * revision rebuild the feature map, and the search starts. Confirmed saved failures count toward `maxFindings`, so
 * with the default of 1 an unfixed fixture stops further search. New interesting inputs are saved as they are found;
 * new failures are saved after shrinking and confirmation. When an interruption or an infrastructure error ends the run
 * during that, the smallest failing input so far is saved unconfirmed and its token is logged as a warning.
 * Failure keys include the signature and encoded value or final tape, preserving fixed regressions when a later input
 * fails with the same signature.
 *
 * **Gotchas**
 *
 * The property contract of {@link run} applies: the same outcome for the same input, and no mutation of the input.
 *
 * @stability unstable
 * @category running
 * @since 4.0.0
 */
export const runTarget: <A, E, R>(
  self: Target<A, E, R>,
  options?: Options
) => Effect.Effect<Report<A, E>, FuzzError, R> = Internal.runTarget

/**
 * Formats findings, exhausted searches and replay mismatches as diagnostic messages; returns `undefined` for `Passed`.
 *
 * **Details**
 *
 * The message names each feedback source that produced features. A run whose only features are structural says
 * "structural exploration", because no code coverage or observation guided it.
 *
 * @stability unstable
 * @category converting
 * @since 4.0.0
 */
export const formatReport = <A, E>(report: Report<A, E>): string | undefined => {
  if (report._tag === "Passed") return undefined
  const stats = report.stats
  if (report._tag === "Exhausted") {
    return `Fuzzing exhausted: all ${stats.executions} executions were discarded${
      stats.limited === 0 ? "" : `, ${stats.limited} at the step limit`
    }; no exploratory property evaluation completed (seed ${Formatter.format(stats.seed)})`
  }
  if (report._tag === "ReplayMismatch") {
    return "Fuzz replay cannot regenerate its input: the generator tape discarded or its shrink path no longer exists"
  }
  const findings: ReadonlyArray<Finding<A, E>> = report._tag === "Falsified" ? report.findings : []
  const sources = Object.keys(stats.features).filter((source) => source !== "structural" && source !== "causes")
  const lines = [
    `Fuzzing found ${findings.length} failure(s)${
      report.flaky.length === 0 ? "" : ` and ${report.flaky.length} flaky failure(s)`
    } in ${stats.executions} execution(s) (seed ${Formatter.format(stats.seed)})`,
    `Feedback: ${sources.length === 0 ? "structural exploration" : sources.join(", ")}`
  ]
  const describe = (finding: Finding<A, E>, title: string, failure: string) => {
    lines.push(
      title,
      `  Input: ${Formatter.format(finding.input, { space: 2 })}`,
      failure
    )
    if (finding.fixtures !== undefined) {
      lines.push(`  Saved failures: ${finding.fixtures.length} (${finding.fixtures.join(", ")})`)
    }
    if (finding.replay !== undefined) {
      const token = finding.replay
      const decoded = Result.try(() => Format.decodeReplay(token))
      if (
        stats.stoppedBy === "Replay" && Result.isSuccess(decoded) && decoded.success.signature !== finding.signature
      ) {
        lines.push(`  Replay expected ${decoded.success.signature}, got ${finding.signature}`)
      }
      lines.push(`  Replay: ${token}`)
      if (Result.isSuccess(decoded) && decoded.success.input.schedule.length > 0) {
        lines.push("  Replay it with the same `execution`: the token holds a fiber schedule.")
      }
    }
    if (finding.codecError !== undefined) lines.push(`  Codec: ${finding.codecError}; saved the generator tape instead`)
    if (finding.saved === "Tape") {
      lines.push(
        "  Saved as a generator tape: it replays only until the target revision changes. Add a codec to keep it."
      )
    }
  }
  for (const finding of findings) {
    describe(
      finding,
      `- ${finding.signature} after ${finding.shrinks} shrink(s)`,
      `  Failure: ${describeFailure(finding.failure)}`
    )
  }
  for (const finding of report.flaky) {
    describe(
      finding,
      `- FLAKY ${finding.signature} after ${finding.shrinks} shrink(s): the same input then gave ${
        Evaluate.signatureOf(finding.recheck)
      }`,
      `  First: ${describeFailure(finding.failure)}\n  Then: ${describeOutcome(finding.recheck)}`
    )
  }
  return lines.join("\n")
}

const describeOutcome = (outcome: Outcome<unknown>): string =>
  outcome._tag === "Passed"
    ? "passed"
    : outcome._tag === "Limited"
    ? "reached the simulation step limit"
    : describeFailure(outcome)

const describeFailure = (failure: Failure<unknown>): string => {
  switch (failure._tag) {
    case "PropertyError":
      return Cause.isCause(failure.error) ? Cause.pretty(failure.error) : Formatter.format(failure.error, { space: 2 })
    case "Died":
      return failure.defect instanceof Error ? String(failure.defect.stack) : Formatter.format(failure.defect)
    case "ReturnedFalse":
      return "returned false"
    case "Deadlock":
      return "deadlock: no runnable fiber and no pending timer"
    case "Interrupted":
      return "interrupted: the property ended interrupted, and not by the fuzz run"
  }
}
