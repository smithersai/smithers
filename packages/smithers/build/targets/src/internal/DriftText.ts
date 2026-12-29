/**
 * Says where a checked-in file and its regenerated form first differ.
 *
 * A stale generated file is reported by its message alone, often from a CI log
 * where neither version is at hand. The message therefore has to show the
 * difference, not only that one exists.
 *
 * @since 1.0.0
 */

/** Maximum code units of one line that a message shows. */
const maximumExcerptCodeUnits = 200

/** Code units shown before the first difference when a long line is cut. */
const leadingCodeUnits = 80

const excerpt = (line: string | undefined, column: number): string => {
  if (line === undefined) return "(end of file)"
  if (line.length <= maximumExcerptCodeUnits) return JSON.stringify(line)
  // Two long lines often share their beginning. Cutting both there would show the same text twice.
  const start = column < maximumExcerptCodeUnits ? 0 : column - leadingCodeUnits
  const end = start + maximumExcerptCodeUnits
  return JSON.stringify(`${start > 0 ? "..." : ""}${line.slice(start, end)}${end < line.length ? "..." : ""}`)
}

/** The first position at which two sequences differ, or the length of the shorter one. */
const firstDifferent = <A>(left: ArrayLike<A>, right: ArrayLike<A>): number => {
  const shared = Math.min(left.length, right.length)
  let position = 0
  while (position < shared && left[position] === right[position]) position++
  return position
}

/**
 * How long both versions are, and the first line that differs, as each has it.
 *
 * @since 1.0.0
 * @private
 */
export const firstDifference = (checkedIn: string, regenerated: string): string => {
  const before = checkedIn.split("\n")
  const after = regenerated.split("\n")
  const line = firstDifferent(before, after)
  const column = firstDifferent(before[line] ?? "", after[line] ?? "")
  return `${before.length} line(s) checked in, ${after.length} regenerated; ` +
    `first difference at line ${line + 1}: ${excerpt(before[line], column)} became ${excerpt(after[line], column)}`
}
