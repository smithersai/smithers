/**
 * The leapfrog verifier: one active full verifier per line, tracking one
 * replaceable pending tip (the latest unsafe head). When idle it snapshots
 * that tip, asks the runner for a full deterministic measurement (the host
 * runs `Build.runWithEvidence`), checks `complete(p, current)`, and folds the
 * answer back: a complete proof promotes the safe head (`Verified`), an
 * attested red proof opens reconciliation (`Diverged`). Tips that land during
 * a run are never measured one by one: the next run takes the latest.
 *
 * @since 1.0.0
 */

import { Action, Flow, Interpreter } from "@smthrs/flow"
import { Node } from "@smthrs/plan"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import type { Answer, State, VerificationRecord } from "../chain/index.ts"
import { complete, currentFor, decodeStrict, Proof, requestMismatch, schedule } from "../chain/index.ts"
import { type Journal, Runner } from "../ports/index.ts"
import { acknowledge, applyEvent, commitStep, LineError, loadLine, pendingOf } from "./Line.ts"

/**
 * What one verification did.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Verification = Schema.Struct({
  outcome: Schema.Literals(["idle", "verified", "diverged", "denied", "stale"]),
  oid: Schema.NullOr(Schema.NonEmptyString),
  complete: Schema.Boolean,
  facts: Schema.Array(Schema.String)
})

/**
 * The decoded {@link Verification}.
 *
 * @category models
 * @since 1.0.0
 */
export type Verification = typeof Verification.Type

const decodeProof = decodeStrict(Proof)

const idle: Verification = { outcome: "idle", oid: null, complete: false, facts: [] }

const recordOf = (state: State, oid: string, reply: Answer): VerificationRecord | null => {
  const decoded = decodeProof(reply.payload)
  if (!decoded.ok) return null
  // The verifying oid is a spine entry: the reducer sets it from the spine and clears it when the spine is cut.
  const entry = state.spine.find((candidate) => candidate.oid === oid)!
  return {
    decisionId: entry.decision,
    oid,
    outcomes: decoded.value.rows.map((row) => ({ unit: row.unit, status: row.status, tries: [...row.tries] }))
  }
}

const outcomeOf = (facts: ReadonlyArray<string>): Verification["outcome"] =>
  facts.some((fact) => fact.startsWith("promoted:"))
    ? "verified"
    : facts.some((fact) => fact.startsWith("incident:"))
    ? "diverged"
    : facts.some((fact) => fact.startsWith("stale_reply:"))
    ? "stale"
    : "denied"

/**
 * Verify the line's latest unsafe head once, or report idle when there is nothing to verify.
 *
 * @category interpreters
 * @since 1.0.0
 * @throws {never}
 */
export const verifyOnce = (lineage: string): Effect.Effect<Verification, LineError, Journal | Runner> =>
  Effect.gen(function*() {
    const runner = yield* Runner
    let state = yield* loadLine(lineage)
    if (state.verifying === null) {
      const scheduled = schedule(state)
      if (scheduled.requests.length === 0) return idle
      yield* commitStep(state, { state: scheduled.state, requests: scheduled.requests, facts: ["scheduled"] })
      state = scheduled.state
    }
    const verifying = state.verifying!
    const entry = state.spine.find((candidate) => candidate.oid === verifying.oid)!
    // The measurement runs exactly as the reducer asked: a same-oid repair's request is fresh, a routine one is not.
    const [requested] = yield* pendingOf(lineage, ["measure"]).pipe(
      Effect.map((pending) => pending.filter((request) => request.key === verifying.key))
    )
    const asked = requested?.demand.kind === "measure" ? requested.demand : null
    const reply = yield* Effect.mapError(
      runner.measure(verifying.key, {
        kind: "measure",
        subject: verifying.subject,
        units: asked?.units ?? entry.units.map((unit) => unit.id),
        fresh: asked?.fresh ?? false
      }),
      (error) => new LineError({ reason: "port", lineage, detail: `runner:${error.reason}` })
    )
    // Commits kept arriving while the runner worked: the answer is folded into the latest state, whose reducer
    // still admits it only under the key it asked with.
    const latest = yield* loadLine(lineage)
    const decoded = decodeProof(reply.payload)
    // A proof of another revision, epoch or subject answers nothing: the reducer denies it, and it never teaches.
    const mismatch = decoded.ok && latest.verifying?.key === verifying.key
      ? requestMismatch(latest, verifying, decoded.value)
      : []
    const current = currentFor(latest, verifying.oid)
    const proved = decoded.ok && mismatch.length === 0 && current !== null && complete(decoded.value, current)
    const observed = yield* applyEvent(latest, { tag: "Observed", reply })
    yield* acknowledge(lineage, verifying.key)
    const outcome = mismatch.length > 0 ? "denied" : outcomeOf(observed.facts)
    const record = outcome === "stale" || mismatch.length > 0 ? null : recordOf(latest, verifying.oid, reply)
    // The outcome of every unit teaches the classifier; the reducer keeps only complete attributable labels.
    const learned = record === null
      ? observed
      : yield* applyEvent(observed.state, { tag: "Verified", record })
    return {
      outcome,
      oid: verifying.oid,
      complete: proved,
      facts: [...observed.facts, ...(learned === observed ? [] : learned.facts)]
    }
  })

