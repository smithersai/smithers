import { Minimatch } from "minimatch"
import assert from "node:assert/strict"
import { performance } from "node:perf_hooks"
import { test } from "node:test"
import * as I from "../../src/Input.ts"
import { listingTraces, precedence, workspace } from "./discovery.mjs"

test("nested ignore scopes agree with Git for 54 paths across discovery and static prefixes", precedence)

test("workspace membership is relative to its own manifest and excludes stay local", () =>
  workspace(async (root, write) => {
    await write("package.json", "{}")
    await write("modules/outside/package.json", "{}")
    for (const base of ["one", "two/deeper"]) {
      const yaml = base + "/pnpm-workspace.yaml"
      await write(yaml, "packages:\n  - 'modules/*'\n  - '!modules/skip*'\n")
      await write(base + "/package.json", "{}")
      const expected = [yaml, base + "/package.json"]
      for (let i = 0; i < 20; i++) {
        const file = base + "/modules/" + (i % 3 ? "member" : "skip") + i + "/package.json"
        await write(file, "{}")
        if (i % 3) expected.push(file)
      }
      assert.deepEqual(await I.expandPnpmWorkspace(root, "", I.pnpmWorkspace("//" + yaml)), expected.sort())
    }
  }))

test("glob compilation cost depends on the patterns, not the number of candidates", (t) =>
  workspace(async (root, write) => {
    const include = "src/**/*.ts", exclude = ["src/**/skip*.ts", "src/**/omit*.ts"]
    const calls = []
    const make = Minimatch.prototype.make
    t.mock.method(Minimatch.prototype, "make", function(...args) {
      calls.push(this.pattern)
      return make.apply(this, args)
    })
    for (const size of [1, 257]) {
      const expected = []
      for (let i = 0; i < size; i++) {
        const name = "src/d" + (i % 7) + "/" + ["kept", "skip", "omit"][i % 3] + i + ".ts"
        await write(name)
        if (i % 3 === 0) expected.push(name)
      }
      calls.length = 0
      const start = performance.now()
      const files = await I.expandGlob(root, "", include, { exclude })
      const elapsedMs = performance.now() - start
      assert.deepEqual(files, expected.sort())
      assert.deepEqual(calls.slice().sort(), [include, ...exclude].sort())
      t.diagnostic(JSON.stringify({ size, elapsedMs, compiled: calls.length }))
    }
  }))

test("one shared listing budget covers siblings and descendants", { timeout: 30000 }, async (t) => {
  for (const { method, listings, peak, includingGateMs } of await listingTraces()) {
    t.diagnostic(JSON.stringify({ method, listings, peak, includingGateMs }))
  }
})
