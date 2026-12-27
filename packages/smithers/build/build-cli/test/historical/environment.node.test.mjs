import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { delimiter, isAbsolute, join, resolve } from "node:path"
import { test } from "node:test"
import { anchorSearchPath } from "../../src/Environment.ts"

test("PATH anchoring drops empty entries and preserves absolute order and unrelated environment", () => {
  const env = { PATH: ["", "./node_modules/.bin", "/usr/bin", "../tools", ""].join(delimiter), UNRELATED: "unchanged" }
  anchorSearchPath(env, "/launch/repo")
  assert.deepEqual(env, {
    PATH: ["/launch/repo/node_modules/.bin", "/usr/bin", "/launch/tools"].join(delimiter),
    UNRELATED: "unchanged"
  })
  const missing = { UNRELATED: "unchanged" }
  anchorSearchPath(missing, "/launch")
  assert.deepEqual(missing, { UNRELATED: "unchanged" })
  const absolute = { PATH: ["/a", "/b", "/a"].join(delimiter) }
  anchorSearchPath(absolute, "/elsewhere")
  assert.equal(absolute.PATH, ["/a", "/b", "/a"].join(delimiter))
})

test("seed 0x3071: 2000 PATH vectors are absolute, order-preserving and idempotent across package changes", () => {
  let state = 0x3071
  const next = (n) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state % n
  }
  const choices = ["", "./bin", "../tools", "/usr/bin", "/launch/../tools", "relative space", "漢字", ".", "..foo"]
  for (let i = 0; i < 2000; i++) {
    const entries = Array.from({ length: next(15) }, () => choices[next(choices.length)])
    const env = { PATH: entries.join(delimiter) }
    anchorSearchPath(env, "/launch/repo")
    const expected = entries.filter((x) => x !== "").map((x) => isAbsolute(x) ? x : resolve("/launch/repo", x))
    assert.equal(env.PATH, expected.join(delimiter), `seed=0x3071 iteration=${i}`)
    assert.ok(env.PATH === "" || env.PATH.split(delimiter).every(isAbsolute))
    anchorSearchPath(env, "/other/package")
    assert.equal(env.PATH, expected.join(delimiter))
  }
})

test("real process resolves launch tool after cwd changes; unanchored negative control resolves different bytes", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "buildcli-history-path-")))
  try {
    const launch = join(root, "launch"), pkg = join(root, "package")
    await mkdir(join(launch, "bin"), { recursive: true })
    await mkdir(join(pkg, "bin"), { recursive: true })
    const name = "buildcli-history-probe"
    await writeFile(join(launch, "bin", name), "#!/bin/sh\nprintf launch-tool\n", { mode: 0o755 })
    await writeFile(join(pkg, "bin", name), "#!/bin/sh\nprintf package-tool\n", { mode: 0o755 })
    const env = { PATH: "./bin" }
    anchorSearchPath(env, launch)
    const actual = spawnSync(name, [], { cwd: pkg, env, encoding: "utf8", timeout: 10000 })
    assert.equal(actual.status, 0, actual.stderr)
    assert.equal(actual.stdout, "launch-tool")
    const control = spawnSync(name, [], { cwd: pkg, env: { PATH: "./bin" }, encoding: "utf8", timeout: 10000 })
    assert.equal(control.status, 0, control.stderr)
    assert.equal(control.stdout, "package-tool")
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