/**
 * Run the verifier until it is idle or stops leapfrogging: after a promotion the reducer schedules the latest tip.
 *
 * @category interpreters
 * @since 1.0.0
 * @throws {never}
 */
export const leapfrog = (
  lineage: string,
  maxRuns = 64
): Effect.Effect<ReadonlyArray<Verification>, LineError, Journal | Runner> =>
  Effect.gen(function*() {
    const runs: Array<Verification> = []
    while (runs.length < maxRuns) {
      const run = yield* verifyOnce(lineage)
      if (run.outcome === "idle") break
      runs.push(run)
      if (run.outcome !== "verified") break
    }
    return runs
  })

/**
 * One active verifier per line: a kick while a line's verifier runs marks it pending, and the running verifier
 * takes the latest tip once more before it stops.
 *
 * @category interpreters
 * @since 1.0.0
 */
export interface Verifier {
  readonly kick: (lineage: string) => Effect.Effect<ReadonlyArray<Verification>, LineError, Journal | Runner>
  readonly active: (lineage: string) => boolean
}

/**
 * A verifier that runs at most one leapfrog loop per line.
 *
 * @category constructors
 * @since 1.0.0
 * @throws {never}
 */
export const makeVerifier = (): Verifier => {
  const running = new Set<string>()
  const pending = new Set<string>()
  const kick = (lineage: string) =>
    Effect.gen(function*() {
      if (running.has(lineage)) {
        pending.add(lineage)
        return []
      }
      running.add(lineage)
      const runs: Array<Verification> = []
      do {
        pending.delete(lineage)
        runs.push(...(yield* leapfrog(lineage)))
      } while (pending.has(lineage))
      return runs
    }).pipe(Effect.ensuring(Effect.sync(() => running.delete(lineage))))
  return { kick, active: (lineage) => running.has(lineage) }
}

/**
 * The durable step verifying one line.
 *
 * @category flows
 * @since 1.0.0
 */
export const VerifyStep = Action.make("ci/l1/VerifyStep", {
  payload: { lineage: Schema.NonEmptyString, run: Schema.Int },
  success: Schema.Array(Verification),
  error: Schema.String
})

/**
 * The durable flow verifying one line's latest unsafe head; `run` names one verification round of the line.
 *
 * @category flows
 * @since 1.0.0
 */
export const VerifyFlow = Flow.make("ci/l1/verify", {
  description: "Verify the latest unsafe head of one line and promote its safe head.",
  modelInvocable: false,
  payload: { lineage: Schema.NonEmptyString, run: Schema.Int },
  success: Schema.Array(Verification),
  error: Schema.String,
  body: Node.capture({}, (payload) => VerifyStep.call(payload))
})

/**
 * Registers {@link VerifyFlow} with the host's flow engine over the journal and runner ports.
 *
 * @category layers
 * @since 1.0.0
 */
export const layer = Interpreter.layerWithImplementations(
  VerifyFlow,
  VerifyStep.toLayer(({ lineage }) => Effect.mapError(leapfrog(lineage), (error) => `${error.reason}:${error.detail}`))
)
