/**
 * The Ultra-Fast Mode scheduler (ADR-13, P28–P31).
 *
 * Layer 1 has already derived and scored every integrated commit; this module only decides which commits get early
 * checks of their own. Under queue pressure it cuts the ready queue into groups, runs early checks on each group's
 * tip and records every interior commit as `UNRUN · Ultra-Fast Mode`, a scheduling disposition that is never a
 * pass, a cache hit, a label or a per-commit gate.
 *
 * 1. Mode, with hysteresis and dwell: `balanced` enters at `(ready >= 6 && pressure >= 0.80) || ready >= 12` (width
 *    4), `throughput` at `ready >= 4` (width 8), `individual` never (width 1). Once active it stays for
 *    `MIN_ACTIVE_DWELL_MS` on the virtual clock, aligned down to a tick, and leaves when `ready <= 2` after that. A
 *    veto (off by preference, 100% confidence, ineligible, repair, review outage) turns it off at once.
 * 2. Groups (`ScheduleGroups.ts`): one left-to-right walk. A barrier candidate, including a 100% stage floor and
 *    any Layer 1 abstention, always runs on its own. The integer sum of interior upper risks stays within
 *    `min(1000, floor((1 - r) * 1_000_000))` ppm, where `r` is the strictest member's `max(global, stage floor)`,
 *    touch sets never overlap, and a group must save more early time than its reviews cost. Nothing waits for more
 *    arrivals, so short tails flush at once.
 * 3. A veto-only general review of each group, memoized by content. `allow` keeps the group; `hold`, `unknown`, a
 *    timeout or an outage sends every member to run on its own, and the group is never shrunk to fish for `allow`.
 *    The vetoed members are remembered across ticks (`Reviewed.vetoed`, fed back as `PlanInput.vetoed`) until their
 *    membership changes, so no later tick regroups them under a new memo key.
 * 4. An approved group commits atomically, after its barriers are checked again: its interior `UNRUN` dispositions
 *    and an irrevocable checkpoint-dispatch intent for its tip, so a leapfrogging verifier cannot skip a promised
 *    checkpoint.
 *
 * @since 1.0.0
 */

import { canonicalDigest } from "../chain/Math.ts"
import type { Preferences } from "./Preferences.ts"
import {
  type Barrier,
  barrierOf,
  type Candidate,
  interior,
  memberDigest,
  type ProposedGroup,
  type Slot
} from "./ScheduleGroups.ts"

export * from "./ScheduleGroups.ts"

/**
 * How long an active mode stays on, in virtual milliseconds.
 *
 * @category constants
 * @since 1.0.0
 */
export const MIN_ACTIVE_DWELL_MS = 30_000

/**
 * The widest group per throughput preference.
 *
 * @category constants
 * @since 1.0.0
 */
export const MAX_WIDTH: Readonly<Record<Preferences["throughput"], number>> = {
  individual: 1,
  balanced: 4,
  throughput: 8
}

/**
 * The review timeout: 10 s by default, configurable within 5–15 s.
 *
 * @category constants
 * @since 1.0.0
 */
export const REVIEW_TIMEOUT_MS = { default: 10_000, min: 5_000, max: 15_000 } as const

/**
 * The version of the review prompt, part of every memo key.
 *
 * @category constants
 * @since 1.0.0
 */
export const REVIEW_PROMPT_VERSION = "ultra-review-v1"

/**
 * Whether Ultra-Fast Mode is on, and since which tick.
 *
 * @category models
 * @since 1.0.0
 */
export interface ModeState {
  readonly active: boolean
  readonly since: number | null
}

/**
 * What the mode reads on each tick.
 *
 * @category models
 * @since 1.0.0
 */
export interface ModeInput {
  readonly preferences: Pick<Preferences, "ultra" | "throughput" | "confidenceBps">
  readonly eligible: boolean
  readonly repairActive: boolean
  readonly reviewAvailable: boolean
  readonly ready: number
  readonly pressure: number
  readonly now: number
  readonly tickMs: number
}

/**
 * The mode after a tick, as the pace panel shows it.
 *
 * @category models
 * @since 1.0.0
 */
export interface Mode {
  readonly state: ModeState
  readonly pace: "off" | "idle" | "active" | "ineligible" | "unavailable"
  readonly reason: string
  readonly maxWidth: number
}

