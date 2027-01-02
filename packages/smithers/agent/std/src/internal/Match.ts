/**
 * Exact block location, and the pre-image reported when it misses.
 *
 * The editing flows locate a caller's block byte-exactly and refuse everything
 * else. The tolerant cascade this module used to apply — trailing-whitespace
 * insensitive, then inner-whitespace collapsed — is gone from the *apply* path,
 * because a match that is not the caller's bytes is an edit the caller never
 * inspected: on django-11490 a sixteen-space anchor matched inside a
 * twenty-space line and silently dedented a guard, and on sympy-15380 a
 * "successful" fuzzy apply corrupted the file it reported editing. Prior art is
 * `reference/opencode`'s replacer cascade (`tool/edit.ts`), and this is where we
 * deviate from it deliberately.
 *
 * The cascade survives as *diagnosis*. A miss is only expensive when it is
 * silent: the agent re-reads, re-guesses, and re-misses. {@link nearest} runs
 * the same loose strategies to find where the caller's block actually sits and
 * returns that region's real bytes and line range, so the failing cell can
 * re-anchor from reality inside the same frame rather than buying another one.
 *
 * @since 1.0.0
 */

import { sourceLines } from "./Text.ts"

/**
 * One located block: the exact source span the needle matched.
 *
 * @category models
 * @since 1.0.0
 */
export interface Located {
  readonly start: number
  readonly end: number
  readonly startLine: number
  readonly endLine: number
}

/**
 * The real file region nearest a needle that did not match.
 *
 * `text` is raw file bytes, never line-number prefixed, so a caller can quote it
 * back as an anchor without editing it first.
 *
 * @category models
 * @since 1.0.0
 */
export interface Nearest {
  readonly startLine: number
  readonly endLine: number
  readonly text: string
  /** The first line whose leading tabs and spaces differ, when a unique block differs in nothing else. */
  readonly indent?: { readonly line: number; readonly actual: string; readonly expected: string } | undefined
}

/**
 * The 1-based line a byte offset falls on.
 *
 * @category matching
 * @since 1.0.0
 */
export const lineAt = (content: string, offset: number): number => {
  let line = 1
  for (let index = 0; index < offset && index < content.length; index++) {
    if (content[index] === "\n") line++
  }
  return line
}

/**
 * Every byte-exact occurrence of `needle` in `content`.
 *
 * @category matching
 * @since 1.0.0
 */
export const locate = (content: string, needle: string): ReadonlyArray<Located> => {
  const found: Array<Located> = []
  let cursor = content.indexOf(needle)
  let line = 1
  let scanned = 0
  while (cursor >= 0) {
    for (let index = scanned; index < cursor; index++) {
      if (content[index] === "\n") line++
    }
    scanned = cursor
    const startLine = line
    let endLine = line
    for (let index = 0; index < needle.length - 1; index++) {
      if (needle[index] === "\n") endLine++
    }
    found.push({ start: cursor, end: cursor + needle.length, startLine, endLine })
    // Resume past the match, not one byte into it. A caller replaces these spans
    // in order, so overlapping occurrences are not separately replaceable: in
    // "aaa" the anchor "aa" is reported once, because consuming the first
    // occurrence leaves no second one. Scanning by one byte instead reported
    // both, and the splice wrote the replacement over bytes the first span
    // already owned.
    cursor = content.indexOf(needle, cursor + needle.length)
  }
  return found
}

// Scan from the end. An end-anchored regex retries at every character of a
// leading or interior run, so long indentation costs quadratic time.
const trimmedRight = (line: string): string => {
  let end = line.length
  while (end > 0 && (line[end - 1] === " " || line[end - 1] === "\t")) end--
  return line.slice(0, end)
}

const collapsed = (line: string): string => line.replace(/[ \t]+/g, " ").trim()

const unindented = (line: string): string => line.replace(/^[ \t]+/, "")

