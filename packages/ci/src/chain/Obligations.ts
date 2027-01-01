/**
 * Freezing `Q(C)` before any filtering: every discovered obligation with its
 * condition, blocker and units, plus a held blocker for any obligation of the
 * trusted parent that disappeared without a witnessed removal.
 *
 * @since 1.0.0
 */

import { canonicalDigest, compareText, sortedUnique } from "./Math.ts"
import type { Obligation, Origin } from "./ModelCore.ts"
import type { Inspection } from "./ModelEvents.ts"

/**
 * The blocker held on an obligation that vanished from the parent without a witnessed removal.
 *
 * @category obligations
 * @since 1.0.0
 */
export const UNEXPLAINED_DISAPPEARANCE = "unexplained_disappearance"

/**
 * Content-addressed obligation id: the same job, event, matrix cell, step and machine keep one id across commits.
 *
 * @category obligations
 * @since 1.0.0
 * @throws {never}
 */
export const obligationId = (origin: Origin): string => canonicalDigest(["obligation", origin])

/**
 * Whether an obligation is required: everything except a condition proven `no` with a witness.
 *
 * @category obligations
 * @since 1.0.0
 * @throws {never}
 */
export const isRequired = (obligation: Obligation): boolean =>
  !(obligation.condition === "no" && obligation.conditionProof !== null)

/**
 * The required obligations of a frozen set.
 *
 * @category obligations
 * @since 1.0.0
 * @throws {never}
 */
export const requiredOf = (obligations: ReadonlyArray<Obligation>): ReadonlyArray<Obligation> =>
  obligations.filter(isRequired)

/**
 * Every unit a required obligation names, sorted.
 *
 * @category obligations
 * @since 1.0.0
 * @throws {never}
 */
export const plannedUnitIds = (obligations: ReadonlyArray<Obligation>): ReadonlyArray<string> =>
  sortedUnique(requiredOf(obligations).flatMap((obligation) => obligation.units))

/**
 * What a step still needs: each blocker and each unknown condition of a required obligation.
 *
 * @category obligations
 * @since 1.0.0
 * @throws {never}
 */
export const needsOf = (obligations: ReadonlyArray<Obligation>): ReadonlyArray<string> =>
  requiredOf(obligations).flatMap((obligation) => [
    ...(obligation.blocker === null ? [] : [`blocker:${obligation.origin.job}:${obligation.blocker}`]),
    ...(obligation.condition === "unknown" ? [`unknown_condition:${obligation.origin.job}`] : [])
  ])

const jobKey = (origin: Origin): string => `${origin.source}\u0000${origin.job}`

/**
 * Freeze `Q(C)` from an inspection against the trusted parent's obligations.
 *
 * @category obligations
 * @since 1.0.0
 * @throws {never}
 */
export const freeze = (inspection: Inspection, parent: ReadonlyArray<Obligation>): ReadonlyArray<Obligation> => {
  const known = new Set(inspection.units.map((unit) => unit.id))
  const current = new Map<string, Obligation>()
  for (const workflow of inspection.workflows) {
    const id = obligationId(workflow.origin)
    if (current.has(id)) continue
    const units = sortedUnique(workflow.units)
    const unproved = workflow.condition === "no" && workflow.conditionProof === null
    const required = !(workflow.condition === "no" && workflow.conditionProof !== null)
    const blocker = workflow.blocker ??
      (unproved
        ? "unproved_condition"
        : required && units.length === 0
        ? "no_runnable_units"
        : required && units.some((unit) => !known.has(unit))
        ? "missing_unit"
        : null)
    current.set(id, {
      id,
      origin: workflow.origin,
      condition: unproved ? "unknown" : workflow.condition,
      conditionProof: workflow.conditionProof,
      units,
      equivalence: workflow.equivalence,
      blocker
    })
  }
  const present = new Set([...current.values()].map((obligation) => jobKey(obligation.origin)))
  const removed = new Set(inspection.removals.map((removal) => `${removal.source}\u0000${removal.job}`))
  for (const obligation of parent) {
    const key = jobKey(obligation.origin)
    if (present.has(key) || removed.has(key) || current.has(obligation.id)) continue
    current.set(obligation.id, { ...obligation, blocker: UNEXPLAINED_DISAPPEARANCE })
  }
  return [...current.values()].sort((a, b) => compareText(a.id, b.id))
}