const INACTIVE: ModeState = { active: false, since: null }

const vetoOf = (input: ModeInput): Pick<Mode, "pace" | "reason"> | null => {
  const { preferences } = input
  if (preferences.ultra === "off" || preferences.throughput === "individual") {
    return { pace: "off", reason: "Off by preference" }
  }
  if (preferences.confidenceBps >= 10000) return { pace: "off", reason: "Off · 100% runs all checks" }
  if (!input.eligible) return { pace: "ineligible", reason: "Waiting for eligibility" }
  if (input.repairActive) return { pace: "ineligible", reason: "Waiting · repair in progress" }
  if (!input.reviewAvailable) return { pace: "unavailable", reason: "Unavailable · risk review timed out" }
  return null
}

const entryThreshold = (input: ModeInput): number =>
  input.preferences.throughput === "throughput" ? 4 : input.pressure >= 0.8 ? 6 : 12

/**
 * Advance the mode by one tick of the virtual clock.
 *
 * @category mode
 * @since 1.0.0
 * @throws {never}
 */
export const nextMode = (state: ModeState, input: ModeInput): Mode => {
  const veto = vetoOf(input)
  if (veto !== null) return { state: INACTIVE, ...veto, maxWidth: 1 }
  const maxWidth = MAX_WIDTH[input.preferences.throughput]
  const tick = Math.floor(input.now / input.tickMs) * input.tickMs
  const active = (since: number): Mode => ({
    state: { active: true, since },
    pace: "active",
    reason: `Active · ${input.ready} ready`,
    maxWidth
  })
  if (state.active && state.since !== null) {
    const dwelled = tick - state.since >= MIN_ACTIVE_DWELL_MS
    if (!(dwelled && input.ready <= 2)) return active(state.since)
  }
  const threshold = entryThreshold(input)
  if (input.ready >= threshold) return active(tick)
  return {
    state: INACTIVE,
    pace: "idle",
    reason: `Idle · queue below threshold (${input.ready}/${threshold} ready)`,
    maxWidth: 1
  }
}

/**
 * What a review's memo key is made of.
 *
 * @category models
 * @since 1.0.0
 */
export interface ReviewSubject {
  readonly orderedSourceOids: ReadonlyArray<string>
  readonly integratedTreeOids: ReadonlyArray<string>
  readonly graphDigest: string
  readonly generationDigest: string
  readonly promptVersion: string
}

/**
 * The review subject of a group: its ordered sources, integrated trees, and the tip decision's graph and generation.
 *
 * @category review
 * @since 1.0.0
 * @throws {never}
 */
export const reviewSubjectOf = (group: ProposedGroup, treeOf: (oid: string) => string): ReviewSubject => {
  const tip = group.members.at(-1)!
  return {
    orderedSourceOids: group.members.map((c) => c.source),
    integratedTreeOids: group.members.map((c) => treeOf(c.integratedTip)),
    graphDigest: tip.decision.graph,
    generationDigest: tip.decision.generation,
    promptVersion: REVIEW_PROMPT_VERSION
  }
}

/**
 * The content-addressed memo key of a review.
 *
 * @category review
 * @since 1.0.0
 * @throws {never}
 */
export const reviewKey = (subject: ReviewSubject): string =>
  canonicalDigest([
    "ultra-review",
    subject.orderedSourceOids,
    subject.integratedTreeOids,
    subject.graphDigest,
    subject.generationDigest,
    subject.promptVersion
  ])

/**
 * A configured review timeout, or `null` outside 5–15 s.
 *
 * @category review
 * @since 1.0.0
 * @throws {never}
 */
export const reviewTimeoutMs = (configured: number = REVIEW_TIMEOUT_MS.default): number | null =>
  Number.isSafeInteger(configured) && configured >= REVIEW_TIMEOUT_MS.min && configured <= REVIEW_TIMEOUT_MS.max
    ? configured
    : null

/**
 * The outcome of one review.
 *
 * @category models
 * @since 1.0.0
 */
export interface ReviewOutcome {
  readonly verdict: "allow" | "hold" | "unknown" | "timeout" | "outage"
  readonly reasonCode: string
}

