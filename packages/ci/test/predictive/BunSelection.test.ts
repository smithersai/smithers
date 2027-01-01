import { execFileSync } from "node:child_process"
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { selectBunTests } from "../../src/predictive/BunSelection.ts"
import { trainPredictiveModel } from "../../src/predictive/Calibrate.ts"
import { predict } from "../../src/predictive/Cli.vibe"
import { parsePredictArgs } from "../../src/predictive/CliArgs.ts"
import { HistoryIndex } from "../../src/predictive/Features.ts"
import { fileTestCommand } from "../../src/predictive/FileTestCommand.ts"
import { defaultPredictiveConfig } from "../../src/predictive/Rules.ts"
import { commit, repository } from "../native/repo.ts"

const env = { PATH: process.env.PATH!, HOME: process.env.HOME! }
const pass = "import {test} from \"bun:test\"; test(\"passes\", () => {})"
const fail = "import {test} from \"bun:test\"; test(\"fails\", () => { throw new Error(\"expected\") })"
const script = (test: string) => JSON.stringify({ scripts: { test } })
const run = (root: string, ...args: Array<string>) =>
  fileTestCommand(
    parsePredictArgs(["bun", "--base", "HEAD", ...args]),
    root,
    env,
    join(root, ".git", "predictive"),
    defaultPredictiveConfig,
    false
  )

