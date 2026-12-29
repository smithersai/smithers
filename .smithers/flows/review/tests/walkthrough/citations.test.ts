import { describe, expect, test } from "bun:test"
import { numberDiffLines } from "../../src/text/numberDiffLines.ts"
import type { ChangedFile } from "../../src/walkthrough/changedFileSchema.ts"
import { citationsFor } from "../../src/walkthrough/citations.ts"
import { renderProse, renderProseInline } from "../../src/walkthrough/renderProse.ts"

const file = (path: string, diff: string, status = "modified"): ChangedFile => ({
  path,
  status,
  insertions: 1,
  deletions: 1,
  diff: `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n${diff}`,
  reviewed: true,
  excludeReason: ""
})
const files = [
  file("src/auth.ts", "@@ -10,3 +10,4 @@\n a\n-b\n+B\n+C\n d\n@@ -40 +41 @@\n-x\n+y\n\\ No newline at end of file"),
  file("src/old.ts", "@@ -5,2 +0,0 @@\n-one\n-two", "deleted"),
  file("lib/util.ts", "@@ -1 +1 @@\n-a\n+b"),
  file("src/util.ts", "@@ -1 +1 @@\n-a\n+b"),
  file("docs/a*b*c.md", "@@ -1 +1 @@\n-a\n+b"),
  file("src/<img>.ts", "@@ -1 +1 @@\n-a\n+b")
]
const setup = () => citationsFor(files, new Map(files.map((entry, index) => [entry.path, `file-${index + 1}`])))

describe("line citations", () => {
  test.each([
    ["src/auth.ts:10", "file-1", 10],
    ["src/auth.ts:11-12", "file-1", 11],
    ["src/auth.ts:41", "file-1", 41],
    ["auth.ts:13", "file-1", 13],
    ["src/old.ts:6", "file-2", 6],
    ["lib/util.ts:1", "file-3", 1]
  ])("links %s to the line it names", (code, anchor, line) => {
    const { cite, count } = setup()
    expect(renderProse(`See \`${code}\`.`, cite)).toBe(
      `<p>See <a class="cite" data-cite-line="${line}" href="#${anchor}"><code>${code}</code></a>.</p>`
    )
    expect(count).toEqual({ found: 1, missing: 0 })
  })

  test.each([
    "src/auth.ts:14",
    "src/auth.ts:9",
    "src/auth.ts:12-14",
    // Both ends are shown, the lines between the hunks are not.
    "src/auth.ts:10-41",
    "src/auth.ts:12-11",
    "src/auth.ts:0",
    "src/old.ts:7"
  ])(
    "marks %s, which the diff does not show",
    (code) => {
      const { cite, count } = setup()
      expect(renderProseInline(`\`${code}\``, cite)).toContain("class=\"cite-missing\"")
      expect(count).toEqual({ found: 0, missing: 1 })
    }
  )

  // util.ts names two changed files, so a link would be a guess.
  test.each(["localhost:3000", "util.ts:1", "src/unchanged.ts:4", "uth.ts:10", "12:30", "a: 1", "src/auth.ts"])(
    "leaves %s as plain code",
    (code) => {
      const { cite, count } = setup()
      expect(renderProseInline(`\`${code}\``, cite)).toBe(`<code>${code}</code>`)
      expect(count).toEqual({ found: 0, missing: 0 })
    }
  )

  test("a cited path cannot add markup, and keeps its asterisks", () => {
    const { cite, count } = setup()
    const html = renderProseInline("*see* `src/<img>.ts:1` and `docs/a*b*c.md:1`", cite)
    expect(html).not.toContain("<img>")
    expect(html).toContain("<em>see</em>")
    expect(html).toContain("<code>docs/a*b*c.md:1</code>")
    expect(count.found).toBe(2)
  })

  test("emphasis markers inside code are code, around it are emphasis", () => {
    expect(renderProseInline("`a * b * c` and **use `x` now**")).toBe(
      "<code>a * b * c</code> and <strong>use <code>x</code> now</strong>"
    )
    expect(renderProseInline("a\u00000\u0000 `x`")).toBe("a0 <code>x</code>")
  })
})

describe("the numbers a narrator copies", () => {
  test("every number printed before a line is one the page can link", () => {
    for (const entry of files) {
      const { cite, count } = setup()
      const numbers = [...numberDiffLines(entry.diff, entry.status === "deleted").matchAll(/^ *(\d+) [ +-]/gm)]
        .map((match) => Number(match[1]))
      expect(numbers.length).toBeGreaterThan(0)
      for (const line of numbers) renderProseInline(`\`${entry.path}:${line}\``, cite)
      expect(count).toEqual({ found: numbers.length, missing: 0 })
    }
  })

  test("an unchanged blank line Git wrote as nothing still counts", () => {
    expect(numberDiffLines("@@ -1,3 +1,3 @@\n a\n\n-b\n+c\n", false)).toBe(
      "@@ -1,3 +1,3 @@\n     1  a\n     2 \n       -b\n     3 +c\n"
    )
  })

  test("numbers the new side, and only that", () => {
    expect(numberDiffLines("--- a/x\n+++ b/x\n@@ -7,2 +9,2 @@\n a\n-b\n+c", false)).toBe(
      "--- a/x\n+++ b/x\n@@ -7,2 +9,2 @@\n     9  a\n       -b\n    10 +c"
    )
  })
})
