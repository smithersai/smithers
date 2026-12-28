/**
 * Durable, Clock-driven trigger scheduling.
 *
 * @see packages/smithers/agent/triggers/docs/api.md
 *
 * @since 0.1.0
 */

import * as Control from "@smthrs/control/Control"
import type { PlanCard, Receipt, RunStatus } from "@smthrs/control/ControlSchema"
import * as Action from "@smthrs/flow/Action"
import * as Flow from "@smthrs/flow/Flow"
import * as FlowRuntime from "@smthrs/flow/FlowRuntime"
import * as Interpreter from "@smthrs/flow/Interpreter"
import * as RetryPolicy from "@smthrs/flow/RetryPolicy"
import * as Sleep from "@smthrs/flow/Sleep"
import * as Node from "@smthrs/plan/Node"
import type * as Planned from "@smthrs/plan/Planned"
import * as Cause from "effect/Cause"
import * as Clock from "effect/Clock"
import * as Context from "effect/Context"
import type * as EffectDigest from "effect/crypto/Digest"
import type * as SecureRandom from "effect/crypto/SecureRandom"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as Metric from "effect/Metric"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import type * as Scope from "effect/Scope"
import * as Semaphore from "effect/Semaphore"
import * as ActiveRuns from "./internal/ActiveRuns.ts"
import * as DueOccurrences from "./internal/DueOccurrences.ts"
import * as TickTiming from "./internal/TickTiming.ts"
import { TriggerError } from "./TriggerError.ts"
import {
  type Claim,
  type Held,
  isReservation,
  type Registered,
  reservationOccurrence,
  TriggerStore
} from "./TriggerStore.ts"

/**
 * Arguments used to launch one scheduled flow.
 *
 * @category models
 * @since 0.1.0
 */
export interface StartInput {
  readonly flowId: string
  readonly input: unknown
  readonly idempotencyKey: string
}

/**
 * What the runtime says about one scheduled run.
 *
 * `active` keeps the monitor polling. `completed` is the only state recorded as
 * a completed occurrence; `failed`, `cancelled`, and `missing` (the runtime has
 * no record of the run) are recorded as `failed` with the state in the error.
 *
 * @category models
 * @since 1.0.0-rc.1
 */
export type RunState = "active" | "completed" | "failed" | "cancelled" | "missing"

/**
 * Runtime operations required by the scheduler.
 *
 * @category models
 * @since 0.1.0
 */
export interface RunnerService {
  readonly start: (input: StartInput) => Effect.Effect<string, TriggerError>
  readonly inspect: (runId: string) => Effect.Effect<RunState, TriggerError>
  readonly cancel: (runId: string) => Effect.Effect<void, TriggerError>
}

/**
 * Injectable scheduled-run launcher.
 *
 * Constructed with {@link makeRunner}, {@link makeNoopRunner}, or
 * {@link layerNoopRunner}; the tag itself carries no constructors, so there is
 * one spelling of each and the module's own `make`/`makeNoop` can only mean
 * the scheduler.
 *
 * @category services
 * @since 0.1.0
 */
export class Runner extends Context.Service<Runner, RunnerService>()("flows/triggers/Scheduler/Runner") {}

/**
 * Constructs a scheduled-run launcher.
 *
 * @category constructors
 * @since 0.1.0
 */
export const makeRunner = (implementation: RunnerService): RunnerService => Runner.of(implementation)

/**
 * Constructs a launcher that returns the idempotency key as a terminal run.
 *
 * @category constructors
 * @since 0.1.0
 */
export const makeNoopRunner = (overrides: Partial<RunnerService> = {}): RunnerService =>
  makeRunner({
    start: (input) => Effect.succeed(input.idempotencyKey),
    inspect: () => Effect.succeed("completed"),
    cancel: () => Effect.void,
    ...overrides
  })

/**
 * Provides the terminal no-op launcher.
 *
 * @category layers
 * @since 0.1.0
 */
export const layerNoopRunner = (
  overrides: Partial<RunnerService> = {}
): Layer.Layer<Runner> => Layer.succeed(Runner)(makeNoopRunner(overrides))

const runnerError = (message: string, cause?: unknown): TriggerError =>
  new TriggerError({
    code: "runner",
    message,
    ...(cause === undefined ? {} : { cause })
  })

const translateRunnerFailure = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  message: string
): Effect.Effect<A, TriggerError, R> =>
  effect.pipe(
    Effect.mapError((error) => error instanceof TriggerError ? error : runnerError(message, error)),
    Effect.catchDefect((defect) => Effect.fail(runnerError(message, defect)))
  )

const invalidOption = (field: string, requirement: string): TriggerError =>
  new TriggerError({
    code: "invalid_options",
    message: `${field} must be ${requirement}`,
    path: field
  })

const duration = (
  input: Duration.Input,
  field: string
): Effect.Effect<Duration.Duration, TriggerError> =>
  Option.match(Duration.fromInput(input), {
    onNone: () => Effect.fail(invalidOption(field, "a valid Effect duration")),
    onSome: (value) =>
      // Zero polls a CPU-tight loop and an infinite interval never completes,
      // and `Duration.fromInput` accepts both.
      Duration.isFinite(value) && Duration.toMillis(value) > 0
        ? Effect.succeed(value)
        : Effect.fail(invalidOption(field, "a finite positive duration"))
  })

const stoppedMessage = (runId: string, state: Exclude<RunState, "active" | "completed">): string => {
  switch (state) {
    case "failed":
      return `Run ${runId} failed`
    case "cancelled":
      return `Run ${runId} was cancelled`
    case "missing":
      return `Run ${runId} is unknown to the runner`
  }
}

const runIdFromReceipt = (
  receipt: Exclude<Receipt, { readonly _tag: "Parked" }>
): Effect.Effect<string, TriggerError> => {
  switch (receipt._tag) {
    case "Accepted":
    case "AlreadyApplied":
      return receipt.runId === undefined
        ? Effect.fail(runnerError(`Control ${receipt._tag} receipt did not include a run id`))
        : Effect.succeed(receipt.runId)
    case "Terminal":
      return Effect.succeed(receipt.runId)
    case "Conflict":
      return Effect.fail(runnerError(`Control rejected the scheduled run: ${receipt.message}`))
  }
}

/**
 * How many times a parked plan is re-offered before the launch is abandoned.
 *
 * The delay doubles from one second, so the eighth attempt lands a little over
 * two minutes in. A plan nobody approves used to be re-offered once a second
 * for the life of the scope while the launch reservation behind it expired.
 *
 * @category constants
 * @since 0.1.0
 */
export const parkedAttempts = 8

/** The waits between parked launches: one second, doubling, until `parkedAttempts` attempts are spent. */
const parkedRetry = RetryPolicy.make({
  initialMs: 1_000,
  factor: 2,
  maxMs: 1_000 * 2 ** (parkedAttempts - 2),
  maxAttempts: parkedAttempts
})

