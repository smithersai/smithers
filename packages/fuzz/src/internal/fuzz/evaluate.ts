import * as Cause from "effect/Cause"
import * as Context from "effect/Context"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import type * as Fuzz from "../../Fuzz.ts"
import * as Option from "effect/Option"
import * as Tracer from "effect/Tracer"
import * as Format from "./format.ts"
import type { Resolved } from "./options.ts"
import * as Tape from "./tape.ts"

/** @internal */
export class FuzzError extends Data.TaggedError("FuzzError")<{
  readonly reason: Fuzz.FuzzError["reason"]
  readonly message: string
  readonly cause?: unknown
  readonly replay?: Fuzz.Replay | undefined
  readonly findings?: ReadonlyArray<Fuzz.Finding<unknown, unknown>> | undefined
}> {}

/** @internal */
export const fuzzError = (reason: Fuzz.FuzzError["reason"], message: string, cause?: unknown): FuzzError =>
  new FuzzError({ reason, message, cause })

/** @internal */
export const describe = (cause: unknown): string => cause instanceof Error ? cause.message : String(cause)

/**
 * Gives an infrastructure error the replay token of the evaluation that raised it.
 *
 * @internal
 */
export const locate = (input: Format.Input, path: ReadonlyArray<number>) =>
  Effect.mapError((error: FuzzError) =>
    new FuzzError({
      reason: error.reason,
      message: error.message,
      cause: error.cause,
      replay: Format.encodeReplay({ input, path, signature: `FuzzError:${error.reason}` })
    })
  )

// -----------------------------------------------------------------------------
// probes
// -----------------------------------------------------------------------------

interface Probe {
  readonly observe: (label: string) => void
  readonly score: (label: string, value: number) => void
}

const ProbeRef = Context.Reference<Probe | undefined>("effect/Fuzz/Probe", { defaultValue: () => undefined })

/** @internal */
export const observe = (label: string): Effect.Effect<void> =>
  Effect.withFiber((fiber) => {
    fiber.getRef(ProbeRef)?.observe(label)
    return Effect.void
  })

/** @internal */
export const score = (label: string, value: number): Effect.Effect<void> =>
  Effect.withFiber((fiber) => {
    fiber.getRef(ProbeRef)?.score(label, value)
    return Effect.void
  })

// -----------------------------------------------------------------------------
// feedback sources
// -----------------------------------------------------------------------------

/** @internal */
export const spans: Fuzz.Feedback = {
  name: "spans",
  measure: (self, sink) =>
    Effect.flatMap(Effect.tracer, (inner) =>
      Effect.withTracer(
        self,
        Tracer.make({
          span(options) {
            const parent = Option.getOrUndefined(options.parent)
            sink.feature(`${parent?._tag === "Span" ? parent.name : ""}>${options.name}`)
            return inner.span(options)
          },
          context: inner.context
        })
      ))
}

/** @internal */
export const live: Fuzz.Execution = {
  name: "live",
  run: (self) => Effect.map(self, (exit) => ({ _tag: "Completed", exit }))
}

// -----------------------------------------------------------------------------
// evaluation
// -----------------------------------------------------------------------------

/** @internal */
export type Outcome<E> = Fuzz.Outcome<E>

const passed = { _tag: "Passed" } as const
const limited = { _tag: "Limited" } as const

const nameOf = (value: unknown): string => {
  if (typeof value !== "object" || value === null) return typeof value
  const tag = (value as { _tag?: unknown })._tag
  // An empty name would make a signature that no token or corpus entry accepts.
  return typeof tag === "string" && tag !== "" ? tag : value.constructor?.name || "Object"
}

/** @internal */
export const signatureOf = (outcome: Outcome<unknown>): string => {
  switch (outcome._tag) {
    case "PropertyError":
      return `PropertyError:${nameOf(outcome.error)}`
    case "Died":
      return `Died:${nameOf(outcome.defect)}`
    default:
      return outcome._tag
  }
}

const classify = <E>(exit: Exit.Exit<unknown, unknown>): Effect.Effect<Fuzz.Failure<E> | typeof passed> => {
  if (Exit.isSuccess(exit)) return Effect.succeed(exit.value === true ? passed : { _tag: "ReturnedFalse" })
  const reasons = exit.cause.reasons
  if (reasons.length === 0) {
    return Effect.succeed({ _tag: "Died", defect: { _tag: "EmptyCause", cause: exit.cause } })
  }
  const died = reasons.find(Cause.isDieReason)
  if (died !== undefined) return Effect.succeed({ _tag: "Died", defect: died.defect })
  const failed = reasons.find(Cause.isFailReason)
  if (failed !== undefined) return Effect.succeed({ _tag: "PropertyError", error: failed.error as E })
  // Only interruptions are left. One that was sent to the fuzz run leaves it here, even when the run started inside an
  // uninterruptible region. Any other came from inside the property, and is how the property ended.
  return Effect.as(Effect.interruptible(Effect.void), { _tag: "Interrupted" })
}

