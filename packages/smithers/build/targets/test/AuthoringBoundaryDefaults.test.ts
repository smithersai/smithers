import { describe, expect, it } from "vitest"
import type * as Exec from "../src/Exec.ts"
import * as Install from "../src/Install.ts"
import * as NewPackage from "../src/NewPackage.ts"
import * as PackageManager from "../src/PackageManager.ts"
import * as Pnpm from "../src/PnpmWorkspaceFile.ts"
import * as Runtime from "../src/Runtime.ts"
import * as Shell from "../src/Shell.ts"
import * as Target from "../src/Target.ts"
import { packageManager } from "./toolchain.ts"

describe("public authoring boundary defaults", () => {
  it("builds concrete non-empty command lines before planning", () => {
    const prefix: Exec.Payload["argv"] = PackageManager.exec(packageManager, ["biome", "lint"])
    const shell: Exec.Payload["argv"] = Shell.execPayload({ shell: "echo ready" }).argv
    expect([...prefix, "src/a.ts"]).toEqual(["pnpm", "exec", "biome", "lint", "src/a.ts"])
    expect(shell.join("\n")).toBe("/bin/sh\n-c\necho ready")
  })

  it("defaults omitted shell args and environment without mutating caller data", () => {
    expect(Shell.execPayload({ shell: "echo okay" })).toEqual({
      cwd: ".",
      argv: ["/bin/sh", "-c", "echo okay"],
      env: {},
      timeoutMs: Shell.packageExecTimeoutMs
    })
  })

  it("retains the write form of a workspace manifest in its build view", () => {
    const target = Pnpm.PnpmWorkspace({ packageManager, packages: ["packages/*"], mode: "write" })
    const metadata = Target.metadata(target)
    expect(metadata.forKind("build").attrs).toBe(metadata.attrs)
    expect(metadata.forKind("lint").attrs).toMatchObject({ mode: "check" })
  })

  it("plans the install for the manager supplied at planning time", () => {
    // The workspace fills the manager in after the target is declared, so the
    // body reads it from the planning attrs, not from the declaration.
    const target = Install.Install({ lockfilePath: "bun.lock" })
    const bun = PackageManager.BunPackages({ runtime: Runtime.Bun({ version: ">=1.4.0" }) })
    expect(() => Target.plan(target, { packageManager: bun })).not.toThrow()
    expect(() => Target.plan(target, {})).toThrow()
  })

  it("renders the empty component identifier fallback through the boilerplate boundary", () => {
    const files = new Map(NewPackage.boilerplate("", {
      directory: ".",
      version: "0.1.0",
      license: "MIT",
      fields: {}
    }))
    expect(files.get("src/index.ts")).toContain("export const packageName = \"\"")
    expect(files.get("test/index.test.ts")).toContain("expect(packageName).toBe(\"\")")
  })
})
