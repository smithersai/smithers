/**
 * The universal reconciliation interpreter and the sole caller of
 * `ManagedRefs.acquire`, `replace` and `release`.
 *
 * It answers the reducer's requests of an open incident in order: bisection,
 * audit, reproduction, control and cold probes run through the runner port
 * without holding the lock; only then is the fenced lease acquired, the
 * managed ref replaced in one transaction, and the lease released. Arrivals
 * after the first invalidated capture are held by the reducer and derived
 * here, one at a time, after the incident closes: each leaves the queue only
 * in the very step that records its disposition (its derivation, or its
 * refusal), so a crash mid-drain keeps every held commit not yet disposed. A
 * crash anywhere resumes from the outbox: an intent the ref authority already
 * applied answers with its recorded receipt and is never applied twice.
 *
 * A sync incident rejoins the line to its upstream at the incident's anchor:
 * its replacement drops the line's own commits above the anchor, which the
 * upstream already holds, and the host folds the upstream's commits after it.
 *
 * @since 1.0.0
 */

import { Action, Flow, Interpreter } from "@smthrs/flow"
import { Node } from "@smthrs/plan"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import type { CoreEvent, Demand, LineInit, Requested, State } from "../chain/index.ts"
import { answer, disposeHeld, dropsOf, lineageOf, nextHeld } from "../chain/index.ts"
import { type Journal, ManagedRefs, type ManagedRefsError, type Observation, Runner } from "../ports/index.ts"
import { requireQuarantined } from "./CacheFlow.ts"
import { deriveCommit, type Derived, LineInitSchema } from "./DeriveFlow.ts"
import { acknowledge, applyEvent, commitStep, LineError, loadLine, pendingOf } from "./Line.ts"

/**
 * The demand kinds this interpreter answers.
 *
 * @category constants
 * @since 1.0.0
 */
export const REPAIR_KINDS = ["probe", "acquire", "replace", "release"] as const

/**
 * What one repair run did.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Repaired = Schema.Struct({
  steps: Schema.Int,
  facts: Schema.Array(Schema.String),
  open: Schema.Boolean,
  drained: Schema.Array(Schema.Struct({ oid: Schema.NonEmptyString, tag: Schema.Literals(["accepted", "refused"]) }))
})

/**
 * The decoded {@link Repaired}.
 *
 * @category models
 * @since 1.0.0
 */
export type Repaired = typeof Repaired.Type

/**
 * The host's identity when it answers a replacement conflict, and the most steps one run takes.
 *
 * @category models
 * @since 1.0.0
 */
export interface RepairOptions {
  readonly issuer: string
  readonly maxSteps?: number
}

type Env = Journal | Runner | ManagedRefs

const portError = (lineage: string, port: string, reason: string) =>
  new LineError({ reason: "port", lineage, detail: `${port}:${reason}` })

// The event a ref operation's failure leaves for the reducer: a lost lease is reported, a conflict is answered.
const refusalEvent = (
  state: State,
  request: Requested,
  error: ManagedRefsError,
  issuer: string
): CoreEvent | null => {
  const lock = state.headLock
  if (lock === null) return null
  if (error.reason === "lease_expired" || error.reason === "stale_fence") return { tag: "Lease", op: "lost", lock }
  if (error.reason === "conflict" && request.demand.kind === "replace") {
    // A textual conflict freezes the original tip: it is blocked whole, never partly replayed.
    return { tag: "Observed", reply: answer(request.key, state.incident!.id, issuer, { conflict: [lock.expected] }) }
  }
  return null
}

const refOperation = (
  state: State,
  request: Requested,
  demand: Extract<Demand, { readonly kind: "acquire" | "replace" | "release" }>
): Effect.Effect<CoreEvent, ManagedRefsError, ManagedRefs> =>
  Effect.gen(function*() {
    const refs = yield* ManagedRefs
    const incident = state.incident!
    if (demand.kind === "acquire") {
      const lock = yield* refs.acquire({
        intent: demand.intent,
        expected: state.unsafeHead!,
        fence: state.lastFence + 1,
        generation: state.generation,
        incident: incident.id,
        epoch: state.epoch
      })
      return { tag: "Lease", op: "acquired", lock }
    }
    const lock = state.headLock!
    if (demand.kind === "release") {
      yield* refs.release(lock)
      return { tag: "Lease", op: "released", lock }
    }
    // A blamed culprit, or a withdrawn pull request's commits, leave the line; a sync rejoin drops every commit of the
    // line above its anchor, each one the upstream already holds.
    const dropped = incident.trigger === "sync" ? incident.spine.slice(1) : dropsOf(incident)
    const replacement = yield* refs.replace(lock, demand.intent, dropped)
    return {
      tag: "Replaced",
      fence: lock.fence,
      intent: demand.intent,
      receipt: replacement.receipt,
      survivors: [...replacement.survivors],
      dropped: [...replacement.dropped]
    }
  })