describe("predict bun", () => {
  it("reuses path analysis across calls without retaining a score or an observed history", () => {
    const cache = new Map()
    const files = new Map([["src/report.test.ts", "import './code'"], ["src/code.ts", ""]])
    const prior = { commit: "first", at: 100, changed: ["src/code.ts"], files }
    const initial = selectBunTests({ ...prior, cache })
    const changed = { ...prior, changed: ["docs/guide.md"] }
    expect(selectBunTests({ ...changed, cache }).decisions).toEqual(selectBunTests(changed).decisions)
    const history = new HistoryIndex()
    history.observe({
      commit: "earlier",
      at: 1,
      target: "src/report.test.ts",
      project: ".",
      files: prior.changed,
      attempts: [false],
      failed: true,
      flaky: false,
      durationMs: 500,
      graphDistance: 1
    })
    expect(selectBunTests({ ...prior, cache, history }).decisions).not.toEqual(initial.decisions)
    expect(selectBunTests({ ...prior, cache }).decisions).toEqual(initial.decisions)
    files.set("src/package.json", "{}")
    expect(selectBunTests({ ...prior, cache }).decisions).toEqual(selectBunTests(prior).decisions)
  })

  it("scores at file granularity, even for sibling tests and shared imports", () => {
    const files = new Map(Object.entries({
      "pkg/package.json": "{}",
      "pkg/x.ts": "export const n = 1",
      "pkg/a.test.ts": "import \"./x.js\"",
      "pkg/b.test.ts": "import \"./x.js\"",
      "pkg/c.test.ts": "",
      "sibling.test.ts": ""
    }))
    const request = { files, commit: "a", at: 1, changed: ["pkg/x.ts"] }
    const plan = selectBunTests(request)
    expect(plan.decisions.filter((d) => d.run).map((d) => d.file)).toEqual(["pkg/a.test.ts", "pkg/b.test.ts"])
    expect(selectBunTests({ ...request, changed: ["pkg/c.test.ts"] }).selected).toBe(1)
    expect(selectBunTests({ ...request, threshold: 1, changed: ["pkg/b.test.ts"], projects: ["pkg"] })).toMatchObject({
      selected: 1,
      total: 3
    })
    expect(
      selectBunTests({
        ...request,
        threshold: 1,
        mandatory: { ...defaultPredictiveConfig.mandatory, mandatoryPatterns: ["pkg/c.test.ts"] }
      }).decisions[2]?.reason
    ).toBe("mandatory")
    expect(selectBunTests({ ...request, threshold: 0 }).selected).toBe(4)
    expect(() => selectBunTests({ ...request, threshold: NaN })).toThrow(/threshold/)
    expect(() => selectBunTests({ ...request, threshold: -1 })).toThrow(/threshold/)
    expect(() => selectBunTests({ ...request, threshold: 2 })).toThrow(/threshold/)
  })

  it("runs a wrapper once with the flagged paths, then checks the complement for a false green", async () => {
    const root = repository({
      "core/package.json": script("bun run script/test.ts"),
      "core/script/test.ts":
        "const files = Bun.argv.slice(2); if(!files.length) process.exit(2); process.exit(Bun.spawnSync([\"bun\",\"test\",...files]).exitCode)",
      "core/a.test.ts": pass,
      "core/other.test.ts": fail,
      "else/package.json": script("bun test src --only-failures"),
      "else/src/check.test.ts": pass,
      "else/outside.test.ts": fail,
      "untouched/package.json": script("vitest"),
      "untouched/check.test.ts": fail,
      "empty/package.json": script("bun test"),
      "package.json": "{}",
      "notes.md": "ignored"
    })
    try {
      const options = ["--package-scripts", "--targets", "core", "--threshold", "1"]
      const none = await run(root, ...options, "--run")
      expect(none).toMatchObject({ selected: 0, total: 2, exitCode: 0, result: { batches: [] } })
      writeFileSync(join(root, "core/a.test.ts"), pass + "\n")
      const active = await run(root, ...options, "--run", "--audit")
      expect(active).toMatchObject({
        selected: 1,
        total: 2,
        exitCode: 1,
        falseGreen: true,
        result: { batches: [{ files: ["./a.test.ts"], exitCode: 0 }] },
        audit: { batches: [{ files: ["./other.test.ts"], exitCode: 1 }] }
      })
      expect(active.syntaxHits).toBeGreaterThan(0)
      expect(active.syntaxMisses).toBe(1)
      expect((await run(root, "--package-scripts")).total).toBe(3)
      expect((await run(root, "--package-scripts", "--threshold", "0", "--targets", "else", "--run")).exitCode).toBe(0)
      await expect(run(root, "--targets", "empty", "--package-scripts")).rejects.toThrow(/No Bun/)
      await expect(run(root, "--targets", "core,empty")).rejects.toThrow(/No Bun/)
      await expect(run(root, "--package-scripts", "--targets", "untouched")).rejects.toThrow(/supported/)
      await expect(run(join(root, "core"))).rejects.toThrow(/root/)
      const cli = ["bun", "--base", "HEAD", ...options]
      expect(await predict([...cli, "--json"], root, env)).toBe(0)
      expect(await predict(cli, root, env)).toBe(0)
      expect(
        await predict(["bun", "--repo-dir", root, "--base", "HEAD", "--targets", "else", "--run", "--audit"], root, env)
      ).toBe(1)
      expect(await predict([...cli, "--run", "--audit"], root, env)).toBe(1)
      expect(await predict([...cli, "--run", "--audit"], root, { ...env, SMITHERS_PREDICTIVE_CI: "off" })).toBe(1)
      writeFileSync(join(root, "core/other.test.ts"), pass)
      expect(await predict([...cli, "--run", "--audit"], root, env)).toBe(0)
      expect(await predict(["bun", "--base", "nonsense"], root, env)).toBe(4)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it("accepts a verified offline model, reports a selected failure and never marks it as a hit", async () => {
    const root = repository({ "red.test.ts": fail, "removed.test.ts": pass, "node_modules/ignored.test.ts": fail })
    try {
      const model = trainPredictiveModel([])
      writeFileSync(join(root, "model.json"), JSON.stringify(model))
      writeFileSync(join(root, "new.test.ts"), pass)
      rmSync(join(root, "removed.test.ts"))
      const selected = await run(root, "--run", "--model", "model.json", "--threshold", "0")
      expect(selected).toMatchObject({ classifier: model.receipt.modelDigest, total: 2, selected: 2, exitCode: 1 })
      expect(selected.result?.failed).toBe(true)
      expect(selected.changed).toContain("new.test.ts")
      writeFileSync(join(root, "model.json"), "{}")
      await expect(run(root, "--model", "model.json", "--threshold", "0")).rejects.toThrow(/Invalid/)
      const bin = join(root, "bin")
      mkdirSync(bin)
      symlinkSync(execFileSync("which", ["git"], { encoding: "utf8" }).trim(), join(bin, "git"))
      await expect(
        fileTestCommand(
          parsePredictArgs(["bun", "--run", "--base", "HEAD"]),
          root,
          { PATH: bin },
          bin,
          defaultPredictiveConfig,
          false
        )
      ).rejects.toThrow()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it("splits long argument lists without ever invoking an unfiltered suite", async () => {
    const root = repository({ "package.json": "{}" })
    try {
      const files = Object.fromEntries(
        Array.from({ length: 130 }, (_, i) => ["test-" + i + "x".repeat(180) + ".test.ts", pass])
      )
      commit(root, "many files", files)
      const plan = await fileTestCommand(
        parsePredictArgs(["bun", "--run"]),
        root,
        env,
        join(root, ".git", "predictive"),
        defaultPredictiveConfig,
        false
      )
      expect(plan.result?.batches).toHaveLength(2)
      expect(plan.result?.batches.flatMap((b) => b.files)).toHaveLength(130)
      expect(plan.exitCode).toBe(0)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it("honors root script scope, avoids a watch command and reports signal exits", async () => {
    const root = repository({
      "package.json": script("bun test src"),
      "src/a.test.ts": "process.kill(process.pid,\"SIGTERM\")",
      "outside.test.ts": fail,
      "watch/package.json": script("bun test --watch"),
      "watch/b.test.ts": fail
    })
    try {
      const plan = await run(root, "--package-scripts", "--threshold", "0", "--run")
      expect(plan).toMatchObject({
        total: 1,
        exitCode: 1,
        result: { batches: [{ files: ["./src/a.test.ts"], exitCode: 1 }] }
      })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it("rejects invalid options and requires an explicit cutoff for a model", () => {
    for (
      const args of [
        ["bun", "--threshold", " "],
        ["bun", "--threshold", "NaN"],
        ["bun", "--threshold", "2"],
        ["bun", "--threshold=-1"],
        ["bun", "--model", "m"],
        ["bun", "--model", " "],
        ["bun", "--audit"],
        ["score", "--run"],
        ["score", "--audit"],
        ["score", "--package-scripts"],
        ["score", "--model", "y"],
        ["impact", "--threshold", "1"]
      ]
    ) {
      expect(() => parsePredictArgs(args)).toThrow()
    }
  })
})
