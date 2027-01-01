/**
 * Calibrated operating points for the confidence knob (ADR-06).
 *
 * The knob `r = confidenceBps / 10000` is the target recall for catching a genuinely failing change early on the
 * speculative unsafe head. An operating point is a risk threshold: every unit whose Layer 1 risk is at or above it
 * runs early. On a frozen validation frontier of failing changes, the fitted threshold is the highest one whose
 * Wilson one-sided 95% lower bound on the catch rate still reaches `r`. Caught changes only fall as the threshold
 * rises, so a higher `r` never raises the threshold and the selected sets are nested: raising confidence adds
 * checks and never swaps one out. `r = 1` (and the `release` stage, which forces it) selects every unit and
 * disables omissions.
 *
 * Only fresh, attributable outcomes become labels: a reused result, an `UNRUN` revision or an attempt whose tries
 * disagree teaches nothing.
 *
 * @since 1.0.0
 */

import { wilsonLower95 } from "../chain/Math.ts"

/**
 * Which head a decision is for: the speculative unsafe head honors the knob, a release forces 100%.
 *
 * @category models
 * @since 1.0.0
 */
export type Stage = "unsafe" | "release"

/**
 * One genuinely failing change in the validation frontier: the Layer 1 upper risk of each unit that failed on it.
 *
 * @category models
 * @since 1.0.0
 */
export interface FailingChange {
  readonly change: string
  readonly failedUnitRiskPpm: ReadonlyArray<number>
}

/**
 * A fitted operating point.
 *
 * @category models
 * @since 1.0.0
 */
export interface OperatingPoint {
  /** Units at or above this risk run early; `0` runs every unit. */
  readonly thresholdPpm: number
  readonly targetBps: number
  readonly caught: number
  readonly total: number
  /** Whether every unit runs (100%, a release, or no threshold met the target). */
  readonly full: boolean
}

const Z2 = 1.6448536269514722 ** 2

/**
 * The effective target of a stage: a release always forces 100%.
 *
 * @category training
 * @since 1.0.0
 * @throws {never}
 */
export const effectiveBps = (
  confidenceBps: number,
  stage: Stage
): number => (stage === "release" ? 10000 : confidenceBps)

/**
 * The fewest failing changes, all caught, whose Wilson lower bound reaches the target (268 at 99.00%); `0` at 100%,
 * where nothing is omitted and no support is needed.
 *
 * @category training
 * @since 1.0.0
 * @throws {never}
 */
export const supportRequired = (targetBps: number): number => {
  if (targetBps >= 10000) return 0
  const r = targetBps / 10000
  let total = Math.max(1, Math.ceil((Z2 * r) / (1 - r)) - 2)
  while (wilsonLower95(total, total) < r) total++
  return total
}

/**
 * Whether `caught` of `total` meets the target by its Wilson lower bound; an empty frontier never does.
 *
 * @category training
 * @since 1.0.0
 * @throws {never}
 */
export const meetsTarget = (caught: number, total: number, targetBps: number): boolean =>
  total > 0 && wilsonLower95(caught, total) >= targetBps / 10000

const highestRisk = (change: FailingChange): number => Math.max(-1, ...change.failedUnitRiskPpm)

/**
 * The frontier with one entry per distinct change, in first-seen order: repeated rows of one failing change are one
 * piece of support, not many. When the copies disagree, the one the model ranked lowest stands for the change, so
 * consolidation never makes a change look easier to catch.
 *
 * @category training
 * @since 1.0.0
 * @throws {never}
 */
export const distinctChanges = (frontier: ReadonlyArray<FailingChange>): ReadonlyArray<FailingChange> => {
  const byChange = new Map<string, FailingChange>()
  for (const change of frontier) {
    const seen = byChange.get(change.change)
    if (seen === undefined || highestRisk(change) < highestRisk(seen)) byChange.set(change.change, change)
  }
  return [...byChange.values()]
}

/**
 * Fit the operating point for a target on a frozen frontier of failing changes, counted by distinct change.
 *
 * @category training
 * @since 1.0.0
 * @throws {never}
 */
