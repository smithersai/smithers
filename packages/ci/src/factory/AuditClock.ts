/**
 * The cold audit clock (ADR-09, P22).
 *
 * Every `coldHours` (24 by default) one logical cold audit falls due, keyed by `(line, dueTime, cadenceGen)`, so a
 * restart or a replayed tick finds the same audit instead of starting another. When it falls due it snapshots the
 * exact safe head proof it audits, so a newer tip cannot hide older drift. Until it passes, settlement holds. It
 * runs in a fresh image with every cache layer bypassed and must record zero reads from each. A failure searches
 * back to the latest independent, untainted ancestor to anchor the repair; with none, the line is blocked.
 *
 * Time here is virtual epoch milliseconds the host passes in; nothing reads a clock.
 *
 * @since 1.0.0
 */

import { canonicalDigest } from "../chain/Math.ts"

/**
 * Every cache layer a cold audit bypasses and must record zero reads from.
 *
 * @category constants
 * @since 1.0.0
 */
export const COLD_LAYERS = [
  "action_cache",
  "cas_result",
  "peer",
  "coordinator",
  "engine_memo",
  "compiler",
  "test"
] as const

/**
 * One cache layer.
 *
 * @category models
 * @since 1.0.0
 */
export type ColdLayer = (typeof COLD_LAYERS)[number]

/**
 * The safe head proof an audit checks.
 *
 * @category models
 * @since 1.0.0
 */
export interface AuditSubject {
  readonly oid: string
  readonly proof: string
}

/**
 * One due audit.
 *
 * @category models
 * @since 1.0.0
 */
export interface AuditIntent {
  readonly key: string
  readonly dueTime: number
  readonly cadenceGen: number
  readonly subject: AuditSubject
}

/**
 * The audit clock of one line.
 *
 * @category models
 * @since 1.0.0
 */
export interface AuditClock {
  readonly line: string
  readonly coldHours: number
  readonly cadenceGen: number
  /** When the current period started: attach, or the last finished audit. */
  readonly anchorAt: number
  readonly pending: AuditIntent | null
  readonly finished: ReadonlyArray<string>
}

const HOUR_MS = 3_600_000

/**
 * A clock started at attach.
 *
 * @category constructors
 * @since 1.0.0
 * @throws {never}
 */
export const startClock = (line: string, coldHours: number, attachedAt: number): AuditClock => ({
  line,
  coldHours,
  cadenceGen: 0,
  anchorAt: attachedAt,
  pending: null,
  finished: []
})

/**
 * When the next audit falls due.
 *
 * @category clock
 * @since 1.0.0
 * @throws {never}
 */
export const dueTime = (clock: AuditClock): number => clock.anchorAt + clock.coldHours * HOUR_MS

/**
 * The durable key of the audit due at `due`.
 *
 * @category clock
 * @since 1.0.0
 * @throws {never}
 */
export const auditKey = (line: string, due: number, cadenceGen: number): string =>
  `audit_${canonicalDigest(["cold-audit", line, due, cadenceGen]).slice(0, 32)}`

/**
 * Advance the clock to `now`. When an audit falls due and a safe head exists, it snapshots that proof; the same due
 * audit is never created twice.
 *
 * @category clock
 * @since 1.0.0
 * @throws {never}
 */
export const tick = (
  clock: AuditClock,
  now: number,
  safeHead: AuditSubject | null
): { readonly clock: AuditClock; readonly started: AuditIntent | null } => {
  const due = dueTime(clock)
  if (clock.pending !== null || now < due || safeHead === null) return { clock, started: null }
  const key = auditKey(clock.line, due, clock.cadenceGen)
  if (clock.finished.includes(key)) return { clock, started: null }
  const intent: AuditIntent = { key, dueTime: due, cadenceGen: clock.cadenceGen, subject: safeHead }
  return { clock: { ...clock, pending: intent }, started: intent }
}

/**
 * Whether settlement must hold: an audit is due or running.
 *
 * @category clock
 * @since 1.0.0
 * @throws {never}
 */
export const holdsSettlement = (clock: AuditClock, now: number): boolean =>
  clock.pending !== null || now >= dueTime(clock)

/**
 * Change the cadence; the next period is measured from the current anchor with the new length.
 *
 * @category clock
 * @since 1.0.0
 * @throws {never}
 */
export const reconfigure = (clock: AuditClock, coldHours: number): AuditClock =>
  coldHours === clock.coldHours ? clock : { ...clock, coldHours, cadenceGen: clock.cadenceGen + 1 }

/**
 * Whether a cold receipt proves zero reads from every cache layer; a layer it does not report counts as read.
 *
 * @category audit
 * @since 1.0.0
 * @throws {never}
 */
export const zeroReads = (reads: Readonly<Partial<Record<ColdLayer, number>>>): boolean =>
  COLD_LAYERS.every((layer) => reads[layer] === 0)

/**
 * One step of a line's history as the anchor search sees it.
 *
 * @category models
 * @since 1.0.0
 */
export interface Ancestor {
  readonly oid: string
  /** Proved by fresh execution, not by reuse. */
  readonly independent: boolean
  /** Rests on a cache entry or proof now under suspicion. */
  readonly tainted: boolean
}

/**
 * The latest independent, untainted ancestor strictly before `subject`, in a history ordered oldest first; `null`
 * when there is none, or when `subject` is not in the history at all (nothing can be said to precede it), and the
 * line is blocked.
 *
 * @category audit
 * @since 1.0.0
 * @throws {never}
 */
export const untaintedAnchor = (history: ReadonlyArray<Ancestor>, subject: string): string | null => {
  const at = history.findIndex((entry) => entry.oid === subject)
  if (at < 0) return null
  return history.slice(0, at).findLast((entry) => entry.independent && !entry.tainted)?.oid ?? null
}

/**
 * How a finished audit ends.
 *
 * @category models
 * @since 1.0.0
 */
export type AuditResult =
  | { readonly kind: "passed" }
  | { readonly kind: "failed"; readonly anchor: string | null }
  | { readonly kind: "invalid"; readonly reason: "cache_read" }

/**
 * Finish the pending audit. A receipt with any cache read cannot pass: it is invalid and the audit stays pending.
 * A pass or a failure starts the next period at `at`; a failure also names the repair anchor.
 *
 * @category audit
 * @since 1.0.0
 * @throws {never}
 */
export const finish = (
  clock: AuditClock,
  report: {
    readonly key: string
    readonly at: number
    readonly passed: boolean
    readonly reads: Readonly<Partial<Record<ColdLayer, number>>>
    readonly history: ReadonlyArray<Ancestor>
  }
): { readonly clock: AuditClock; readonly result: AuditResult } | null => {
  const pending = clock.pending
  if (pending === null || pending.key !== report.key) return null
  if (!zeroReads(report.reads)) return { clock, result: { kind: "invalid", reason: "cache_read" } }
  const next: AuditClock = { ...clock, pending: null, anchorAt: report.at, finished: [...clock.finished, pending.key] }
  return {
    clock: next,
    result: report.passed
      ? { kind: "passed" }
      : { kind: "failed", anchor: untaintedAnchor(report.history, pending.subject.oid) }
  }
}
