import * as Effect from "effect/Effect"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { parse } from "yaml"
import type { Ci, Inventory as InventoryDocument, Job, Step } from "../src/contract/Inventory.vibe"
import { ci } from "../src/contract/Inventory.vibe"
import { files } from "../src/generate/index.vibe"
import { packagePath, stateDirectory, workflowPath } from "../src/generate/Render.ts"
import { assemble } from "../src/inventory/Draft.vibe"
import { readWorkflow } from "../src/inventory/GithubActions.vibe"

const step = (id: string, command: string, extra: Partial<Step> = {}): Step => ({
  id,
  command,
  cwd: "",
  env: {},
  secrets: [],
  ...extra
})

const job = (id: string, steps: ReadonlyArray<Step>): Job => ({
  id,
  source: "github-actions",
  file: ".github/workflows/ci.yml",
  name: id,
  needs: [],
  triggers: ["push"],
  matrix: [],
  steps,
  unsupported: []
})

/** One generated file's text, for exactly these jobs taken as the CI. */
const generated = (jobs: ReadonlyArray<Job>, path: string): string => {
  const document: InventoryDocument = {
    version: 1,
    repository: "example/repo",
    commit: "0000000000000000000000000000000000000003",
    toolchains: [],
    jobs
  }
  return Effect.runSync(files(document as Ci)).find((file) => file.path === path)?.content ?? ""
}

/** The directories the workflow saves when a job ends and restores at the next. */
const carried = (workflow: string): ReadonlyArray<string> => {
  const paths = /uses: actions\/cache@[0-9a-f]{40}\n {8}with:\n {10}path: \|\n((?: {12}.*\n)+)/.exec(workflow)?.[1] ??
    ""
  return paths.split("\n").filter((line) => line !== "").map((line) => line.trim())
}

/** The steps of a Zig build, as the splitter writes them: the named steps one build ran at the same time. */
const zig = ["test-a", "test-b"].map((name) =>
  step(`a:1:${name}`, `zig build ${name}`, { from: "a:1", atOnce: true, shares: [".zig-cache", "~/.cache/zig"] })
)

