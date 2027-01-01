/**
 * P14 confidence: the default knob, strict validation of every preference and optimistic concurrency on `rev`.
 */
import { describe, expect, it } from "vitest"
import {
  applyPatch,
  bpsToPercent,
  DEFAULTS,
  initialSettings,
  percentToBps,
  publicSettings,
  setHint,
  validatePatch
} from "../../src/factory/Preferences.ts"

describe("P14 preferences", () => {
  it("defaults an unconfigured line to 99.00%, no budget, balanced, auto, 24 h, safe settlement, no context", () => {
    expect(DEFAULTS).toEqual({
      confidenceBps: 9900,
      budgetMinutes: null,
      throughput: "balanced",
      ultra: "auto",
      coldHours: 24,
      settlement: "safe",
      context: false
    })
    expect(initialSettings()).toEqual({ ...DEFAULTS, rev: 0, hint: null })
    expect(bpsToPercent(DEFAULTS.confidenceBps)).toBe("99.00%")
  })

  it("accepts 90.00%, 95.00%, 99.00%, 99.90% and 100.00%, by one basis point", () => {
    expect(["90", "95.00", "99", "99.9", "100.00", "99.01"].map(percentToBps)).toEqual([
      9000,
      9500,
      9900,
      9990,
      10000,
      9901
    ])
    expect([9000, 9001, 9999, 10000].map((bps) => validatePatch({ confidenceBps: bps }).ok)).toEqual([
      true,
      true,
      true,
      true
    ])
    expect(bpsToPercent(9005)).toBe("90.05%")
    expect(bpsToPercent(10000)).toBe("100.00%")
  })

  it("rejects 89.99%, 100.01%, NaN, finer than a basis point and anything nonnumeric", () => {
    expect(["89.99", "100.01", "NaN", "99.999", "1e2", "99.", "", "ninety"].map(percentToBps)).toEqual([
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null
    ])
    for (const confidenceBps of [8999, 10001, Number.NaN, 9900.5, "9900", Infinity]) {
      expect(validatePatch({ confidenceBps })).toEqual({ ok: false, invalid: ["confidenceBps"] })
    }
  })

  it("validates every field and names each invalid one", () => {
    expect(
      validatePatch({
        budgetMinutes: null,
        throughput: "throughput",
        ultra: "off",
        coldHours: 168,
        settlement: "paused",
        context: true
      }).ok
    ).toBe(true)
    expect(validatePatch({ budgetMinutes: 60 }).ok).toBe(true)
    expect(validatePatch({
      budgetMinutes: 0,
      throughput: "fast",
      ultra: "on",
      coldHours: 169,
      settlement: "force",
      context: "yes",
      unknown: 1
    })).toEqual({
      ok: false,
      invalid: ["budgetMinutes", "throughput", "ultra", "coldHours", "settlement", "context", "unknown"]
    })
    expect(validatePatch({ coldHours: 0 }).ok).toBe(false)
    expect(validatePatch({ budgetMinutes: 100_001 }).ok).toBe(false)
    for (const patch of [{}, null, [], "x", 7]) expect(validatePatch(patch)).toEqual({ ok: false, invalid: ["patch"] })
  })

  it("accepts one of two concurrent saves and reports the other stale with the current revision", () => {
    const base = initialSettings()
    const first = applyPatch(base, { confidenceBps: 9500 }, 0)
    if (!first.ok) throw new Error("refused")
    expect(first.record).toMatchObject({ confidenceBps: 9500, rev: 1 })
    expect(applyPatch(first.record, { budgetMinutes: 60 }, 0)).toEqual({ ok: false, code: "stale", currentRev: 1 })
    expect(applyPatch(first.record, { confidenceBps: 8999 }, 1)).toEqual({
      ok: false,
      code: "invalid",
      invalid: ["confidenceBps"]
    })
    const second = applyPatch(first.record, { budgetMinutes: 60 }, 1)
    expect(second.ok && second.record).toMatchObject({ confidenceBps: 9500, budgetMinutes: 60, rev: 2 })
  })

  it("keeps the hint private: the wire says only whether one exists", () => {
    const base = initialSettings()
    const hinted = setHint(base, "Payments are fragile", 0)
    if (!hinted.ok) throw new Error("refused")
    expect(hinted.record.hint).toBe("Payments are fragile")
    expect(publicSettings(hinted.record)).toEqual({ ...DEFAULTS, hasHint: true, rev: 1 })
    expect(JSON.stringify(publicSettings(hinted.record))).not.toContain("fragile")
    const cleared = setHint(hinted.record, null, 1)
    expect(cleared.ok && publicSettings(cleared.record).hasHint).toBe(false)
    expect(setHint(hinted.record, "x", 0)).toEqual({ ok: false, code: "stale", currentRev: 1 })
    expect(setHint(base, "   ", 0)).toEqual({ ok: false, code: "invalid", invalid: ["text"] })
    expect(setHint(base, "x".repeat(2001), 0)).toEqual({ ok: false, code: "invalid", invalid: ["text"] })
    expect(setHint(base, "x".repeat(2000), 0).ok).toBe(true)
  })
})
