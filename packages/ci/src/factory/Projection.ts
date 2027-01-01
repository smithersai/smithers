/**
 * Projections from Layer 1 state and Layer 2 records into the wire contract. Every client shows these same values,
 * so the words and counts a person reads on any surface agree.
 *
 * Counts stay honest: `passedFresh`, `reused`, `failed` and `incomplete` are never merged, and an `UNRUN` revision
 * has no counts of its own, only the group tip it is included in.
 *
 * @since 1.0.0
 */

import type { Scope } from "../api/Schema.ts"
import type { ApprovedGroup, CacheHealth, Counts, Decision, Issue, Pace, Proof, Provider, Status } from "../api/Wire.ts"
import type { Decision as CoreDecision } from "../chain/ModelCore.ts"
import type { Proof as CoreProof } from "../chain/ModelProof.ts"
import type { State } from "../chain/ModelState.ts"
import type { Usage } from "./Budget.ts"
import type { Eligibility } from "./Eligibility.ts"
import type { GroupRecord, Mode } from "./Schedule.ts"
import type { SettlementState } from "./Settlement.ts"
import { isoTime } from "./Time.ts"

/**
 * Check counts from Layer 1 result rows; skipped and cancelled checks are incomplete.
 *
 * @category projections
 * @since 1.0.0
 * @throws {never}
 */
export const countsOf = (results: ReadonlyArray<{ readonly status: string }>): Counts => {
  const count = (status: string): number => results.filter((r) => r.status === status).length
  const passedFresh = count("passed_fresh")
  const reused = count("reused")
  const failed = count("failed")
  return {
    required: results.length,
    passedFresh,
    reused,
    failed,
    incomplete: results.length - passedFresh - reused - failed
  }
}

/**
 * A Layer 1 proof on the wire. A cold proof executed everything fresh, so it never counts reuse.
 *
 * @category projections
 * @since 1.0.0
 * @throws {never}
 */
export const proofView = (proof: CoreProof, verifiedAt: number, cold: boolean): Proof => ({
  id: proof.id,
  oid: proof.subject.oid,
  epoch: proof.subject.epoch,
  plan: proof.subject.plan,
  verifiedAt: isoTime(verifiedAt),
  cold,
  counts: countsOf(proof.rows)
})

/**
 * An approved group on the wire.
 *
 * @category projections
 * @since 1.0.0
 * @throws {never}
 */
export const groupView = (group: GroupRecord): ApprovedGroup => ({
  id: group.id,
  tip: group.tip,
  at: isoTime(group.at),
  width: group.members.length,
  depth: group.depth,
  upperRiskPpm: group.upperRiskPpm,
  review: "allow",
  reason: group.reason,
  estimatedMs: group.savedMs,
  model: group.model
})

/**
 * What Layer 2 knows about one decision besides Layer 1's record of it.
 *
 * @category models
 * @since 1.0.0
 */
export interface DecisionFacts {
  readonly decision: CoreDecision
  readonly at: number
  readonly unrun: { readonly group: GroupRecord; readonly pr: number } | undefined
  readonly eligibility: Eligibility
  readonly selected: number
  readonly blocked: boolean
  readonly held: boolean
  readonly history: boolean
}

type FullReason = Extract<Decision, { readonly kind: "full_only" }>["reason"]

const FULL_REASONS: Readonly<Record<Eligibility["reason"], FullReason>> = {
  eligible: "ordinary",
  full_by_preference: "ordinary",
  release: "ordinary",
  kill_switch: "unavailable",
  invalid_model: "unavailable",
  stale_model: "unavailable",
  active_incident: "unavailable",
  drift: "drift_fail_open",
  uncertified_stratum: "unavailable",
  calibration_learning: "calibration_learning"
}

const ABSTAINED: Readonly<Record<string, Extract<Decision, { readonly kind: "abstained" }>["reason"]>> = {
  missing_diff: "missing_diff",
  malformed_signals: "corrupt_model"
}

const FULL_ABSTAIN: Readonly<Record<string, FullReason>> = {
  protected_change: "protected",
  stale: "unavailable",
  drift: "drift_fail_open",
  low_support: "calibration_learning"
}

/**
 * The original decision of a revision on the wire.
 *
 * @category projections
 * @since 1.0.0
 * @throws {never}
 */
