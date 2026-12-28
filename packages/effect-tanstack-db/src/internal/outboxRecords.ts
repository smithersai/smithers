/**
 * The outbox's support rows: lists it keeps beside the stored writes. Each
 * can be rebuilt from the writes themselves, so a damaged one reads as empty
 * and is reported as damaged instead of stopping the outbox.
 *
 * @since 0.4.0
 */

/**
 * A support row's entries, and whether the stored value was damaged.
 *
 * @category models
 * @since 0.4.0
 */
export interface Listed<A> {
  readonly entries: ReadonlyArray<A>
  readonly damaged: boolean
}

/**
 * One write's place in a saved order migration.
 *
 * @category models
 * @since 0.4.0
 */
export interface Assignment {
  readonly key: string
  readonly sequence: number
}

const listed = <A>(stored: string | null, isEntry: (entry: unknown) => entry is A): Listed<A> => {
  if (stored === null) return { entries: [], damaged: false }
  let value: unknown
  try {
    value = JSON.parse(stored)
  } catch {
    return { entries: [], damaged: true }
  }
  return Array.isArray(value) && value.every(isEntry)
    ? { entries: value, damaged: false }
    : { entries: [], damaged: true }
}

const isString = (entry: unknown): entry is string => typeof entry === "string"

const isAssignment = (entry: unknown): entry is Assignment =>
  typeof entry === "object" && entry !== null &&
  typeof (entry as Partial<Assignment>).key === "string" && Number.isFinite((entry as Partial<Assignment>).sequence)

/**
 * The storage keys or write ids a support row lists.
 *
 * @category reads
 * @since 0.4.0
 */
export const storedNames = (stored: string | null): Listed<string> => listed(stored, isString)

/**
 * The order migration a crash left unfinished.
 *
 * @category reads
 * @since 0.4.0
 */
export const storedPlan = (stored: string | null): Listed<Assignment> => listed(stored, isAssignment)

/**
 * The stored admission counter, or none when it isn't one: the next sequence
 * can't be allocated from it.
 *
 * @category reads
 * @since 0.4.0
 */
export const storedCounter = (stored: string | null): number | undefined => {
  const counter = Number(stored ?? 0)
  return Number.isSafeInteger(counter) && counter >= 0 ? counter : undefined
}
