import { applyPatch, reversePatch, type StructuredPatch } from "diff"

/**
 * Reverse a text receipt without moving a newline to a different line.
 * jsdiff treats the empty field after a final LF as a blank line and
 * applies newline markers to the file's end before matching any context.
 * Tag an unterminated line with one NUL and the end of the input with
 * two. Neither tag can occur in text receipts. Keep both out of the file.
 */
export const undoText = (content: string, patch: StructuredPatch): string | false => {
  if (content.includes("\0")) return false
  const reversed = reversePatch(patch)
  const hunks = []
  for (const hunk of reversed.hunks) {
    const lines: Array<string> = []
    for (const line of hunk.lines) {
      if (line.includes("\0")) return false
      if (line.startsWith("\\")) {
        const last = lines.at(-1)
        if (line !== "\\ No newline at end of file" || last === undefined || last.length < 2 || last.endsWith("\0")) {
          return false
        }
        lines[lines.length - 1] = last + "\0"
      } else lines.push(line)
    }
    hunks.push({ ...hunk, lines })
  }
  const source = content === "" || content.endsWith("\n") ? content : content + "\0\n"
  const result = applyPatch(source + "\0\0", { ...reversed, hunks }, { autoConvertLineEndings: false })
  if (result === false || !result.endsWith("\0\0")) return false
  const body = result.slice(0, -2)
  const text = body.endsWith("\0\n") ? body.slice(0, -2) : body
  return text.includes("\0") ? false : text
}
