/**
 * The read model of a local line, projected from its Layer 1 state and the records the local host keeps beside it.
 * Every value comes from a committed record: a revision without a recorded decision is not shown, a check without a
 * proof is pending, and a safe head is shown only with the proof that made it one.
 *
 * @since 1.0.0
 */

import type { Decision as CoreDecision, State } from "../chain/index.ts"
import { requiredOf } from "../chain/index.ts"
import { emptyLedger, usage } from "../factory/Budget.ts"
import { health } from "../factory/CacheControl.ts"
import type { View } from "../factory/Commands.ts"
import { eligibility } from "../factory/Eligibility.ts"
import type { SettingsRecord } from "../factory/Preferences.ts"
import { decisionView, paceView, providerView, statusView } from "../factory/Projection.ts"
import { nextMode } from "../factory/Schedule.ts"
import { localSettlement } from "../factory/Settlement.ts"
import { checkOf, repairsOf, signalsOf, silenceMetas, silencesOf } from "./LocalRecords.ts"
import { emptyFacts, type HostFacts, type Measurement } from "./LocalStore.ts"
import type { Check, Counts, Issue, Proof, Revision, Status } from "./Wire.ts"

const HOUR_MS = 3_600_000

/**
 * One recorded decision: the Layer 1 record, when it was made, and whether it came from folding history.
 *
 * @category models
 * @since 1.0.0
 */
export interface DecisionRecord {
  readonly decision: CoreDecision
  readonly at: number
  readonly history: boolean
}

/**
 * Everything a local view is projected from.
 *
 * @category models
 * @since 1.0.0
 */
export interface ViewInput {
  readonly state: State
  /** Recorded decisions, by revision. */
  readonly decisions: ReadonlyMap<string, DecisionRecord>
  /** Every measurement the host kept, oldest first. */
  readonly measurements: ReadonlyArray<Measurement>
  /** The host's facts beside Layer 1: incidents, silences and signal times. */
  readonly facts?: HostFacts
  readonly settings: SettingsRecord
  readonly attachedAt: number | null
  readonly detached: boolean
  readonly sync: Status["sync"]
  readonly blockers: ReadonlyArray<Issue>
  readonly updatedAt: number
  readonly now: number
}

const eligibilityOf = (input: ViewInput) =>
  eligibility({
    preferences: input.settings,
    stage: "unsafe",
    frontier: [],
    psi: 0,
    modelValid: true,
    modelStale: false,
    activeIncident: input.state.incident !== null,
    killSwitch: false,
    stratumCertified: true
  })

