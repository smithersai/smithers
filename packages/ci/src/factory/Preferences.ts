/**
 * The two knobs and the rest of a line's saved preferences: defaults, strict validation of every change and
 * optimistic concurrency on the settings revision (`rev`). A change against a revision that has moved is refused
 * as stale with the current revision, so two concurrent saves yield one accepted revision and one stale refusal.
 *
 * Preferences steer Layer 2 only. Nothing here reaches `chain/`: required obligations and the safe-head predicate
 * are the same at every setting.
 *
 * @since 1.0.0
 */

/**
 * A line's preferences.
 *
 * @category models
 * @since 1.0.0
 */
export interface Preferences {
  readonly confidenceBps: number
  readonly budgetMinutes: number | null
  readonly throughput: "individual" | "balanced" | "throughput"
  readonly ultra: "auto" | "off"
  readonly coldHours: number
  readonly settlement: "safe" | "paused"
  readonly context: boolean
}

/**
 * Saved preferences with their revision and private guidance.
 *
 * @category models
 * @since 1.0.0
 */
export interface SettingsRecord extends Preferences {
  readonly rev: number
  readonly hint: string | null
}

/**
 * The defaults of an unconfigured line: 99.00% confidence, no daily budget, balanced, Ultra-Fast Mode on auto, a
 * cold audit every 24 hours, settlement of the safe head and no external context.
 *
 * @category constructors
 * @since 1.0.0
 */
export const DEFAULTS: Preferences = {
  confidenceBps: 9900,
  budgetMinutes: null,
  throughput: "balanced",
  ultra: "auto",
  coldHours: 24,
  settlement: "safe",
  context: false
}

/**
 * The lowest and highest confidence, in basis points.
 *
 * @category constants
 * @since 1.0.0
 */
export const CONFIDENCE_RANGE = { min: 9000, max: 10000 } as const

/**
 * The longest private hint, in characters.
 *
 * @category constants
 * @since 1.0.0
 */
export const HINT_LIMIT = 2000

/**
 * A fresh settings record at revision 0.
 *
 * @category constructors
 * @since 1.0.0
 * @throws {never}
 */
export const initialSettings = (): SettingsRecord => ({ ...DEFAULTS, rev: 0, hint: null })

const integerIn = (value: unknown, min: number, max: number): boolean =>
  Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max

const oneOf = (...values: ReadonlyArray<string>) => (value: unknown): boolean =>
  typeof value === "string" && values.includes(value)

const fields: Readonly<Record<keyof Preferences, (value: unknown) => boolean>> = {
  confidenceBps: (value) => integerIn(value, CONFIDENCE_RANGE.min, CONFIDENCE_RANGE.max),
  budgetMinutes: (value) => value === null || integerIn(value, 1, 100_000),
  throughput: oneOf("individual", "balanced", "throughput"),
  ultra: oneOf("auto", "off"),
  coldHours: (value) => integerIn(value, 1, 168),
  settlement: oneOf("safe", "paused"),
  context: (value) => typeof value === "boolean"
}

/**
 * A validated change, or the fields that made it invalid.
 *
 * @category models
 * @since 1.0.0
 */
export type PatchCheck =
  | { readonly ok: true; readonly patch: Partial<Preferences> }
  | { readonly ok: false; readonly invalid: ReadonlyArray<string> }

/**
 * Validate a change: at least one known field, and every field in range.
 *
 * @category validation
 * @since 1.0.0
 * @throws {never}
 */
export const validatePatch = (patch: unknown): PatchCheck => {
  if (patch === null || typeof patch !== "object" || Array.isArray(patch)) return { ok: false, invalid: ["patch"] }
  const entries = Object.entries(patch)
  if (entries.length === 0) return { ok: false, invalid: ["patch"] }
  const invalid = entries
    .filter(([key, value]) => !Object.hasOwn(fields, key) || !fields[key as keyof Preferences](value))
    .map(([key]) => key)
  return invalid.length === 0 ? { ok: true, patch: patch } : { ok: false, invalid }
}

/**
 * Parse a percentage such as `99`, `99.9` or `99.00` into basis points. Anything finer than 0.01%, outside
 * 90.00%–100.00%, or not a plain decimal (`NaN`, `1e2`, `99.`) is refused as `null`.
 *
 * @category validation
 * @since 1.0.0
 * @throws {never}
 */
export const percentToBps = (text: string): number | null => {
  const match = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(text.trim())
  if (match === null) return null
  const bps = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"))
  return integerIn(bps, CONFIDENCE_RANGE.min, CONFIDENCE_RANGE.max) ? bps : null
}

/**
 * Basis points as a percentage with two decimals, such as `99.00%`.
 *
 * @category formatting
 * @since 1.0.0
 * @throws {never}
 */
export const bpsToPercent = (bps: number): string => `${Math.floor(bps / 100)}.${String(bps % 100).padStart(2, "0")}%`

/**
 * The outcome of a settings write.
 *
 * @category models
 * @since 1.0.0
 */
export type SettingsWrite =
  | { readonly ok: true; readonly record: SettingsRecord }
  | { readonly ok: false; readonly code: "stale"; readonly currentRev: number }
  | { readonly ok: false; readonly code: "invalid"; readonly invalid: ReadonlyArray<string> }

/**
 * Apply a change written against `expectedRev`; the revision advances by one when it is accepted.
 *
 * @category commands
 * @since 1.0.0
 * @throws {never}
 */
export const applyPatch = (record: SettingsRecord, patch: unknown, expectedRev: number): SettingsWrite => {
  if (expectedRev !== record.rev) return { ok: false, code: "stale", currentRev: record.rev }
  const checked = validatePatch(patch)
  if (!checked.ok) return { ok: false, code: "invalid", invalid: checked.invalid }
  return { ok: true, record: { ...record, ...checked.patch, rev: record.rev + 1 } }
}

/**
 * Replace (`text`) or clear (`null`) the private guidance written against `expectedRev`.
 *
 * @category commands
 * @since 1.0.0
 * @throws {never}
 */
export const setHint = (record: SettingsRecord, text: string | null, expectedRev: number): SettingsWrite => {
  if (expectedRev !== record.rev) return { ok: false, code: "stale", currentRev: record.rev }
  if (text !== null && (text.trim().length === 0 || [...text].length > HINT_LIMIT)) {
    return { ok: false, code: "invalid", invalid: ["text"] }
  }
  return { ok: true, record: { ...record, hint: text, rev: record.rev + 1 } }
}

/**
 * The saved preferences as the wire shows them: whether a hint exists, never its text.
 *
 * @category projections
 * @since 1.0.0
 * @throws {never}
 */
export const publicSettings = (record: SettingsRecord): Preferences & {
  readonly hasHint: boolean
  readonly rev: number
} => ({
  confidenceBps: record.confidenceBps,
  budgetMinutes: record.budgetMinutes,
  throughput: record.throughput,
  ultra: record.ultra,
  coldHours: record.coldHours,
  settlement: record.settlement,
  context: record.context,
  hasHint: record.hint !== null,
  rev: record.rev
})
