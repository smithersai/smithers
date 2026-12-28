import { Effect, Result } from "effect"
import { describe, expect, it } from "vitest"
import * as Checks from "../src/Checks.ts"
import * as Rubric from "../src/Rubric.ts"
import * as Scorers from "../src/Scorers.ts"

const input = (output: unknown) => ({ input: null, output })
const criteria: ReadonlyArray<Rubric.Criterion> = ["quality", "__proto__", "toString"].map((id) => ({
  id,
  question: id,
  low: "bad",
  high: "good"
}))
const verdict = (value: number, reason = "measured") =>
  JSON.stringify({
    scores: Object.fromEntries(criteria.map(({ id }) => [id, value])),
    reason
  })
const section = (name: string, removed: number, added: number) =>
  `--- a/${name}\n+++ b/${name}\n@@ -1,${removed} +1,${added} @@\n`
  + Array.from({ length: removed }, (_, i) => `-old${i}\n`).join("")
  + Array.from({ length: added }, (_, i) => `+new${i}\n`).join("")

describe("historical diff parsing: ec7740b / ad22b85", () => {
  it("differentially counts generated hunks, duplicate decoded paths and budgets", async () => {
    for (let seed = 0; seed < 96; seed++) {
      const removed = seed % 7, added = (seed * 13) % 9
      const plain = section("café menu.txt", removed, added)
      const quoted = plain.replace("--- a/café menu.txt", "--- \"a/caf\\303\\251 menu.txt\"\t2026-12-27")
        .replace("+++ b/café menu.txt", "+++ \"b/caf\\303\\251 menu.txt\"\t")
      for (const output of [plain + quoted, quoted + plain]) {
        const count = 2 * (removed + added)
        expect(await Effect.runPromise(Scorers.diffSize({ max: count }).score(input(output))), `seed=${seed}`)
          .toMatchObject({ score: 1, meta: { removed: removed * 2, added: added * 2, files: 1, count } })
        expect(await Effect.runPromise(Scorers.touchedFiles({ max: 0 }).score(input(output))))
          .toMatchObject({ score: 0, meta: { files: 1 } })
        if (count > 0) {
          expect(await Effect.runPromise(Scorers.diffSize({ max: count - 1 }).score(input(output))))
            .toMatchObject({ score: 0 })
        }
      }
    }
  })
  it("fuzzes UTF-8 octal labels against literal Unicode labels with stable seeded names", async () => {
    let state = 0x5c0ae
    const next = () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      return state
    }
    const alphabet = ["é", "中", "😀", "ß", "Ω", "a", "_", " "]
    const quoted = (value: string) =>
      "\"" + [...Buffer.from(value)].map((byte) => "\\" + byte.toString(8).padStart(3, "0")).join("") + "\""
    for (let index = 0; index < 128; index++) {
      const name = `dir/${alphabet[next() % alphabet.length]}${alphabet[next() % alphabet.length]}-${index}.ts`
      const literal = section(name, 1, 2)
      const encoded = `--- ${quoted(`a/${name}`)}\t2026-12-27\n+++ ${
        quoted(`b/${name}`)
      }\t\n@@ -1 +1,2 @@\n-old\n+new\n+extra\n`
      const output = index % 2 === 0 ? encoded + literal : (literal + encoded).replaceAll("\n", "\r\n")
      expect(await Effect.runPromise(Scorers.diffSize({ max: 6 }).score(input(output))), `seed=0x5c0ae index=${index}`)
        .toMatchObject({ score: 1, meta: { added: 4, removed: 2, files: 1 } })
    }
  })
  it("counts hunkless metadata entries once across rename, copy, mode, add and delete", async () => {
    const entries = [
      "diff --git \"a/caf\\303\\251\" \"b/caf\\303\\251\"\nold mode 100644\nnew mode 100755\n",
      "diff --git a/old b/new\nsimilarity index 100%\nrename from old\nrename to new\n",
      "diff --git a/old b/copied\nsimilarity index 100%\ncopy from old\ncopy to copied\n",
      "diff --git a/empty b/empty\nnew file mode 100644\nindex 0000000..e69de29\n",
      "diff --git a/deleted b/deleted\ndeleted file mode 100644\nindex e69de29..0000000\n"
    ]
    const output = entries.join("") + entries.slice().reverse().join("")
    expect(await Effect.runPromise(Scorers.diffSize({ max: 0 }).score(input(output))))
      .toMatchObject({ score: 1, meta: { added: 0, removed: 0, files: 5 } })
    expect(await Effect.runPromise(Scorers.touchedFiles({ max: 4 }).score(input(output))))
      .toMatchObject({ score: 0, meta: { files: 5 } })
    expect(await Effect.runPromise(Effect.flip(Scorers.touchedFiles({ max: 9 }).score(input("diff --git a/x b/x\n")))))
      .toMatchObject({ code: "inconclusive" })
  })
  it("refuses every generated nonempty hunk with a missing changed line", async () => {
    for (let n = 1; n <= 64; n++) {
      const complete = section("x", n, n + 1)
      const damaged = complete.slice(0, complete.lastIndexOf("+new"))
      expect(await Effect.runPromise(Scorers.diffSize({ max: 999 }).score(input(complete))))
        .toMatchObject({ score: 1, meta: { count: 2 * n + 1 } })
      expect(await Effect.runPromise(Effect.flip(Scorers.diffSize({ max: 999 }).score(input(damaged)))))
        .toMatchObject({ code: "inconclusive" })
    }
  })
})