const matchByLine = (
  haystack: ReadonlyArray<string>,
  target: ReadonlyArray<string>,
  from = 0
): number => {
  if (target.length === 1) return haystack.indexOf(target[0]!, from)
  // Knuth-Morris-Pratt. After a mismatch the longest matching prefix may
  // start another block. Reuse it to avoid rescanning repeated lines.
  const prefix = new Uint32Array(target.length)
  for (let i = 1, n = 0; i < target.length; i++) {
    while (n > 0 && target[i] !== target[n]) n = prefix[n - 1]!
    if (target[i] === target[n]) n++
    prefix[i] = n
  }
  for (let i = from, n = 0; i < haystack.length; i++) {
    while (n > 0 && haystack[i] !== target[n]) n = prefix[n - 1]!
    if (haystack[i] === target[n]) n++
    if (n === target.length) return i + 1 - n
  }
  return -1
}

/** The only block that matches once leading tabs and spaces are ignored, with its first differing line. */
const indentMismatch = (haystack: ReadonlyArray<string>, wanted: ReadonlyArray<string>) => {
  const lines = haystack.map(unindented)
  const target = wanted.map(unindented)
  const at = matchByLine(lines, target)
  if (at < 0 || matchByLine(lines, target, at + 1) >= 0) return undefined
  // A needle may start inside a line, so its first line only has to end the file's line.
  const offset = wanted.findIndex((line, index) =>
    index === 0 ? !haystack[at]!.endsWith(line) : line !== haystack[at + index]
  )
  if (offset < 0) return undefined
  const indentOf = (line: string): string => line.slice(0, line.length - target[offset]!.length)
  return {
    at,
    indent: {
      line: at + offset + 1,
      actual: indentOf(haystack[at + offset]!),
      expected: indentOf(wanted[offset]!)
    }
  }
}

/**
 * The real region a failed needle was aiming at, with its line range.
 *
 * Prefer a unique block that differs only in indentation, and report where.
 * Otherwise try the block with trailing whitespace removed, then with inner
 * whitespace collapsed. When only part survives, prefer the longest shared nonblank
 * line so that a brace does not hide a more specific match. This only
 * selects the diagnostic excerpt. Edits still require an exact match.
 *
 * @category matching
 * @since 1.0.0
 */
export const nearest = (content: string, needle: string, pad = 3): Nearest | undefined => {
  const haystack = sourceLines(content)
  const wanted = [...sourceLines(needle)]
  const mismatch = needle.trim() === "" ? undefined : indentMismatch(haystack, wanted)
  while (wanted.length > 0 && wanted[wanted.length - 1] === "") wanted.pop()
  if (wanted.length === 0) return undefined
  let at = mismatch?.at ?? matchByLine(haystack.map(trimmedRight), wanted.map(trimmedRight))
  let span = wanted.length
  if (at < 0) {
    const lines = haystack.map(collapsed)
    const target = wanted.map(collapsed)
    at = matchByLine(lines, target)
    if (at < 0) {
      const anchors = new Set(target)
      let longest = 0
      for (let index = 0; index < lines.length; index++) {
        const line = lines[index]!
        if (line.length > longest && anchors.has(line)) {
          at = index
          longest = line.length
        }
      }
      span = 1
    }
  }
  if (at < 0) return undefined
  const from = Math.max(0, at - pad)
  const to = Math.min(haystack.length, at + span + pad)
  return { startLine: from + 1, endLine: to, text: haystack.slice(from, to).join("\n"), indent: mismatch?.indent }
}

/**
 * The applied region rendered back for inspection: raw bytes, plus its range.
 *
 * A bad edit is only expensive when it is invisible. sphinx-7233 lost its
 * verdict to an in-cell string surgery that captured an `else` branch, and the
 * model never saw the hunk it had written.
 *
 * @category matching
 * @since 1.0.0
 */
export const hunk = (content: string, start: number, end: number, pad = 2): Nearest => {
  const startLine = lineAt(content, start)
  const endLine = startLine + Math.max(0, content.slice(start, end).split("\n").length - 1)
  const haystack = sourceLines(content)
  const from = Math.max(0, startLine - 1 - pad)
  const to = Math.min(haystack.length, endLine + pad)
  return { startLine: from + 1, endLine: to, text: haystack.slice(from, to).join("\n") }
}
