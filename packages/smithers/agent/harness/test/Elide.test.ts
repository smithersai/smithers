import { describe, expect, it } from "vitest"
import * as elide from "../src/internal/elide.ts"

const encoder = new TextEncoder()
const size = (text: string): number => encoder.encode(text).length
const recall = "réouvrir 📄"

// Include lone surrogates as well as the pair formed when they are adjacent.
const alphabet = ["A", "é", "界", "😀", "\ud800", "\udfff"]

function* words(depth: number): Generator<string> {
  yield ""
  if (depth > 0) {
    for (const rest of words(depth - 1)) {
      for (const part of alphabet) yield part + rest
    }
  }
}

// Enumerate every legal cut, longest first. Measure each candidate and the
// omitted substring directly with the platform encoder.
const edges = (text: string) => {
  const points = [...text]
  return Array.from({ length: points.length + 1 }, (_, removed) => {
    const head = points.slice(0, points.length - removed).join("")
    const tail = points.slice(removed).join("")
    return { head, tail, headBytes: size(head), tailBytes: size(tail) }
  })
}

describe("UTF-8 elision", () => {
  it("keeps maximal whole edges and reports the exact missing bytes at every budget", () => {
    for (const text of words(4)) {
      const whole = size(text)
      const cuts = edges(text)
      const reserve = elide.noticeCost(whole, recall)
      for (let limit = 0; limit <= whole + 1; limit++) {
        const label = JSON.stringify({ text, limit })
        const middle = elide.middle(text, limit, recall)
        const head = elide.head(text, limit, recall)
        if (limit >= whole) {
          expect(middle, label).toBe(text)
          expect(head, label).toBe(text)
          continue
        }
        const prefix = cuts.find((cut) => cut.headBytes <= limit)!.head
        const missing = size(text.slice(prefix.length))
        expect(head, label).toBe(`${prefix}… [+${missing}b, ${recall}]`)

        const left = cuts.find((cut) => 2 * cut.headBytes <= limit)!.head
        const right = cuts.find((cut) => 2 * cut.tailBytes <= limit)!.tail
        const dropped = size(text.slice(left.length, text.length - right.length))
        const notice = `\n… ${dropped} of ${whole} bytes elided from the middle. ${recall} …\n`
        expect(middle, label).toBe(left + notice + right)
        expect(size(notice), label).toBeLessThanOrEqual(reserve)
        if (limit === 0) expect(reserve, label).toBe(size(notice))
      }
    }
  })

  it("counts against the original after the host and frame both shorten a print", () => {
    // Both 8 KiB cuts land inside a four-byte character. At a 513-byte
    // share only 256 bytes on the left and 255 on the right fit.
    const left = "😀".repeat(2_047) + "a"
    const right = "界".repeat(2_730)
    const filler = "x".repeat(100_000 - size(left + "😀😀" + right))
    const original = left + "😀" + filler + "😀" + right
    const retained = elide.headSlice(original, 8_192) + elide.tailSlice(original, 8_192)
    expect(retained).toBe(left + right)
    expect(elide.middleFrom(retained, size(original), 513, recall)).toBe(
      "😀".repeat(64) + `\n… 99489 of 100000 bytes elided from the middle. ${recall} …\n` + "界".repeat(85)
    )
  })
})