const runApprovedPlan = (
  control: Control.Service,
  plan: PlanCard,
  key: string,
  attempt: number
): Effect.Effect<string, TriggerError> =>
  control.run({
    _tag: "Plan",
    planId: plan.planId,
    digest: plan.digest,
    envelope: plan.envelope,
    idempotencyKey: key
  }).pipe(
    Effect.mapError((error) => runnerError("Control could not launch the scheduled run", error)),
    Effect.flatMap((receipt) => {
      if (receipt._tag !== "Parked") return runIdFromReceipt(receipt)
      return Option.match(RetryPolicy.nextDelay(parkedRetry, attempt), {
        onNone: () =>
          Effect.fail(
            runnerError(
              `Control plan ${plan.planId} is still parked awaiting approval after ${attempt} attempts`
            )
          ),
        onSome: (delay) =>
          Effect.logInfo(`A scheduled plan is parked awaiting approval, attempt ${attempt}`).pipe(
            Effect.andThen(Effect.sleep(Duration.millis(delay))),
            Effect.andThen(Effect.suspend(() => runApprovedPlan(control, plan, key, attempt + 1)))
          )
      })
    })
  )

/**
 * The statuses that mean a run has stopped for good.
 *
 * Liveness is stated as the complement of this set rather than as a list of
 * live statuses, so a status Control adds later is treated as live until this
 * package says otherwise. Reading it the other way round is what dropped
 * `accepted`, the status every run holds between its claim and its first
 * executed step (`packages/smithers/control/src/ControlLive.ts`).
 */
const settledState = (status: RunStatus): RunState | undefined =>
  status === "cancelled" || status === "completed" || status === "failed" ? status : undefined

/**
 * Runner layer backed by the authoritative Control plan/run/list/cancel API.
 *
 * A parked plan waits for approval and retries the same idempotent run request
 * a bounded number of times; this adapter never approves it or reconstructs an
 * execution envelope.
 *
 * @category layers
 * @since 0.1.0
 */
export const layerControlRunner: Layer.Layer<Runner, never, Control.Control> = Layer.effect(
  Runner,
  Effect.gen(function*() {
    const control = yield* Control.Control
    return makeRunner({
      start: (input) =>
        translateRunnerFailure(
          control.plan(input).pipe(
            Effect.flatMap((plan) => runApprovedPlan(control, plan, input.idempotencyKey, 1))
          ),
          "Control could not launch the scheduled run"
        ),
      inspect: (runId) =>
        translateRunnerFailure(
          control.list({ _tag: "runs", filters: { runId }, limit: 1 }).pipe(
            Effect.map((response): RunState => {
              const run = response._tag === "runs"
                ? response.items.find((candidate) => candidate.runId === runId)
                : undefined
              if (run === undefined) return "missing"
              return settledState(run.status) ?? "active"
            })
          ),
          `Control could not inspect run ${runId}`
        ),
      cancel: (runId) =>
        translateRunnerFailure(
          control.cancel({
            runId,
            idempotencyKey: `trigger-cancel:${runId}`
          }).pipe(
            Effect.flatMap((receipt): Effect.Effect<void, TriggerError> => {
              switch (receipt._tag) {
                case "Accepted":
                case "AlreadyApplied":
                case "Terminal":
                  return Effect.void
                case "Conflict":
                  return Effect.fail(runnerError(`Control refused scheduled cancellation: ${receipt.message}`))
                case "Parked":
                  return Effect.fail(runnerError(`Control returned a Parked receipt for cancellation of run ${runId}`))
              }
            })
          ),
          `Control could not cancel run ${runId}`
        )
    })
  })
)

/**
 * Scheduler timing configuration.
 *
 * @category models
 * @since 0.1.0
 */
export interface Options {
  /**
   * How long {@link layer} waits between two ticks, on the flow engine's
   * durable timer. Defaults to one minute.
   */
  readonly pollInterval?: Duration.Input | undefined
  /**
   * How often a scheduler from {@link make} asks the runner whether a run it
   * launched is still active. Defaults to fifteen seconds. A tick from
   * {@link tick} or {@link layer} does not watch its runs: the next tick asks.
   */
  readonly runPollInterval?: Duration.Input | undefined
  /**
   * How many triggers one tick processes at the same time. Defaults to
   * {@link defaultConcurrency}. A tick never waits for a launch: the claim is
   * durable and the launch runs on its own fiber.
   */
  readonly concurrency?: number | undefined
  /**
   * How long one `Runner.start` may take before the launch is abandoned with
   * `runner_timeout`. Defaults to four minutes: above the Control adapter's
   * bounded parked-approval retries and below the five-minute reservation
   * lease, so an abandoned launch still owns its reservation and re-arms the
   * occurrence itself. The next tick retries it under the same idempotency
   * key. A deadline above the lease is allowed; a start that answers after
   * its lease is reconciled as a late launch.
   */
  readonly startTimeout?: Duration.Input | undefined
  /**
   * How long one `Runner.inspect` may take. Defaults to thirty seconds. A
   * timeout is an inspection failure: the monitor retries and then detaches,
   * retaining the durable owner.
   */
  readonly inspectTimeout?: Duration.Input | undefined
  /**
   * How long one `Runner.cancel` may take. Defaults to thirty seconds. A
   * timeout fails the supersede, which restores the prior run as active and
   * queues the replacement.
   */
  readonly cancelTimeout?: Duration.Input | undefined
  /**
   * The name this scheduler records its heartbeat under, so a listing can say
   * which host last polled the store. Defaults to {@link defaultHost}.
   * {@link layer} also keys its tick lineage by it, so a host that starts
   * again under the same name joins the lineage it left.
   */
  readonly host?: string | undefined
  /**
   * How long settled fire ledger rows are kept. Defaults to
   * {@link defaultFireRetention}. A tick deletes older settled rows through
   * `TriggerStore.pruneFires` at most once an hour; a failed prune is logged
   * and the tick goes on.
   */
  readonly fireRetention?: Duration.Input | undefined
  /**
   * How long after a boundary passes a trigger declared `catchUp: "none"`
   * still fires it. An older boundary was missed, by downtime or a stalled
   * tick, and is skipped. Defaults to {@link defaultStaleAfter}; {@link layer}
   * adds its poll interval and any part of `startTimeout` beyond four
   * minutes. A host calling {@link make} or {@link tick} less often than
   * every five minutes raises it above its own interval.
   */
  readonly staleAfter?: Duration.Input | undefined
}

/**
 * The heartbeat host name a scheduler records under when its options name
 * none.
 *
 * @category constants
 * @since 1.0.0-rc.0
 */
export const defaultHost = "local"

/**
 * How many triggers one tick processes at the same time when its options name
 * no `concurrency`.
 *
 * @category constants
 * @since 1.0.0-rc.0
 */
export const defaultConcurrency = 4

/**
 * How long settled fire ledger rows are kept when the options name no
 * `fireRetention`: thirty days.
 *
 * @category constants
 * @since 1.0.0-rc.1
 */
export const defaultFireRetention: Duration.Duration = Duration.days(30)

/**
 * How long after a boundary passes a trigger declared `catchUp: "none"` still
 * fires it when the options name no `staleAfter`: five minutes.
 *
 * @category constants
 * @since 1.0.0-rc.18
 */
export const defaultStaleAfter: Duration.Duration = TickTiming.defaultStaleAfter

const pruneEvery = 60 * 60 * 1_000

