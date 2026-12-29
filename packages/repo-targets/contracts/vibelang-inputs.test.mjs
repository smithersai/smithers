/**
 * A target that declares a folder's TypeScript declares its VibeLang too.
 *
 * A glob such as `src/**\/*.ts` leaves out `src/Server.vibe`, which the same tests and type checks load. The build
 * then can't see a change to that file: it either answers with an old result, or it stops reusing the target's
 * results. Name both, as in `src/**\/*.{ts,vibe}`.
 */
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join, posix } from "node:path"
import { describe, it } from "node:test"
import { listFiles } from "./check-tracked-hygiene.mjs"
import { repoRoot } from "../scripts/workspace-packages.mjs"

/**
 * @typedef {{ kind: string, path?: string, pattern?: string, exclude?: readonly string[] }} Input
 * @typedef {{ label: string, rule: string, inputs?: readonly Input[], dependencies?: readonly string[] }} Row
 */

const endsInTypeScript = /\.(?:ts|\{(?:[^{}]*,)?ts(?:,[^{}]*)?\})$/

/** The VibeLang files that `pattern` would match if its extension were `.vibe`. */
const besides = (pattern, vibelang) => {
  const wanted = pattern.replace(endsInTypeScript, ".vibe")
  const folder = wanted.slice(0, wanted.search(/[*?{[]|$/))
  return vibelang.filter((file) => file.startsWith(folder) && posix.matchesGlob(file, wanted))
}

const excludes = (input, file) => (input.exclude ?? []).some((pattern) => posix.matchesGlob(file, pattern))

/**
 * Each target that misses VibeLang files beside its TypeScript, with the glob and the files. A file that a dependency
 * declares is part of the target's key, so it counts as declared. dprint can't format VibeLang, so its targets are
 * left out.
 *
 * @param {readonly string[]} files Every tracked file.
 * @param {readonly Row[]} rows The target index.
 */
export const undeclaredVibeLang = (files, rows) => {
  const vibelang = files.filter((file) => file.endsWith(".vibe"))
  const byLabel = new Map(rows.map((row) => [row.label, row]))
  const cache = new Map()
  const candidates = (pattern) => {
    if (!cache.has(pattern)) cache.set(pattern, besides(pattern, vibelang))
    return cache.get(pattern)
  }
  const inputsOf = (row, seen = new Set()) => {
    if (row === undefined || seen.has(row.label)) return []
    seen.add(row.label)
    return [...row.inputs ?? [], ...(row.dependencies ?? []).flatMap((label) => inputsOf(byLabel.get(label), seen))]
  }
  return rows.filter((row) => row.rule !== "Dprint").flatMap((row) => {
    const suspect = (row.inputs ?? []).filter((input) =>
      input.pattern !== undefined && endsInTypeScript.test(input.pattern) && candidates(input.pattern).length > 0
    )
    if (suspect.length === 0) return []
    const inputs = inputsOf(row)
    const declared = (file) =>
      inputs.some((input) =>
        input.path === file ||
        (input.pattern !== undefined && posix.matchesGlob(file, input.pattern) && !excludes(input, file))
      )
    return suspect.flatMap((input) => {
      const missed = candidates(input.pattern).filter((file) => !excludes(input, file) && !declared(file))
      return missed.length === 0 ? [] : [`${row.label}: ${input.pattern} leaves out ${missed.join(", ")}`]
    })
  })
}

describe("VibeLang inputs", () => {
  it("are declared wherever the TypeScript beside them is", () => {
    // Use the same inventory for Git, jj and a confined target's projection without VCS metadata.
    const files = listFiles(repoRoot, { includeUntracked: true, projectedTree: true })
    assert.ok(files.includes("packages/repo-targets/contracts/vibelang-inputs.test.mjs"), "missing contract sources")
    const rows = JSON.parse(readFileSync(join(repoRoot, ".smithers/target-index.json"), "utf8"))
    assert.deepEqual(undeclaredVibeLang(files, rows), [], "add `vibe` to the extensions of each glob")
  })

  it("reports only files that neither the target nor a dependency declares", () => {
    const files = ["a/src/One.ts", "a/src/Two.vibe", "a/src/skip/Three.vibe", "a/test/Two.test.vibe", "b/src/Four.vibe"]
    const glob = (pattern, exclude = []) => ({ kind: "glob", pattern, exclude })
    const row = (label, inputs, dependencies = [], rule = "NodeTest") => ({ label, rule, inputs, dependencies })
    const rows = [
      row("//a:old", [glob("a/src/**/*.ts", ["a/src/skip/**"])]),
      row("//a:braces", [glob("a/{src,test}/**/*.{ts,tsx}", ["a/src/**"])]),
      row("//a:both", [glob("a/src/**/*.{ts,vibe}")]),
      row("//a:named", [glob("a/test/**/*.ts"), { kind: "file", path: "a/test/Two.test.vibe" }]),
      row("//a:other", [glob("a/src/**/*.ts"), glob("a/src/**/*.vibe")]),
      row("//a:through", [glob("a/src/**/*.ts")], ["//a:group"]),
      row("//a:group", [], ["//a:both", "//a:group"]),
      row("//a:narrow", [glob("a/src/One*.ts"), glob("a/src/**/*.mts")]),
      row("//a:partly", [glob("a/src/**/*.ts"), glob("a/src/**/*.vibe", ["a/src/skip/**"])]),
      row("//a:fmt", [glob("a/src/**/*.ts")], [], "Dprint"),
      { label: "//a:none", rule: "Alias" }
    ]
    assert.deepEqual(undeclaredVibeLang(files, rows), [
      "//a:old: a/src/**/*.ts leaves out a/src/Two.vibe",
      "//a:braces: a/{src,test}/**/*.{ts,tsx} leaves out a/test/Two.test.vibe",
      "//a:partly: a/src/**/*.ts leaves out a/src/skip/Three.vibe"
    ])
  })
})
