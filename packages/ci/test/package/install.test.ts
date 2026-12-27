import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterAll, describe, expect, it } from "vitest"
import { parse as parseYaml } from "yaml"
import type { Ci } from "../../src/contract/Inventory.vibe"
import { Inventory } from "../../src/contract/Inventory.vibe"
import { files } from "../../src/generate/index.vibe"
import { workflowPath } from "../../src/generate/Render.ts"

const manifest = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"))
const bin = fileURLToPath(new URL("../../bin/smithers-ci.mjs", import.meta.url))

const made: Array<string> = []
afterAll(() => {
  for (const path of made) rmSync(path, { recursive: true, force: true })
})

describe("the executable in an install", () => {
  it("runs the built program, even inside a stranger's pnpm workspace", () => {
    const root = mkdtempSync(join(tmpdir(), "smithers-ci-install-"))
    made.push(root)
    writeFileSync(join(root, "pnpm-workspace.yaml"), "packages: []\n")
    const installed = join(root, "node_modules", "smithers-ci")
    const cli = join(installed, "dist", "esm", "cli")
    mkdirSync(join(installed, "bin"), { recursive: true })
    mkdirSync(cli, { recursive: true })
    cpSync(bin, join(installed, "bin", "smithers-ci.mjs"))
    writeFileSync(join(installed, "package.json"), "{\"type\":\"module\"}\n")
    writeFileSync(
      join(cli, "main.js"),
      "export const main = async (args) => { console.log('built', args[0]); return 7 }\n"
    )
    writeFileSync(join(cli, "Signals.js"), "export const listenTo = () => undefined\n")
    // The program asks this module for its environment before it runs anything.
    writeFileSync(join(cli, "Restart.js"), "export const own = async (program) => ({ ...program.env })\n")
    const result = spawnSync(process.execPath, [join(installed, "bin", "smithers-ci.mjs"), "inventory"], {
      cwd: root,
      encoding: "utf8"
    })
    expect(result.stderr).toBe("")
    expect(result.stdout).toBe("built inventory\n")
    expect(result.status).toBe(7)
  })
})