/**
 * Histogram boundaries, in milliseconds, of `smithers.triggers.tick_duration_ms`
 * and `smithers.triggers.launch_duration_ms`.
 *
 * @category constants
 * @since 1.0.0-rc.1
 */
export const durationBoundaries: ReadonlyArray<number> = [10, 100, 1_000, 10_000, 60_000, 300_000]

const firesRecorded = Metric.counter("smithers.triggers.fires")
const tickDuration = Metric.histogram("smithers.triggers.tick_duration_ms", { boundaries: durationBoundaries })
const launchDuration = Metric.histogram("smithers.triggers.launch_duration_ms", { boundaries: durationBoundaries })

const timed = <A, E, R>(
  histogram: typeof tickDuration,
  effect: Effect.Effect<A, E, R>
): Effect.Effect<A, E, R> =>
  Effect.gen(function*() {
    const started = yield* Clock.currentTimeMillis
    return yield* effect.pipe(
      Effect.ensuring(
        Effect.flatMap(Clock.currentTimeMillis, (ended) => Metric.update(histogram, ended - started))
      )
    )
  })

const deadline = <A>(
  effect: Effect.Effect<A, TriggerError>,
  limit: Duration.Duration,
  what: string
): Effect.Effect<A, TriggerError> =>
  Effect.timeoutOrElse(effect, {
    duration: limit,
    orElse: () =>
      Effect.fail(
        new TriggerError({
          code: "runner_timeout",
          message: `${what} did not answer within ${Duration.toMillis(limit)} ms`
        })
      )
  })

/**
 * Scheduler operations.
 *
 * @category models
 * @since 0.1.0
 */
export interface Service {
  readonly runOnce: Effect.Effect<void, TriggerError>
}

/**
 * The live trigger scheduler.
 *
 * @category services
 * @since 0.1.0
 */
export class Scheduler extends Context.Service<Scheduler, Service>()("flows/triggers/Scheduler") {}

/** Stable Control request identity for one manual or scheduled occurrence.
 * @category constructors
 * @since 0.1.0
 */
export const idempotencyKey = (triggerId: string, occurrence: number): string =>
  `${triggerId}:${new Date(occurrence).toISOString()}`

/**
 * Runs one trigger's work and reports whether it finished.
 *
 * A tick walks the due triggers in id order, so an aborting trigger used to
 * take every trigger after it alphabetically down with it, and the supervisor
 * above discarded the error unread. The cause is logged where the trigger it
 * belongs to is still known. Interruption is re-raised: it is the scope
 * closing, not a trigger failing.
 */
const attempted = (
  annotations: Record<string, string>,
  work: string,
  effect: Effect.Effect<void, TriggerError>
): Effect.Effect<boolean, TriggerError> =>
  Effect.catchCause(Effect.as(effect, true), (cause) =>
    Cause.hasInterrupts(cause)
      ? Effect.failCause(cause)
      : Effect.as(
        Effect.annotateLogs(Effect.logWarning(`A trigger ${work} failed`, cause), annotations),
        false
      ))

const isolate = (
  annotations: Record<string, string>,
  work: string,
  effect: Effect.Effect<void, TriggerError>
): Effect.Effect<void, TriggerError> => Effect.asVoid(attempted(annotations, work, effect))

/** What a one-shot {@link tick} knows in place of an earlier tick's memory. */
interface Seed {
  readonly since: number | undefined
  readonly at: number
}

/** A scheduler, and what only {@link tick} reads from it. */
interface Built {
  readonly service: Service
  /** Completes once every launch in flight is recorded, compensated, or failed. */
  readonly launched: Effect.Effect<void>
  /** Whether the last tick finished every trigger's dispatch. */
  readonly clean: Effect.Effect<boolean>
}

/** The options every tick is built from, checked. */
interface Settings {
  readonly runPollInterval: Duration.Duration
  readonly concurrency: number
  readonly startTimeout: Duration.Duration
  readonly inspectTimeout: Duration.Duration
  readonly cancelTimeout: Duration.Duration
  readonly fireRetention: Duration.Duration
  readonly staleAfter: Duration.Duration
}

const settings = (options: Options): Effect.Effect<Settings, TriggerError> =>
  Effect.gen(function*() {
    const runPollInterval = yield* duration(options.runPollInterval ?? "15 seconds", "runPollInterval")
    const concurrency = options.concurrency ?? defaultConcurrency
    if (!Number.isInteger(concurrency) || concurrency < 1) {
      return yield* Effect.fail(invalidOption("concurrency", "a positive integer"))
    }
    return {
      runPollInterval,
      concurrency,
      startTimeout: yield* duration(options.startTimeout ?? TickTiming.defaultStartTimeout, "startTimeout"),
      inspectTimeout: yield* duration(options.inspectTimeout ?? "30 seconds", "inspectTimeout"),
      cancelTimeout: yield* duration(options.cancelTimeout ?? "30 seconds", "cancelTimeout"),
      fireRetention: yield* duration(options.fireRetention ?? defaultFireRetention, "fireRetention"),
      staleAfter: yield* duration(options.staleAfter ?? defaultStaleAfter, "staleAfter")
    }
  })

