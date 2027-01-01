/**
 * Control ownership admission before the native engine takes an execution.
 * @since 1.0.0
 */

import { HostLiveness } from "@smthrs/platform-node"

import { RunState } from "@smthrs/engine-store/RunState"
import { Ownership, RunStore } from "@smthrs/run-store"
import { Cause, Clock, Duration, Effect, Option, Schema } from "effect"

interface Options {
  readonly runs: RunStore.Service
  readonly engineRuns?: RunStore.Service | undefined
  readonly joining?: ((parent: string, child: string) => boolean) | undefined
  readonly canRetryReleased?: ((executionId: string, ancestorId: string) => Effect.Effect<boolean, unknown>) | undefined
  readonly claimant: Ownership.OwnerId
  readonly isAlive?: Ownership.LivenessCheck | undefined
}

const ParkedOwner = Schema.Struct({ parkedBy: Schema.optionalKey(Schema.String), updatedAt: Schema.Number })
const decodeCode = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ executionDigest: Schema.optionalKey(Schema.String) }))
)
const decodeState = Schema.decodeUnknownEffect(Schema.fromJsonString(RunState))
const decodePark = Schema.decodeUnknownOption(Schema.fromJsonString(ParkedOwner))
const decodeOwner = Schema.decodeUnknownOption(Schema.fromJsonString(Ownership.OwnerId))

// A store error can contain private state and SQL. Only emit its stable code.
const admissionReason = (cause: Cause.Cause<unknown>) => {
  if (Cause.hasDies(cause)) return "defect"
  const error = Option.getOrUndefined(Cause.findErrorOption(cause))
  return error instanceof RunStore.RunStoreError ? error.code : "failure"
}

/**
 * A released engine row does not release its separate control claim.
 * Read that claim before engine recovery; the control runtime still performs
 * the authoritative fenced takeover when the handler enters.
 * @since 1.0.0
 * @private
 */
export const make =
  ({ runs, engineRuns, claimant, canRetryReleased, joining, isAlive = HostLiveness.sameHostPidProbe }: Options) =>
  (runId: string): Effect.Effect<boolean> =>
    Effect.gen(function*() {
      const readRow = (store: RunStore.Service, id: string) =>
        store.get(id).pipe(
          Effect.catch((error) => error.code === "not_found_row" ? Effect.succeed(undefined) : Effect.fail(error))
        )
      const sameProcess = (owner: Ownership.OwnerId) => owner.hostId === claimant.hostId && owner.pid === claimant.pid
      const nowMs = yield* Clock.currentTimeMillis
      const stale = (at: number | null) => at !== null && at < nowMs - Duration.toMillis(Ownership.heartbeatStaleAfter)
      const admitsRunning = (row: RunStore.RunRow) =>
        Effect.gen(function*() {
          if (row.status !== "running") return true
          if (row.owner === null) return false
          if (sameProcess(row.owner)) return true
          if (!stale(row.heartbeatAtMs)) return false
          return !(yield* isAlive(row.owner, { claimant, heartbeatAtMs: row.heartbeatAtMs, nowMs }))
        })
      const exact = yield* readRow(runs, runId)
      // Ownership recovery is not permission to repeat a released root's
      // unfinished effects. Roots use the same keyed/explicit-grant policy.
      if (exact !== undefined) {
        if (!(yield* admitsRunning(exact))) return false
        if (engineRuns === undefined) return true
        const native = yield* readRow(engineRuns, runId)
        if (native === undefined || native.cancelRequestedAtMs !== null || native.status !== "suspended") return true
        const state = yield* decodeState(native.stateJson)
        if (state.cancellation !== undefined || state.result !== undefined) return true
        return yield* canRetryReleased?.(runId, runId) ?? Effect.succeed(false)
      }
      if (engineRuns === undefined) return true
      let native = yield* engineRuns.get(runId)
      if (native.cancelRequestedAtMs !== null) return true
      let state = yield* decodeState(native.stateJson)
      if (state.cancellation !== undefined) return true
      const joinedParent = native.status === "running" && state.onParentExit === "cancel"
        ? state.parentExecutionId
        : undefined
      const released = native.status === "suspended" && state.result === undefined
      const seen = new Set([runId])
      let linked = true
      for (;;) {
        const parent = state.parentExecutionId ?? native.parentRunId
        if (parent === undefined || parent === null) {
          return released ? yield* canRetryReleased?.(runId, runId) ?? Effect.succeed(false) : true
        }
        if (seen.has(parent)) return false
        seen.add(parent)
        // During takeover a parent's request can be durable before it has
        // cascaded. Keep linked children out of their bodies until their own
        // request admits cleanup above. Fork ancestry alone never cascades.
        linked = linked && state.parentExecutionId !== undefined
        const ancestor = yield* readRow(engineRuns, parent)
        if (linked && ancestor && (ancestor.cancelRequestedAtMs !== null || ancestor.status === "cancelled")) {
          return false
        }
        const control = yield* readRow(runs, parent)
        if (control !== undefined) {
          // An adopted module retains the original adapter tag for replay. Its
          // new body can issue a different child at the same call site. A stale
          // heartbeat alone must not run the old input through the new handler.
          // Rejoining that exact child still goes through all ownership checks.
          if (joinedParent !== undefined && native.runId !== runId && state.flowName.startsWith("registry/entry/")) {
            const summary = yield* decodeCode(control.stateJson)
            if (
              summary.executionDigest !== undefined &&
              !state.flowName.startsWith(`registry/entry/${summary.executionDigest}/`) &&
              !joining?.(joinedParent, runId)
            ) return false
          }
          if (control.status !== "suspended") {
            if (!(yield* admitsRunning(control))) return false
            return released ? yield* canRetryReleased?.(runId, parent) ?? Effect.succeed(false) : true
          }
          const park = Option.getOrUndefined(decodePark(control.stateJson))
          if (park?.parkedBy === undefined) return false
          const owner = Option.getOrUndefined(decodeOwner(park.parkedBy))
          if (owner === undefined) return false
          // A lease interruption releases the child, not its external effect.
          // The release policy admits keyed effects; unfinished unkeyed effects
          // still require explicit resume, even after owner death.
          if (sameProcess(owner)) {
            return released
              ? yield* canRetryReleased?.(runId, parent) ?? Effect.succeed(false)
              : true
          }
          // A remote process table cannot prove a parked host dead.
          if (owner.hostId !== claimant.hostId || !stale(park.updatedAt)) return false
          if (yield* isAlive(owner, { claimant, heartbeatAtMs: park.updatedAt, nowMs })) return false
          return released ? yield* canRetryReleased?.(runId, parent) ?? Effect.succeed(false) : true
        }
        if (ancestor === undefined) return false
        native = ancestor
        state = yield* decodeState(native.stateJson)
      }
    }).pipe(Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning("Control ownership admission failed; leaving the execution parked", {
          runId,
          reason: admissionReason(cause)
        }).pipe(
          Effect.as(false)
        )
    ))
