/**
 * The daily CI budget (P30): durable reservations made by intent, charged once per attempt in parallel runner
 * milliseconds split at UTC midnight, with general review spend counted on its own.
 *
 * Every write names the ledger version it read, so two schedulers racing for the last minutes produce one
 * reservation and one stale refusal; the loser re-reads and, finding no room, waits. The budget limits optional
 * work only: required verification, recovery and cold audits always reserve, and any overrun they cause is
 * disclosed rather than refused. A duplicate completion of the same attempt is never charged twice.
 *
 * @since 1.0.0
 */

import { DAY_MS } from "./Time.ts"

/**
 * What a reservation pays for. Only `optional` work is limited by the budget.
 *
 * @category models
 * @since 1.0.0
 */
export type WorkKind = "optional" | "verification" | "recovery" | "cold_audit"

/**
 * An open reservation.
 *
 * @category models
 * @since 1.0.0
 */
export interface Reservation {
  readonly id: string
  readonly kind: WorkKind
  readonly ms: number
  readonly day: string
}

/**
 * The durable budget ledger of one line.
 *
 * @category models
 * @since 1.0.0
 */
export interface BudgetLedger {
  readonly version: number
  readonly reservations: ReadonlyArray<Reservation>
  /** Runner milliseconds charged per UTC day (`YYYY-MM-DD`). */
  readonly charged: Readonly<Record<string, number>>
  readonly attempts: ReadonlyArray<string>
  readonly review: { readonly ids: ReadonlyArray<string>; readonly ms: number; readonly costMicros: number }
}

/**
 * An empty ledger at version 0.
 *
 * @category constructors
 * @since 1.0.0
 * @throws {never}
 */
export const emptyLedger = (): BudgetLedger => ({
  version: 0,
  reservations: [],
  charged: {},
  attempts: [],
  review: { ids: [], ms: 0, costMicros: 0 }
})

/**
 * The UTC day (`YYYY-MM-DD`) containing an instant in epoch milliseconds.
 *
 * @category time
 * @since 1.0.0
 * @throws {never}
 */
export const utcDay = (ms: number): string => new Date(Math.floor(ms / DAY_MS) * DAY_MS).toISOString().slice(0, 10)

/**
 * A day's spending against the budget.
 *
 * @category models
 * @since 1.0.0
 */
export interface Usage {
  readonly day: string
  readonly usedMs: number
  readonly reservedMs: number
  readonly limitMs: number | null
  readonly overageMs: number
}

/**
 * Spending on the UTC day containing `at`.
 *
 * @category budget
 * @since 1.0.0
 * @throws {never}
 */
export const usage = (ledger: BudgetLedger, at: number, budgetMinutes: number | null): Usage => {
  const day = utcDay(at)
  const usedMs = ledger.charged[day] ?? 0
  const reservedMs = ledger.reservations.filter((r) => r.day === day).reduce((total, r) => total + r.ms, 0)
  const limitMs = budgetMinutes === null ? null : budgetMinutes * 60_000
  return { day, usedMs, reservedMs, limitMs, overageMs: limitMs === null ? 0 : Math.max(0, usedMs - limitMs) }
}

/**
 * Budget pressure `(used + reserved) / limit`; `0` with no budget.
 *
 * @category budget
 * @since 1.0.0
 * @throws {never}
 */
export const pressure = (ledger: BudgetLedger, at: number, budgetMinutes: number | null): number => {
  const day = usage(ledger, at, budgetMinutes)
  return day.limitMs === null ? 0 : (day.usedMs + day.reservedMs) / day.limitMs
}

/**
 * The outcome of a ledger write.
 *
 * @category models
 * @since 1.0.0
 */
export type LedgerWrite =
  | { readonly ok: true; readonly ledger: BudgetLedger; readonly overrun: boolean; readonly duplicate: boolean }
  | { readonly ok: false; readonly code: "stale"; readonly version: number }
  | { readonly ok: false; readonly code: "wait"; readonly reason: string }
  | { readonly ok: false; readonly code: "missing" }

const next = (ledger: BudgetLedger, change: Partial<BudgetLedger>, overrun = false): LedgerWrite => ({
  ok: true,
  ledger: { ...ledger, ...change, version: ledger.version + 1 },
  overrun,
  duplicate: false
})

