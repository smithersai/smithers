/**
 * Shared fixtures for the Layer 2 tests: wire-shaped object ids, Layer 1 decisions and scheduler candidates.
 */

import { canonicalDigest } from "../../src/chain/Math.ts"
import type { Decision } from "../../src/chain/ModelCore.ts"
import type { Candidate } from "../../src/factory/Schedule.ts"

/** A 40-character lowercase hex object id. */
export const oidOf = (label: string | number): string => canonicalDigest(["oid", label]).slice(0, 40)

/** A 64-character lowercase hex digest. */
export const hashOf = (label: string | number): string => canonicalDigest(["hash", label])

export const decisionOf = (oid: string, change: Partial<Decision> = {}): Decision => ({
  id: hashOf(`decision:${oid}`),
  stepId: hashOf(`step:${oid}`),
  oid,
  epoch: 2,
  graph: hashOf("graph"),
  generation: hashOf("generation"),
  features: hashOf("features"),
  scores: [
    { unit: "u0", riskPpm: 10, upperRiskPpm: 40, durationMs: 1000, signals: hashOf("s0"), rank: 0 },
    { unit: "u1", riskPpm: 5, upperRiskPpm: 20, durationMs: 2000, signals: hashOf("s1"), rank: 1 }
  ],
  abstain: null,
  assumptions: [],
  missing: [],
  reasons: [],
  ...change
})

export const candidateOf = (pr: number, change: Partial<Candidate> = {}): Candidate => {
  const tip = change.integratedTip ?? oidOf(`tip${pr}`)
  return {
    pr,
    source: oidOf(`source${pr}`),
    commits: [tip],
    integratedTip: tip,
    decision: decisionOf(tip),
    upperRiskPpm: 100,
    effectiveStageFloorBps: 9900,
    estimatedEarlyMs: 60_000,
    estimatedReviewMs: 1_000,
    touchSet: hashOf(`touch${pr}`),
    evidenceValid: true,
    interveningDispatch: false,
    activeIncident: false,
    protectedBarrier: false,
    mandatoryPerShaGate: false,
    ...change
  }
}

/** A time at the start of a UTC day. */
export const DAY0 = Date.UTC(2026, 11, 30)

/** Calibration samples with real skill over their 10% base rate: failures scored high, passes scored low. */
export const skilledCalibration: ReadonlyArray<{ readonly riskPpm: number; readonly failed: boolean }> = Array.from(
  { length: 100 },
  (_, i) => (i < 10 ? { riskPpm: 700_000, failed: true } : { riskPpm: 20_000, failed: false })
)
