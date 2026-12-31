import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { selectFileTests } from "../../src/predictive/BunSelection.ts"
import { predict } from "../../src/predictive/Cli.vibe"
import { parsePredictArgs } from "../../src/predictive/CliArgs.ts"
import { fileTestCommand } from "../../src/predictive/FileTestCommand.ts"
import { defaultPredictiveConfig } from "../../src/predictive/Rules.ts"
import { repository } from "../native/repo.ts"

describe("Jest test file selection", () => {
  it("uses the exact root Jest scope, including helpers and suites under nested packages", () => {
    const files = new Map(Object.entries({
      "docs/contract.test.js": "require('../src/helper')",
      "src/helper.js": "module.exports=require('./shared')",
      "src/shared.js": "",
      "test-e2e/package.json": "{}",
      "test-e2e/widget.spec.js": "",
      "test-e2e/helper.test.js": "",
      "jest/cases.js": "",
      "bunfig.toml": "preload = \"./src/shared.js\""
    }))
    const request = { files, commit: "x", changed: ["src/shared.js"], at: 1 }
    const result = selectFileTests({
      ...request,
      jestSuites: ["test-e2e/helper.test.js", "docs/contract.test.js", "jest/cases.js", "jest/cases.js"]
    })
    expect(result.decisions.map(({ file, distance, project }) => [file, distance, project])).toEqual([
      ["docs/contract.test.js", 2, "."],
      ["jest/cases.js", -1, "."],
      ["test-e2e/helper.test.js", -1, "."]
    ])
    expect(() => selectFileTests({ ...request, jestSuites: ["missing.js"] })).toThrow(/snapshot/)
  })

  it("previews without executing repo code and runs only listed paths with coverage off", async () => {
    const root = repository({
      "src/a file.test.js": "require('./shared')",
      "src/shared.js": "module.exports=1",
      "docs/guard.test.js": "",
      "test-e2e/ui.spec.js": "",
      "node_modules/jest/bin/jest.js": `
        const args = process.argv.slice(2)
        if (args.includes("--listTests")) {
          console.log(JSON.stringify(["src/a file.test.js","docs/guard.test.js"]))
          process.exit(0)
        }
        if (!args.includes("--coverage=false") || !args.includes("--runInBand") ||
          !args.includes("--runTestsByPath") || !args.includes("--ci")) process.exit(2)
        const paths = args.slice(args.indexOf("--runTestsByPath")+1)
        if (paths.length !== 1 || !["./src/a file.test.js","./docs/guard.test.js"].includes(paths[0])) process.exit(3)
        process.exit(paths[0] === "./docs/guard.test.js" ? 1 : 0)
      `
    })
    const env = { PATH: process.env.PATH! }
    try {
      const invoke = (...args: Array<string>) =>
        fileTestCommand(
          parsePredictArgs(["jest", "--base", "HEAD", "--threshold", "1", ...args]),
          root,
          env,
          join(root, ".git", "predictive"),
          defaultPredictiveConfig,
          false
        )
      const list = join(root, ".git", "suites.json")
      const preview = () => invoke("--test-list", list)
      writeFileSync(list, "{}")
      await expect(preview()).rejects.toThrow(/listTests/)
      writeFileSync(list, "[1]")
      await expect(preview()).rejects.toThrow(/suite path/)
      writeFileSync(list, "[\"../outside.test.js\"]")
      await expect(preview()).rejects.toThrow(/snapshot/)
      writeFileSync(list, JSON.stringify([join(root, "src/a file.test.js"), "docs/guard.test.js"]))
      const dry = await preview()
      expect(dry.total).toBe(2)
      expect(dry.result).toBeUndefined()
      expect((await invoke("--run")).result?.batches).toEqual([])
      writeFileSync(join(root, "src/a file.test.js"), "require(\"./shared\")")
      const plan = await invoke("--run", "--audit")
      expect(plan).toMatchObject({
        runner: "Jest",
        selected: 1,
        total: 2,
        exitCode: 1,
        falseGreen: true,
        result: { batches: [{ files: ["./src/a file.test.js"], exitCode: 0 }] },
        audit: { batches: [{ files: ["./docs/guard.test.js"], exitCode: 1 }] }
      })
      expect(await predict(["jest", "--base", "HEAD", "--threshold", "1", "--run"], root, env)).toBe(0)
    } finally {
      rmSync(root, { force: true, recursive: true })
    }
  })

  it("closes an active suite on interruption and leaves the audit unstarted", async () => {
    const root = repository({
      "a.test.js": "",
      "b.test.js": "",
      "node_modules/jest/bin/jest.js": `
        const fs = require("node:fs")
        if (process.argv.includes("./b.test.js")) fs.writeFileSync(".git/audited", "")
        console.log("suite progress")
        fs.writeFileSync(".git/started", String(process.pid))
        setInterval(() => {}, 1000)
      `
    })
    const controller = new AbortController()
    const pidFile = join(root, ".git/started")
    try {
      const list = join(root, ".git/list.json")
      writeFileSync(list, JSON.stringify(["a.test.js", "b.test.js"]))
      writeFileSync(join(root, "a.test.js"), "// edit")
      const args = ["jest", "--base", "HEAD", "--test-list", list, "--threshold", "1", "--run", "--audit"]
      const running = fileTestCommand(
        parsePredictArgs(args),
        root,
        { PATH: process.env.PATH! },
        join(root, ".git", "predictive"),
        defaultPredictiveConfig,
        false,
        controller.signal
      )
      const stopped = expect(running).rejects.toThrow()
      await expect.poll(() => existsSync(pidFile), { timeout: 5000 }).toBe(true)
      const pid = Number(readFileSync(pidFile, "utf8"))
      expect(pid).toBeGreaterThan(0)
      controller.abort()
      await stopped
      await expect.poll(() => {
        try {
          process.kill(pid, 0)
          return false
        } catch {
          return true
        }
      }).toBe(true)
      expect(existsSync(join(root, ".git/audited"))).toBe(false)
    } finally {
      controller.abort()
      rmSync(root, { force: true, recursive: true })
    }
  }, 15000)

  it("does not start Jest implicitly to discover tests during a preview", () => {
    for (
      const args of [["jest"], ["jest", "--run", "--targets", "a"], ["jest", "--package-scripts"], [
        "bun",
        "--test-list",
        "t"
      ]]
    ) {
      expect(() => parsePredictArgs(args)).toThrow()
    }
  })
})
