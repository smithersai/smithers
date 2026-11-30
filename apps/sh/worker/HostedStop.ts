/** Stop orchestration uses opaque checkpoint receipts and the provider's own
 * lifecycle operations. A failed checkpoint never signals the container.
 * The trusted host must persist its wake fence before entering this serialized
 * lifecycle; verified absence certifies compute only, never preserved draft data. */
import { Effect, Metric } from "effect"
import { HubTransportError } from "../src/protocol/Errors.ts"
import {
  stopBudget,
  validStopReceipt,
  validStopOutcome,
  validComputeAbsentReceipt,
  type SandboxStopReceipt,
  type SandboxComputeAbsentReceipt,
} from "./SandboxStop.ts"
export interface StopJournal {
  readonly get: (key: string) => Effect.Effect<string | null>
  readonly put: (key: string, value: string) => Effect.Effect<void>
  readonly claim: (key: string, value: string) => Effect.Effect<boolean>
  readonly list: (
    prefix: string,
  ) => Effect.Effect<ReadonlyArray<{ key: string; value: string }>>
}
/** One identity for the full fenced lifecycle, including legacy per-op records. */
export const bindHostedStop = (
  journal: StopJournal,
  sandboxId: string,
  operationId: string,
) =>
  Effect.gen(function* () {
    const conflict = () =>
      new HubTransportError({
        code: "stop_identity_conflict",
        status: 409,
        message: "Stop request changed.",
      })
    const key = "terminal-stop/lifecycle-identity"
    const encoded = JSON.stringify({ version: 1, sandboxId, operationId })
    const check = (raw: string | null) =>
      Effect.gen(function* () {
        const value = yield* Effect.try({
          try: () => JSON.parse(raw!) as Record<string, unknown>,
          catch: conflict,
        })
        if (
          !value ||
          value.version !== 1 ||
          value.sandboxId !== sandboxId ||
          value.operationId !== operationId
        )
          return yield* Effect.fail(conflict())
      })
    const existing = yield* journal.get(key)
    if (existing !== null) return yield* check(existing)
    for (const prefix of [
      "terminal-stop/checkpoint/",
      "terminal-stop/receipt/",
      "stop-flow/identity/",
    ]) {
      const legacy = yield* journal.list(prefix)
      for (const entry of legacy) {
        if (prefix === "stop-flow/identity/") {
          if (
            entry.key.slice(prefix.length) !== operationId ||
            entry.value !== sandboxId
          )
            return yield* Effect.fail(conflict())
        } else {
          const value = yield* Effect.try({
            try: () => JSON.parse(entry.value) as Record<string, unknown>,
            catch: conflict,
          })
          if (
            !value ||
            typeof value.sandboxId !== "string" ||
            typeof value.operationId !== "string"
          )
            return yield* Effect.fail(
              new HubTransportError({
                code: "stop_checkpoint_invalid",
                status: 503,
                message: "Stop checkpoint is unavailable. Retry Stop.",
              }),
            )
          if (
            value.sandboxId !== sandboxId ||
            value.operationId !== operationId
          )
            return yield* Effect.fail(conflict())
        }
      }
    }
    if (!(yield* journal.claim(key, encoded)))
      yield* check(yield* journal.get(key))
  })
interface StartState {
  version: 1
  sandboxId: string
  generation: number
  status: "pending" | "settled"
}
const startFailure = () =>
  new HubTransportError({
    code: "stop_start_unsettled",
    status: 503,
    message:
      "A previous compute start is not confirmed. Retry when compute is available.",
  })
const readStart = (journal: StopJournal, sandboxId: string) =>
  Effect.gen(function* () {
    const raw = yield* journal.get("runtime-start-state")
    if (raw === null) return undefined
    const value = yield* Effect.try({
      try: () => JSON.parse(raw) as StartState,
      catch: startFailure,
    })
    if (
      !value ||
      value.version !== 1 ||
      value.sandboxId !== sandboxId ||
      !Number.isSafeInteger(value.generation) ||
      value.generation < 1 ||
      (value.status !== "pending" && value.status !== "settled")
    )
      return yield* Effect.fail(startFailure())
    return value
  })
