import { describe, expect, it } from "vitest"
import { deriveNewContents, parsePatch } from "../src/internal/ApplyPatch.ts"

const blocks = (depth: number): Array<Array<string>> =>
  depth === 0 ? [[]] : [[], ...blocks(depth - 1).flatMap((rest) => [["a", ...rest], ["b", ...rest]])]

// Enumerate every way to write the next line fresh or reuse a matching source
// line in order. Accept all longest alignments, including ties on repeated lines.
const longestRewrites = (
  oldLines: ReadonlyArray<string>,
  newLines: ReadonlyArray<string>,
  source: ReadonlyArray<string>
): Set<string> => {
  const results = new Set<string>()
  let longest = -1
  const visit = (next: number, from: number, kept: number, text: string): void => {
    if (next === newLines.length) {
      if (kept > longest) {
        results.clear()
        longest = kept
      }
      if (kept === longest) results.add(text)
      return
    }
    const line = newLines[next]!
    visit(next + 1, from, kept, text + line + "\n")
    for (let i = from; i < oldLines.length; i++) {
      if (oldLines[i] === line) visit(next + 1, i + 1, kept + 1, text + source[i]!)
    }
  }
  visit(0, 0, 0, "")
  return results
}

describe("apply_patch context preservation", () => {
  it("retains a longest ordered subsequence of original lines for every short binary rewrite", () => {
    const words = blocks(5)
    let checked = 0
    for (const oldLines of words.filter((word) => word.length > 0)) {
      // Tabs identify the exact occurrence even when the patch repeats a line.
      // Every block includes LF, so newly written lines always take LF.
      const source = oldLines.map((line, i) => line + "\t".repeat(i + 1) + (i % 2 === 0 ? "\n" : "\r\n"))
      const original = "before\r\n" + source.join("") + "after"
      for (const newLines of words) {
        const valid = longestRewrites(oldLines, newLines, source)
        const actual = deriveNewContents(original, "f.txt", [
          { changeContext: undefined, oldLines, newLines, isEndOfFile: false }
        ])
        const expected = Array.from(valid, (body) => "before\r\n" + body + "after")
        expect(expected, JSON.stringify({ oldLines, newLines })).toContain(actual)
        checked++
      }
    }
    expect(checked).toBe(62 * 63)
  })

  it("pairs both ends directly when all occurrences have the same patch text", () => {
    const original = "same \r\nsame\t\nsame  \r\nsame\t\t"
    const oldLines = ["same", "same", "same", "same"]
    const newLines = ["same", "changed", "same"]
    expect(deriveNewContents(original, "f.txt", [
      { changeContext: undefined, oldLines, newLines, isEndOfFile: false }
    ])).toBe("same \r\nchanged\nsame\t\t")
  })

  it("keeps context in the right chunk when an insertion and a growing replacement start together", () => {
    const original = "first\r\nold\r\nkeep  \r\nold\r\nsecond\nold\nkeep\t\nold"
    const patch = `*** Begin Patch
*** Update File: f.txt
@@ first
+inserted
@@
-old
+one
+extra
 keep
-old
+two
@@ second
-old
 keep
-old
+last
*** End of File
*** End Patch`
    const hunk = parsePatch(patch).hunks[0]
    if (hunk?.kind !== "update") return expect.unreachable()
    expect(deriveNewContents(original, hunk.path, hunk.chunks)).toBe(
      "first\r\ninserted\none\r\nextra\r\nkeep  \r\ntwo\r\nsecond\nkeep\t\nlast"
    )
  })

  it.each([2047, 2048])("bounds interior context matching at 2047 by %i lines after pairing both ends", (width) => {
    // The table includes an empty row and column. After stripping the common
    // ends, 2048² cells fit exactly and one extra column forces the fallback.
    const oldLines = ["head", "old", "middle", ...Array<string>(2045).fill("old"), "tail"]
    const newLines = ["head", ...Array<string>(width - 2).fill("new"), "middle", "new", "tail"]
    const original = "head \nold\nmiddle\t\n" + "old\n".repeat(2045) + "tail \n"
    const middle = width === 2047 ? "middle\t\n" : "middle\n"
    expect(deriveNewContents(original, "f.txt", [
      { changeContext: undefined, oldLines, newLines, isEndOfFile: false }
    ])).toBe("head \n" + "new\n".repeat(width - 2) + middle + "new\ntail \n")
  })
})