describe("what the generated workflow carries from one run to the next", () => {
  const own = [
    `${stateDirectory}/cache`,
    `${stateDirectory}/cas`,
    `${stateDirectory}/kept`,
    `${stateDirectory}/node-compile-cache`
  ]

  it("is Smithers build's own: its records, what each step left, and its compiled code", () => {
    const plain = generated([job("a", [step("a:1", "npm test")])], workflowPath)
    expect(carried(plain)).toEqual(own)
    expect(plain).not.toContain("actions-cache")
    const literal = generated([job("a", [step("a:1", "echo {smthrs:cache-directory}")])], workflowPath)
    expect(literal).not.toContain("actions-cache")
  })

  it("carries the store of a cache the workflow explicitly restores and saves", () => {
    const workflow = readWorkflow(
      ".github/workflows/ci.yml",
      `name: CI
on: push
jobs:
  example:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/cache@v4
        with:
          path: .proof
          key: tool-v1
      - run: npm test
`
    )
    const inventory = ci(assemble("example/real", "0000000000000000000000000000000000000006", [workflow]))
    const output = Effect.runSync(files(inventory))
    const file = (path: string) => output.find((entry) => entry.path === path)?.content ?? ""
    expect(file(packagePath)).toContain("SMITHERS_CI_CACHE_STORE")
    const generatedWorkflow = file(workflowPath)
    expect(carried(generatedWorkflow)).toEqual(own)
    const { jobs } = parse(generatedWorkflow)
    const steps = Object.values<
      { steps: Array<{ id?: string; uses?: string; run?: string; with?: { path: string } }> }
    >(
      jobs
    ).flatMap((job) => job.steps)
    const restore = steps.findIndex((entry) => entry.id === "restore_store")
    const execution = steps.findIndex((entry) => entry.run?.includes("--cache-dir"))
    const stage = steps.findIndex((entry) => entry.id === "stage_store")
    expect(restore).toBeGreaterThanOrEqual(0)
    expect(restore).toBeLessThan(execution)
    expect(execution).toBeLessThan(stage)
    expect(steps[restore]?.uses).toMatch(/^actions\/cache\/restore@[a-f0-9]{40}$/)
    expect(steps[stage + 1]?.uses).toMatch(/^actions\/cache\/save@[a-f0-9]{40}$/)
    for (const i of [restore, stage + 1]) expect(steps[i]?.with?.path).toBe(`${stateDirectory}/actions-cache`)

    const temp = mkdtempSync(join(tmpdir(), "workflow-store-"))
    try {
      const digest = (key: string) => createHash("sha256").update(key).digest("hex")
      const group = join(temp, "smithers-ci", "actions-cache", digest("paths"))
      const output = join(temp, "output")
      const run = (restored = "") => {
        writeFileSync(output, "")
        const result = spawnSync("bash", ["-e", "-c", steps[stage]!.run!], {
          // Runner tools such as Homebrew need a home. Keep it inside the disposable fixture.
          env: { PATH: process.env.PATH, HOME: temp, RUNNER_TEMP: temp, GITHUB_OUTPUT: output, RESTORED: restored }
        })
        expect([result.status, result.stderr.toString()]).toEqual([0, ""])
        return readFileSync(output, "utf8").trim()
      }
      expect(run()).toBe("")
      for (const key of ["1", "2", "3"]) {
        const entry = join(group, digest(key))
        mkdirSync(entry, { recursive: true })
        writeFileSync(join(entry, "key"), key)
        writeFileSync(join(entry, "work.tar"), "saved")
        utimesSync(entry, Number(key), Number(key))
      }
      const saved = run()
      expect(saved).toMatch(/^digest=[a-f0-9]{64}$/)
      expect(readdirSync(group).sort()).toEqual([digest("2"), digest("3")].sort())
      expect(run("prior-" + saved.slice("digest=".length))).toBe("")
      symlinkSync(output, join(group, digest("3"), "home.tar"))
      expect(run()).toBe("")
    } finally {
      rmSync(temp, { recursive: true, force: true })
    }
  })

  it("holds no cache of a tool a step starts, whatever the step runs", () => {
    for (
      const steps of [
        zig,
        [step("a:1", "zig build test --summary all", { cwd: "tools/gen" })],
        [step("a:1", "go vet ./... && go test -race ./...")],
        [step("a:1", "cargo test --locked"), step("a:2", "pnpm install --frozen-lockfile")],
        // A step that sets where its tool keeps a cache keeps its own value, and the workflow carries no more.
        [step("a:1", "zig build test", { env: { ZIG_LOCAL_CACHE_DIR: "/mnt/cache/zig" } })]
      ]
    ) {
      const workflow = generated([job("a", steps)], workflowPath)
      expect([steps.map((one) => one.command), carried(workflow)]).toEqual([steps.map((one) => one.command), own])
      // No step is told to keep a tool's cache in the directory the workflow carries.
      const source = generated([job("a", steps)], packagePath)
      for (const name of ["GOCACHE", "GOMODCACHE", "GOFLAGS", "CARGO_HOME", "npm_config_cache", "XDG_CACHE_HOME"]) {
        expect([name, source.includes(name)]).toEqual([name, false])
      }
      expect(source).not.toContain("{smthrs:cache-directory}/tools")
      expect(source).toContain(`cache: S.Cache({ directory: ".flows", outside: true, goBuild: false })`)
    }
    // The one Zig variable in a generated file is the one the step set itself.
    const set = generated([
      job("a", [step("a:1", "zig build test", { env: { ZIG_LOCAL_CACHE_DIR: "/mnt/cache/zig" } })])
    ], packagePath)
    expect(set).toContain(`env: {"ZIG_LOCAL_CACHE_DIR":"/mnt/cache/zig"}`)
    expect(generated([job("a", zig)], packagePath)).not.toContain("ZIG_")
  })

  it("runs a Zig step in the open and observed, with Zig's caches where Zig puts them", () => {
    const source = generated([job("a", [step("a:1", "zig build test")])], packagePath)
    // Nobody names what a Zig build reads: it runs again only when a file its last run read has changed.
    expect(source).toContain(`shell: "bash -e -c 'zig build test'"`)
    expect(source).toContain(`sandbox: "none"`)
    expect(source).toMatch(/observe: \{ ignore: \[.*\] \}/)
    expect(source).not.toContain("env:")
  })
})
