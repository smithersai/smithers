import { expect, it } from "@effect/vitest"
import { readFileSync } from "node:fs"
import { matchesGlob } from "node:path"

it("includes every root namespace in the reference writer's source globs", () => {
  const declaration = readFileSync(new URL("../PACKAGE.ts", import.meta.url), "utf8")
  const inputs = declaration.match(/const docsSources = Smithers\.Filegroup\(([\s\S]*?)\n\}\)/)?.[1] ?? ""
  const globs = Array.from(inputs.matchAll(/Smithers\.glob\("([^"]+)"\)/g), (match) => match[1]!)
  const barrel = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8")
  const sources = Array.from(barrel.matchAll(/export \* as \w+ from "\.\/([^"]+)"/g), (match) => `src/${match[1]}`)
  expect(sources).toContain("src/StepTrace.vibe")
  expect(sources.filter((path) => !globs.some((glob) => matchesGlob(path, glob)))).toEqual([])
})
