import { describe, expect, it } from "vitest"
import { ComputeReplacementsError, deriveNewContents, parsePatch } from "../src/internal/ApplyPatch.ts"

// The index gives the relaxation needed to match the literal "a-b".
// In order these are exact, right-trimmed, trimmed, normalized and impossible.
const forms = ["a-b", "a-b\t", " a-b", "a—b", "other"]
const pairs = forms.flatMap((_, i) => forms.map((_, j) => [i, j]))
const files = pairs.flatMap((left) => pairs.map((right) => [...left, ...right]))

const missingLines = Symbol("lines_not_found")

const update = (eof: boolean) => {
  const body = ["*** Begin Patch", "*** Update File: f.txt", "@@ section", " a-b", "-a-b", "+changed"]
  if (eof) body.push("*** End of File")
  const hunk = parsePatch([...body, "*** End Patch"].join("\n")).hunks[0]
  if (hunk?.kind !== "update") return expect.unreachable()
  return (original: string) => {
    try {
      return deriveNewContents(original, hunk.path, hunk.chunks)
    } catch (error) {
      if (error instanceof ComputeReplacementsError && error.reason === "lines_not_found") return missingLines
      throw error
    }
  }
}

describe("apply_patch sequence selection", () => {
  const placements = [...[0, 1, 2, 3, 4].map((start) => ({ start, eof: false })), { start: 0, eof: true }]

  it.each(placements)("chooses the earliest best pair after position $start with eof=$eof", ({ start, eof }) => {
    const apply = update(eof)
    let checked = 0
    for (const ranks of files) {
      const lines = ranks.map((rank) => forms[rank]!)
      const source = lines.toSpliced(start, 0, "section")
      // Score each overlapping pair by its less exact line. The EOF marker
      // restricts the candidates to the final pair, even if a better one exists.
      const winner = [0, 1, 2].map((at) => ({ at, cost: Math.max(ranks[at]!, ranks[at + 1]!) }))
        .filter(({ at, cost }) => cost < 4 && (eof ? at === 2 : at >= start))
        .sort((a, b) => a.cost - b.cost || a.at - b.at)[0]

      // The header shifts the pair by one. Its first line keeps its raw bytes.
      const expected = winner === undefined
        ? missingLines
        : source.toSpliced(winner.at + 2, 1, "changed").join("\n") + "\n"
      expect(apply(source.join("\n") + "\n"), JSON.stringify(source)).toBe(expected)
      checked++
    }
    expect(checked).toBe(625)
  })
})
