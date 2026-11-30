/** Stop orchestration uses opaque checkpoint receipts and the provider's own
 * lifecycle operations. A failed checkpoint never signals the container. */
import { Effect, Metric } from "effect"
import { HubTransportError } from "../src/protocol/Errors.ts"
import { stopBudget, validStopReceipt, type SandboxStopReceipt } from "./SandboxStop.ts"
export interface StopJournal {
  readonly get: (key: string) => Effect.Effect<string | null>
  readonly put: (key: string, value: string) => Effect.Effect<void>
}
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
  readonly deadlineMs?: number
}) => Effect.gen(function* () {
  const failure = (code: string, message: string) => new HubTransportError({ code, message, status: 503 })
  const key = "terminal-stop/checkpoint/" + input.operationId
  const prior = yield* input.journal.get(key)
  let checkpoint = prior === null ? undefined : yield* Effect.try({
    try: () => JSON.parse(prior) as Checkpoint & {
      sandboxId: string
      operationId: string
    }, catch: () => failure("stop_checkpoint_invalid", "Stop checkpoint is unavailable. Retry Stop.")
  })
  if (checkpoint && (checkpoint.sandboxId !== input.sandboxId || checkpoint.operationId !== input.operationId))
    return yield* Effect.fail(failure("stop_identity_conflict", "Stop request changed."))
  yield* input.quiesce.pipe(Effect.mapError(() => failure("stop_quiesce_timeout", "Terminal could not quiesce. Retry Stop.")))
  const running = yield* input.container.running.pipe(Effect.mapError(() => failure("stop_observation_failed", "Compute state is unavailable. Retry Stop.")))
  if (!running && !checkpoint) {
    const unavailable = yield* input.container.inspect().pipe(Effect.mapError(() => failure("stop_observation_failed", "Compute state is unavailable. Retry Stop.")))
    if (unavailable !== null)
      return yield* Effect.fail(failure("stop_not_confirmed", "Compute absence is not confirmed. Retry Stop."))
  }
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
  yield* input.journal.put("terminal-stop/receipt/" + input.operationId, JSON.stringify(receipt))
  return receipt
}).pipe(Effect.timeout(input.deadlineMs ?? stopBudget.lifecycleMs), Effect.mapError(error => error instanceof HubTransportError ? error : new HubTransportError({ code: "stop_timeout", status: 503, message: "Stop is not confirmed. Retry Stop." })), Effect.tap(() => Metric.update(Metric.withAttributes(stopOutcomes, { outcome: "stopped" }), 1)), Effect.tapError(error => Metric.update(Metric.withAttributes(stopOutcomes, { outcome: "unconfirmed" }), 1).pipe(Effect.andThen(Effect.logWarning("sh.sandbox_stop.unconfirmed").pipe(Effect.annotateLogs({ code: typeof error.code === "string" && /^[a-z_]{1,64}$/.test(error.code) ? error.code : "stop_unconfirmed", outcome: "unconfirmed" }))))), Effect.withSpan("sh.sandbox_stop"))