export const fitOperatingPoint = (
  frontier: ReadonlyArray<FailingChange>,
  confidenceBps: number,
  stage: Stage
): OperatingPoint => {
  const targetBps = effectiveBps(confidenceBps, stage)
  const distinct = distinctChanges(frontier)
  const total = distinct.length
  const full: OperatingPoint = { thresholdPpm: 0, targetBps, caught: total, total, full: true }
  if (targetBps >= 10000) return full
  const risks = distinct.map(highestRisk)
  const thresholds = [...new Set(risks.filter((risk) => risk > 0))].sort((a, b) => b - a)
  for (const threshold of thresholds) {
    const caught = risks.filter((risk) => risk >= threshold).length
    if (meetsTarget(caught, total, targetBps)) {
      return { thresholdPpm: threshold, targetBps, caught, total, full: false }
    }
  }
  return full
}

/**
 * The units an operating point runs early, in rank order: every unit when the point is full, else the top-ranked
 * unit and every unit at or above the threshold. The top-ranked unit always runs, at every setting, so the sets
 * stay nested.
 *
 * @category training
 * @since 1.0.0
 * @throws {never}
 */
export const selectedUnits = (
  scores: ReadonlyArray<{ readonly unit: string; readonly upperRiskPpm: number; readonly rank: number }>,
  point: OperatingPoint
): ReadonlyArray<string> =>
  [...scores]
    .sort((a, b) => a.rank - b.rank)
    .filter((score, index) => point.full || index === 0 || score.upperRiskPpm >= point.thresholdPpm)
    .map((score) => score.unit)

/**
 * One observed outcome offered as a training label.
 *
 * @category models
 * @since 1.0.0
 */
export interface Outcome {
  readonly unit: string
  readonly status: "passed_fresh" | "reused" | "failed" | "skipped" | "cancelled" | "unrun"
  readonly tries: ReadonlyArray<"pass" | "fail" | "infra">
}

/**
 * Whether an outcome may teach the model: fresh, decided, and with tries that agree.
 *
 * @category training
 * @since 1.0.0
 * @throws {never}
 */
export const isLabel = (outcome: Outcome): boolean =>
  (outcome.status === "passed_fresh" || outcome.status === "failed") &&
  outcome.tries.length > 0 &&
  outcome.tries.every((attempt) => attempt === outcome.tries[0]) &&
  outcome.tries[0] === (outcome.status === "failed" ? "fail" : "pass")

/**
 * A completed run in time order, for splitting the history chronologically.
 *
 * @category models
 * @since 1.0.0
 */
export interface CompletedRun {
  readonly id: string
  readonly completedAt: number
}

/**
 * Split completed runs chronologically 50/20/15/15 into train, calibrate, validate and test. Runs completing at the
 * same instant always share a split, and a run id seen twice keeps its first place, so nothing leaks across.
 *
 * @category training
 * @since 1.0.0
 * @throws {never}
 */
export const chronologicalSplit = <A extends CompletedRun>(runs: ReadonlyArray<A>): {
  readonly train: ReadonlyArray<A>
  readonly calibrate: ReadonlyArray<A>
  readonly validate: ReadonlyArray<A>
  readonly test: ReadonlyArray<A>
} => {
  const seen = new Set<string>()
  const unique = [...runs]
    .sort((a, b) => a.completedAt - b.completedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .filter((run) => {
      if (seen.has(run.id)) return false
      seen.add(run.id)
      return true
    })
  const cut = (share: number, from: number): number => {
    let index = Math.max(from, Math.round(unique.length * share))
    while (index > 0 && index < unique.length && unique[index]!.completedAt === unique[index - 1]!.completedAt) index++
    return index
  }
  const a = cut(0.5, 0)
  const b = cut(0.7, a)
  const c = cut(0.85, b)
  return {
    train: unique.slice(0, a),
    calibrate: unique.slice(a, b),
    validate: unique.slice(b, c),
    test: unique.slice(c)
  }
}
