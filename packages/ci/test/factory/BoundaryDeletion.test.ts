/**
 * P07 boundary: Layer 1 (`chain/`, `ports/`) stands alone. It compiles in a disposable build with `factory/` and
 * `api/` deleted, imports nothing from Layer 2 or any policy module, carries no Layer 2 token, and folds commits
 * bit-identically under 1,000 permutations of every Layer 2 preference. Three mutants must fail the audit: an import
 * of `predictive/Rules.ts`, a hidden `ultraFast` flag in `chain/Model.ts`, and a serializer copying preferences
 * into `Generation`.
 */
import { execFileSync } from "node:child_process"
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { stateDigest } from "../../src/chain/ModelState.ts"
import { eligibility } from "../../src/factory/Eligibility.ts"
import { nextMode, plan } from "../../src/factory/Schedule.ts"
import { commitAt, fold, line, simpleWorld } from "../chain/harness.ts"
import { packageDir } from "../docFiles.ts"
import { candidateOf } from "./fixtures.ts"

const LAYER1 = ["src/chain", "src/ports"]

const sourcesOf = (root: string): Map<string, string> => {
  const out = new Map<string, string>()
  for (const directory of LAYER1) {
    for (const name of readdirSync(join(root, directory), { recursive: true, encoding: "utf8" })) {
      if (name.endsWith(".ts")) out.set(`${directory}/${name}`, readFileSync(join(root, directory, name), "utf8"))
    }
  }
  return out
}

/** Imports Layer 1 may never have, and Layer 2 words it may never say. */
const FORBIDDEN_IMPORT =
  /from\s+"(?:\.\.\/)+(?:factory|api|cli|mcp|live|select|predictive\/Rules)[^"]*"|from\s+"node:|from\s+"@smthrs\/build-cli/
const FORBIDDEN_TOKEN =
  /\b(?:ultraFast|ultra_fast|confidenceBps|budgetMinutes|coldHours|settlement|throughput|Date\.now|Math\.random|process\.env)\b/

const audit = (files: ReadonlyMap<string, string>): ReadonlyArray<string> =>
  [...files].flatMap(([path, source]) => {
    const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")
    return [
      ...(FORBIDDEN_IMPORT.test(code) ? [`${path}: import`] : []),
      ...(FORBIDDEN_TOKEN.test(code) ? [`${path}: token`] : [])
    ]
  })

describe("P07 Layer 1 boundary", () => {
  const real = sourcesOf(packageDir)

  it("has no outward import and no Layer 2 token in chain/ or ports/", () => {
    expect(real.size).toBeGreaterThan(15)
    expect(audit(real)).toEqual([])
  })

  it("fails the audit for each of the three mutants", () => {
    const mutate = (path: string, edit: (source: string) => string) => new Map([...real, [path, edit(real.get(path)!)]])
    const imported = mutate(
      "src/chain/Math.ts",
      (s) => `import { defaultEconomics } from "../predictive/Rules.ts"\n${s}`
    )
    const flagged = mutate(
      "src/chain/Model.ts",
      (s) => s.replace("readonly line: string", "readonly line: string\n  readonly ultraFast: boolean")
    )
    const copied = mutate(
      "src/chain/Classifier.ts",
      (s) =>
        `${s}\nexport const serialize = (g: object, p: { confidenceBps: number }) => ({ ...g, confidenceBps: p.confidenceBps })\n`
    )
    expect(audit(imported)).toEqual(["src/chain/Math.ts: import"])
    expect(audit(flagged)).toEqual(["src/chain/Model.ts: token"])
    expect(audit(copied)).toEqual(["src/chain/Classifier.ts: token"])
  })

  it("compiles chain/ and ports/ in a disposable build with factory/ and api/ deleted", () => {
    const scratch = mkdtempSync(join(tmpdir(), "ci-boundary-"))
    try {
      for (const directory of LAYER1) cpSync(join(packageDir, directory), join(scratch, directory), { recursive: true })
      for (const file of ["tsconfig.json", "tsconfig.chain.json"]) cpSync(join(packageDir, file), join(scratch, file))
      writeFileSync(join(scratch, "package.json"), JSON.stringify({ name: "boundary", type: "module", private: true }))
      symlinkSync(join(packageDir, "node_modules"), join(scratch, "node_modules"), "dir")
      expect(readdirSync(join(scratch, "src")).sort()).toEqual(["chain", "ports"])
      const tsc = join(packageDir, "node_modules", "typescript", "bin", "tsc")
      const output = execFileSync(process.execPath, [tsc, "--noEmit", "-p", "tsconfig.chain.json"], {
        cwd: scratch,
        encoding: "utf8"
      })
      expect(output).toBe("")
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  })

  it("folds commits bit-identically under 1,000 permutations of every Layer 2 preference", () => {
    const world = simpleWorld(3)
    const commits = [0, 1, 2].map((i) => commitAt(i))
    const reference = (() => {
      let state = line()
      const trail: Array<string> = []
      for (const commit of commits) {
        const done = fold(state, commit, world, (need) => trail.push(JSON.stringify(need.demand)))
        if (done.tag !== "done") throw new Error("refused")
        state = done.state
        trail.push(stateDigest(state))
      }
      return trail
    })()
    let seed = 7
    const next = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return seed % n
    }
    for (let permutation = 0; permutation < 1000; permutation++) {
      const preferences = {
        confidenceBps: 9000 + next(1001),
        budgetMinutes: next(2) === 0 ? null : 1 + next(500),
        throughput: (["individual", "balanced", "throughput"] as const)[next(3)]!,
        ultra: (["auto", "off"] as const)[next(2)]!,
        coldHours: 1 + next(168),
        settlement: (["safe", "paused"] as const)[next(2)]!
      }
      let state = line()
      const trail: Array<string> = []
      for (const commit of commits) {
        // Layer 2 runs its policy between folds; Layer 1 never sees any of it.
        const mode = nextMode({ active: false, since: null }, {
          preferences,
          eligible: true,
          repairActive: false,
          reviewAvailable: true,
          ready: next(20),
          pressure: next(100) / 100,
          now: commit.order * 1000,
          tickMs: 1000
        })
        plan({
          candidates: [candidateOf(1), candidateOf(2)],
          confidenceBps: preferences.confidenceBps,
          maxWidth: mode.maxWidth,
          overlaps: () => false
        })
        eligibility({
          preferences,
          stage: "unsafe",
          frontier: [],
          psi: 0,
          modelValid: true,
          modelStale: false,
          activeIncident: false,
          killSwitch: false,
          stratumCertified: true
        })
        const done = fold(state, commit, world, (need) => trail.push(JSON.stringify(need.demand)))
        if (done.tag !== "done") throw new Error("refused")
        state = done.state
        trail.push(stateDigest(state))
      }
      if (trail.join() !== reference.join()) expect(trail).toEqual(reference)
    }
    expect(reference).toHaveLength(commits.length * 3)
  })
})
