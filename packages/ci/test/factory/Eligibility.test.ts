/**
 * P14 and P15: calibrated operating points for the confidence knob, nested selections, Wilson support (268/268
 * passes and 267/267 fails at 99%), chronological splits without leakage, labels only from fresh attributable
 * outcomes, and failing open on every reason a speculative omission is unsafe.
 */
import { describe, expect, it } from "vitest"
import { wilsonLower95 } from "../../src/chain/Math.ts"
import {
  brierSkill,
  type CalibrationSample,
  eligibility,
  type EligibilityInput
} from "../../src/factory/Eligibility.ts"
import {
  chronologicalSplit,
  distinctChanges,
  effectiveBps,
  type FailingChange,
  fitOperatingPoint,
  isLabel,
  meetsTarget,
  selectedUnits,
  supportRequired
} from "../../src/factory/Training.ts"
import { skilledCalibration } from "./fixtures.ts"

const caughtAt = (count: number, risk: number): ReadonlyArray<FailingChange> =>
  Array.from({ length: count }, (_, i) => ({ change: `f${i}`, failedUnitRiskPpm: [risk, risk / 2] }))

/** A separable frontier: failing changes with a spread of highest risks. */
const spread = (count: number): ReadonlyArray<FailingChange> =>
  Array.from({ length: count }, (_, i) => ({ change: `s${i}`, failedUnitRiskPpm: [1000 + i * 100] }))

const ready = (frontier: ReadonlyArray<FailingChange>, change: Partial<EligibilityInput> = {}): EligibilityInput => ({
  preferences: { confidenceBps: 9900 },
  stage: "unsafe",
  frontier,
  psi: 0.1,
  modelValid: true,
  modelStale: false,
  activeIncident: false,
  killSwitch: false,
  stratumCertified: true,
  calibration: skilledCalibration,
  ...change
})

describe("P15 Wilson support", () => {
  it("passes 268/268 and fails 267/267 at 99%, with an empty frontier unavailable", () => {
    expect(wilsonLower95(268, 268)).toBeGreaterThanOrEqual(0.99)
    expect(wilsonLower95(267, 267)).toBeLessThan(0.99)
    expect(meetsTarget(268, 268, 9900)).toBe(true)
    expect(meetsTarget(267, 267, 9900)).toBe(false)
    expect(meetsTarget(0, 0, 9000)).toBe(false)
    expect(supportRequired(9900)).toBe(268)
    expect(supportRequired(10000)).toBe(0)
    for (const bps of [9000, 9500, 9990, 9999]) {
      const needed = supportRequired(bps)
      expect(meetsTarget(needed, needed, bps)).toBe(true)
      expect(meetsTarget(needed - 1, needed - 1, bps)).toBe(false)
    }
  })

  it("is eligible at 268 caught changes and fails open, showing support, at 267", () => {
    const at268 = eligibility(ready(caughtAt(268, 5000)))
    expect(at268).toMatchObject({ omit: true, reason: "eligible", thresholdPpm: 5000, support: 268 })
    expect(at268.message).toBe("Calibrated (support: 268/268)")
    const at267 = eligibility(ready(caughtAt(267, 5000)))
    expect(at267).toMatchObject({ omit: false, reason: "calibration_learning", thresholdPpm: 0 })
    expect(at267.message).toBe("Prioritizing all checks · waiting for calibration support (support: 267/268)")
    expect(eligibility(ready([])).reason).toBe("calibration_learning")
  })

  it("counts support by distinct failing change, so 268 copies of one change are one piece of support", () => {
    const copies: ReadonlyArray<FailingChange> = Array.from({ length: 268 }, () => ({
      change: "same",
      failedUnitRiskPpm: [5000]
    }))
    const repeated = eligibility(ready(copies))
    expect(repeated).toMatchObject({ omit: false, reason: "calibration_learning", thresholdPpm: 0, support: 1 })
    expect(repeated.message).toBe("Prioritizing all checks · waiting for calibration support (support: 1/268)")
    expect(fitOperatingPoint(copies, 9900, "unsafe")).toMatchObject({ full: true, total: 1, caught: 1 })
    expect(eligibility(ready(caughtAt(268, 5000)))).toMatchObject({ omit: true, reason: "eligible", support: 268 })
    // 267 distinct changes padded with a duplicate stay below the boundary.
    const padded = [...caughtAt(267, 5000), caughtAt(1, 5000)[0]!]
    expect(eligibility(ready(padded))).toMatchObject({ omit: false, support: 267 })
  })

  it("lets the lowest-ranked copy stand for a change seen with disagreeing risks", () => {
    const frontier: ReadonlyArray<FailingChange> = [
      { change: "a", failedUnitRiskPpm: [9000] },
      { change: "b", failedUnitRiskPpm: [4000] },
      { change: "a", failedUnitRiskPpm: [3000] },
      { change: "a", failedUnitRiskPpm: [8000] }
    ]
    expect(distinctChanges(frontier)).toEqual([
      { change: "a", failedUnitRiskPpm: [3000] },
      { change: "b", failedUnitRiskPpm: [4000] }
    ])
    expect(distinctChanges([])).toEqual([])
  })
})

