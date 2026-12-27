import assert from "node:assert/strict"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import * as P from "../../src/internal/ImportProbe.ts"

// 0d573143c8183f2e52ea441bded2c94f317ab933: clock is the fault
// injection only; real Node subprocess, OS pipe, exit event and resolver.
test("completed preload survives an overdue deadline before pending stdout is drained", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const done = Promise.withResolvers()
  const child = P.start("node:path", process.cwd(), {}, done.resolve)
  child.stdout.pause()
  const kill = t.mock.method(child, "kill")
  child.once("exit", () => {
    t.mock.timers.tick(60_000)
    child.stdout.resume()
  })
  try {
    assert.deepEqual(await done.promise, { kind: "resolved", url: "node:path" })
    assert.equal(kill.mock.callCount(), 1)
  } finally {
    child.kill()
    t.mock.timers.reset()
  }
})
test("an actually running preload probe still stops at its deadline", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const done = Promise.withResolvers()
  const child = P.start("node:path", process.cwd(), {}, done.resolve)
  try {
    t.mock.timers.tick(59_999)
    assert.equal(child.killed, false)
    t.mock.timers.tick(1)
    assert.equal(child.killed, true)
    assert.equal((await done.promise).kind, "failed")
  } finally {
    child.kill()
    t.mock.timers.reset()
  }
})
test("real resolver distinguishes absent, resolved and malformed package manifests", async () => {
  const root = await mkdtemp(join(tmpdir(), "targethist-probe-"))
  const resolve = (specifier) => new Promise((done) => P.start(specifier, root, {}, done))
  try {
    assert.deepEqual(await resolve("node:fs"), { kind: "resolved", url: "node:fs" })
    assert.deepEqual(await resolve("targethist-definitely-absent"), { kind: "missing" })
    const pkg = join(root, "node_modules", "broken")
    await mkdir(pkg, { recursive: true })
    await writeFile(join(pkg, "package.json"), "{ definitely invalid")
    const malformed = await resolve("broken")
    assert.equal(malformed.kind, "failed")
    assert.match(malformed.detail, /Invalid package config|ERR_INVALID_PACKAGE_CONFIG/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
test("protocol negative controls do not reinterpret failed or malformed responses as optional absence", () => {
  assert.deepEqual(P.parse(null, "missing", ""), { kind: "missing" })
  for (const stdout of ["", "missing\n", "resolve file:///a", "garbage"]) {
    assert.equal(P.parse(null, stdout, "").kind, "failed")
  }
  for (const stdout of ["missing", "resolved file:///a"]) {
    const answer = P.parse(new Error("real failure"), stdout, "native diagnostic")
    assert.equal(answer.kind, "failed")
    assert.match(answer.detail, /real failure\nnative diagnostic/)
  }
})