const build = (
  options: Options,
  seed: Seed | undefined
): Effect.Effect<Built, TriggerError, Runner | Scope.Scope | TriggerStore> =>
  Effect.gen(function*() {
    const parentScope = yield* Effect.scope
    const providedStore = yield* TriggerStore
    // Every fire the ledger records is counted by outcome, so a dropped,
    // skipped, or failed occurrence is visible without reading the ledger.
    const store: typeof providedStore = {
      ...providedStore,
      recordResult: (result) =>
        providedStore.recordResult(result).pipe(
          Effect.tap(() => Metric.update(firesRecorded.pipe(Metric.withAttributes({ outcome: result.outcome })), 1))
        )
    }
    const active = yield* ActiveRuns.make
    const observedAt = yield* Ref.make<ReadonlyMap<string, number>>(new Map())
    const semaphore = yield* Semaphore.make(1)
    const { cancelTimeout, concurrency, fireRetention, inspectTimeout, runPollInterval, staleAfter, startTimeout } =
      yield* settings(options)
    // A one-shot tick remembers no earlier prune. Its `since` stands in: the
    // ledger is pruned on a first tick and when an hour boundary passed since.
    const lastPrunedAt = yield* Ref.make<number | undefined>(
      seed?.since !== undefined && Math.floor(seed.at / pruneEvery) === Math.floor(seed.since / pruneEvery)
        ? seed.at
        : undefined
    )
    // The watermark a trigger starts from when this process has not seen it:
    // the caller's, or what the store recorded for the trigger when that is
    // later: its last fire, or its registration while it has never fired. A
    // `since` that one failing trigger held back for hours is older than a
    // trigger registered meanwhile, and starting that trigger from it launched
    // `catchUp: "all"` runs for boundaries before the trigger existed.
    const seeded = (trigger: Registered): number | undefined =>
      seed?.since === undefined
        ? undefined
        : Math.max(seed.since, trigger.lastFiredAt ?? trigger.registeredAt ?? seed.since)
    const launching = new Set<Deferred.Deferred<void>>()
    let clean = true
    // Every runner call carries a deadline. A runtime that never answers used
    // to hold the launch, and the tick waiting on it, for the life of the
    // scope with nothing written down.
    const provided = yield* Runner
    const runner: RunnerService = {
      start: (input) => deadline(provided.start(input), startTimeout, `Runner.start for ${input.idempotencyKey}`),
      inspect: (runId) => deadline(provided.inspect(runId), inspectTimeout, `Runner.inspect for run ${runId}`),
      cancel: (runId) => deadline(provided.cancel(runId), cancelTimeout, `Runner.cancel for run ${runId}`)
    }

    // The watermark only moves forward, and only past occurrences this process
    // finished dispatching. Advancing it before the work is what silently lost
    // an occurrence whenever a claim or a dispatch failed.
    const observe = (triggerId: string, occurrence: number): Effect.Effect<void> =>
      Ref.update(observedAt, (current) => {
        const existing = current.get(triggerId)
        if (existing !== undefined && existing >= occurrence) return current
        return new Map(current).set(triggerId, occurrence)
      })

    // A reservation is not a run: the Runner has never heard of it, and asking
    // answers "not active" for a launch that is still in flight. Its lease is
    // the only thing entitled to release it, in either branch.
    const inspectStored = (runId: string): Effect.Effect<RunState, TriggerError> =>
      isReservation(runId) ? Effect.succeed("active") : runner.inspect(runId)

    const occurrenceOf = (
      triggerId: string,
      runId: string
    ): Effect.Effect<number, TriggerError> => {
      const reserved = reservationOccurrence(runId)
      if (reserved !== undefined) return Effect.succeed(reserved)
      return store.activeOccurrence(triggerId, runId).pipe(
        Effect.map((occurrence) => Option.isSome(occurrence) ? occurrence.value : Number.NEGATIVE_INFINITY)
      )
    }

    // Only `completed` is a completed occurrence. A failed, cancelled, or
    // vanished run used to be recorded as `completed` because the runner
    // answered only "not active". Recording the result also clears the
    // matching active run atomically.
    const recordSettled = (
      triggerId: string,
      occurrence: number,
      runId: string,
      state: Exclude<RunState, "active">
    ): Effect.Effect<void, TriggerError> =>
      state === "completed"
        ? store.recordResult({ triggerId, occurrence, outcome: "completed", runId })
        : store.recordResult({ triggerId, occurrence, outcome: "failed", runId, error: stoppedMessage(runId, state) })

    const settleRecovered = (
      triggerId: string,
      occurrence: number,
      runId: string,
      state: Exclude<RunState, "active">
    ): Effect.Effect<void, TriggerError> =>
      Number.isFinite(occurrence)
        ? recordSettled(triggerId, occurrence, runId, state)
        : store.clearActive(triggerId, runId)

    // The listed row already answers what the store would: with no run and no
    // reservation on it, `activeRun` reads an idle lease, writes nothing, and
    // answers `None`. Asking anyway cost one write transaction per trigger per
    // tick, on the tick where every trigger is idle.
    const storedActive = (
      triggerId: string,
      held: Held | undefined
    ): Effect.Effect<Option.Option<string>, TriggerError> =>
      held !== undefined && held.activeRunId === undefined
        ? Effect.succeed(Option.none())
        : store.activeRun(triggerId)

    // Adopts the run the store holds for a trigger that has no local entry:
    // settle it if it has already stopped, otherwise take the entry for it.
    const recoverStored = (
      trigger: Registered,
      runId: string
    ): Effect.Effect<ActiveRuns.Active | undefined, TriggerError> =>
      Effect.gen(function*() {
        const occurrence = yield* occurrenceOf(trigger.id, runId)
        const state = yield* inspectStored(runId)
        if (state !== "active") {
          yield* settleRecovered(trigger.id, occurrence, runId, state)
          return undefined
        }
        const recovered: ActiveRuns.Active = { occurrence, runId }
        yield* active.take(trigger.id, recovered)
        return recovered
      })

    const resolveActive = (
      trigger: Registered,
      held: Held | undefined
    ): Effect.Effect<ActiveRuns.Active | undefined, TriggerError> =>
      Effect.gen(function*() {
        const local = yield* active.get(trigger.id)
        if (local !== undefined) {
          // The finalizer detaches the fiber when monitoring ends. An entry
          // without a fiber was recovered or could no longer be inspected;
          // only the runtime can say whether that run is still going.
          if (local.fiber !== undefined) return local
          if (!isReservation(local.runId)) {
            const state = yield* inspectStored(local.runId)
            if (state === "active") return local
            // A refusal means another scheduler superseded the run and
            // settled the occurrence. This includes a run this process
            // launched: its monitor was refused the same way and left the
            // entry here. Failing on it would stop the trigger until restart.
            yield* settleRecovered(trigger.id, local.occurrence, local.runId, state).pipe(
              Effect.catchIf((error) => error.code === "stale_owner", () => Effect.void)
            )
            yield* active.remove(trigger.id, local.occurrence)
          } else {
            // A recovered reservation has no monitor that can remove it. Ask
            // the store on every tick so its lease can expire and re-arm the
            // occurrence instead of pinning this local cache forever.
            const stored = yield* storedActive(trigger.id, held)
            if (Option.isNone(stored)) {
              yield* active.remove(trigger.id, local.occurrence)
              return undefined
            }
            if (stored.value === local.runId) return local
            yield* active.remove(trigger.id, local.occurrence)
            return yield* recoverStored(trigger, stored.value)
          }
        }
        const stored = yield* storedActive(trigger.id, held)
        if (Option.isNone(stored)) return undefined
        return yield* recoverStored(trigger, stored.value)
      })

    const recordFailed = (
      trigger: Registered,
      occurrence: number,
      error: TriggerError,
      reservationId: string
    ): Effect.Effect<void, TriggerError> =>
      store.recordResult({
        triggerId: trigger.id,
        occurrence,
        outcome: "failed",
        error: error.message,
        reservationId
      })

    // An inspection error is not evidence that a run stopped. Retry three
    // times, doubling the poll interval up to a minute, then let the next tick
    // inspect the durable owner again. Interruption must still close the scope.
    const inspectRetry = RetryPolicy.make({
      initialMs: Math.min(Duration.toMillis(runPollInterval), 60_000),
      factor: 2,
      maxMs: 60_000,
      maxAttempts: 4
    })
    const inspectRun = (triggerId: string, runId: string): Effect.Effect<Option.Option<RunState>, TriggerError> =>
      Effect.gen(function*() {
        for (let attempt = 0;; attempt++) {
          const inspected = yield* runner.inspect(runId).pipe(
            Effect.map(Option.some),
            Effect.catchCause((cause) =>
              Cause.hasInterrupts(cause) ?
                Effect.failCause(cause) :
                Effect.logWarning("A trigger run inspection failed", cause).pipe(
                  Effect.annotateLogs({ triggerId, runId, attempt: String(attempt + 1) }),
                  Effect.as(Option.none<RunState>())
                )
            )
          )
          if (Option.isSome(inspected)) return inspected
          const wait = RetryPolicy.nextDelay(inspectRetry, attempt + 1)
          if (Option.isNone(wait)) {
            yield* Effect.logWarning("A trigger run monitor detached after inspection retries").pipe(
              Effect.annotateLogs({ triggerId, runId })
            )
            return Option.none<RunState>()
          }
          yield* Effect.sleep(wait.value)
        }
      })

    const launch = (
      trigger: Registered,
      occurrence: number,
      reservation: string
    ): Effect.Effect<void, TriggerError> =>
      Effect.gen(function*() {
        // The occurrence takes the entry under its reservation before the
        // runner hears of it, so every write below is fenced on this launch.
        yield* active.take(trigger.id, { occurrence, runId: reservation })
        const recorded = yield* Deferred.make<void>()
        launching.add(recorded)
        let runId: string | undefined
        let launchRecorded = false
        let completed = false
        const lifecycle = Effect.gen(function*() {
          runId = yield* timed(
            launchDuration,
            runner.start({
              flowId: trigger.flowId,
              input: trigger.input,
              idempotencyKey: idempotencyKey(trigger.id, occurrence)
            })
          ).pipe(
            Effect.withSpan("Scheduler.launch", {
              attributes: { triggerId: trigger.id, occurrence: new Date(occurrence).toISOString() }
            })
          )
          const startedRunId = runId
          yield* active.update(trigger.id, occurrence, (entry) => ({ ...entry, runId: startedRunId }))
          yield* store.recordResult({
            triggerId: trigger.id,
            occurrence,
            outcome: "launched",
            runId,
            reservationId: reservation
          })
          launchRecorded = true
          yield* Deferred.succeed(recorded, undefined)
          let state: RunState
          while (true) {
            const inspected = yield* inspectRun(trigger.id, runId)
            if (Option.isNone(inspected)) return
            state = inspected.value
            if (state !== "active") break
            yield* Effect.sleep(runPollInterval)
          }
          yield* recordSettled(trigger.id, occurrence, runId, state)
          completed = true
        }).pipe(
          Effect.catch((error) =>
            Effect.gen(function*() {
              if (launchRecorded) {
                yield* Effect.logWarning("A trigger run monitor could not persist completion", error).pipe(
                  Effect.annotateLogs({ triggerId: trigger.id, runId: runId! })
                )
                return
              }
              if (error.code === "stale_owner" && runId !== undefined) {
                yield* Effect.logWarning("A trigger launch lost its reservation", error).pipe(
                  Effect.annotateLogs({ triggerId: trigger.id, occurrence: String(occurrence) })
                )
                const losingRunId = runId
                yield* isolate(
                  { triggerId: trigger.id, runId },
                  "losing run reconciliation",
                  Effect.gen(function*() {
                    const held = yield* store.inspect(trigger.id)
                    // An idempotent retry may have committed this same run.
                    // An unfinished retry of the same occurrence will adopt it.
                    if (
                      held.activeRunId === losingRunId ||
                      (held.activeRunId !== undefined && reservationOccurrence(held.activeRunId) === occurrence)
                    ) return
                    yield* runner.cancel(losingRunId)
                  })
                ).pipe(Effect.ignore)
                return
              }
              // A start that answered too late is ambiguous: the runtime may
              // hold the run. Keep the occurrence pending exactly as when the
              // launched result failed to persist, so the next tick retries
              // under the same idempotency key and the runtime's durable
              // deduplication answers with the same run. A runner that could
              // not start the run now (`runner_unavailable`) is retried the
              // same way. Any other refusal is final on every path: a launch
              // that came from the pending pointer records `failed` too.
              if (runId !== undefined || error.code === "runner_timeout" || error.code === "runner_unavailable") {
                yield* isolate(
                  { triggerId: trigger.id },
                  "launch compensation",
                  store.restorePending({
                    triggerId: trigger.id,
                    occurrence,
                    reservationId: reservation
                  })
                ).pipe(Effect.ignore)
              } else {
                yield* recordFailed(trigger, occurrence, error, reservation).pipe(Effect.ignore)
              }
              yield* Effect.logWarning("A trigger launch failed", error).pipe(
                Effect.annotateLogs({ triggerId: trigger.id, occurrence: String(occurrence) })
              )
            })
          ),
          // Interrupting this fiber detaches the monitor; it never cancels the
          // run. The run is durable and outlives this process, so a deploy or
          // any other scope closure must leave it alone: the next incarnation
          // re-attaches through `resolveActive`. Cancellation is a deliberate
          // act and belongs to `cancelActive` alone.
          Effect.ensuring(Effect.suspend(() => {
            launching.delete(recorded)
            return Effect.andThen(
              Deferred.succeed(recorded, undefined),
              launchRecorded && !completed
                ? active.update(trigger.id, occurrence, (entry) => ({ ...entry, fiber: undefined }))
                : active.remove(trigger.id, occurrence)
            )
          }))
        )
        // The tick does not wait for the launch. The claim already fenced
        // the occurrence under its reservation, and every failure below is
        // compensated in the lifecycle itself. A tick that waited held every
        // other trigger for as long as one plan sat parked or one runner was
        // slow, and a boundary that passed meanwhile was never claimed.
        const fiber = yield* Effect.forkIn(
          Effect.scoped(lifecycle).pipe(
            Effect.onExit((exit) =>
              exit._tag === "Failure" && !Cause.hasInterrupts(exit.cause)
                ? Effect.logWarning(
                  launchRecorded ? "A trigger run monitor failed" : "A trigger launch failed",
                  exit.cause
                ).pipe(
                  Effect.annotateLogs({
                    triggerId: trigger.id,
                    occurrence: String(occurrence),
                    runId: runId ?? reservation
                  })
                )
                : Effect.void
            )
          ),
          parentScope,
          { startImmediately: true }
        )
        // The monitor is recorded against the entry this occurrence claimed.
        // `startImmediately` can finish or detach before the fork returns.
        // Never attach a finished fiber to an entry awaiting tick recovery.
        if (fiber.pollUnsafe() === undefined) {
          yield* active.update(trigger.id, occurrence, (entry) => ({ ...entry, fiber }))
        }
      })

    // Only a claim that named the run it is superseding gets here, so the run
    // id is known. The monitor, on the other hand, may not exist: the run can
    // belong to a scheduler this one only knows through the store. Cancelling
    // is a deliberate act and happens here alone; a reservation has no run for
    // the runtime to cancel, and an occurrence this process never saw has none
    // of its own to record the supersession against.
    const cancelActive = (
      trigger: Registered,
      prior: ActiveRuns.Active,
      replacementOccurrence: number,
      replacementReservation: string,
      queueReplacement: boolean
    ): Effect.Effect<void, TriggerError> =>
      Effect.gen(function*() {
        if (!isReservation(prior.runId)) {
          yield* runner.cancel(prior.runId).pipe(
            Effect.catch((error) => {
              // The claim already replaced the prior run with the new launch
              // reservation. If cancellation fails, restore that run as active
              // and queue the replacement so neither side of the hand-off is
              // lost. Keep its monitor attached: it is still running.
              const restore = queueReplacement
                ? isolate(
                  { triggerId: trigger.id },
                  "supersede compensation",
                  store.restorePending({
                    triggerId: trigger.id,
                    occurrence: replacementOccurrence,
                    reservationId: replacementReservation
                  })
                )
                : Effect.void
              return restore.pipe(
                Effect.andThen(Effect.fail(error))
              )
            })
          )
        }
        if (Number.isFinite(prior.occurrence) && !isReservation(prior.runId)) {
          yield* store.recordResult({
            triggerId: trigger.id,
            occurrence: prior.occurrence,
            outcome: "superseded",
            runId: prior.runId
          })
        }
        // Keep the monitor attached until the terminal write succeeds. If the
        // store refuses it after cancellation, the monitor can still observe
        // the stopped run and record a terminal result on its next poll.
        if (prior.fiber !== undefined) yield* Fiber.interrupt(prior.fiber)
        yield* active.remove(trigger.id, prior.occurrence)
      })

    const dispatchClaimed = (
      trigger: Registered,
      occurrence: number,
      claim: Exclude<Claim, { readonly claimed: false }>,
      resumeBuffered = false
    ): Effect.Effect<void, TriggerError> =>
      Effect.gen(function*() {
        switch (claim.action) {
          case "fire":
            yield* launch(trigger, occurrence, claim.reservationId)
            return
          case "skip":
            yield* store.recordResult({
              triggerId: trigger.id,
              occurrence,
              outcome: "skipped"
            })
            return
          case "buffer":
            yield* store.recordResult({
              triggerId: trigger.id,
              occurrence,
              outcome: "buffered"
            })
            return
          case "supersede": {
            const superseded = claim.activeRunId
            if (superseded !== undefined) {
              const local = yield* active.get(trigger.id)
              yield* cancelActive(
                trigger,
                local !== undefined && local.runId === superseded
                  ? { ...local, runId: superseded }
                  : {
                    occurrence: yield* occurrenceOf(trigger.id, superseded),
                    runId: superseded
                  },
                occurrence,
                claim.reservationId,
                !resumeBuffered
              )
            }
            yield* launch(trigger, occurrence, claim.reservationId)
            return
          }
        }
      })

    const claimOnce = (
      trigger: Registered,
      occurrence: number
    ): Effect.Effect<void, TriggerError> =>
      store.claimFire({
        triggerId: trigger.id,
        occurrence,
        expectedRevision: trigger.revision
      }).pipe(
        Effect.flatMap((claim) => claim.claimed ? dispatchClaimed(trigger, occurrence, claim) : Effect.void)
      )

    // A claim is fenced on the revision its occurrence was computed from. One
    // refresh and one retry is enough because the next tick reads again.
    const withRevisionRefresh = <A>(
      trigger: Registered,
      claim: (current: Registered) => Effect.Effect<A, TriggerError>
    ): Effect.Effect<A, TriggerError> =>
      claim(trigger).pipe(
        Effect.catch((error) =>
          error.code !== "revision_mismatch"
            ? Effect.fail(error)
            : store.get(trigger.id).pipe(
              Effect.flatMap((refreshed) =>
                Option.isNone(refreshed) || refreshed.value.revision === trigger.revision
                  ? Effect.fail(error)
                  : claim(refreshed.value)
              )
            )
        )
      )

    // The store reads, claims, and clears a buffer in one transaction. A
    // dispatch failure happens after that commit, so this process can safely
    // re-arm the occurrence before it reports the failure.
    const resumePending = (trigger: Registered, held?: Held): Effect.Effect<void, TriggerError> =>
      // A listed row holding neither a buffered occurrence nor a run has
      // nothing for `claimPending` to take: only expiring a reservation
      // re-arms a pending occurrence, and there is no reservation to expire.
      held !== undefined && held.pendingAt === undefined && held.activeRunId === undefined
        ? Effect.void
        : withRevisionRefresh(trigger, (current) =>
          store.claimPending({
            triggerId: current.id,
            expectedRevision: current.revision
          }).pipe(
            Effect.flatMap((pending) => {
              if (Option.isNone(pending)) return Effect.void
              const occurrence = pending.value.occurrence
              const claim = pending.value.claim
              if (!claim.claimed) return Effect.void
              return dispatchClaimed(
                current,
                occurrence,
                claim,
                true
              ).pipe(
                Effect.onError(() =>
                  isolate(
                    { triggerId: current.id },
                    "buffered launch compensation",
                    claim.action === "fire" || claim.action === "supersede"
                      ? store.restorePending({ triggerId: current.id, occurrence, reservationId: claim.reservationId })
                      : store.setPending({ triggerId: current.id, occurrence })
                  ).pipe(Effect.ignore)
                )
              )
            })
          ))

    const processTrigger = (
      trigger: Registered,
      held: Held | undefined,
      refreshed = false
    ): Effect.Effect<void, TriggerError> =>
      Effect.gen(function*() {
        // Each trigger reads the clock itself. One instant captured before the
        // tick fanned out aged by every launch that finished ahead of it.
        const now = yield* Clock.currentTimeMillis
        const running = yield* resolveActive(trigger, held)
        // Disable prevents future claims, not recovery of an already active
        // occurrence (including a plan waiting for a human decision). A pause
        // is not downtime: the watermark keeps up with the boundaries it
        // skips, so enabling the trigger again replays none of them. A paused
        // trigger claims nothing, so a boundary it cannot compute fails no tick.
        if (!trigger.enabled) {
          return yield* DueOccurrences.boundary(trigger, now).pipe(
            Effect.flatMap((current) => observe(trigger.id, current)),
            Effect.ignore
          )
        }
        if (running === undefined || trigger.overlap === "supersede") yield* resumePending(trigger, held)
        const observed = (yield* Ref.get(observedAt)).get(trigger.id) ?? seeded(trigger)
        const due = yield* DueOccurrences.compute(trigger, now, observed, Duration.toMillis(staleAfter))
        let dispatched: number | undefined
        let stale = false
        for (const occurrence of due.occurrences) {
          const settledHere = yield* attempted(
            { triggerId: trigger.id },
            `dispatch of occurrence ${occurrence}`,
            claimOnce(trigger, occurrence).pipe(
              Effect.catch((error) =>
                error.code === "revision_mismatch"
                  ? Effect.sync(() => {
                    stale = true
                  })
                  : Effect.fail(error)
              )
            )
          )
          if (stale) break
          if (!settledHere) {
            // A later claim would move the store's lastFiredAt past the
            // failure, so even a tick retrying from the same since would
            // miss it. Keep only this trigger's successful prefix.
            clean = false
            if (dispatched !== undefined) yield* observe(trigger.id, dispatched)
            return
          }
          dispatched = occurrence
        }
        if (stale) {
          clean = false
          // The occurrences were computed from a declaration the store has
          // since replaced, so the schedule decision is what went stale: a
          // trigger edited to fire at noon owes nothing for the hourly
          // boundary its old cron produced. Keep the boundary already
          // dispatched, re-read once, and decide again from the refreshed cron
          // and watermark. A second mismatch waits for the next tick, which
          // reads again anyway. A buffered occurrence is store state rather
          // than a computed decision, so `resumePending` retries it as is.
          if (dispatched !== undefined) yield* observe(trigger.id, dispatched)
          if (refreshed) return
          const current = yield* store.get(trigger.id)
          if (Option.isNone(current) || current.value.revision === trigger.revision) return
          // The refreshed declaration comes from the store, not the listing,
          // so the held snapshot no longer describes it.
          return yield* processTrigger(current.value, undefined, true)
        }
        yield* observe(trigger.id, due.watermark)
      }).pipe(Effect.withSpan("Scheduler.processTrigger", { attributes: { triggerId: trigger.id } }))

    const host = options.host ?? defaultHost

    const runOnce = semaphore.withPermits(1)(
      Effect.gen(function*() {
        // The heartbeat is observability, not dispatch: a store that cannot
        // record it is logged and the tick goes on, so a listing's "nothing is
        // listening" can never be caused by the row that reports it.
        yield* isolate({ host }, "heartbeat", store.heartbeat(host))
        // Nothing else deletes from the fire ledger, so without this it keeps
        // one row per occurrence forever and every fires listing reads it all.
        clean = true
        const now = yield* Clock.currentTimeMillis
        const last = yield* Ref.get(lastPrunedAt)
        if (last === undefined || now - last >= pruneEvery) {
          yield* Ref.set(lastPrunedAt, now)
          yield* isolate(
            { host },
            "fire ledger prune",
            Effect.asVoid(store.pruneFires({ olderThan: now - Duration.toMillis(fireRetention) }))
          )
        }
        // Every trigger, not only the enabled ones: a disabled trigger can
        // still hold an active occurrence that has to recover, and the enabled
        // check below it stops the new claims.
        const listing = yield* store.list()
        // Triggers are independent once claimed: the store fences each claim
        // on its own row. Walking them in series let one launch waiting on a
        // parked plan hold every trigger after it for the whole wait. A row
        // the store could not decode is one more isolated failure, so one
        // corrupt declaration cannot stop the healthy schedules beside it.
        // It is logged and leaves the tick clean: no schedule can be read from
        // it, so no occurrence is owed that a later tick could retry, and
        // holding the watermark for it held every healthy trigger's `since`
        // at one instant for as long as the row stayed corrupt.
        yield* Effect.forEach(
          listing,
          (row) =>
            Result.isFailure(row.trigger)
              ? Effect.asVoid(attempted({ triggerId: row.triggerId }, "tick", Effect.fail(row.trigger.failure)))
              : attempted({ triggerId: row.triggerId }, "tick", processTrigger(row.trigger.success, row)).pipe(
                Effect.map((finished) => {
                  if (!finished) clean = false
                })
              ),
          { concurrency, discard: true }
        )
      }).pipe((tick) => timed(tickDuration, tick), Effect.withSpan("Scheduler.runOnce", { attributes: { host } }))
    )

    return {
      service: Scheduler.of({ runOnce }),
      launched: Effect.suspend(() =>
        Effect.forEach([...launching], (recorded) => Deferred.await(recorded), { discard: true })
      ),
      clean: Effect.sync(() => clean)
    }
  })