describe("P15 Brier-relative skill", () => {
  /** `failed` failing and `passed` passing samples, every one predicted at `riskPpm`. */
  const constant = (riskPpm: number, failed: number, passed: number): ReadonlyArray<CalibrationSample> => [
    ...Array.from({ length: failed }, () => ({ riskPpm, failed: true })),
    ...Array.from({ length: passed }, () => ({ riskPpm, failed: false }))
  ]

  it("scores skill against the base rate of the same samples", () => {
    const skilled = brierSkill(skilledCalibration)!
    expect(skilled.positive).toBe(true)
    // Model Brier (10 * 0.09 + 90 * 0.0004) / 100 = 0.00936 against the base rate's 0.1 * 0.9 = 0.09.
    expect(skilled.score).toBeCloseTo(1 - 0.00936 / 0.09, 12)
    expect(brierSkill([{ riskPpm: 1_000_000, failed: true }, { riskPpm: 0, failed: false }])).toEqual({
      score: 1,
      positive: true
    })
    const inverted = brierSkill([{ riskPpm: 0, failed: true }, { riskPpm: 1_000_000, failed: false }])!
    expect(inverted).toEqual({ score: -3, positive: false })
  })

  it("gives the all-zero and the constant base-rate predictor no skill, decided exactly", () => {
    const zero = brierSkill(constant(0, 10, 90))!
    // Model Brier 0.1 against the base rate's 0.09.
    expect(zero.score).toBeCloseTo(1 - 0.1 / 0.09, 12)
    expect(zero.positive).toBe(false)
    expect(brierSkill(constant(100_000, 10, 90))).toEqual({ score: 0, positive: false })
    // A base rate of 1/3 is not a whole number of ppm; floating point would round this to a tiny positive skill.
    const third = brierSkill(constant(333_333, 1, 2))!
    expect(third.positive).toBe(false)
    expect(third.score).toBeLessThanOrEqual(0)
    expect(brierSkill(constant(333_334, 1, 2))!.positive).toBe(false)
  })

  it("is undefined without samples, with a risk outside 0..1e6 ppm, or when outcomes never vary", () => {
    expect(brierSkill([])).toBeNull()
    expect(brierSkill(constant(0, 0, 50))).toBeNull()
    expect(brierSkill(constant(900_000, 50, 0))).toBeNull()
    for (const riskPpm of [-1, 1_000_001, 0.5, Number.NaN]) {
      expect(brierSkill([...skilledCalibration, { riskPpm, failed: false }])).toBeNull()
    }
  })

  it("keeps a supported operating point ineligible until the model beats the base rate", () => {
    const frontier = caughtAt(268, 5000)
    const zero = eligibility(ready(frontier, { calibration: constant(0, 10, 90) }))
    expect(zero).toMatchObject({ omit: false, reason: "calibration_learning", thresholdPpm: 0, support: 268 })
    expect(zero.brierSkill).toBeCloseTo(1 - 0.1 / 0.09, 12)
    expect(zero.message).toBe("Prioritizing all checks · no skill over the base rate (Brier skill: -0.1111)")
    const base = eligibility(ready(frontier, { calibration: constant(100_000, 10, 90) }))
    expect(base).toMatchObject({ omit: false, brierSkill: 0 })
    expect(base.message).toBe("Prioritizing all checks · no skill over the base rate (Brier skill: 0.0000)")
    const { calibration: _, ...uncalibrated } = ready(frontier)
    const missing = eligibility(uncalibrated)
    expect(missing).toMatchObject({ omit: false, reason: "calibration_learning", brierSkill: null })
    expect(missing.message).toBe("Prioritizing all checks · no skill over the base rate (Brier skill: none)")
    const skilled = eligibility(ready(frontier))
    expect(skilled).toMatchObject({ omit: true, reason: "eligible" })
    expect(skilled.brierSkill).toBeGreaterThan(0)
    // Without enough support the reason stays support, whatever the skill.
    expect(eligibility(ready(caughtAt(267, 5000), { calibration: [] })).message).toBe(
      "Prioritizing all checks · waiting for calibration support (support: 267/268)"
    )
    // A stronger reason to fail open still wins.
    expect(eligibility(ready(frontier, { calibration: [], killSwitch: true })).reason).toBe("kill_switch")
  })
})

