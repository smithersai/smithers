// Run with node --test packages/ci/examples/check-review-revisions.mjs
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"

test("review the committed delta and bind each prior check to its exact scope", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "review-revisions-"))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim()
  const write = (path, contents) => writeFileSync(join(cwd, path), contents)
  function commit(message) {
    git("add", ".")
    git("-c", "commit.gpgsign=false", "commit", "-qm", message)
    return git("rev-parse", "HEAD")
  }
  git("init", "-q")
  git("config", "user.name", "Test")
  git("config", "user.email", "test@example.org")
  git("config", "diff.relative", "true")
  mkdirSync(join(cwd, "src"))
  write("src/item", "0")
  write("src-old", "0")
  write("README.md", "initial")
  const approved = commit("base")
  renameSync(join(cwd, "src/item"), join(cwd, "src/new name"))
  write("README.md", "changed")
  const head = commit("follow-up")
  write("package.json", "{}")
  const manifest = commit("shared configuration")
  write("src-old", "uncommitted")
  const program = join(import.meta.dirname, "review-revisions.mjs")
  const args = ["--approved", approved, "--head"]
  const invoke = (...args) => spawnSync(process.execPath, [program, ...args], { cwd: join(cwd, "src"), encoding: "utf8" })
  const json = (to, data) => {
    write("evidence.json", JSON.stringify(data))
    const result = invoke(...args, to, "--evidence", "../evidence.json", "--json")
    assert.equal(result.status, 0, result.stderr)
    return JSON.parse(result.stdout)
  }
  const pass = { name: "stable", result: "passed", inputs: ["src-old"] }
  const checks = [
    pass,
    { ...pass, name: "unit", inputs: ["src"] },
    { ...pass, name: "missing", inputs: ["typo"] },
    { ...pass, name: "skipped", result: "skipped" },
    { ...pass, name: "empty", inputs: [] },
    { ...pass, name: "escape", inputs: ["../src"] }
  ]
  const report = json(head, { revision: approved, checks })
  assert.deepEqual(report.changes, [
    { status: "M", path: "README.md" },
    { status: "D", path: "src/item" },
    { status: "A", path: "src/new name" }
  ])
  assert.deepEqual(report.uncovered, ["README.md"])
  assert.equal(report.checks[0].status, "unchanged")
  assert.deepEqual(report.checks[1].changed, ["src/item", "src/new name"])
  assert.ok(report.checks.slice(1).every(({ status }) => status === "recheck"))
  assert.match(report.notice, /No result or approval transfers/)
  assert.match(json(head, { revision: head, checks: [pass] }).checks[0].reason, /does not match/)
  assert.match(json(manifest, { revision: approved, checks: [pass] }).checks[0].reason, /Shared CI/)
  assert.match(invoke(...args, approved).stdout, /No tracked files changed/)
  assert.match(invoke(...args, head).stdout, /No prior check evidence/)
  assert.match(invoke(...args, manifest, "--evidence", "../evidence.json").stdout, /Recheck  "stable"/)
  assert.equal(invoke(...args, "unknown-revision").status, 2)
  write("evidence.json", JSON.stringify({ revision: approved, checks: [pass, pass] }))
  assert.equal(invoke(...args, head, "--evidence", "../evidence.json").status, 2)
  write("evidence.json", "invalid")
  assert.equal(invoke(...args, head, "--evidence", "../evidence.json").status, 2)
  assert.equal(git("rev-parse", "HEAD"), manifest)
  assert.equal(git("diff", "--name-only"), "src-old")
})
