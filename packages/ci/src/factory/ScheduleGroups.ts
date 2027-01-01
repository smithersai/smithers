/**
 * How the Ultra-Fast Mode scheduler cuts the ready queue into groups (ADR-13, P29).
 *
 * One left-to-right walk. A barrier candidate always runs on its own: a protected path, a mandatory per-SHA gate,
 * invalid evidence, an incident, an intervening dispatch, a stage floor of 100%, any Layer 1 abstention, or a missing
 * upper risk. A candidate whose earlier group a review vetoed also runs on its own until its membership changes, so a
 * vetoed `[1..4]` is never proposed again as `[2..5]` or any other window over the same members. Each candidate's
 * confidence is `max(global, effectiveStageFloorBps)`, and a group's interior risk stays within the cap of its
 * strictest member.
 *
 * @since 1.0.0
 */

import { canonicalDigest } from "../chain/Math.ts"
import type { Decision } from "../chain/ModelCore.ts"

/**
 * One ready PR as the scheduler sees it.
 *
 * @category models
 * @since 1.0.0
 */
export interface Candidate {
  readonly pr: number
  readonly source: string
  readonly commits: ReadonlyArray<string>
  readonly integratedTip: string
  /** The Layer 1 decision of the integrated tip, with its scores, graph and generation. */
  readonly decision: Decision
  /** Calibrated upper failure bound; anything but a nonnegative integer is a barrier. */
  readonly upperRiskPpm: number
  /** The least confidence this candidate's stage allows; `10000` (or anything but a valid bps) is a barrier. */
  readonly effectiveStageFloorBps: number
  readonly estimatedEarlyMs: number
  readonly estimatedReviewMs: number
  readonly touchSet: string
  readonly evidenceValid: boolean
  readonly interveningDispatch: boolean
  readonly activeIncident: boolean
  readonly protectedBarrier: boolean
  readonly mandatoryPerShaGate: boolean
}

/**
 * Why a candidate must run on its own.
 *
 * @category models
 * @since 1.0.0
 */
export type Barrier =
  | "protected"
  | "per_sha_gate"
  | "evidence"
  | "incident"
  | "intervening_dispatch"
  | "stage_floor"
  | "unknown_diff"
  | "abstained"
  | "missing_risk"

/**
 * The barrier that forces a candidate to run on its own, if any.
 *
 * @category planning
 * @since 1.0.0
 * @throws {never}
 */
export const barrierOf = (candidate: Candidate): Barrier | null => {
  const floor = candidate.effectiveStageFloorBps
  if (candidate.protectedBarrier) return "protected"
  if (candidate.mandatoryPerShaGate) return "per_sha_gate"
  if (!candidate.evidenceValid) return "evidence"
  if (candidate.activeIncident) return "incident"
  if (candidate.interveningDispatch) return "intervening_dispatch"
  if (!Number.isSafeInteger(floor) || floor < 0 || floor >= 10000) return "stage_floor"
  if (candidate.decision.abstain === "missing_diff" || candidate.decision.missing.length > 0) return "unknown_diff"
  if (candidate.decision.abstain !== null) return "abstained"
  if (!Number.isSafeInteger(candidate.upperRiskPpm) || candidate.upperRiskPpm < 0) return "missing_risk"
  return null
}

/**
 * The cap on the summed upper risk of a group's interior: `min(1000, floor((1 - r) * 1_000_000))` ppm, in integers.
 *
 * @category planning
 * @since 1.0.0
 * @throws {never}
 */
export const riskCapPpm = (confidenceBps: number): number => Math.min(1000, Math.max(0, (10000 - confidenceBps) * 100))

/**
 * The confidence a candidate is held to: the global setting, raised to its stage floor.
 *
 * @category planning
 * @since 1.0.0
 * @throws {never}
 */
export const candidateConfidenceBps = (candidate: Candidate, confidenceBps: number): number =>
  Math.max(confidenceBps, candidate.effectiveStageFloorBps)

