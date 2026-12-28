import { strict as assert } from "node:assert"
import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "factory-transfer-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const env = {
    PATH: process.env.PATH,
    HOME: dir,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_AUTHOR_NAME: "Fixture",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "Fixture",
    GIT_COMMITTER_EMAIL: "test@example.com"
  }
  const git = (cwd, ...args) =>
    execFileSync("git", args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" }).trim()
  const run = (status, ...args) => {
    const child = spawnSync(process.execPath, [join(import.meta.dirname, "continuation.mjs"), ...args], {
      cwd: dir,
      env,
      encoding: "utf8"
    })
    assert.equal(child.status, status, args[0] + " " + child.stderr + child.stdout)
    return child.stdout ? JSON.parse(child.stdout) : child.stderr
  }
  const origin = join(dir, "origin.git")
  const first = join(dir, "first")
  const receipt = join(dir, "receipt.json")
  const sandbox = join(dir, "sandbox")
  const last = join(dir, "last")
  git(dir, "init", "--bare", "-b", "feature/recipe", origin)
  git(origin, "config", "uploadpack.allowFilter", "true")
  git(dir, "init", "-b", "feature/recipe", first)
  for (const name of ["src", "examples"]) {
    mkdirSync(join(first, name))
    writeFileSync(join(first, name, "input.txt"), name)
  }
  writeFileSync(join(first, ".gitignore"), ".private\n")
  git(first, "add", ".")
  git(first, "commit", "-m", "First")
  git(first, "remote", "add", "origin", origin)
  git(first, "push", "-u", "origin", "HEAD")
  return { dir, git, run, origin, first, receipt, sandbox, last }
}

test("verify the remote, reopen one directory, expand, publish a synthetic sandbox commit and reopen at the new tip", (t) => {
  const { dir, git, run, origin, first, receipt, sandbox, last } = fixture(t)
  const status = run(0, "check-eviction", first)
  assert.ok(status.backedUp)
  assert.deepEqual(status.blockers, [])
  const handoff = run(0, "handoff", first, receipt)
  assert.equal(handoff.head, git(first, "rev-parse", "HEAD"))
  assert.equal(statSync(receipt).mode & 0o777, 0o600)
  assert.ok(!readFileSync(receipt, "utf8").includes(dir))
  run(1, "handoff", first, receipt)
  run(1, "resume", receipt, origin, first)
  run(1, "resume", receipt, origin, sandbox, "../private")
  run(1, "resume", receipt, first, sandbox)
  assert.ok(!existsSync(sandbox))
  const resumed = run(0, "resume", receipt, origin, sandbox, "src")
  assert.equal(resumed.head, handoff.head)
  assert.equal(resumed.branch, "feature/recipe")
  assert.equal(readFileSync(join(sandbox, "src/input.txt"), "utf8"), "src")
  assert.ok(!existsSync(join(sandbox, "examples")))
  assert.ok(run(2, "check-eviction", sandbox).blockers.includes("sparse checkout"))
  run(0, "hydrate", sandbox, "examples")
  assert.equal(readFileSync(join(sandbox, "examples/input.txt"), "utf8"), "examples")
  writeFileSync(join(sandbox, "src/input.txt"), "updated")
  run(1, "hydrate", sandbox, "src")
  git(sandbox, "commit", "-am", "New recipe")
  assert.equal(run(0, "status", sandbox).backedUp, false)
  run(1, "handoff", sandbox, receipt + ".next")
  git(sandbox, "push", "origin", "HEAD")
  run(1, "resume", receipt, origin, last)
  assert.ok(!existsSync(last))
  assert.ok(!run(2, "check-eviction", first).backedUp)
  const next = run(0, "handoff", sandbox, receipt + ".next")
  assert.notEqual(next.head, handoff.head)
  assert.equal(run(0, "resume", receipt + ".next", origin, last, "src").head, next.head)
  assert.equal(readFileSync(join(last, "src/input.txt"), "utf8"), "updated")
  assert.equal(readFileSync(join(first, "src/input.txt"), "utf8"), "src")
})

test("ignored files, edits, stashes, hidden index changes and missing branches prevent eviction", (t) => {
  const { dir, git, run, first, receipt } = fixture(t)
  writeFileSync(join(first, ".private"), "private content")
  assert.equal(run(2, "check-eviction", first).ignored, 1)
  writeFileSync(join(first, "src/input.txt"), "unsaved")
  writeFileSync(join(first, "draft"), "untracked")
  const report = run(2, "check-eviction", first)
  assert.equal(report.changed, 1)
  assert.equal(report.untracked, 1)
  assert.equal(report.ready, false)
  assert.ok(!JSON.stringify(report).includes("private content"))
  run(1, "handoff", first, receipt)
  assert.ok(!existsSync(receipt))
  assert.equal(readFileSync(join(first, ".private"), "utf8"), "private content")
  assert.equal(readFileSync(join(first, "draft"), "utf8"), "untracked")
  git(first, "stash", "push", "--include-untracked")
  assert.ok(run(2, "check-eviction", first).blockers.includes("stashes"))
  git(first, "update-index", "--assume-unchanged", "src/input.txt")
  writeFileSync(join(first, "src/input.txt"), "hidden")
  assert.ok(run(2, "check-eviction", first).blockers.includes("assumed unchanged files"))
  git(first, "switch", "-c", "offline")
  assert.equal(run(2, "check-eviction", first).remote, null)
  git(first, "remote", "set-url", "origin", join(dir, "missing"))
  run(1, "check-eviction", first)
  assert.equal(readFileSync(join(first, "src/input.txt"), "utf8"), "hidden")
})

test("a checkout pointing at itself cannot serve as an independent backup", (t) => {
  const { first, git, run, receipt } = fixture(t)
  git(first, "remote", "set-url", "origin", first)
  assert.match(run(1, "check-eviction", first), /outside this checkout/)
  run(1, "handoff", first, receipt)
  assert.ok(!existsSync(receipt))
})

test("a clean reset does not make the abandoned commit disposable", (t) => {
  const { first, git, run } = fixture(t)
  const published = git(first, "rev-parse", "HEAD")
  git(first, "commit", "--allow-empty", "-m", "recoverable")
  const abandoned = git(first, "rev-parse", "HEAD")
  // Move only the tip in the disposable fixture. The tree is unchanged.
  git(first, "update-ref", "-m", "tip reset", "HEAD", published, abandoned)
  assert.equal(git(first, "status", "--porcelain"), "")
  assert.ok(git(first, "reflog", "--format=%H").includes(abandoned))
  const report = run(2, "check-eviction", first)
  assert.equal(report.backedUp, true)
  assert.ok(report.blockers.includes("local objects outside branch history"))
  assert.equal(git(first, "show", "-s", "--format=%s", abandoned), "recoverable")
})

test("custom refs and unreferenced commits cannot bypass the branch check", (t) => {
  const { first, git, run } = fixture(t)
  const tree = git(first, "rev-parse", "HEAD^{tree}")
  const orphan = git(first, "commit-tree", tree, "-m", "private history")
  assert.ok(run(2, "check-eviction", first).blockers.includes("local objects outside branch history"))
  git(first, "update-ref", "refs/private/important", orphan)
  const report = run(2, "check-eviction", first)
  assert.ok(report.blockers.includes("additional local refs"))
  assert.equal(git(first, "rev-parse", "refs/private/important"), orphan)
})