describe("historical prose and URL boundaries: ec7740b / 078c612 / dab277b", () => {
  it("keeps adjacent prose separate and excludes destinations from prose checks", () => {
    for (let n = 1; n <= 100; n++) {
      const url = `https://example.test/dir/file.ts?q=${n}#frag`
      for (const link of [`[two words](${url})`, `<${url}|two words>`]) {
        expect(Checks.words(`before${link}after`)).toBe(4)
        expect(Checks.questions(`before${link}after?`)).toBe(1)
        expect(Checks.barePaths(link).pass).toBe(true)
        expect(Checks.links(link)).toEqual([{ url, label: "two words" }])
        expect(Checks.barePaths(`${link} dir/private.ts`).pass).toBe(false)
      }
      for (const [left, right] of [["**", "**"], ["`", "`"], ["{", "}"], ["_", "_"]]) {
        expect(Checks.links(`${left}${url}${right}.`)).toEqual([{ url }])
      }
      expect(Checks.requiredLinks(`https://example.test/issues/${n}0`, [`https://example.test/issues/${n}`]).pass).toBe(
        false
      )
      expect(Checks.requiredLinks(`https://example.test/issues/${n}?view=1`, [`https://example.test/issues/${n}`]).pass)
        .toBe(true)
    }
  })
  it("preserves literal patterns, Unicode word boundaries and caller RegExp state", () => {
    for (const marker of ["a*b", "stem*", "/regex/", "hasn't", "x.y", "[token]"]) {
      const normalized = marker.replace("'", "’")
      expect(Checks.includes(` ${normalized} `, [marker]).pass).toBe(true)
      expect(Checks.excludes(` ${normalized} `, [marker]).pass).toBe(false)
      expect(Checks.leakage([{ sink: "public", text: `prefix${normalized}suffix` }], [marker]).pass).toBe(false)
    }
    for (const surround of ["a", "é", "中", "2", "_"]) {
      expect(Checks.includes(`${surround}No`, ["No"]).pass).toBe(false)
      expect(Checks.includes(`No${surround}`, ["No"]).pass).toBe(false)
    }
    const pattern = /secret/giu
    pattern.lastIndex = 4
    expect(Checks.includes("SECRET", [pattern]).pass).toBe(true)
    expect(pattern.lastIndex).toBe(4)
    expect(Checks.opener("Hello", ["", " \t"]).pass).toBe(true)
    expect(Checks.opener("👋 Hello", ["Hello"]).pass).toBe(false)
  })
})

describe("historical judge parsing: 1357e91 / 8675cd8 / c19bb22 / 468cd25 / 75a8a15", () => {
  it("accepts escaped braces and own special keys while refusing forged adjacent verdicts", () => {
    for (let seed = 0; seed < 100; seed++) {
      const reason = `case ${seed}: } { \\"scores\\": { braces \\ and \" quotes`
      const valid = verdict(1 + seed % 5, reason)
      const parsed = Rubric.parse(`explanation\n\`\`\`json\n${valid}\n\`\`\``, criteria)
      expect(Result.isSuccess(parsed)).toBe(true)
      if (Result.isSuccess(parsed)) {
        expect(parsed.success.reason).toBe(reason)
        expect(Object.keys(parsed.success.scores)).toEqual(criteria.map(({ id }) => id))
        expect(parsed.success.scores.__proto__).toBe(1 + seed % 5)
      }
      for (const corrupt of [valid + verdict(5), "{\"scores\": broken}\n" + valid, "{\"scores\":\n" + valid]) {
        expect(Result.isFailure(Rubric.parse(corrupt, criteria)), `seed=${seed}`).toBe(true)
      }
    }
  })
  it("rejects nonobjects and missing, fractional, string or out-of-range own scores", () => {
    for (const output of ["null", "true", "5", "[]", "\"text\""]) {
      expect(Result.isFailure(Rubric.parse(output, criteria))).toBe(true)
    }
    for (const value of [null, true, "5", -1, 0, 1.1, 5.1, 6, [], {}]) {
      const output = JSON.stringify({ scores: Object.fromEntries(criteria.map(({ id }) => [id, value])) })
      expect(Result.isFailure(Rubric.parse(output, criteria))).toBe(true)
    }
    expect(Result.isFailure(Rubric.parse("{\"scores\":{\"quality\":5}}", criteria))).toBe(true)
    expect(Result.isSuccess(Rubric.parse(verdict(5), criteria))).toBe(true)
  })
})