/**
 * Constructs a scheduler service in the current Scope, for a caller that
 * decides itself when a tick happens. It forks nothing and keeps each
 * trigger's watermark and launch monitors in memory for as long as its scope
 * is open. A host that wants the ticks run for it composes {@link layer}.
 *
 * @category constructors
 * @since 0.1.0
 */
export const make = (
  options: Options = {}
): Effect.Effect<Service, TriggerError, Runner | Scope.Scope | TriggerStore> =>
  Effect.map(build(options, undefined), (built) => built.service)

/**
 * Options of one {@link tick}: the scheduler's, without the two poll
 * intervals a tick never sleeps through, and the watermark the previous tick
 * answered.
 *
 * @category models
 * @since 1.0.0-rc.18
 */
export interface TickOptions extends Omit<Options, "pollInterval" | "runPollInterval"> {
  /**
   * The `watermark` the previous tick answered, in epoch milliseconds: this
   * tick owes every trigger the boundaries after it. Absent on a first tick,
   * which owes a trigger that never fired nothing, as a starting process does.
   */
  readonly since?: number | undefined
}

/**
 * What one {@link tick} did.
 *
 * @category models
 * @since 1.0.0-rc.18
 */
export interface Ticked {
  /** When the tick read the clock, in epoch milliseconds. */
  readonly at: number
  /**
   * What the next tick passes as `since`: `at` when every trigger finished
   * dispatching, and this tick's own `since` when one did not, so the next
   * tick asks the catch-up policy about the same interval again. A first tick
   * has no `since` of its own, so one that did not finish answers `undefined`
   * and the next tick is a first tick again: it starts every trigger from the
   * fire or registration the store recorded, which is where the occurrence
   * that failed is still owed.
   */
  readonly watermark: number | undefined
}

