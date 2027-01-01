/**
 * Layer 2 operations over Layer 1 cache triage (ADR-05): when each silence was made and last seen, when it expires,
 * manual unsilencing under the `manage` grant, catastrophic overrides, and the cache health summary.
 *
 * Layer 1 owns the rules themselves and scopes them by digests and line order; this module adds the wall-clock
 * facts Layer 1 must not hold and turns every change back into a Layer 1 `CacheSilenceRevoked` event, so the two
 * never disagree about which rules are active. A catastrophic signal is never silenced: it always reconciles, and
 * any silence matching its target and cause is revoked as overridden.
 *
 * @since 1.0.0
 */

import type { Scope } from "../api/Schema.ts"
import type { CacheHealth, CacheSilence } from "../api/Wire.ts"
import { ledgerSummary } from "../chain/CacheTriage.ts"
import { matchesGlob } from "../chain/Classifier.ts"
import type { CacheSilenceRule } from "../chain/ModelCache.ts"
import type { CoreEvent } from "../chain/ModelEvents.ts"
import type { State } from "../chain/ModelState.ts"
import { DAY_MS, isoTime } from "./Time.ts"

/**
 * How long a model-driven silence lasts before it expires.
 *
 * @category constants
 * @since 1.0.0
 */
export const SILENCE_TTL_MS = 30 * DAY_MS

/**
 * Wall-clock facts about one silence.
 *
 * @category models
 * @since 1.0.0
 */
export interface SilenceMeta {
  readonly id: string
  readonly silencedAt: number
  readonly lastSeenAt: number
  readonly expiresAt: number | null
  readonly suppressed: number
  readonly status: CacheSilence["status"]
}

/**
 * Follow Layer 1's rules at `now`: a new rule starts its record, and an active record whose rule Layer 1 dropped
 * (because its scope changed) is marked invalidated.
 *
 * @category silences
 * @since 1.0.0
 * @throws {never}
 */
export const track = (state: State, metas: ReadonlyArray<SilenceMeta>, now: number): ReadonlyArray<SilenceMeta> => {
  const live = new Set(state.cache.silences.map((rule) => rule.id))
  const known = new Set(metas.map((meta) => meta.id))
  const kept = metas.map((meta) =>
    meta.status === "active" && !live.has(meta.id) ? { ...meta, status: "invalidated_scope_change" as const } : meta
  )
  const added = state.cache.silences.filter((rule) => !known.has(rule.id)).map((rule): SilenceMeta => ({
    id: rule.id,
    silencedAt: now,
    lastSeenAt: now,
    expiresAt: now + SILENCE_TTL_MS,
    suppressed: 0,
    status: "active"
  }))
  return [...kept, ...added]
}

/**
 * Record one suppressed duplicate investigation of a silenced pattern.
 *
 * @category silences
 * @since 1.0.0
 * @throws {never}
 */
export const noteSuppressed = (
  metas: ReadonlyArray<SilenceMeta>,
  id: string,
  now: number
): ReadonlyArray<SilenceMeta> =>
  metas.map((meta) => (meta.id === id ? { ...meta, lastSeenAt: now, suppressed: meta.suppressed + 1 } : meta))

/**
 * The outcome of ending silences: the new records and the Layer 1 events that drop the same rules.
 *
 * @category models
 * @since 1.0.0
 */
export interface Ended {
  readonly metas: ReadonlyArray<SilenceMeta>
  readonly events: ReadonlyArray<Extract<CoreEvent, { readonly tag: "CacheSilenceRevoked" }>>
}

const end = (
  metas: ReadonlyArray<SilenceMeta>,
  ids: ReadonlySet<string>,
  status: SilenceMeta["status"],
  reason: string
): Ended => ({
  metas: metas.map((meta) => (ids.has(meta.id) && meta.status === "active" ? { ...meta, status } : meta)),
  events: metas.filter((meta) => ids.has(meta.id) && meta.status === "active").map((meta) => ({
    tag: "CacheSilenceRevoked",
    silenceId: meta.id,
    reason
  }))
})

/**
 * Expire every active silence whose time has come.
 *
 * @category silences
 * @since 1.0.0
 * @throws {never}
 */
export const expire = (metas: ReadonlyArray<SilenceMeta>, now: number): Ended =>
  end(
    metas,
    new Set(metas.filter((meta) => meta.expiresAt !== null && meta.expiresAt <= now).map((meta) => meta.id)),
    "expired",
    "expired"
  )