const clip = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max - 1)}…`)

const countsOf = (required: number, measurement: Measurement | null): Counts =>
  measurement?.proof.counts ?? { required, passedFresh: 0, reused: 0, failed: 0, incomplete: required }

/** The measurements of the line: the latest of each revision, and the latest complete one Layer 1 never revoked. */
interface Measured {
  readonly latest: ReadonlyMap<string, Measurement>
  readonly proved: ReadonlyMap<string, Measurement>
}

const measuredOf = (input: ViewInput): Measured => {
  const revoked = new Set(input.state.revoked)
  const epoch = input.state.epoch
  const latest = new Map<string, Measurement>()
  const proved = new Map<string, Measurement>()
  for (const measurement of input.measurements) {
    if (measurement.proof.epoch !== epoch) continue
    latest.set(measurement.oid, measurement)
    if (measurement.complete && !revoked.has(measurement.proof.id)) proved.set(measurement.oid, measurement)
    else if (revoked.has(measurement.proof.id)) proved.delete(measurement.oid)
  }
  // A revision whose latest measurement failed is not shown verified by an older one.
  for (const [oid, measurement] of latest) if (!measurement.complete) proved.delete(oid)
  return { latest, proved }
}

const revisionOf = (
  input: ViewInput,
  measured: Measured,
  entry: State["spine"][number],
  record: DecisionRecord,
  elig: ReturnType<typeof eligibilityOf>
): Revision => {
  const { state } = input
  const proved = measured.proved.get(entry.oid) ?? null
  const latest = proved ?? measured.latest.get(entry.oid) ?? null
  const proof: Proof | null = proved?.proof ?? null
  const required = requiredOf(entry.obligations)
  const verification: Revision["verification"] = proof !== null
    ? "verified"
    : state.verifying?.oid === entry.oid
    ? "running"
    : latest !== null
    ? "failed"
    : "not_requested"
  const checks: ReadonlyArray<Check> = required.map((obligation) => checkOf(obligation, latest))
  return {
    oid: entry.oid,
    epoch: state.epoch,
    stepId: record.decision.stepId,
    parents: [...entry.parents],
    originalDecision: decisionView({
      decision: record.decision,
      at: record.at,
      unrun: undefined,
      eligibility: elig,
      selected: record.decision.scores.length,
      blocked: required.some((obligation) => obligation.blocker !== null),
      held: false,
      history: record.history
    }),
    verification,
    proof,
    includedIn: null,
    counts: countsOf(required.length, latest),
    // Every check: `inspect` pages them, so a cut here would hide every page after the first.
    checks: { items: checks, next: null, asOf: 0 },
    blockers: required.flatMap((obligation) =>
      obligation.blocker === null
        ? []
        : [{ code: "blocked_check", message: clip(obligation.blocker, 512), remedy: "Install what the check needs." }]
    ),
    repair: null,
    replacement: null,
    reproduceCmd: `smithers-ci verify ${entry.oid} --wait`
  }
}

/**
 * The read model of a local line.
 *
 * @category projections
 * @since 1.0.0
 * @throws {never}
 */
export const viewOf = (input: ViewInput): View => {
  const { state, settings, now } = input
  const facts = input.facts ?? emptyFacts(now)
  const measured = measuredOf(input)
  const elig = eligibilityOf(input)
  const mode = nextMode({ active: false, since: null }, {
    preferences: settings,
    eligible: elig.omit,
    repairActive: state.incident !== null,
    reviewAvailable: false,
    ready: 0,
    pressure: 0,
    now,
    tickMs: 1000
  })
  const signals = signalsOf(state, facts, now)
  // The safe head is shown by the very proof that promoted it, from whatever epoch, while that proof is not revoked: a
  // replacement that kept the safe head moves the epoch, never the head's proof.
  const safeHead = state.safeHead
  const safeProof = safeHead === null || state.revoked.includes(safeHead.proof)
    ? null
    : input.measurements.findLast((m) => m.complete && m.oid === safeHead.oid && m.proof.id === safeHead.proof)
      ?.proof ??
      null
  const status = statusView(state, {
    rev: settings.rev,
    seq: 0,
    scopes: [],
    detached: input.detached,
    offline: false,
    sync: input.sync,
    safeProof,
    github: providerView(localSettlement(), null),
    lockSince: null,
    pace: paceView({
      mode,
      eligibility: elig,
      usage: usage(emptyLedger(), now, settings.budgetMinutes),
      budgetMinutes: settings.budgetMinutes,
      ready: 0,
      model: null,
      nextAudit: input.attachedAt === null ? null : input.attachedAt + settings.coldHours * HOUR_MS
    }),
    cacheHealth: health(
      state,
      silenceMetas(facts, state, now),
      signals.map((signal) => ({
        at: Date.parse(signal.at),
        severity: signal.severity,
        disposition: signal.severity === "non_catastrophic" ? signal.disposition : null
      })),
      now
    ),
    blockers: input.blockers,
    updatedAt: input.updatedAt
  })
  const { rev: _rev, seq: _seq, scopes: _scopes, ...rest } = status
  const revisions = state.spine.flatMap((entry) => {
    const record = input.decisions.get(entry.oid)
    return record === undefined ? [] : [revisionOf(input, measured, entry, record, elig)]
  })
  return {
    status: rest,
    revisions,
    queue: [],
    repairs: repairsOf(state, facts),
    signals,
    silences: silencesOf(facts, state, now)
  }
}
