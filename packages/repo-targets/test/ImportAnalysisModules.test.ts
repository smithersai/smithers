import { existsSync, readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { describe, expect, it } from "vitest"
import { repoRoot } from "../scripts/workspace-packages.mjs"
import { analyze } from "../src/ImportAnalysis.ts"
import { importAnalysisModules } from "../src/internal/importAnalysisModules.ts"

/** `entry` and every file it loads at run time by a relative import, in any depth. */
const loadedBy = (entry: string): ReadonlyArray<string> => {
  const loaded = new Set([entry])
  for (const file of loaded) {
    for (const { specifier, typeOnly } of analyze(file, readFileSync(file, "utf8")).references) {
      if (specifier.startsWith(".") && !typeOnly) loaded.add(resolve(dirname(file), specifier))
    }
  }
  return [...loaded].sort()
}

describe("importAnalysisModules", () => {
  it("lists every module of this package that ImportAnalysis loads", () => {
    const listed = importAnalysisModules.map(({ path }) => resolve(repoRoot, path.slice("//".length)))
    expect(listed.every((path) => existsSync(path))).toBe(true)
    expect([...listed].sort()).toEqual(loadedBy(resolve(repoRoot, "packages/repo-targets/src/ImportAnalysis.ts")))
  })
})
