import { describe, expect, it, vi } from "vitest"
import * as Match from "../src/internal/Match.ts"

describe("Match", () => {
  it("normalizes each line once per strategy on a repeated-prefix miss", () => {
    const haystack = Array.from({ length: 100 }, () => "same  ")
    const wanted = [...Array.from({ length: 19 }, () => "same"), "missing"]
    const lines = new Set([...haystack, ...wanted])
    const replace = vi.spyOn(String.prototype, "replace")
    const slice = vi.spyOn(String.prototype, "slice")
    let trimmed: number
    let collapsed: number
    let nearest: ReturnType<typeof Match.nearest>
    try {
      nearest = Match.nearest(haystack.join("\n"), wanted.join("\n"), 0)
      // Trailing whitespace is removed with one slice per source line.
      trimmed = slice.mock.contexts.filter((line) => lines.has(String(line))).length
      collapsed = replace.mock.calls.filter(([pattern]) =>
        pattern instanceof RegExp && pattern.source === /[ \t]+/g.source
      ).length
    } finally {
      replace.mockRestore()
      slice.mockRestore()
    }
    expect(nearest).toEqual({ startLine: 1, endLine: 1, text: "same  " })
    expect(trimmed).toBe(haystack.length + wanted.length)
    expect(collapsed).toBe(haystack.length + wanted.length)
  })

  it("finds the first full block after overlapping prefixes and returns its original text", () => {
    const content = "a\nb\na\nb\na  \nb\na\nc\na\nb\na\nc\n"
    expect(Match.nearest(content, "a\nb\na\nc", 0)).toEqual({
      startLine: 5,
      endLine: 8,
      text: "a  \nb\na\nc"
    })
    expect(Match.nearest("one \n one\n  two\twords", "one\ntwo words", 0)).toEqual({
      startLine: 2,
      endLine: 3,
      text: " one\n  two\twords"
    })
  })

  it("ignores exactly the trailing spaces and tabs for every pair of short lines", () => {
    const trimmed = (line: string): string => line.replace(/[ \t]+$/, "")
    const parts = ["", " ", "\t", "\r", "\u00a0", "y"]
    const lines = [...new Set(parts.flatMap((a) => parts.flatMap((b) => parts.map((c) => `x${a}${b}${c}`))))]
    expect(lines).toHaveLength(156)
    const failures: Array<unknown> = []
    for (const left of lines) {
      for (const right of lines) {
        // The second line always matches, so the first wins only when both trim to the same text.
        const line = trimmed(left) === trimmed(right) ? 1 : 2
        const text = line === 1 ? left : right
        const actual = Match.nearest(`${left}\n${right}`, right, 0)
        if (
          actual?.startLine !== line || actual.endLine !== line || actual.text !== text || actual.indent !== undefined
        ) {
          failures.push({ left, right, line, actual })
        }
      }
    }
    expect(failures).toEqual([])
  })

  it("does not trim other trailing whitespace before a later match", () => {
    for (const char of ["\r", "\v", "\f", "\u00a0", "\u2003", "\u3000", "\ufeff"]) {
      expect(Match.nearest(`x${char} \nx\t`, "x", 0)).toEqual({ startLine: 2, endLine: 2, text: "x\t" })
    }
  })

  it("keeps long leading and interior runs while ignoring a long trailing run", () => {
    const run = " \t".repeat(8_192)
    const line = `${run}a${run}b`
    expect(Match.nearest(`${line}\r\n${line}${run}\n`, line, 0)).toEqual({
      startLine: 2,
      endLine: 2,
      text: `${line}${run}`
    })
  })

  it("reports the first indentation difference only for a unique block", () => {
    expect(Match.nearest("a\n\tb\n\t\tc\n", "\tb\n\tc", 0)).toEqual({
      startLine: 2,
      endLine: 3,
      text: "\tb\n\t\tc",
      indent: { line: 3, actual: "\t\t", expected: "\t" }
    })
    expect(Match.nearest("\tb  = 1\n\tb = 1\n", "\t\tb = 1", 0)).toEqual({
      startLine: 2,
      endLine: 2,
      text: "\tb = 1",
      indent: { line: 2, actual: "\t", expected: "\t\t" }
    })
    expect(Match.nearest("\tb\nb\n", "  b", 0)).toEqual({ startLine: 1, endLine: 1, text: "\tb" })
  })

  it("returns raw CRLF bytes in diagnostics and applied hunks", () => {
    const content = "one\r\ntwo  words\r\nthree\r\n"
    expect(Match.nearest(content, "two words", 0)).toEqual({ startLine: 2, endLine: 2, text: "two  words\r" })
    expect(Match.hunk(content, 5, 15, 0)).toEqual({ startLine: 2, endLine: 2, text: "two  words\r" })
    expect(Match.nearest("", "absent")).toBeUndefined()
  })

  it("locates the longest surviving line and ignores blank lines in a partial match", () => {
    expect(Match.nearest("}\n\n  if (ready)  {\r\n", "gone\n}\n\nif (ready) {", 0)).toEqual({
      startLine: 3,
      endLine: 3,
      text: "  if (ready)  {\r"
    })
    expect(Match.nearest("elsewhere\n\n", "gone\n\nmissing")).toBeUndefined()
  })

  it("does not diagnose an empty or whitespace-only needle against unrelated text", () => {
    for (const needle of ["", "\n\n", " \t\n \t\n"]) {
      expect(Match.nearest("one\ntwo\n", needle)).toBeUndefined()
    }
  })

  it("drops terminal blank needle lines and bounds diagnostic context to the file", () => {
    expect(Match.nearest("one  \ntwo\nthree\n", "one\n\n", 5)).toEqual({
      startLine: 1,
      endLine: 3,
      text: "one  \ntwo\nthree"
    })
    expect(Match.nearest("before\n  one   two\nafter\n", "one two", 0)).toEqual({
      startLine: 2,
      endLine: 2,
      text: "  one   two"
    })
    expect(Match.nearest("before\nanchor\nafter\n", "\nanchor\nmissing", 0)).toEqual({
      startLine: 2,
      endLine: 2,
      text: "anchor"
    })
  })

  it("locates replaceable non-overlapping spans and excludes a terminating LF from the end line", () => {
    expect(Match.locate("aaa\naa\n", "aa")).toEqual([
      { start: 0, end: 2, startLine: 1, endLine: 1 },
      { start: 4, end: 6, startLine: 2, endLine: 2 }
    ])
    expect(Match.locate("first\nsecond\nthird", "first\nsecond\n")).toEqual([
      { start: 0, end: 13, startLine: 1, endLine: 2 }
    ])
    expect(Match.locate("one", "missing")).toEqual([])
    expect(Match.lineAt("one\ntwo", 100)).toBe(2)
    expect(Match.lineAt("one\ntwo", 0)).toBe(1)
  })
})