/** @internal */
export const bucket = (count: number): number =>
  count < 4 ? count : count < 8 ? 4 : count < 16 ? 5 : count < 32 ? 6 : count < 128 ? 7 : 8

/** @internal */
export interface Measured<E> {
  readonly outcome: Outcome<E>
  readonly schedule: ReadonlyArray<number>
  readonly hits: ReadonlyMap<number, number>
  readonly sources: ReadonlyMap<number, string>
  readonly scores: ReadonlyMap<string, number>
}

/** @internal */
export const evaluate = <A, E, R>(
  property: (value: A) => boolean | Effect.Effect<boolean, E, R>,
  value: A,
  input: Format.Input,
  options: Resolved,
  feedback: ReadonlyArray<Fuzz.Feedback>
): Effect.Effect<Measured<E>, FuzzError, R> => {
  const hits = new Map<number, number>()
  const sources = new Map<number, string>()
  const scores = new Map<string, number>()
  const add = (source: string, key: string | number) => {
    const id = Tape.hashString(`${source}\u0000${key}`, 0)
    hits.set(id, (hits.get(id) ?? 0) + 1)
    sources.set(id, source)
  }
  const probe: Probe = {
    observe: (label) => add("observations", label),
    score: (label, value) => {
      // NaN compares with nothing: kept, it would hide every other score of the label.
      if (!Number.isNaN(value)) scores.set(label, Math.max(scores.get(label) ?? -Infinity, value))
    }
  }
  let scheduleRead = 0
  const scheduleTape: Fuzz.ScheduleTape = {
    next: () => Tape.wordAt(input.schedule, input.scheduleKey, scheduleRead++)
  }
  const exit = Effect.exit(Effect.suspend(() => {
    const output = property(value)
    return Effect.isEffect(output) ? output : Effect.succeed(output)
  }))
  let driven: Effect.Effect<Fuzz.ExecutionResult, FuzzError, R> = Effect.suspend(() =>
    options.execution.run(Effect.provideService(exit, ProbeRef, probe), scheduleTape)
  ).pipe(
    Effect.catchDefect((defect) =>
      Effect.fail(fuzzError("Execution", `the ${options.execution.name} execution died: ${describe(defect)}`, defect))
    )
  )
  for (const source of feedback) {
    const inner = driven
    driven = Effect.suspend(() => source.measure(inner, { feature: (key) => add(source.name, key) })).pipe(
      Effect.catchDefect((defect) =>
        Effect.fail(fuzzError("Feedback", `the ${source.name} feedback died: ${describe(defect)}`, defect))
      )
    )
  }
  return Effect.flatMap(driven, (result) => {
    add("structural", `size:${bucket(input.size)}`)
    add("structural", `bias:${input.bias}`)
    add("structural", `null-prototype:${input.nullPrototype}`)
    add("structural", `tape:${bucket(Math.ceil(Math.log2(input.words.length + 1)))}`)
    add("structural", `schedule:${bucket(scheduleRead)}`)
    const schedule = Tape.materialize(input.schedule, input.scheduleKey, scheduleRead)
    const done = (outcome: Outcome<E>): Measured<E> => ({ outcome, schedule, hits, sources, scores })
    if (result._tag !== "Completed") return Effect.succeed(done(result._tag === "Deadlock" ? result : limited))
    const exit = result.exit
    add("causes", `exit:${exit._tag}`)
    if (Exit.isFailure(exit)) {
      for (const reason of exit.cause.reasons) {
        add(
          "causes",
          `${reason._tag}:${
            reason._tag === "Interrupt" ? "" : nameOf(Cause.isFailReason(reason) ? reason.error : reason.defect)
          }`
        )
      }
    }
    return Effect.map(classify<E>(exit), done)
  })
}

/**
 * Whether an input holds a schedule that no driver reads. Its failure needs an interleaving that this run cannot make,
 * so passing proves nothing.
 *
 * @internal
 */
export const missesDriver = (input: Format.Input, options: Resolved): boolean =>
  input.schedule.length > 0 && options.execution === live

/**
 * Evaluates the final input of a finding once more. A finding is reported as is only when the second evaluation fails
 * with the same signature; otherwise it is flaky and keeps both outcomes.
 *
 * @internal
 */
export const confirm = <A, E, R>(
  property: (value: A) => boolean | Effect.Effect<boolean, E, R>,
  value: A,
  input: Format.Input,
  options: Resolved,
  signature: string
): Effect.Effect<Outcome<E> | undefined, FuzzError, R> =>
  Effect.map(
    evaluate(property, value, input, options, []),
    (measured) => signatureOf(measured.outcome) === signature ? undefined : measured.outcome
  )