export const decisionView = (facts: DecisionFacts): Decision => {
  const core = facts.decision
  const base = { id: core.id, stepId: core.stepId, epoch: core.epoch, at: isoTime(facts.at) }
  const total = core.scores.length
  if (facts.unrun !== undefined) {
    return {
      ...base,
      kind: "unrun_ultra",
      group: groupView(facts.unrun.group),
      model: core.generation,
      why: `UNRUN · Ultra-Fast Mode · group tip ${facts.unrun.group.tip.slice(0, 8)}`
    }
  }
  if (facts.blocked) {
    return { ...base, kind: "abstained", reason: "blocked", model: null, why: "A required check is blocked" }
  }
  // `missing` names the signals the analysis could not give (`unit:signal`), never a check: every check still runs.
  if (core.missing.length > 0) {
    return {
      ...base,
      kind: "abstained",
      reason: "missing_signals",
      model: null,
      why: "Prioritizing all checks · missing signals"
    }
  }
  const abstained = core.abstain === null ? undefined : ABSTAINED[core.abstain]
  if (abstained !== undefined) return { ...base, kind: "abstained", reason: abstained, model: null, why: core.abstain! }
  const full = (reason: FullReason, why: string): Decision => ({
    ...base,
    kind: "full_only",
    reason,
    model: core.generation,
    why
  })
  if (core.abstain !== null) return full(FULL_ABSTAIN[core.abstain] ?? "unavailable", core.abstain)
  if (facts.held) return full("held", "Held while the head is locked")
  if (facts.history) return full("history", "Learned from history")
  if (!facts.eligibility.omit) return full(FULL_REASONS[facts.eligibility.reason], facts.eligibility.message)
  if (facts.selected <= 0 || facts.selected >= total) return full("ordinary", "All checks run early")
  return {
    ...base,
    kind: "early_dispatched",
    selected: facts.selected,
    total,
    model: core.generation,
    why: `${facts.selected}/${total} selected · ${total - facts.selected} not run early`
  }
}

/**
 * Settlement on the wire.
 *
 * @category projections
 * @since 1.0.0
 * @throws {never}
 */
export const providerView = (settlement: SettlementState, observedAt: number | null): Provider => ({
  state: settlement.state,
  actual: settlement.actual,
  target: settlement.target,
  observedAt: observedAt === null ? null : isoTime(observedAt),
  reason: settlement.reason
})

/**
 * The pace panel on the wire.
 *
 * @category projections
 * @since 1.0.0
 * @throws {never}
 */
export const paceView = (input: {
  readonly mode: Mode
  readonly eligibility: Eligibility
  readonly usage: Usage
  readonly budgetMinutes: number | null
  readonly ready: number
  readonly model: string | null
  readonly nextAudit: number | null
}): Pace => ({
  state: input.mode.pace,
  reason: input.mode.reason,
  usedMs: input.usage.usedMs,
  reservedMs: input.usage.reservedMs,
  budgetMinutes: input.budgetMinutes,
  ready: input.ready,
  confidenceBps: input.eligibility.confidenceBps,
  effectiveBps: input.eligibility.effectiveBps,
  support: input.eligibility.support,
  supportRequired: input.eligibility.supportRequired,
  model: input.model,
  nextAudit: input.nextAudit === null ? null : isoTime(input.nextAudit)
})

/**
 * Everything the status needs besides Layer 1 state.
 *
 * @category models
 * @since 1.0.0
 */
export interface StatusFacts {
  readonly rev: number
  readonly seq: number
  readonly scopes: ReadonlyArray<Scope>
  readonly detached: boolean
  readonly offline: boolean
  readonly sync: Status["sync"]
  readonly safeProof: Proof | null
  readonly github: Provider
  readonly lockSince: number | null
  readonly pace: Pace
  readonly cacheHealth: CacheHealth
  readonly blockers: ReadonlyArray<Issue>
  readonly updatedAt: number
}

const phaseOf = (state: State, facts: StatusFacts): Status["phase"] => {
  if (facts.detached) return "detached"
  if (facts.offline) return "offline"
  if (state.incident !== null || state.headLock !== null) return "repairing"
  if (state.spine.length === 0) return "empty"
  if (facts.sync.total !== null && facts.sync.done < facts.sync.total) return "syncing"
  if (facts.blockers.length > 0 && facts.safeProof === null) return "blocked"
  return "live"
}

/**
 * The status of a line: its three positions, pace, cache health and blockers.
 *
 * @category projections
 * @since 1.0.0
 * @throws {never}
 */
export const statusView = (state: State, facts: StatusFacts): Status => ({
  version: 1,
  repo: state.repo,
  line: state.line,
  rev: facts.rev,
  seq: facts.seq,
  epoch: state.epoch,
  scopes: facts.scopes,
  phase: phaseOf(state, facts),
  sync: facts.sync,
  unsafeHead: state.unsafeHead,
  safeHead: facts.safeProof !== null && facts.safeProof.oid === state.safeHead?.oid ? facts.safeProof : null,
  github: facts.github,
  lock: state.headLock === null || facts.lockSince === null
    ? null
    : { repair: state.headLock.incident, held: state.held.length, since: isoTime(facts.lockSince) },
  pace: facts.pace,
  cacheHealth: facts.cacheHealth,
  blockers: facts.blockers,
  updatedAt: isoTime(facts.updatedAt)
})
