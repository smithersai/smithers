import * as Effect from "effect/Effect"
import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { afterEach, expect, it } from "vitest"
import { ci } from "../../src/contract/Inventory.vibe"
import { files } from "../../src/generate/Files.vibe"
import { workspacePath } from "../../src/generate/Render.ts"
import { assemble } from "../../src/inventory/Draft.vibe"
import { readWorkflow } from "../../src/inventory/GithubActions.vibe"
import { outputName, publishOutput } from "../../src/live/Output.ts"
import { bin, observes, spawn } from "../cli/repo.ts"
import { repository, temporary } from "../native/repo.ts"

const roots: Array<string> = []
const keep = (root: string) => {
  roots.push(root)
  return root
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

it("exports only the selected Actions machine's build on cold and warm checks", async () => {
  const path = ".github/workflows/ci.yml"
  const workflow = JSON.stringify({
    on: "push",
    jobs: {
      build: {
        "runs-on": process.platform === "darwin" ? "macos-latest" : "ubuntu-latest",
        steps: [
          { run: "mkdir -p lib/types && echo private > scratch" },
          { run: "for i in {1..25}; do cat source > lib/$i.js && echo declaration > lib/types/$i.d.ts; done" }
        ]
      }
    }
  })
  const inventory = ci(assemble("example/project", "a".repeat(40), [readWorkflow(path, workflow, { applied: true })]))
  const declaration = Effect.runSync(files(inventory)).find((entry) => entry.path === workspacePath)!.content
  expect(declaration).toContain("machine: \"ci.yml:build\"")
  const root = keep(repository({
    [path]: workflow,
    [workspacePath]: declaration,
    ".gitignore": "lib/\n",
    source: "original"
  }))
  const env = { PATH: process.env.PATH, HOME: keep(temporary("output-home")), SMITHERS_CACHE_DISCOVERY: "0" }
  const run = (...args: Array<string>) => spawn(bin, ["check", "--json", ...args], root, env)
  const output = ["--output-machine", "ci.yml:build", "--output-root", "lib"]
  const lib = join(root, "lib")
  for (const pass of ["cold", "warm", "changed"]) {
    if (pass === "changed") writeFileSync(join(root, "source"), "updated")
    const result = await run(...output)
    expect(result.code, result.stderr).toBe(0)
    const summary = JSON.parse(result.stdout)
    expect(summary.output).toEqual({ machine: "ci.yml:build", root: "lib", files: 50 })
    expect(summary.results).toHaveLength(2)
    if (pass === "warm" && observes) expect(summary.results).toMatchObject([{ status: "hit" }, { status: "hit" }])
    expect(readFileSync(join(lib, "25.js"), "utf8")).toBe(pass === "changed" ? "updated" : "original")
    expect(readFileSync(join(lib, "types/25.d.ts"), "utf8")).toBe("declaration\n")
    expect(existsSync(join(root, "scratch"))).toBe(false)
    rmSync(lib, { recursive: true })
  }
  writeFileSync(join(root, "source"), "original")
  expect((await run()).code).toBe(0)
  expect(existsSync(lib)).toBe(false)
  const missing = await run("--output-machine", "ci.yml:missing", "--output-root", "lib")
  expect(missing.code).toBe(1)
  expect(JSON.parse(missing.stdout)).toMatchObject({ ok: false, output: { files: 0 } })
  expect(existsSync(lib)).toBe(false)
  rmSync(join(root, "source"))
  const failed = await run(...output, "--no-cache")
  expect(failed.code).toBe(1)
  expect(JSON.parse(failed.stdout).results).toContainEqual(expect.objectContaining({ status: "failed" }))
  expect(existsSync(lib)).toBe(false)
}, 420_000)

it("refuses ambiguous, nonportable and reserved output roots", () => {
  for (
    const name of [
      "",
      ".",
      "..",
      "../lib",
      "/tmp",
      "a/b",
      "a\\b",
      "C:lib",
      "lib\0",
      "lib.",
      ".git",
      ".jj",
      ".smithers",
      "node_modules",
      "NODE_MODULES",
      "NUL.txt",
      "lib/**"
    ]
  ) {
    expect(outputName(name), name).toBe(false)
  }
})

it("never publishes a missing, empty or linked tree and preserves an existing destination", async () => {
  const kept = keep(temporary("kept"))
  const checkout = keep(temporary("caller"))
  const source = join(kept, "lib")
  const destination = join(checkout, "lib")
  const publish = () => publishOutput(kept, checkout, "lib")
  await expect(publish()).rejects.toThrow()
  mkdirSync(source)
  await expect(publish()).rejects.toThrow()
  writeFileSync(join(source, "index.js"), "built")
  const bad = join(source, "bad")
  symlinkSync(checkout, bad)
  await expect(publish()).rejects.toThrow()
  rmSync(bad)
  linkSync(join(source, "index.js"), bad)
  await expect(publish()).rejects.toThrow()
  rmSync(bad)
  expect(readdirSync(checkout)).toEqual([])
  symlinkSync(kept, destination)
  await expect(publish()).rejects.toThrow()
  rmSync(destination)
  mkdirSync(destination)
  writeFileSync(join(destination, "index.js"), "caller")
  await expect(publish()).rejects.toThrow()
  expect(readFileSync(join(destination, "index.js"), "utf8")).toBe("caller")
})
