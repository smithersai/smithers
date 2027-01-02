import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it } from "vitest"
import { incrementalTypecheckArgs } from "../../src/predictive/WorkspaceChecks.ts"

it("checks affected consumers against fresh and reused TypeScript state", () => {
  const cwd = mkdtempSync(join(tmpdir(), "smithers-tsc-"))
  try {
    const tsc = createRequire(import.meta.url).resolve("typescript/lib/tsc.js")
    const project = "tsconfig.json"
    const args = incrementalTypecheckArgs({ project, environment: "test", stateDirectory: ".state" })
    const run = (argv: ReadonlyArray<string>) => {
      const result = spawnSync(process.execPath, [tsc, ...argv, "--pretty", "false"], { cwd, encoding: "utf8" })
      if (result.error) throw result.error
      expect(result.stderr).toBe("")
      return { status: result.status, diagnostics: result.stdout.trim() }
    }
    const write = (file: string, text: string) => writeFileSync(join(cwd, file), text)
    write(project, JSON.stringify({ compilerOptions: { types: [], lib: ["es5"], strict: true }, files: ["app.ts"] }))
    write("app.ts", "import { value } from \"./lib\"\nexport const n: number = value")
    write("lib.ts", "export const value = 1")
    const pass = { status: 0, diagnostics: "" }
    expect(run(args)).toEqual(pass)
    expect(existsSync(join(cwd, args[5]!))).toBe(true)
    expect(existsSync(join(cwd, "app.js"))).toBe(false)
    write("lib.ts", "export const value = \"wrong\"")
    const cold = run(["--project", project, "--noEmit"])
    expect(cold.status).toBeGreaterThan(0)
    expect(cold.diagnostics).toContain("app.ts(2,14): error TS2322")
    expect(run(args)).toEqual(cold)
    write("lib.ts", "export const value = 2")
    expect(run(args)).toEqual(pass)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})