describe("P14 operating points", () => {
  it("honors 99.00% directly on the unsafe head, and a release forces 100%", () => {
    expect(effectiveBps(9900, "unsafe")).toBe(9900)
    expect(effectiveBps(9000, "release")).toBe(10000)
    expect(fitOperatingPoint(caughtAt(300, 4000), 9900, "unsafe")).toMatchObject({ full: false, targetBps: 9900 })
    expect(fitOperatingPoint(caughtAt(300, 4000), 9900, "release")).toMatchObject({ full: true, targetBps: 10000 })
    expect(eligibility(ready(caughtAt(300, 4000), { stage: "release" }))).toMatchObject({
      omit: false,
      reason: "release",
      effectiveBps: 10000,
      supportRequired: 0
    })
  })

  it("runs everything at 100% and disables omissions", () => {
    const point = fitOperatingPoint(caughtAt(1000, 4000), 10000, "unsafe")
    expect(point).toEqual({ thresholdPpm: 0, targetBps: 10000, caught: 1000, total: 1000, full: true })
    const full = eligibility(ready(caughtAt(1000, 4000), { preferences: { confidenceBps: 10000 } }))
    expect(full).toMatchObject({ omit: false, reason: "full_by_preference", message: "100% runs all checks early" })
  })

  it("moves the operating point between 95% and 99% on a separable frontier", () => {
    const frontier = spread(2000)
    const at95 = fitOperatingPoint(frontier, 9500, "unsafe")
    const at99 = fitOperatingPoint(frontier, 9900, "unsafe")
    expect(at95.full || at99.full).toBe(false)
    expect(at95.thresholdPpm).toBeGreaterThan(at99.thresholdPpm)
    expect(at99.caught).toBeGreaterThan(at95.caught)
  })

  it("selects nested sets as confidence rises: a higher setting adds checks and never swaps one out", () => {
    const frontier = spread(3000)
    const scores = Array.from({ length: 40 }, (_, i) => ({
      unit: `u${i}`,
      upperRiskPpm: 1000 + ((i * 7919) % 300_000),
      rank: (i * 17) % 40
    }))
    let previous: ReadonlyArray<string> = []
    for (const bps of [9000, 9100, 9500, 9800, 9900, 9950, 9990, 10000]) {
      const chosen = selectedUnits(scores, fitOperatingPoint(frontier, bps, "unsafe"))
      expect(previous.every((unit) => chosen.includes(unit))).toBe(true)
      expect(chosen.length).toBeGreaterThanOrEqual(previous.length)
      previous = chosen
    }
    expect(previous).toHaveLength(40)
    expect(selectedUnits(scores, { thresholdPpm: 1e9, targetBps: 9000, caught: 0, total: 0, full: false })).toEqual([
      scores.find((s) => s.rank === 0)!.unit
    ])
  })

  it("fails open when no threshold reaches the target, and ignores changes with no failing unit", () => {
    const frontier: ReadonlyArray<FailingChange> = [...caughtAt(300, 5000), { change: "none", failedUnitRiskPpm: [] }]
    expect(fitOperatingPoint(frontier, 9990, "unsafe").full).toBe(true)
    expect(fitOperatingPoint([{ change: "zero", failedUnitRiskPpm: [0] }], 9000, "unsafe").full).toBe(true)
  })
})