/**
 * Revoke every silence a catastrophic signal matches by target and cause.
 *
 * @category silences
 * @since 1.0.0
 * @throws {never}
 */
export const override = (
  state: State,
  metas: ReadonlyArray<SilenceMeta>,
  signal: { readonly target: string; readonly causeFingerprint: string }
): Ended =>
  end(
    metas,
    new Set(
      state.cache.silences.filter((rule) =>
        matchesGlob(rule.targetPattern, signal.target) && rule.causeFingerprint === signal.causeFingerprint
      ).map((rule) => rule.id)
    ),
    "invalidated_scope_change",
    "catastrophic_override"
  )

/**
 * The outcome of a manual unsilence request.
 *
 * @category models
 * @since 1.0.0
 */
export type Unsilenced =
  | { readonly ok: true; readonly ended: Ended }
  | { readonly ok: false; readonly code: "denied" | "missing" }

/**
 * Re-enable investigation of one silenced pattern. Only the `manage` grant may; `run` never does.
 *
 * @category silences
 * @since 1.0.0
 * @throws {never}
 */
export const unsilence = (
  grants: ReadonlyArray<Scope>,
  metas: ReadonlyArray<SilenceMeta>,
  request: { readonly silenceId: string; readonly reason: string }
): Unsilenced => {
  if (!grants.includes("manage")) return { ok: false, code: "denied" }
  if (!metas.some((meta) => meta.id === request.silenceId && meta.status === "active")) {
    return { ok: false, code: "missing" }
  }
  return {
    ok: true,
    ended: end(metas, new Set([request.silenceId]), "unsilenced_manual", request.reason)
  }
}

/**
 * A silence as the wire shows it.
 *
 * @category projections
 * @since 1.0.0
 * @throws {never}
 */
export const silenceView = (rule: CacheSilenceRule, meta: SilenceMeta): CacheSilence => ({
  id: rule.id,
  source: rule.source,
  allowedSeverity: rule.allowedSeverity,
  kind: rule.kind,
  targetPattern: rule.targetPattern,
  causeFingerprint: rule.causeFingerprint,
  obligationScope: rule.obligationScope,
  rationale: rule.rationale,
  model: rule.modelDigest,
  distinctCommitsAtSilence: rule.distinctCommitsAtSilence,
  suppressedInvestigations: meta.suppressed,
  silencedAtOid: rule.silencedAtOid,
  silencedAt: isoTime(meta.silencedAt),
  lastSeenAt: isoTime(meta.lastSeenAt),
  scopeDigest: rule.scopeDigest,
  expiresAt: meta.expiresAt === null ? null : isoTime(meta.expiresAt),
  status: meta.status
})

/**
 * One recent signal, for the 24-hour counts.
 *
 * @category models
 * @since 1.0.0
 */
export interface SignalTime {
  readonly at: number
  readonly severity: "catastrophic" | "non_catastrophic"
  readonly disposition: string | null
}

/**
 * The cache health summary at `now`: the strict Bazel hit rate over every recorded lookup, catastrophic signals and
 * applied agent fixes in the last 24 hours, active silences and open investigations.
 *
 * @category projections
 * @since 1.0.0
 * @throws {never}
 */
export const health = (
  state: State,
  metas: ReadonlyArray<SilenceMeta>,
  signals: ReadonlyArray<SignalTime>,
  now: number
): CacheHealth => {
  const strict = state.cache.ledger.filter(({ record }) => record.source === "strict_bazel")
  const counts = ledgerSummary({ ...state, cache: { ...state.cache, ledger: strict } })
  const hits = (counts["hit"] ?? 0) + (counts["memo_hit"] ?? 0)
  const lookups = hits + (counts["miss"] ?? 0)
  const recent = signals.filter((signal) => signal.at > now - DAY_MS && signal.at <= now)
  return {
    bazelHitRateBps: lookups === 0 ? null : Math.floor((hits * 10000) / lookups),
    catastrophic24h: recent.filter((signal) => signal.severity === "catastrophic").length,
    agentFixes24h: recent.filter((signal) => signal.disposition === "agent_fix_applied").length,
    activeSilences: metas.filter((meta) => meta.status === "active").length,
    pendingInvestigations: state.cache.cases.filter((c) => c.status === "open").length +
      state.cache.recurrences.filter((r) => r.judging && r.verdict === null).length
  }
}
