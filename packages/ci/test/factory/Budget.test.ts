/**
 * P30 budget: atomic reservations against a ledger version, one charge per attempt, parallel runner time split at
 * UTC midnight, review spend counted apart, and required work always eligible with its overrun disclosed.
 */
import { describe, expect, it } from "vitest"
import {
  type BudgetLedger,
  emptyLedger,
  type LedgerWrite,
  pressure,
  recordReview,
  release,
  reserve,
  settle,
  splitByDay,
  usage,
  utcDay
} from "../../src/factory/Budget.ts"
import { applyPatch, initialSettings } from "../../src/factory/Preferences.ts"
import { DAY0 } from "./fixtures.ts"

const MIN = 60_000

const ok = (write: LedgerWrite): BudgetLedger => {
  if (!write.ok) throw new Error(`refused: ${write.code}`)
  return write.ledger
}

/** A ledger with `minutes` already charged on DAY0. */
const spent = (minutes: number): BudgetLedger => {
  const reserved = ok(
    reserve(emptyLedger(), { id: "r0", kind: "optional", ms: minutes * MIN, at: DAY0, budgetMinutes: null }, 0)
  )
  return ok(settle(reserved, {
    reservationId: "r0",
    attemptId: "a0",
    intervals: [{ startMs: DAY0, endMs: DAY0 + minutes * MIN }]
  }, 1))
}

