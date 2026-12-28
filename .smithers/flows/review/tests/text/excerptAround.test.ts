import { describe, expect, test } from "bun:test"
import { excerptAround } from "../../src/text/excerptAround.ts"

const site = (startLine: number, endLine = startLine, existingCode = "") => ({ startLine, endLine, existingCode })

/** A new file of `count` lines, `line 1` onwards. */
const newFile = (count: number) =>
  [
    "--- /dev/null",
    "+++ b/a.ts",
    `@@ -0,0 +1,${count} @@`,
    ...Array.from({ length: count }, (_, i) => `+line ${i + 1}`)
  ]
    .join("\n")

describe("excerptAround", () => {
  test("a diff within the limit is numbered and whole", () => {
    expect(excerptAround("@@ -1 +1,2 @@\n a\n+b", false, [], 1000)).toBe("@@ -1 +1,2 @@\n     1  a\n     2 +b")
  })

  test("a long diff is cut around the site, keeps its header, and counts what it hides", () => {
    const cut = excerptAround(newFile(5000), false, [site(4000)], 1000)
    expect(cut.length).toBeLessThanOrEqual(1000)
    expect(cut).toStartWith("--- /dev/null\n+++ b/a.ts\n@@ -0,0 +1,5000 @@\n[")
    expect(cut).toContain("  4000 +line 4000\n")
    const shown = [...cut.matchAll(/^ *\d+ \+line \d+$/gm)].length
    const hidden = [...cut.matchAll(/^\[(\d+) diff lines not shown\]$/gm)].map((gap) => Number(gap[1]))
    expect(hidden).toHaveLength(2)
    expect(shown + hidden.reduce((sum, lines) => sum + lines, 0)).toBe(5000)
    expect(shown).toBeGreaterThan(20)
  })

  test("every site is shown, first line and last included", () => {
    const cut = excerptAround(newFile(5000), false, [site(1), site(2500, 2510), site(5000)], 2000)
    for (const line of [1, 2500, 2510, 5000]) expect(cut).toContain(` +line ${line}`)
    expect(cut.length).toBeLessThanOrEqual(2000)
    expect(cut).not.toEndWith("not shown]")
  })

  test("a finding about the whole file does not crowd out another", () => {
    const cut = excerptAround(newFile(5000), false, [site(1, 5000), site(3000)], 1000)
    for (const line of [1, 3000, 5000]) expect(cut).toContain(` +line ${line}`)
    expect(cut.length).toBeLessThanOrEqual(1000)
  })

  test("whatever the sites, the cut fits, shows each one, and accounts for every line", () => {
    let seed = 7
    const next = (below: number) => (seed = (seed * 48271) % 2147483647) % below
    for (let round = 0; round < 200; round += 1) {
      const count = 200 + next(1500)
      const limit = 1200 + next(6000)
      const lines = Array.from({ length: 1 + next(12) }, () => 1 + next(count))
      const cut = excerptAround(newFile(count), false, lines.map((line) => site(line)), limit)
      expect(cut.length).toBeLessThanOrEqual(limit)
      const shown = [...cut.matchAll(/^ *(\d+) \+line \1$/gm)].map((match) => Number(match[1]))
      for (const line of lines) expect(shown).toContain(line)
      const hidden = [...cut.matchAll(/^\[(\d+) diff lines not shown\]$/gm)].reduce(
        (sum, gap) => sum + Number(gap[1]),
        0
      )
      expect(shown.length + hidden).toBe(count)
    }
  })

  test("a site without a line is found by the code it quotes, removed code included", () => {
    const old = newFile(5000).replace("+line 4321", "-  const gone = 1")
    expect(excerptAround(old, false, [site(0, 0, "\n const gone = 1\nmore")], 1000)).toContain("-  const gone = 1")
  })

  test("quoted code found in several places shows each of them", () => {
    const twice = newFile(5000).replace("+line 100\n", " return null\n").replace("+line 4000\n", "+return null\n")
    const cut = excerptAround(twice, false, [site(0, 0, "return null")], 1000)
    expect(cut).toContain("   100  return null")
    expect(cut).toContain("  4000 +return null")
  })

  test("lines too long to fit are cut short rather than pushing out a later site", () => {
    const wide = newFile(5000).replaceAll(/^\+line (\d*00)$/gm, `+line $1 ${"x".repeat(900)}`)
    const sites = Array.from({ length: 40 }, (_, i) => site((i + 1) * 100))
    const cut = excerptAround(wide, false, sites, 20_000)
    for (const { startLine } of sites) expect(cut).toContain(` +line ${startLine} x`)
    expect(cut.length).toBeLessThanOrEqual(20_000)
  })

  test("a deleted file is read by its old lines", () => {
    const deleted = newFile(5000).replace("@@ -0,0 +1,5000 @@", "@@ -1,5000 +0,0 @@").replaceAll("\n+line", "\n-line")
    expect(excerptAround(deleted, true, [site(0, 0, "line 4000")], 1000)).toContain("  4000 -line 4000")
  })

  test("a diff whose sites cannot be found is cut at the end", () => {
    const cut = excerptAround(newFile(5000), false, [site(0, 0, "nowhere"), site(9000)], 1000)
    expect(cut).toContain("     1 +line 1\n")
    expect(cut).toEndWith("[diff truncated for prompt size]")
  })

  test("one line longer than the limit cannot exceed it by more than the marker", () => {
    const cut = excerptAround(`@@ -0,0 +1 @@\n+${"x".repeat(50_000)}`, false, [site(1)], 1000)
    expect(cut.length).toBeLessThan(1100)
  })
})
