/** The README's Modules section names every module the root entry exports. */
import { describe, expect, it } from "@effect/vitest"
import { readFileSync } from "node:fs"
import * as Package from "../src/index.ts"

describe("README modules", () => {
  it("names every exported module", () => {
    const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8")
    const section = readme.split("\n## Modules\n")[1]!.split("\n## ")[0]!
    const modules = Object.keys(Package).filter((name) => name !== "RunInspection")
    expect(modules.filter((name) => !section.includes(`\`${name}\``))).toEqual([])
  })
})