describe("P30 budget", () => {
  it("lets exactly one of two schedulers racing for the last two minutes reserve them", () => {
    const ledger = spent(58)
    const seen = ledger.version
    const a = reserve(ledger, { id: "a", kind: "optional", ms: 2 * MIN, at: DAY0, budgetMinutes: 60 }, seen)
    const winner = ok(a)
    expect(a.ok && a.overrun).toBe(false)
    expect(reserve(winner, { id: "b", kind: "optional", ms: 2 * MIN, at: DAY0, budgetMinutes: 60 }, seen)).toEqual({
      ok: false,
      code: "stale",
      version: winner.version
    })
    expect(reserve(winner, { id: "b", kind: "optional", ms: 2 * MIN, at: DAY0, budgetMinutes: 60 }, winner.version))
      .toEqual({ ok: false, code: "wait", reason: "Budget reached for 2026-12-30 (UTC)" })
    const replay = reserve(
      winner,
      { id: "a", kind: "optional", ms: 2 * MIN, at: DAY0, budgetMinutes: 60 },
      winner.version
    )
    expect(replay).toEqual({ ok: true, ledger: winner, overrun: false, duplicate: true })
  })

  it("charges a duplicate completion once", () => {
    const reserved = ok(reserve(emptyLedger(), { id: "r", kind: "optional", ms: MIN, at: DAY0, budgetMinutes: 60 }, 0))
    const charge = { reservationId: "r", attemptId: "att", intervals: [{ startMs: DAY0, endMs: DAY0 + MIN }] }
    const once = ok(settle(reserved, charge, 1))
    const twice = settle(once, charge, once.version)
    expect(twice).toEqual({ ok: true, ledger: once, overrun: false, duplicate: true })
    expect(usage(once, DAY0, 60)).toEqual({
      day: "2026-12-30",
      usedMs: MIN,
      reservedMs: 0,
      limitMs: 60 * MIN,
      overageMs: 0
    })
    expect(settle(once, charge, 0)).toEqual({ ok: false, code: "stale", version: once.version })
  })

  it("splits parallel runner time exactly across UTC midnight", () => {
    const midnight = DAY0 + 86_400_000
    const intervals = [
      { startMs: midnight - 3 * MIN, endMs: midnight + 2 * MIN },
      { startMs: midnight - MIN, endMs: midnight + 4 * MIN },
      { startMs: midnight + MIN, endMs: midnight + MIN }
    ]
    expect(splitByDay(intervals)).toEqual({ "2026-12-30": 4 * MIN, "2026-12-31": 6 * MIN })
    const reserved = ok(
      reserve(
        emptyLedger(),
        { id: "r", kind: "verification", ms: 10 * MIN, at: midnight - 3 * MIN, budgetMinutes: 60 },
        0
      )
    )
    const charged = ok(settle(reserved, { reservationId: "r", attemptId: "a", intervals }, 1))
    expect(usage(charged, midnight - 1, 60).usedMs).toBe(4 * MIN)
    expect(usage(charged, midnight, 60).usedMs).toBe(6 * MIN)
    expect(charged.reservations).toEqual([])
    expect(utcDay(midnight - 1)).toBe("2026-12-30")
    expect(utcDay(midnight)).toBe("2026-12-31")
  })

  it("keeps required verification, recovery and cold audits eligible and discloses the overrun", () => {
    const full = spent(60)
    for (const kind of ["verification", "recovery", "cold_audit"] as const) {
      const write = reserve(full, { id: kind, kind, ms: 5 * MIN, at: DAY0, budgetMinutes: 60 }, full.version)
      expect(write.ok && write.overrun).toBe(true)
    }
    const over = ok(
      reserve(full, { id: "v", kind: "verification", ms: 5 * MIN, at: DAY0, budgetMinutes: 60 }, full.version)
    )
    const charged = ok(settle(over, {
      reservationId: "v",
      attemptId: "v1",
      intervals: [{ startMs: DAY0 + 61 * MIN, endMs: DAY0 + 66 * MIN }]
    }, over.version))
    expect(usage(charged, DAY0, 60).overageMs).toBe(5 * MIN)
    expect(reserve(full, { id: "o", kind: "optional", ms: 1, at: DAY0, budgetMinutes: 60 }, full.version))
      .toMatchObject({
        ok: false,
        code: "wait"
      })
    expect(reserve(full, { id: "o", kind: "optional", ms: MIN, at: DAY0, budgetMinutes: null }, full.version))
      .toMatchObject({ ok: true, overrun: false })
  })

  it("reports pressure for the day and none without a budget", () => {
    const ledger = spent(48)
    const held = ok(
      reserve(ledger, { id: "h", kind: "optional", ms: 6 * MIN, at: DAY0, budgetMinutes: 60 }, ledger.version)
    )
    expect(pressure(held, DAY0, 60)).toBe(0.9)
    expect(pressure(held, DAY0, null)).toBe(0)
    expect(usage(held, DAY0, null)).toMatchObject({ limitMs: null, overageMs: 0, reservedMs: 6 * MIN })
    expect(pressure(held, DAY0 + 86_400_000, 60)).toBe(0)
  })

  it("releases a reservation that will not run", () => {
    const held = ok(reserve(emptyLedger(), { id: "h", kind: "optional", ms: MIN, at: DAY0, budgetMinutes: 60 }, 0))
    const freed = ok(release(held, "h", held.version))
    expect(freed.reservations).toEqual([])
    expect(release(freed, "h", freed.version)).toEqual({ ok: false, code: "missing" })
    expect(release(held, "h", 0)).toEqual({ ok: false, code: "stale", version: 1 })
  })

  it("counts review time and cost apart from runner time, once per review", () => {
    const once = recordReview(emptyLedger(), { id: "rev1", ms: 8_000, costMicros: 1_200 })
    const twice = recordReview(once, { id: "rev1", ms: 8_000, costMicros: 1_200 })
    expect(twice).toBe(once)
    expect(once.review).toEqual({ ids: ["rev1"], ms: 8_000, costMicros: 1_200 })
    expect(usage(once, DAY0, 60).usedMs).toBe(0)
  })

  it("yields one accepted settings revision and one stale conflict on a concurrent update", () => {
    const base = initialSettings()
    const first = applyPatch(base, { budgetMinutes: 60 }, base.rev)
    const second = applyPatch(first.ok ? first.record : base, { budgetMinutes: 90 }, base.rev)
    expect(first.ok).toBe(true)
    expect(second).toEqual({ ok: false, code: "stale", currentRev: 1 })
  })
})
