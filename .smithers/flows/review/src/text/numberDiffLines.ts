/** One line of a diff and its number, or `null` for a header or a line of the other side. */
export type DiffLine = { text: string; number: number | null }

/**
 * Reads the line numbers of a diff's new side, or of the old side of a
 * deleted file, which has no other.
 *
 * Git writes an unchanged blank line as nothing at all under
 * `diff.suppressBlankEmpty`. The hunk header's count tells one from the end of
 * the text.
 */
export function diffLines(diff: string, deleted: boolean): Array<DiffLine> {
  let next = -1
  let left = 0
  return diff.split("\n").map((text) => {
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(text)
    if (hunk) {
      next = Number(deleted ? hunk[1] : hunk[3])
      left = Number((deleted ? hunk[2] : hunk[4]) ?? 1)
      return { text, number: null }
    }
    const shown = text === "" ? left > 0 : text.startsWith(" ") || text.startsWith(deleted ? "-" : "+")
    if (next < 0 || !shown) return { text, number: null }
    left -= 1
    next += 1
    return { text, number: next - 1 }
  })
}

/**
 * Puts each line's number in front of it, so a prompt's reader can cite a line
 * by copying the number instead of counting from the hunk header. Removed
 * lines carry none, except in a deleted file.
 */
export function numberDiffLines(diff: string, deleted: boolean): string {
  let inHunk = false
  return diffLines(diff, deleted).map(({ number, text }) => {
    if (text.startsWith("@@ ")) inHunk = true
    if (number !== null) return `${String(number).padStart(6)} ${text}`
    return inHunk && !text.startsWith("@@ ") && text !== "" ? `${" ".repeat(7)}${text}` : text
  }).join("\n")
}