/**
 * One whole tick for a host that keeps no process between ticks: a durable
 * flow step, a queue consumer, a scheduled function.
 *
 * {@link make} keeps two things in memory that such a host loses: the
 * watermark each trigger was dispatched through, and the fibers launching its
 * runs. A scheduler built for every tick therefore never fires a trigger that
 * has not fired before, and closing its scope cuts a launch off until the
 * reservation lease expires. `tick` takes the watermark as `since`, answers
 * the next one, and returns only once every launch it started is recorded,
 * compensated, or failed. It waits at most `startTimeout` for one launch.
 *
 * It does not watch the runs it launched. The next tick asks the runner about
 * the run each trigger holds and records how it stopped.
 *
 * @category constructors
 * @since 1.0.0-rc.18
 */
export const tick = (
  options: TickOptions = {}
): Effect.Effect<Ticked, TriggerError, Runner | TriggerStore> =>
  Effect.scoped(Effect.gen(function*() {
    const since = options.since
    if (since !== undefined && !Number.isSafeInteger(since)) {
      return yield* Effect.fail(invalidOption("since", "a safe integer of epoch milliseconds"))
    }
    const at = yield* Clock.currentTimeMillis
    const built = yield* build(options, { since, at })
    yield* built.service.runOnce
    yield* built.launched
    return { at, watermark: (yield* built.clean) ? at : since }
  }))

