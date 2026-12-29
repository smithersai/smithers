import { diffLines, numberDiffLines } from "./numberDiffLines.ts"
import { trimDiff } from "./trimDiff.ts"

/** Where a reader has to look: new-side lines when known, otherwise the quoted code. */
export type ExcerptSite = { startLine: number; endLine: number; existingCode: string }

/** A common line such as `return null` can start dozens of places; the first few are enough to judge by. */
const PLACES_PER_QUOTE = 5

/**
 * Numbers a diff's lines and, when the result is longer than `limit`, keeps the
 * parts around `sites` instead of the top of the file.
 *
 * A site is its first and last line, so one finding about a whole file leaves
 * room for the others. Each gets the same number of lines on both sides, as
 * many as fit. Lines too long for all of them to fit are cut short. A site with
 * no line is every place its quoted code starts. The file header stays, and
 * each gap says how many lines it hides. A diff in which no site can be found
 * is cut at the end, like any other prompt's.
 *
 * @since 1.0.0
 * @category constructors
 */
export function excerptAround(
  diff: string,
  deleted: boolean,
  sites: ReadonlyArray<ExcerptSite>,
  limit: number
): string {
  const numbered = numberDiffLines(diff, deleted)
  if (numbered.length <= limit) return numbered
  const text = numbered.split("\n")
  const lines = diffLines(diff, deleted)
  const found = sites.flatMap((site): Array<number> => {
    if (site.startLine > 0) {
      const inside = lines.flatMap(({ number }, index) =>
        number !== null && number >= site.startLine && number <= site.endLine ? [index] : []
      )
      return inside.length === 0 ? [] : [inside[0]!, inside.at(-1)!]
    }
    const quoted = site.existingCode.split("\n").map((line) => line.trim()).find((line) => line !== "")
    if (quoted === undefined) return []
    return lines.flatMap((line, index) => line.text.replace(/^[-+ ]/, "").trim() === quoted ? [index] : [])
      .slice(0, PLACES_PER_QUOTE)
  })
  if (found.length === 0) return trimDiff(numbered, limit)

  const header = Math.max(lines.findIndex((line) => line.text.startsWith("@@ ")), 0)
  const cut = (radius: number): string => {
    const kept = text.map((_, index) => index <= header || found.some((at) => Math.abs(index - at) <= radius))
    const out: Array<string> = []
    let hidden = 0
    kept.forEach((keep, index) => {
      if (!keep) hidden += 1
      if (hidden > 0 && (keep || index === kept.length - 1)) {
        out.push(`[${hidden} diff lines not shown]`)
        hidden = 0
      }
      if (keep) out.push(text[index]!)
    })
    return out.join("\n")
  }
  if (cut(0).length > limit) {
    // Half for the lines, half for the gap markers between them.
    const width = Math.floor(limit / (2 * (found.length + header + 1)))
    text.forEach((line, index) => {
      if (line.length > width) text[index] = `${line.slice(0, width)}…`
    })
  }
  let fits = 0
  for (let step = 2 ** Math.floor(Math.log2(text.length)); step >= 1; step /= 2) {
    if (cut(fits + step).length <= limit) fits += step
  }
  return trimDiff(cut(fits), limit)
}