/** No overlapping starts. A pending/legacy attempt can only reattach positively
 * live compute through a path which cannot dispatch another provider start. */
export const wakeHostedRuntime = <A, E, R>(input: {
  journal: StopJournal
  sandboxId: string
  running: Effect.Effect<boolean, E, R>
  wake: (existingOnly: boolean) => Effect.Effect<A, E, R>
}) =>
  Effect.gen(function* () {
    const previous = yield* readStart(input.journal, input.sandboxId)
    const legacy = yield* input.journal.get("runtime-start-intent")
    const live = yield* input.running
    const unsettled =
      previous?.status === "pending" || (!previous && legacy !== null)
    if (unsettled && !live) return yield* Effect.fail(startFailure())
    const generation =
      unsettled && previous
        ? previous.generation
        : (previous?.generation ?? 0) + 1
    const pending: StartState = {
      version: 1,
      sandboxId: input.sandboxId,
      generation,
      status: "pending",
    }
    yield* input.journal.put("runtime-start-intent", "true")
    yield* input.journal.put("runtime-start-state", JSON.stringify(pending))
    const result = yield* input.wake(live)
    yield* input.journal.put(
      "runtime-start-state",
      JSON.stringify({ ...pending, status: "settled" }),
    )
    return result
  })
/** The serialized host has positively observed this sandbox's live compute.
 * Settle that exact pending generation before checkpoint/signal so a lost final
 * stop observation cannot strand a valid durable recovery checkpoint. */
export const settleHostedLiveStart = (
  journal: StopJournal,
  sandboxId: string,
) =>
  Effect.gen(function* () {
    const previous = yield* readStart(journal, sandboxId)
    yield* journal.put("runtime-start-intent", "true")
    yield* journal.put(
      "runtime-start-state",
      JSON.stringify({
        version: 1,
        sandboxId,
        generation: previous?.generation ?? 1,
        status: "settled",
      } satisfies StartState),
    )
  })
/** Call only for absent compute. Positive live compute may checkpoint and stop;
 * old intents alone never prove that an external start request has settled. */
export const requireSettledHostedAbsence = (
  journal: StopJournal,
  sandboxId: string,
  previouslyStarted: boolean,
) =>
  Effect.gen(function* () {
    const state = yield* readStart(journal, sandboxId)
    const legacy = yield* journal.get("runtime-start-intent")
    if (state?.status === "settled") return
    if (state || legacy !== null || previouslyStarted)
      return yield* Effect.fail(startFailure())
  })