describe("P15 fail-open reasons", () => {
  const base = caughtAt(400, 5000)
  it.each(
    [
      [{ killSwitch: true }, "kill_switch"],
      [{ modelValid: false }, "invalid_model"],
      [{ modelStale: true }, "stale_model"],
      [{ activeIncident: true }, "active_incident"],
      [{ psi: 0.26 }, "drift"],
      [{ psi: Number.NaN }, "drift"],
      [{ stratumCertified: false }, "uncertified_stratum"]
    ] as const
  )("fails open on %o as %s", (change, reason) => {
    const verdict = eligibility(ready(base, change))
    expect(verdict).toMatchObject({ omit: false, reason, thresholdPpm: 0 })
    expect(verdict.message.startsWith("Prioritizing all checks")).toBe(true)
  })

  it("stays eligible exactly at PSI 0.25", () => {
    expect(eligibility(ready(base, { psi: 0.25 })).omit).toBe(true)
  })
})

describe("P15 chronological splits and labels", () => {
  it("splits 50/20/15/15 by completion without crossing equal timestamps or repeating a run", () => {
    const runs = Array.from({ length: 100 }, (_, i) => ({ id: `r${i}`, completedAt: i }))
    const split = chronologicalSplit([...runs].reverse())
    expect([split.train, split.calibrate, split.validate, split.test].map((part) => part.length)).toEqual([
      50,
      20,
      15,
      15
    ])
    expect(split.train.at(-1)!.completedAt).toBeLessThan(split.calibrate[0]!.completedAt)
    const tied = [
      ...Array.from({ length: 10 }, (_, i) => ({ id: `a${i}`, completedAt: 0 })),
      { id: "a0", completedAt: 99 },
      { id: "b", completedAt: 1 }
    ]
    const guarded = chronologicalSplit(tied)
    expect(guarded.train.map((r) => r.id)).toEqual(Array.from({ length: 10 }, (_, i) => `a${i}`))
    expect([...guarded.calibrate, ...guarded.validate, ...guarded.test].map((r) => r.id)).toEqual(["b"])
    const ids = [guarded.train, guarded.calibrate, guarded.validate, guarded.test].flat().map((r) => r.id)
    expect(new Set(ids).size).toBe(ids.length)
    const sameInstant = [{ id: "x", completedAt: 1 }, { id: "w", completedAt: 1 }, { id: "x", completedAt: 1 }]
    expect(chronologicalSplit(sameInstant).train.map((r) => r.id)).toEqual(["w", "x"])
  })

  it("learns only from fresh, decided outcomes whose tries agree", () => {
    expect(isLabel({ unit: "u", status: "passed_fresh", tries: ["pass"] })).toBe(true)
    expect(isLabel({ unit: "u", status: "failed", tries: ["fail", "fail"] })).toBe(true)
    expect(isLabel({ unit: "u", status: "reused", tries: ["pass"] })).toBe(false)
    expect(isLabel({ unit: "u", status: "unrun", tries: [] })).toBe(false)
    expect(isLabel({ unit: "u", status: "failed", tries: ["fail", "pass"] })).toBe(false)
    expect(isLabel({ unit: "u", status: "failed", tries: ["infra"] })).toBe(false)
    expect(isLabel({ unit: "u", status: "passed_fresh", tries: [] })).toBe(false)
    expect(isLabel({ unit: "u", status: "skipped", tries: ["pass"] })).toBe(false)
  })
})