/**
 * Constructs a scheduler that performs no work.
 *
 * @category constructors
 * @since 0.1.0
 */
export const makeNoop = (): Service => Scheduler.of({ runOnce: Effect.void })

/**
 * The epoch milliseconds the tick lineage records: whole, and not negative,
 * as the engine's durable store keeps a deadline.
 */
const Instant = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

/**
 * What one round of the tick lineage is opened with: the watermark the tick
 * before it answered, or `null` on the first round, as {@link tick} takes it.
 */
const TickPayload = { since: Schema.NullOr(Instant) }

/**
 * What one tick of the lineage answered: when it read the clock, the watermark
 * the next round carries, and when the next tick is due.
 */
const Fired = Schema.Struct({ at: Instant, watermark: Schema.NullOr(Instant), wakeAt: Instant })

const fireTag = "smithers/triggers/fire"

/**
 * The one step of a tick round: one {@link tick}. Its implementation is
 * {@link layer}'s, over the layer's runner and store, so a host registers
 * nothing for it.
 */
const Fire = Action.make(fireTag, { payload: TickPayload, success: Fired })

/**
 * The tag of the durable flow {@link layer} ticks under.
 *
 * @category constants
 * @since 1.0.0-rc.18
 */
export const tickTag = "smithers/triggers/tick"