const same = (ledger: BudgetLedger): LedgerWrite => ({ ok: true, ledger, overrun: false, duplicate: true })

/**
 * A reservation request.
 *
 * @category models
 * @since 1.0.0
 */
export interface ReserveRequest {
  readonly id: string
  readonly kind: WorkKind
  readonly ms: number
  readonly at: number
  readonly budgetMinutes: number | null
}

/**
 * Reserve runner time by durable intent against the version the caller read. Optional work past the day's limit
 * waits; required work always reserves and reports whether it overruns.
 *
 * @category budget
 * @since 1.0.0
 * @throws {never}
 */
export const reserve = (ledger: BudgetLedger, request: ReserveRequest, expectedVersion: number): LedgerWrite => {
  if (expectedVersion !== ledger.version) return { ok: false, code: "stale", version: ledger.version }
  if (ledger.reservations.some((r) => r.id === request.id)) return same(ledger)
  const day = usage(ledger, request.at, request.budgetMinutes)
  const overrun = day.limitMs !== null && day.usedMs + day.reservedMs + request.ms > day.limitMs
  if (overrun && request.kind === "optional") {
    return { ok: false, code: "wait", reason: `Budget reached for ${day.day} (UTC)` }
  }
  const reservation: Reservation = { id: request.id, kind: request.kind, ms: request.ms, day: day.day }
  return next(ledger, { reservations: [...ledger.reservations, reservation] }, overrun)
}

/**
 * Drop a reservation that will not run.
 *
 * @category budget
 * @since 1.0.0
 * @throws {never}
 */
export const release = (ledger: BudgetLedger, id: string, expectedVersion: number): LedgerWrite => {
  if (expectedVersion !== ledger.version) return { ok: false, code: "stale", version: ledger.version }
  if (!ledger.reservations.some((r) => r.id === id)) return { ok: false, code: "missing" }
  return next(ledger, { reservations: ledger.reservations.filter((r) => r.id !== id) })
}

/**
 * One runner's busy interval, `[startMs, endMs)`.
 *
 * @category models
 * @since 1.0.0
 */
export interface Interval {
  readonly startMs: number
  readonly endMs: number
}

/**
 * Split parallel runner intervals into milliseconds per UTC day.
 *
 * @category time
 * @since 1.0.0
 * @throws {never}
 */
export const splitByDay = (intervals: ReadonlyArray<Interval>): Readonly<Record<string, number>> => {
  const out: Record<string, number> = {}
  for (const interval of intervals) {
    let start = interval.startMs
    while (start < interval.endMs) {
      const end = Math.min(interval.endMs, Math.floor(start / DAY_MS) * DAY_MS + DAY_MS)
      const day = utcDay(start)
      out[day] = (out[day] ?? 0) + end - start
      start = end
    }
  }
  return out
}

/**
 * Charge one finished attempt once, closing its reservation. A second completion of the same attempt is a no-op.
 *
 * @category budget
 * @since 1.0.0
 * @throws {never}
 */
export const settle = (
  ledger: BudgetLedger,
  charge: { readonly reservationId: string; readonly attemptId: string; readonly intervals: ReadonlyArray<Interval> },
  expectedVersion: number
): LedgerWrite => {
  if (expectedVersion !== ledger.version) return { ok: false, code: "stale", version: ledger.version }
  if (ledger.attempts.includes(charge.attemptId)) return same(ledger)
  const charged: Record<string, number> = { ...ledger.charged }
  for (const [day, ms] of Object.entries(splitByDay(charge.intervals))) charged[day] = (charged[day] ?? 0) + ms
  return next(ledger, {
    charged,
    attempts: [...ledger.attempts, charge.attemptId],
    reservations: ledger.reservations.filter((r) => r.id !== charge.reservationId)
  })
}

/**
 * Count one general review's time and cost on its own, never against runner time; a repeated id counts once.
 *
 * @category budget
 * @since 1.0.0
 * @throws {never}
 */
export const recordReview = (
  ledger: BudgetLedger,
  review: { readonly id: string; readonly ms: number; readonly costMicros: number }
): BudgetLedger =>
  ledger.review.ids.includes(review.id) ? ledger : {
    ...ledger,
    version: ledger.version + 1,
    review: {
      ids: [...ledger.review.ids, review.id],
      ms: ledger.review.ms + review.ms,
      costMicros: ledger.review.costMicros + review.costMicros
    }
  }