describe("the workflow apply writes", () => {
  const commands = () => {
    const document = JSON.parse(
      readFileSync(new URL("../fixtures/inventory.justfile-zig.json", import.meta.url), "utf8")
    )
    const generated = Effect.runSync(files(Schema.decodeUnknownSync(Inventory)(document) as Ci))
    const workflow = generated.find((file) => file.path === workflowPath)?.content
    const documentYaml = parseYaml(workflow!) as {
      jobs: { ci: { steps: ReadonlyArray<{ run?: string }> } }
    }
    return documentYaml.jobs.ci.steps.flatMap(({ run }) =>
      run?.includes("npm install --prefix") || run?.includes("/smithers-cli/node_modules/.bin/") ? [run] : []
    )
  }

  it("installs this release of smithers-ci and the @smthrs/cli it was released with", () => {
    const [setup, check, run] = commands()
    expect(manifest.dependencies["@smthrs/cli"]).toBe(manifest.version)
    expect(setup).toContain(`@smthrs/cli@${manifest.version} smithers-ci@${manifest.version}`)
    expect(setup).toContain("--ignore-scripts")
    expect(check).toContain("/.bin/smithers-ci apply --check")
    expect(run).toContain("/.bin/smthrs ci ")
  })

  it.skipIf(process.platform !== "linux" || process.arch !== "x64")(
    "checks the exact runner archive before extraction and enforces each pin before launch",
    () => {
      const root = mkdtempSync(join(tmpdir(), "smithers-ci-image-"))
      made.push(root)
      const [setup] = commands()
      const modules = join(root, "node_modules")
      const archive = join(root, "runner image.tar.gz")
      const prepare = (wrong?: string) => {
        for (const name of ["@smthrs/cli", "@smthrs/build-cli", "smithers-ci"]) {
          const directory = join(modules, name)
          mkdirSync(directory, { recursive: true })
          const version = name === wrong ? "0.0.1" : manifest.version
          writeFileSync(join(directory, "package.json"), JSON.stringify({ name, version }))
        }
        const packed = spawnSync("tar", ["-czf", archive, "-C", root, "node_modules"])
        expect(packed.status).toBe(0)
        return createHash("sha256").update(readFileSync(archive)).digest("hex")
      }
      const provision = (path: string, digest: string) => {
        const runner = mkdtempSync(join(root, "runner temp "))
        const result = spawnSync("bash", ["-ec", setup!], {
          cwd: root,
          encoding: "utf8",
          env: {
            HOME: root,
            PATH: process.env["PATH"],
            RUNNER_TEMP: runner,
            RUNNER_OS: "Linux",
            RUNNER_ARCH: "X64",
            SMITHERS_CI_RUNNER_ARCHIVE: path,
            SMITHERS_CI_RUNNER_SHA256: digest,
            npm_config_offline: "true"
          }
        })
        return { ...result, installed: join(runner, "smithers-cli", "node_modules") }
      }
      const digest = prepare()
      const result = provision(archive, digest)
      expect(result.status, result.stderr).toBe(0)
      expect(readFileSync(join(result.installed, "smithers-ci/package.json"), "utf8")).toBe(
        readFileSync(join(modules, "smithers-ci/package.json"), "utf8")
      )
      const invalid = [
        [archive, ""],
        ["", digest],
        ["runner image.tar.gz", digest],
        [archive, "0".repeat(64)]
      ] as const
      for (const [path, sha] of invalid) {
        const refused = provision(path, sha)
        expect(refused.status).toBe(1)
        expect(refused.stderr).toMatch(/absolute runner archive path|checksum mismatch/)
        expect(existsSync(refused.installed)).toBe(false)
      }
      for (const name of ["@smthrs/cli", "@smthrs/build-cli", "smithers-ci"]) {
        const mismatch = provision(archive, prepare(name))
        expect(mismatch.status).toBe(1)
        expect(mismatch.stderr).toContain("Wrong runner release for " + name)
      }
    }
  )

  it("runs both launchers in a pnpm-only checkout without asking npm to manage the checkout", () => {
    const root = mkdtempSync(join(tmpdir(), "smithers-ci-pnpm-"))
    made.push(root)
    const cwd = join(root, "checkout")
    const runner = join(root, "runner temp")
    const tool = join(root, "tool")
    for (const directory of [cwd, runner, tool]) mkdirSync(directory)
    const project = {
      name: "fixture",
      packageManager: "pnpm@11.25.0",
      devEngines: { packageManager: { name: "pnpm", onFail: "error" } }
    }
    writeFileSync(join(cwd, "package.json"), JSON.stringify(project))
    // Substitute one local package for both released packages. npm still reads the generated flags.
    writeFileSync(
      join(tool, "package.json"),
      JSON.stringify({
        name: "fixture-tools",
        version: "1.0.0",
        bin: { "smithers-ci": "check.cjs", smthrs: "run.cjs" }
      })
    )
    for (const file of ["check.cjs", "run.cjs"]) {
      writeFileSync(
        join(tool, file),
        [
          "#!/usr/bin/env node",
          "const { packageManager } = require(process.cwd() + '/package.json')",
          "console.log(JSON.stringify({ packageManager, args: process.argv.slice(2) }))",
          ""
        ].join("\n"),
        { mode: 0o755 }
      )
    }
    const commandsToRun = commands()
    expect(commandsToRun).toHaveLength(3)
    const output = commandsToRun.flatMap((command, index) => {
      const script = command.replaceAll("${{ runner.temp }}", runner).replace(
        /@smthrs\/cli@\S+ smithers-ci@\S+/,
        "\"file:$TOOL\""
      )
      const result = spawnSync("bash", ["-ec", script], {
        cwd,
        encoding: "utf8",
        env: {
          HOME: root,
          PATH: process.env["PATH"],
          TOOL: tool,
          RUNNER_TEMP: runner,
          npm_config_offline: "true",
          npm_config_cache: join(root, "npm-cache")
        }
      })
      expect(result.status, result.stderr).toBe(0)
      return index === 0 ? [] : [JSON.parse(result.stdout)]
    })
    expect(output).toEqual([
      { packageManager: project.packageManager, args: ["apply", "--check"] },
      {
        packageManager: project.packageManager,
        args: expect.arrayContaining(["ci", "//...", "--cache-dir", join(runner, "smithers-ci")])
      }
    ])
  })
})