/**
 * The execution id of the tick lineage {@link layer} runs for `host`: one
 * lineage per host name on one engine, so a host that starts again joins the
 * lineage it left rather than opening a second one beside it.
 *
 * @category constructors
 * @since 1.0.0-rc.18
 */
export const tickExecutionId = (host: string): string => `${tickTag}:${host}`

/**
 * The type of {@link Tick}, stated so its body can name the flow it belongs
 * to.
 *
 * @category models
 * @since 1.0.0-rc.18
 */
export type TickFlow = Flow.Flow<
  typeof tickTag,
  Schema.Struct<typeof TickPayload>,
  typeof Schema.Void,
  typeof Sleep.SleepRequestInvalid,
  Action.Requirement<typeof fireTag>
>

/**
 * The durable flow {@link layer} ticks under. Each round runs one
 * {@link tick}, sleeps on the engine's durable timer until the poll interval
 * has passed since the tick ended, and hands off to the next round with the
 * watermark the tick answered. Nothing about the loop lives in this process:
 * the watermark is the next round's payload, the wait is a durable clock, and
 * the engine resumes a parked round where it left it after a restart.
 *
 * It is exported to be observed: `Tick.poll(tickExecutionId(host))` reads the
 * first round, and `Tick.interrupt` stops the lineage. Its one step is
 * implemented by the layer, so a host registers nothing for it.
 *
 * @category flows
 * @since 1.0.0-rc.18
 */
export const Tick: TickFlow = Flow.make(tickTag, {
  description: "Run one trigger scheduler tick, sleep for the poll interval, then hand off to the next tick " +
    "with the watermark this one answered.",
  modelInvocable: false,
  payload: TickPayload,
  success: Schema.Void,
  error: Sleep.SleepRequestInvalid,
  body: Node.capture(
    { fire: fireTag, sleep: Sleep.tag, tick: tickTag },
    ({ since }: Schema.Struct.Type<typeof TickPayload>) =>
      Fire.call({ since }).pipe(
        // The sleep names the deadline the tick computed and the handoff names
        // the watermark it answered, so both wait for the tick to end.
        Node.bindPlanned(Node.capture(
          { sleep: Sleep.tag, tick: tickTag },
          (fired: Planned.Planned<typeof Fired.Type>) =>
            Sleep.action.call({ until: fired.wakeAt }).pipe(Node.andThen(Tick.to({ since: fired.watermark })))
        ))
      )
  )
})

/**
 * Scheduler layer: its ticks run on the flow engine's durable timers.
 *
 * The layer registers {@link Tick}'s one step over the runner and store it is
 * given and starts, or joins, the lineage keyed by `host`: a tick now, then one
 * every `pollInterval` after the previous tick ended. Each tick is one
 * {@link tick}, so it returns once its launches are recorded, and the next tick
 * settles the runs this one started. A tick that fails, by its typed error or
 * by a defect raised anywhere under it, is logged with its cause, and the
 * lineage sleeps and ticks again with the same watermark, so no failure stops
 * the triggers in a process with nothing written down.
 *
 * Closing the scope drops the step's registration and detaches from the
 * lineage. It cancels no run and no round: the round parked on its timer
 * belongs to the engine, and the next host to build this layer under the same
 * `host` name joins it. Two hosts sharing one engine under one name share one
 * lineage.
 *
 * The `Scheduler` it provides runs one tick now through `runOnce`, outside the
 * lineage, from each trigger's last recorded fire.
 *
 * Beside the runner and the store, it requires the `FlowRuntime` the host runs
 * flows on, and the digest and secure-random services that engine keys
 * executions with.
 *
 * @category layers
 * @since 0.1.0
 */
export const layer = (
  options: Options = {}
): Layer.Layer<
  Scheduler,
  TriggerError,
  Runner | TriggerStore | FlowRuntime.FlowRuntime | EffectDigest.Digest | SecureRandom.SecureRandom
> =>
  Layer.effect(
    Scheduler,
    Effect.gen(function*() {
      const pollInterval = yield* duration(options.pollInterval ?? "1 minute", "pollInterval")
      // The options every tick is built from are checked once here, as the
      // in-process scheduler checked them when it was built, so a bad
      // `concurrency` refuses the layer instead of failing every tick.
      const checked = yield* settings(options)
      const { pollMillis, staleAfter } = TickTiming.forLayer(
        pollInterval,
        checked.startTimeout,
        options.staleAfter === undefined ? undefined : checked.staleAfter
      )
      const { pollInterval: _pollInterval, runPollInterval: _runPollInterval, ...rest } = options
      const tickOptions = { ...rest, staleAfter }
      const host = options.host ?? defaultHost
      const services = yield* Effect.context<Runner | TriggerStore>()
      const fire = (since: number | undefined): Effect.Effect<Ticked, TriggerError> =>
        tick({ ...tickOptions, since }).pipe(Effect.provide(services))
      const fired = ({ since }: Schema.Struct.Type<typeof TickPayload>) =>
        Effect.gen(function*() {
          const ticked = yield* fire(since ?? undefined).pipe(
            Effect.map((ticked): { readonly at: number; readonly watermark: number | null } => ({
              at: Math.floor(ticked.at),
              watermark: ticked.watermark === undefined ? null : Math.floor(ticked.watermark)
            })),
            // The whole cause, not the typed error alone: a defect raised
            // anywhere under a tick, which `Effect.catch` by contract leaves
            // alone, would otherwise end the lineage and stop every trigger in
            // the process with nothing written down. Interruption is the scope
            // closing, not a tick failing, and interrupts the step in turn.
            Effect.catchCause((cause) =>
              Cause.hasInterrupts(cause)
                ? Effect.interrupt
                : Effect.logWarning("A trigger scheduler tick failed", cause).pipe(
                  Effect.andThen(Clock.currentTimeMillis),
                  Effect.map((now) => ({ at: Math.floor(now), watermark: since }))
                )
            )
          )
          // The wait starts when the tick ends, as the poll loop's did.
          const ended = Math.floor(yield* Clock.currentTimeMillis)
          return { ...ticked, wakeAt: ended + pollMillis }
        })
      const registered = yield* Layer.build(Interpreter.layerWithImplementations(Tick, Fire.toLayer(fired)))
      yield* Tick.execute({ since: null }, { executionId: tickExecutionId(host), discard: true }).pipe(
        Effect.provide(registered),
        // The engine's store refusing to record the lineage is the one failure
        // a host can meet and retry; the rest are this composition's wiring.
        Effect.catch((error) =>
          error instanceof FlowRuntime.StoreUnavailable
            ? Effect.fail(
              new TriggerError({
                code: "store",
                message: "The flow engine could not start the trigger scheduler's tick lineage",
                cause: error
              })
            )
            : Effect.die(error)
        )
      )
      return Scheduler.of({ runOnce: Effect.asVoid(fire(undefined)) })
    })
  )

/**
 * Provides an inert scheduler that registers no flow and ticks nothing.
 *
 * @category layers
 * @since 0.1.0
 */
export const layerNoop: Layer.Layer<Scheduler> = Layer.succeed(Scheduler)(makeNoop())