/**
 * The identity of a candidate's membership: its PR, source, commits and integrated tip. A new commit or a new
 * integration changes it, and releases any veto remembered against the candidate.
 *
 * @category planning
 * @since 1.0.0
 * @throws {never}
 */
export const memberDigest = (candidate: Candidate): string =>
  canonicalDigest(["ultra-member", candidate.pr, candidate.source, candidate.commits, candidate.integratedTip])

/**
 * A group proposed for review.
 *
 * @category models
 * @since 1.0.0
 */
export interface ProposedGroup {
  readonly members: ReadonlyArray<Candidate>
  readonly interiorRiskPpm: number
  readonly savedMs: number
}

/**
 * One place in the plan: a candidate on its own, or a proposed group.
 *
 * @category models
 * @since 1.0.0
 */
export type Slot =
  | {
    readonly kind: "standalone"
    readonly candidate: Candidate
    readonly reason: Barrier | "ordinary" | "no_savings" | "vetoed"
  }
  | { readonly kind: "group"; readonly group: ProposedGroup }

/**
 * What the planner reads.
 *
 * @category models
 * @since 1.0.0
 */
export interface PlanInput {
  readonly candidates: ReadonlyArray<Candidate>
  readonly confidenceBps: number
  readonly maxWidth: number
  /** Whether two touch sets overlap; equal digests always do. */
  readonly overlaps: (left: string, right: string) => boolean
  /** The member digests a review vetoed on an earlier tick (`Reviewed.vetoed`); each runs on its own. */
  readonly vetoed?: ReadonlyArray<string>
}

/**
 * The members of a group whose checks are omitted: every member but the tip.
 *
 * @category planning
 * @since 1.0.0
 * @throws {never}
 */
export const interior = (members: ReadonlyArray<Candidate>): ReadonlyArray<Candidate> => members.slice(0, -1)

const proposal = (members: ReadonlyArray<Candidate>): ProposedGroup => ({
  members,
  interiorRiskPpm: interior(members).reduce((total, c) => total + c.upperRiskPpm, 0),
  savedMs: interior(members).reduce((total, c) => total + c.estimatedEarlyMs, 0) -
    members.reduce((total, c) => total + c.estimatedReviewMs, 0)
})

/**
 * Cut the ready queue into standalone candidates and proposed groups, in order, in one walk.
 *
 * @category planning
 * @since 1.0.0
 * @throws {never}
 */
export const plan = (input: PlanInput): ReadonlyArray<Slot> => {
  const width = input.confidenceBps >= 10000 ? 1 : input.maxWidth
  const vetoed = new Set(input.vetoed ?? [])
  const slots: Array<Slot> = []
  let open: Array<Candidate> = []
  const touches = (a: Candidate, b: Candidate): boolean =>
    a.touchSet === b.touchSet || input.overlaps(a.touchSet, b.touchSet)
  const capOf = (members: ReadonlyArray<Candidate>): number =>
    Math.min(...members.map((c) => riskCapPpm(candidateConfidenceBps(c, input.confidenceBps))))
  const fits = (members: ReadonlyArray<Candidate>): boolean =>
    members.length <= width && proposal(members).interiorRiskPpm <= capOf(members) &&
    members.every((a, i) => members.slice(i + 1).every((b) => !touches(a, b)))
  const flush = (): void => {
    if (open.length === 1) slots.push({ kind: "standalone", candidate: open[0]!, reason: "ordinary" })
    if (open.length > 1) {
      const group = proposal(open)
      if (group.savedMs > 0) slots.push({ kind: "group", group })
      else for (const candidate of open) slots.push({ kind: "standalone", candidate, reason: "no_savings" })
    }
    open = []
  }
  for (const candidate of input.candidates) {
    const reason = barrierOf(candidate) ?? (vetoed.has(memberDigest(candidate)) ? "vetoed" : null)
    if (reason !== null) {
      flush()
      slots.push({ kind: "standalone", candidate, reason })
      continue
    }
    if (!fits([...open, candidate])) flush()
    open.push(candidate)
  }
  flush()
  return slots
}