export interface StopContainer<E, R> {
  readonly running: Effect.Effect<boolean, E, R>
  signal(signal: number): Effect.Effect<void, E, R>
  monitor(): Effect.Effect<void, E, R>
  inspect(): Effect.Effect<unknown | null, E, R>
}
interface Checkpoint {
  readonly kind: SandboxStopReceipt["checkpointKind"]
  readonly id: string
  readonly image?: string
  readonly size?: number
  readonly revision?: number
  readonly storageGeneration?: number
}
const stopOutcomes = Metric.counter("smithers_sh_sandbox_stop_outcomes", { incremental: true })
export const stopHostedRuntime = <E, R>(input: {
  readonly sandboxId: string
  readonly operationId: string
  readonly journal: StopJournal
  readonly container: StopContainer<E, R>
  readonly quiesce: Effect.Effect<void, unknown, R>
  readonly checkpoint: (running: boolean) => Effect.Effect<Checkpoint, HubTransportError, R>
  /** Trusted durable evidence of a previously attempted/started runtime. */
  readonly missingCheckpoint?: Effect.Effect<boolean, HubTransportError, R>
  readonly certifyAbsentStart?: Effect.Effect<void, HubTransportError, R>
  readonly certifyLiveStart?: Effect.Effect<void, HubTransportError, R>
  readonly deadlineMs?: number
}) => Effect.gen(function* () {
  const failure = (code: string, message: string) => new HubTransportError({ code, message, status: 503 })
  yield* bindHostedStop(input.journal,input.sandboxId,input.operationId)
  const receiptKey = "terminal-stop/receipt/" + input.operationId
  const priorReceiptRaw = yield* input.journal.get(receiptKey)
  const priorReceipt = priorReceiptRaw === null ? undefined : yield* Effect.try({ try: () => JSON.parse(priorReceiptRaw) as unknown, catch: () => failure("stop_receipt_invalid", "Stop receipt is unavailable. Retry Stop.") })
  if (priorReceipt !== undefined && !validStopOutcome(priorReceipt, input.sandboxId, input.operationId)) return yield* Effect.fail(failure("stop_identity_conflict", "Stop request changed."))
  const key = "terminal-stop/checkpoint/" + input.operationId
  const prior = yield* input.journal.get(key)
  let checkpoint = prior === null ? undefined : yield* Effect.try({
    try: () => JSON.parse(prior) as Checkpoint & {
      sandboxId: string
      operationId: string
    }, catch: () => failure("stop_checkpoint_invalid", "Stop checkpoint is unavailable. Retry Stop.")
  })
  if (prior !== null && (!checkpoint || typeof checkpoint !== "object")) return yield* Effect.fail(failure("stop_checkpoint_invalid", "Stop checkpoint is unavailable. Retry Stop."))
  if (checkpoint && (checkpoint.sandboxId !== input.sandboxId || checkpoint.operationId !== input.operationId))
    return yield* Effect.fail(failure("stop_identity_conflict", "Stop request changed."))
  yield* input.quiesce.pipe(Effect.mapError(() => failure("stop_quiesce_timeout", "Terminal could not quiesce. Retry Stop.")))
  const running = yield* input.container.running.pipe(Effect.mapError(() => failure("stop_observation_failed", "Compute state is unavailable. Retry Stop.")))
  if (running && validComputeAbsentReceipt(priorReceipt, input.sandboxId, input.operationId)) return yield* Effect.fail(failure("stop_not_confirmed", "Compute absence is not confirmed. Retry Stop."))
  if (running && input.certifyLiveStart !== undefined) yield* input.certifyLiveStart
  if (!running && input.certifyAbsentStart !== undefined) yield* input.certifyAbsentStart
  if (!running && !checkpoint) {
    const unavailable = yield* input.container.inspect().pipe(Effect.mapError(() => failure("stop_observation_failed", "Compute state is unavailable. Retry Stop.")))
    if (unavailable !== null)
      return yield* Effect.fail(failure("stop_not_confirmed", "Compute absence is not confirmed. Retry Stop."))
    if (priorReceipt !== undefined && !validComputeAbsentReceipt(priorReceipt, input.sandboxId, input.operationId)) return yield* Effect.fail(failure("stop_checkpoint_invalid", "Stop checkpoint is unavailable. Retry Stop."))
    const missing = validComputeAbsentReceipt(priorReceipt, input.sandboxId, input.operationId) || (input.missingCheckpoint === undefined ? false : yield* input.missingCheckpoint)
    if (missing) {
      // Non-waking provider observations under the host's durable wake fence.
      const [runningAgain, inspectAgain] = yield* Effect.all([input.container.running, input.container.inspect()], { concurrency: "unbounded" }).pipe(Effect.mapError(() => failure("stop_observation_failed", "Compute state is unavailable. Retry Stop.")))
      if (runningAgain || inspectAgain !== null) return yield* Effect.fail(failure("stop_not_confirmed", "Compute absence is not confirmed. Retry Stop."))
      const receipt: SandboxComputeAbsentReceipt = { sandboxId: input.sandboxId, operationId: input.operationId, outcome: "compute-absent", computeStopped: true, absenceVerified: true, checkpointAvailable: false }
      yield* input.journal.put(receiptKey, JSON.stringify(receipt))
      return receipt
    }
  }
  if (validComputeAbsentReceipt(priorReceipt, input.sandboxId, input.operationId)) return yield* Effect.fail(failure("stop_not_confirmed", "Compute absence is not confirmed. Retry Stop."))
  if (running || !checkpoint) {
    const previous = checkpoint
    const proof = yield* input.checkpoint(running)
    // A host can certify an untouched, never-started sandbox without compute.
    // Lost compute with prior writes still requires an already recorded proof.
    if (!running && proof.kind !== "pristine")
      return yield* Effect.fail(failure("stop_checkpoint_missing", "Compute is unavailable and no verified checkpoint was recorded. Recovery is required."))
    checkpoint = { sandboxId: input.sandboxId, operationId: input.operationId, ...proof, revision: (previous?.revision ?? 0) + 1 }
    // Keep the useful earlier recovery proof until the replacement is durable.
    if (previous)
      yield* input.journal.put(key + "/history/" + (previous.revision ?? 0), JSON.stringify(previous))
    yield* input.journal.put(key, JSON.stringify(checkpoint))
  }
  if (!checkpoint || !validStopReceipt({
    sandboxId: input.sandboxId, operationId: input.operationId,
    checkpointKind: checkpoint.kind, checkpointId: checkpoint.id,
    checkpointImage: checkpoint.image, checkpointSize: checkpoint.size, computeStopped: true,
  }, input.sandboxId, input.operationId))
    return yield* Effect.fail(failure("stop_checkpoint_invalid", "Stop checkpoint is unavailable. Retry Stop."))
  if (running) {
    if (checkpoint.kind === "snapshot") {
      const current = yield* input.container.inspect().pipe(Effect.mapError(() => failure("stop_observation_failed", "Running image identity is unavailable. Retry Stop.")))
      if (!current || typeof current !== "object" || !("image" in current) || current.image !== checkpoint.image)
        return yield* Effect.fail(failure("stop_image_changed", "Running image changed after checkpoint. This attempt did not signal Stop; recovery review is required."))
    }
    yield* input.container.signal(15).pipe(Effect.mapError(() => failure("stop_signal_failed", "Compute stop is not confirmed. Retry Stop.")))
    // A monitor failure can accompany an intentional exit. Facts below decide.
    yield* input.container.monitor().pipe(Effect.timeout(Math.min(input.deadlineMs ?? stopBudget.observationMs, stopBudget.observationMs)), Effect.result)
  }
  const [stillRunning, info] = yield* Effect.all([input.container.running, input.container.inspect()], { concurrency: "unbounded" }).pipe(Effect.mapError(() => failure("stop_observation_failed", "Compute state is unavailable. Retry Stop.")))
  if (stillRunning || info !== null)
    return yield* Effect.fail(failure("stop_not_confirmed", "Compute is still stopping. Retry Stop."))
  const encoded = yield* input.journal.get(key)
  const proof = yield* Effect.try({ try: () => JSON.parse(encoded!) as Checkpoint, catch: () => failure("stop_checkpoint_invalid", "Stop checkpoint is unavailable. Retry Stop.") })
  const receipt: SandboxStopReceipt = { sandboxId: input.sandboxId, operationId: input.operationId, checkpointKind: proof.kind, checkpointId: proof.id, ...(proof.image === undefined ? {} : { checkpointImage: proof.image }), ...(proof.size === undefined ? {} : { checkpointSize: proof.size }), computeStopped: true }
  yield* input.journal.put(receiptKey, JSON.stringify(receipt))
  return receipt
}).pipe(Effect.timeout(input.deadlineMs ?? stopBudget.lifecycleMs), Effect.mapError(error => error instanceof HubTransportError ? error : new HubTransportError({ code: "stop_timeout", status: 503, message: "Stop is not confirmed. Retry Stop." })), Effect.tap(receipt => Metric.update(Metric.withAttributes(stopOutcomes, { outcome: validComputeAbsentReceipt(receipt, input.sandboxId, input.operationId) ? "compute-absent" : "stopped" }), 1)), Effect.tapError(error => Metric.update(Metric.withAttributes(stopOutcomes, { outcome: "unconfirmed" }), 1).pipe(Effect.andThen(Effect.logWarning("sh.sandbox_stop.unconfirmed").pipe(Effect.annotateLogs({ code: typeof error.code === "string" && /^[a-z_]{1,64}$/.test(error.code) ? error.code : "stop_unconfirmed", outcome: "unconfirmed" }))))), Effect.withSpan("sh.sandbox_stop"))
