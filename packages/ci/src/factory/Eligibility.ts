/**
 * Whether the speculative unsafe head may omit checks now (ADR-06, tier 2A).
 *
 * Omissions need a fitted operating point with Wilson support for the chosen confidence (268 all-caught distinct
 * failing changes at 99.00%), positive Brier skill over the base rate on the same calibration samples (so a trivial all-zero
 * or constant base-rate predictor is rejected), a valid and current model, no drift (`PSI > 0.25`), no active guard
 * or cache incident, no kill switch and a certified stratum. Any one missing fails open to full prioritized execution before the next
 * decision, with the exact reason and support shown. The safe head never depends on this.
 *
 * @since 1.0.0
 */

import { DRIFT_PSI_LIMIT } from "../chain/Classifier.ts"
import type { Preferences } from "./Preferences.ts"
import { effectiveBps, type FailingChange, fitOperatingPoint, type Stage, supportRequired } from "./Training.ts"

/**
 * Why omissions are or are not allowed.
 *
 * @category models
 * @since 1.0.0
 */
export type EligibilityReason =
  | "eligible"
  | "full_by_preference"
  | "release"
  | "kill_switch"
  | "invalid_model"
  | "stale_model"
  | "active_incident"
  | "drift"
  | "uncertified_stratum"
  | "calibration_learning"

/**
 * What the eligibility check reads.
 *
 * @category models
 * @since 1.0.0
 */
export interface EligibilityInput {
  readonly preferences: Pick<Preferences, "confidenceBps">
  readonly stage: Stage
  readonly frontier: ReadonlyArray<FailingChange>
  readonly psi: number
  readonly modelValid: boolean
  readonly modelStale: boolean
  readonly activeIncident: boolean
  readonly killSwitch: boolean
  readonly stratumCertified: boolean
  /** The calibration split's predictions and outcomes; none means no skill has been shown. */
  readonly calibration?: ReadonlyArray<CalibrationSample>
}

/**
 * One calibration sample: the predicted failure risk of a unit and whether it genuinely failed.
 *
 * @category models
 * @since 1.0.0
 */
export interface CalibrationSample {
  readonly riskPpm: number
  readonly failed: boolean
}

/**
 * The Brier skill of a set of predictions.
 *
 * @category models
 * @since 1.0.0
 */
export interface BrierSkill {
  /** `1 - Brier(model) / Brier(base rate)`; `0` for the base rate itself, `1` for a perfect predictor. */
  readonly score: number
  /** Whether the model is strictly better than the base rate, decided exactly in integers. */
  readonly positive: boolean
}

const PPM = 1_000_000n

/**
 * The Brier skill score of the predictions against the base rate of the same samples, or `null` when it is undefined:
 * no samples, a risk outside `0..1_000_000` ppm, or outcomes that never vary (the base rate is then already perfect).
 *
 * @category eligibility
 * @since 1.0.0
 * @throws {never}
 */
export const brierSkill = (samples: ReadonlyArray<CalibrationSample>): BrierSkill | null => {
  if (samples.some((s) => !Number.isSafeInteger(s.riskPpm) || s.riskPpm < 0 || s.riskPpm > 1_000_000)) return null
  const n = BigInt(samples.length)
  const failed = BigInt(samples.filter((s) => s.failed).length)
  // Scaled by n * 1e12: the model's summed squared error, and the base rate's `n * p * (1 - p)`.
  const model = n * samples.reduce((sum, s) => sum + (BigInt(s.riskPpm) - (s.failed ? PPM : 0n)) ** 2n, 0n)
  const reference = PPM * PPM * failed * (n - failed)
  if (reference === 0n) return null
  return { score: 1 - Number(model) / Number(reference), positive: model < reference }
}

/**
 * The verdict: whether to omit, at which threshold, and the support behind it.
 *
 * @category models
 * @since 1.0.0
 */
export interface Eligibility {
  readonly omit: boolean
  readonly reason: EligibilityReason
  readonly confidenceBps: number
  readonly effectiveBps: number
  readonly thresholdPpm: number
  readonly support: number
  readonly supportRequired: number
  readonly brierSkill: number | null
  readonly message: string
}

const MESSAGES: Readonly<Record<EligibilityReason, string>> = {
  eligible: "Calibrated",
  full_by_preference: "100% runs all checks early",
  release: "A release runs all checks",
  kill_switch: "Prioritizing all checks · omissions switched off",
  invalid_model: "Prioritizing all checks · model invalid",
  stale_model: "Prioritizing all checks · model stale",
  active_incident: "Prioritizing all checks · incident open",
  drift: "Prioritizing all checks · inputs drifted",
  uncertified_stratum: "Prioritizing all checks · change type not calibrated",
  calibration_learning: "Prioritizing all checks · waiting for calibration support"
}

const NO_SKILL = "Prioritizing all checks · no skill over the base rate"

/**
 * Decide eligibility. Checks run from the strongest reason to fail open to the weakest, so the reason shown is the
 * one that matters most.
 *
 * @category eligibility
 * @since 1.0.0
 * @throws {never}
 */
export const eligibility = (input: EligibilityInput): Eligibility => {
  const confidenceBps = input.preferences.confidenceBps
  const target = effectiveBps(confidenceBps, input.stage)
  const point = fitOperatingPoint(input.frontier, confidenceBps, input.stage)
  const required = supportRequired(target)
  // Support is distinct failing changes: repeated rows of one change count once.
  const support = point.total
  const skill = brierSkill(input.calibration ?? [])
  const skilled = skill?.positive === true
  const reason: EligibilityReason = input.stage === "release"
    ? "release"
    : target >= 10000
    ? "full_by_preference"
    : input.killSwitch
    ? "kill_switch"
    : !input.modelValid
    ? "invalid_model"
    : input.modelStale
    ? "stale_model"
    : input.activeIncident
    ? "active_incident"
    : input.psi > DRIFT_PSI_LIMIT || Number.isNaN(input.psi)
    ? "drift"
    : !input.stratumCertified
    ? "uncertified_stratum"
    : point.full || !skilled
    ? "calibration_learning"
    : "eligible"
  const omit = reason === "eligible"
  const unskilled = reason === "calibration_learning" && !point.full
  const counted = unskilled
    ? ` (Brier skill: ${skill === null ? "none" : skill.score.toFixed(4)})`
    : reason === "calibration_learning" || omit
    ? ` (support: ${support}/${required})`
    : ""
  return {
    omit,
    reason,
    confidenceBps,
    effectiveBps: target,
    thresholdPpm: omit ? point.thresholdPpm : 0,
    support,
    supportRequired: required,
    brierSkill: skill?.score ?? null,
    message: `${unskilled ? NO_SKILL : MESSAGES[reason]}${counted}`
  }
}
