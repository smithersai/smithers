import { diffLines } from "../text/numberDiffLines.ts"
import type { ChangedFile } from "./changedFileSchema.ts"
import { escapeHtml } from "./escapeHtml.ts"

/** Renders one inline code span as a line citation, or returns `null` when it is not one. */
export type Cite = (escapedCode: string) => string | null

/** What the narrator cited, counted as the page renders. */
export type CitationCount = { found: number; missing: number }

const CITATION = /^(\S(?:.*\S)?):(\d{1,7})(?:[-–](\d{1,7}))?$/

/** Every line number a file's diff holds, on the side its lines are read from. */
export const numberedLines = (file: ChangedFile): Array<number> =>
  diffLines(file.diff, file.status === "deleted").flatMap(({ number }) => number === null ? [] : [number])

/**
 * Turns the narrator's `path:line` citations into links to the diff line they
 * name, and marks the ones no diff on the page shows.
 *
 * A narrator can cite a line that does not exist. The page checks each
 * citation against the diff it was written from, so a reader never follows one
 * into the wrong code. The check says where the narrator pointed, not whether
 * the sentence is true.
 *
 * A path counts when it names one changed file, in full or by its trailing
 * segments. Anything else, such as `localhost:3000`, stays plain code.
 * `shownLines` names the lines the page prints, when that is not the whole diff.
 *
 * @since 1.0.0
 * @category constructors
 */
export function citationsFor(
  files: Array<ChangedFile>,
  anchorByPath: Map<string, string>,
  shownLines: (file: ChangedFile) => Array<number> = numberedLines
): { cite: Cite; count: CitationCount } {
  const count: CitationCount = { found: 0, missing: 0 }
  const known = files.map((file) => ({ file, escaped: escapeHtml(file.path) }))
  const lines = new Map<string, Set<number>>()
  const cite: Cite = (code) => {
    const match = CITATION.exec(code)
    if (match === null) return null
    const cited = match[1]!
    const exact = known.filter((entry) => entry.escaped === cited)
    const named = exact.length > 0 ? exact : known.filter((entry) => entry.escaped.endsWith(`/${cited}`))
    if (named.length !== 1) return null
    const { file } = named[0]!
    const start = Number(match[2])
    const end = Number(match[3] ?? match[2])
    const shown = lines.get(file.path) ?? new Set(shownLines(file))
    lines.set(file.path, shown)
    const anchor = anchorByPath.get(file.path)
    const between = [...shown].filter((line) => line >= start && line <= end).length
    if (anchor === undefined || end < start || between !== end - start + 1) {
      count.missing += 1
      return `<code class="cite-missing" title="The diff on this page does not show this.">${code}</code>`
    }
    count.found += 1
    return `<a class="cite" data-cite-line="${start}" href="#${anchor}"><code>${code}</code></a>`
  }
  return { cite, count }
}