/**
 * Answer the line's oldest reconciliation request, or report `null` when none is pending.
 *
 * @category interpreters
 * @since 1.0.0
 * @throws {never}
 */
export const repairStep = (
  lineage: string,
  options: RepairOptions
): Effect.Effect<ReadonlyArray<string> | null, LineError, Env> =>
  Effect.gen(function*() {
    const [request] = yield* pendingOf(lineage, REPAIR_KINDS)
    if (request === undefined) return null
    const state = yield* loadLine(lineage)
    const demand = request.demand
    let event: CoreEvent | null
    if (demand.kind === "probe") {
      const runner = yield* Runner
      const reply = yield* Effect.mapError(runner.probe(request.key, demand), (e) =>
        portError(lineage, "runner", e.reason))
      event = { tag: "Observed", reply }
    } else {
      const ref = demand as Extract<Demand, { readonly kind: "acquire" | "replace" | "release" }>
      const outcome = yield* Effect.result(refOperation(state, request, ref))
      event = outcome._tag === "Success"
        ? outcome.success
        : refusalEvent(state, request, outcome.failure, options.issuer)
      if (outcome._tag === "Failure" && event === null) {
        // The authority refused without losing the lease (unavailable, a stale expectation): the request stays.
        const fact = `ref_refused:${demand.kind}:${outcome.failure.reason}`
        const latest = yield* loadLine(lineage)
        yield* commitStep(latest, { state: latest, requests: [], facts: [fact] })
        return [fact]
      }
    }
    // Arrivals may have been held while the port worked: fold the answer into the latest state.
    const transition = yield* applyEvent(yield* loadLine(lineage), event!)
    yield* acknowledge(lineage, request.key)
    return transition.facts
  })

/**
 * Drive an incident until no reconciliation request is pending, then derive the held arrivals in order.
 *
 * @category interpreters
 * @since 1.0.0
 * @throws {never}
 */
export const repair = (
  init: LineInit,
  options: RepairOptions
): Effect.Effect<Repaired, LineError, Env | Observation> =>
  Effect.gen(function*() {
    const lineage = lineageOf(init.tenant, init.repo, init.line)
    // No probe or ref operation runs on a cache whose quarantine is not yet acknowledged.
    yield* requireQuarantined(lineage)
    const maxSteps = options.maxSteps ?? 256
    const facts: Array<string> = []
    let steps = 0
    while (steps < maxSteps) {
      const step = yield* repairStep(lineage, options)
      if (step === null) break
      steps++
      facts.push(...step)
      if (step.some((fact) => fact.startsWith("ref_refused:"))) break
    }
    const derived: Array<{ readonly oid: string; readonly tag: Derived["tag"] }> = []
    // One held commit at a time, oldest first: an accepted derivation removes it in the step it commits, and a
    // refused one is disposed of in its own step, so the queue never loses a commit before its disposition is durable.
    while (derived.length < maxSteps) {
      const commit = nextHeld(yield* loadLine(lineage))
      if (commit === null) break
      const result = yield* deriveCommit(init, commit)
      const latest = yield* loadLine(lineage)
      if (latest.held.some((held) => held.oid === commit.oid)) {
        yield* commitStep(latest, {
          state: disposeHeld(latest, commit.oid),
          requests: [],
          facts: [`held_disposed:${commit.oid}:${result.reason ?? result.tag}`]
        })
      }
      derived.push({ oid: commit.oid, tag: result.tag })
    }
    const after = yield* loadLine(lineage)
    return { steps, facts, open: after.incident !== null, drained: derived }
  })

/**
 * The durable step repairing one line.
 *
 * @category flows
 * @since 1.0.0
 */
export const RepairStep = Action.make("ci/l1/RepairStep", {
  payload: { line: LineInitSchema, issuer: Schema.NonEmptyString, incident: Schema.NonEmptyString },
  success: Repaired,
  error: Schema.String
})

/**
 * The durable flow reconciling one incident of one line.
 *
 * @category flows
 * @since 1.0.0
 */
export const RepairFlow = Flow.make("ci/l1/repair", {
  description: "Reconcile one incident of one line: bisect, lock the managed head, replace it and release.",
  modelInvocable: false,
  payload: { line: LineInitSchema, issuer: Schema.NonEmptyString, incident: Schema.NonEmptyString },
  success: Repaired,
  error: Schema.String,
  body: Node.capture({}, (payload) => RepairStep.call(payload))
})

/**
 * Registers {@link RepairFlow} with the host's flow engine over the journal, runner, ref and observation ports.
 *
 * @category layers
 * @since 1.0.0
 */
export const layer = Interpreter.layerWithImplementations(
  RepairFlow,
  RepairStep.toLayer(({ issuer, line }) =>
    Effect.mapError(repair(line, { issuer }), (error) => `${error.reason}:${error.detail}`)
  )
)