/**
 * The outcome of a review reply (`null` when the service failed) that took `elapsedMs`. A late reply is a timeout
 * even when it says `allow`.
 *
 * @category review
 * @since 1.0.0
 * @throws {never}
 */
export const reviewOutcome = (
  reply: { readonly verdict: "allow" | "hold" | "unknown"; readonly reasonCode: string } | null,
  elapsedMs: number,
  timeoutMs: number
): ReviewOutcome => {
  if (elapsedMs > timeoutMs) return { verdict: "timeout", reasonCode: "timeout" }
  if (reply === null) return { verdict: "outage", reasonCode: "outage" }
  return reply
}

/**
 * Whether an outcome may be memoized: a verdict on the content, not a transient failure.
 *
 * @category review
 * @since 1.0.0
 * @throws {never}
 */
export const memoizable = (outcome: ReviewOutcome): boolean =>
  outcome.verdict === "allow" || outcome.verdict === "hold" || outcome.verdict === "unknown"

/**
 * The plan after review: approved groups, candidates that run on their own, and groups still awaiting review.
 *
 * @category models
 * @since 1.0.0
 */
export interface Reviewed {
  readonly approved: ReadonlyArray<{ readonly group: ProposedGroup; readonly key: string; readonly reason: string }>
  readonly standalone: ReadonlyArray<{ readonly candidate: Candidate; readonly reason: string }>
  readonly awaiting: ReadonlyArray<{ readonly group: ProposedGroup; readonly key: string }>
  /** The member digests to pass as the next tick's `PlanInput.vetoed`. */
  readonly vetoed: ReadonlyArray<string>
}

/**
 * Apply review outcomes to a plan. Any outcome but `allow` runs every member of the group on its own; the group is
 * never split into smaller groups and reviewed again. The vetoed members join the `remembered` vetoes of earlier
 * ticks; a remembered member no longer in the plan, because it ran or its membership changed, is forgotten.
 *
 * @category review
 * @since 1.0.0
 * @throws {never}
 */
export const applyReviews = (
  slots: ReadonlyArray<Slot>,
  keyOf: (group: ProposedGroup) => string,
  outcomeOf: (key: string) => ReviewOutcome | undefined,
  remembered: ReadonlyArray<string> = []
): Reviewed => {
  const approved: Array<Reviewed["approved"][number]> = []
  const standalone: Array<Reviewed["standalone"][number]> = []
  const awaiting: Array<Reviewed["awaiting"][number]> = []
  const present = new Set(
    slots.flatMap((slot) => (slot.kind === "group" ? slot.group.members : [slot.candidate])).map(memberDigest)
  )
  const vetoed = new Set(remembered.filter((digest) => present.has(digest)))
  for (const slot of slots) {
    if (slot.kind === "standalone") {
      standalone.push({ candidate: slot.candidate, reason: slot.reason })
      continue
    }
    const key = keyOf(slot.group)
    const outcome = outcomeOf(key)
    if (outcome === undefined) awaiting.push({ group: slot.group, key })
    else if (outcome.verdict === "allow") approved.push({ group: slot.group, key, reason: outcome.reasonCode })
    else {
      for (const candidate of slot.group.members) {
        standalone.push({ candidate, reason: `review_${outcome.verdict}` })
        vetoed.add(memberDigest(candidate))
      }
    }
  }
  return { approved, standalone, awaiting, vetoed: [...vetoed] }
}

/**
 * A committed group.
 *
 * @category models
 * @since 1.0.0
 */
export interface GroupRecord {
  readonly id: string
  readonly reviewKey: string
  readonly tip: string
  readonly members: ReadonlyArray<{ readonly pr: number; readonly source: string; readonly oid: string }>
  readonly at: number
  readonly depth: number
  readonly upperRiskPpm: number
  readonly savedMs: number
  readonly reason: string
  readonly model: string
}

/**
 * An irrevocable promise to dispatch early checks on a group's tip.
 *
 * @category models
 * @since 1.0.0
 */
export interface CheckpointIntent {
  readonly groupId: string
  readonly tip: string
  readonly at: number
  readonly dispatched: boolean
}

/**
 * The durable Ultra-Fast ledger: groups, `UNRUN` dispositions and checkpoint intents, always written together.
 *
 * @category models
 * @since 1.0.0
 */
export interface UltraLedger {
  readonly groups: ReadonlyArray<GroupRecord>
  readonly unrun: ReadonlyArray<{ readonly oid: string; readonly pr: number; readonly groupId: string }>
  readonly intents: ReadonlyArray<CheckpointIntent>
}

/**
 * An empty ledger.
 *
 * @category constructors
 * @since 1.0.0
 * @throws {never}
 */
export const emptyUltraLedger = (): UltraLedger => ({ groups: [], unrun: [], intents: [] })

/**
 * Commit an approved group atomically: the group, an `UNRUN` disposition for every integrated commit of every
 * interior PR and the tip's checkpoint intent, or nothing at all when any member is a barrier or already has a
 * disposition.
 *
 * @category ledger
 * @since 1.0.0
 * @throws {never}
 */
export const commitGroup = (
  ledger: UltraLedger,
  approved: Reviewed["approved"][number],
  at: number,
  depth: number
):
  | { readonly ok: true; readonly ledger: UltraLedger; readonly group: GroupRecord }
  | { readonly ok: false; readonly reason: "already_scheduled" }
  | { readonly ok: false; readonly reason: "barrier"; readonly pr: number; readonly barrier: Barrier } =>
{
  const members = approved.group.members
  const tip = members.at(-1)!
  for (const candidate of members) {
    const barrier = barrierOf(candidate)
    if (barrier !== null) return { ok: false, reason: "barrier", pr: candidate.pr, barrier }
  }
  const taken = new Set([...ledger.unrun.map((u) => u.oid), ...ledger.intents.map((i) => i.tip)])
  if (members.some((c) => [...c.commits, c.integratedTip].some((oid) => taken.has(oid)))) {
    return { ok: false, reason: "already_scheduled" }
  }
  const id = `g_${canonicalDigest(["ultra-group", approved.key, tip.integratedTip]).slice(0, 24)}`
  const group: GroupRecord = {
    id,
    reviewKey: approved.key,
    tip: tip.integratedTip,
    members: members.map((c) => ({ pr: c.pr, source: c.source, oid: c.integratedTip })),
    at,
    depth: Math.max(depth, members.length),
    upperRiskPpm: approved.group.interiorRiskPpm,
    savedMs: approved.group.savedMs,
    reason: approved.reason,
    model: tip.decision.generation
  }
  const unrun = interior(members).flatMap((c) => c.commits.map((oid) => ({ oid, pr: c.pr, groupId: id })))
  return {
    ok: true,
    group,
    ledger: {
      groups: [...ledger.groups, group],
      unrun: [...ledger.unrun, ...unrun],
      intents: [...ledger.intents, { groupId: id, tip: tip.integratedTip, at, dispatched: false }]
    }
  }
}

/**
 * The revision a leapfrogging verifier must check next: the earliest undispatched checkpoint, else the latest tip.
 *
 * @category ledger
 * @since 1.0.0
 * @throws {never}
 */
export const leapfrogTarget = (ledger: UltraLedger, latestTip: string): string =>
  ledger.intents.find((intent) => !intent.dispatched)?.tip ?? latestTip

/**
 * Mark a checkpoint dispatched. Intents are never removed, only fulfilled.
 *
 * @category ledger
 * @since 1.0.0
 * @throws {never}
 */
export const dispatchCheckpoint = (ledger: UltraLedger, tip: string): UltraLedger | null =>
  ledger.intents.some((intent) => intent.tip === tip && !intent.dispatched)
    ? { ...ledger, intents: ledger.intents.map((i) => (i.tip === tip ? { ...i, dispatched: true } : i)) }
    : null

/**
 * The `UNRUN` disposition of a commit, if Ultra-Fast Mode omitted it.
 *
 * @category ledger
 * @since 1.0.0
 * @throws {never}
 */
export const unrunOf = (
  ledger: UltraLedger,
  oid: string
): { readonly group: GroupRecord; readonly pr: number } | undefined => {
  const entry = ledger.unrun.find((u) => u.oid === oid)
  return entry === undefined ? undefined : { group: ledger.groups.find((g) => g.id === entry.groupId)!, pr: entry.pr }
}
