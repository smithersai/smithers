import { test } from "node:test"
import { DatabaseSync } from "node:sqlite"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { service } from "./service.mjs"
import { listen } from "./server.mjs"
import { compose } from "./compose.mjs"
import { digest, stackPath } from "./repository.mjs"
import { proposal, tree } from "./output.mjs"

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "factory-patch-"))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  const repo = join(dir, "repo")
  const copy = join(dir, "fresh")
  const git = (cwd, ...args) =>
    execFileSync("git", ["-c", "user.name=Tester", "-c", "user.email=test@example.invalid", ...args], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: { PATH: process.env.PATH, HOME: dir }
    }).trim()
  mkdirSync(join(repo, ".smithers/flows/factory"), { recursive: true })
  git(repo, "init", "-q")
  const source = {
    version: 1,
    note: "keep",
    changes: [{ id: "readme", title: "Greeting", output: "README.md", spec: "emit\nHello", annotation: "keep" }]
  }
  const save = (source) => writeFileSync(join(repo, stackPath), JSON.stringify(source, null, 2) + "\n")
  save(source)
  const commit = () => {
    git(repo, "add", ".")
    git(repo, "commit", "-qm", "Sample")
  }
  commit()
  const app = service(repo)
  t.after(async () => {
    await app.wait()
    app.close()
  })
  return { dir, repo, copy, app, git, commit, save, source }
}

async function build(app, request) {
  const { edition } = app.snapshot()
  await app.gui("rebuild", { edition, request })
  await app.wait()
  const result = app.details(request)
  assert.equal(result.state, "Passed", result.error)
  return { edition, request, outputs: false }
}

async function agent(app, name, args = {}) {
  const result = JSON.parse(
    await app.rpc(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "factory__" + name, arguments: args }
      })
    )
  )
  assert.ok(!result.error && !result.result.isError, JSON.stringify(result))
  return result.result.structuredContent.rows
}

test("MCP revision to private review to Git patch to cold rebuild", { timeout: 180000 }, async (t) => {
  const { dir, repo, copy, app, git } = fixture(t)
  const value = "Hello 🌱\n---\n+++ no final newline"
  await agent(app, "amend", { id: "readme", rev: "1", spec: "emit\n" + value })
  const pin = await build(app, "first")
  const cli = (...args) =>
    execFileSync(process.execPath, [join(import.meta.dirname, "main.mjs"), "--repo", repo, ...args], {
      cwd: dir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"]
    })
  const status = await agent(app, "proposal")
  assert.deepEqual(status[0].pending, ["readme"])
  assert.equal(status[0].verified, true)
  assert.equal(status[0].accepted, false)
  assert.ok(!JSON.stringify(status).includes("Hello"))
  assert.throws(
    () => cli("patch"),
    (e) => e.stdout === "" && /accept/.test(e.stderr)
  )
  const { server, reviewUrl } = await listen(app, 0)
  t.after(() => server.close())
  const { origin, hash } = new URL(reviewUrl)
  const post = (route, body, token = hash.slice("#review=".length)) =>
    fetch(origin + "/api/" + route, {
      method: "POST",
      headers: { origin, "content-type": "application/json", "x-factory-reviewer": token },
      body: JSON.stringify(body)
    })
  for (const route of ["proposal", "patch"]) assert.equal((await post(route, pin, "")).status, 403)
  writeFileSync(join(repo, "other"), "staged")
  git(repo, "add", "other")
  writeFileSync(join(repo, "other"), "uncommitted")
  const index = readFileSync(join(repo, ".git/index"))
  const objects = git(repo, "count-objects", "-v")
  const preview = await (await post("proposal", pin)).json()
  assert.deepEqual(preview.stats, [{ path: stackPath, added: 1, removed: 1 }])
  assert.ok(!("patch" in preview))
  assert.equal((await post("patch", { ...pin, digest: preview.digest })).status, 400)
  assert.equal(objects, git(repo, "count-objects", "-v"))
  const [{ id, seal }] = app.snapshot().artifacts
  await app.gui("approve", { id, seal })
  assert.equal((await agent(app, "proposal"))[0].accepted, true)
  const db = new DatabaseSync(join(app.repo.dir, "factory.db"))
  try {
    // A stale seal cannot authorize different bytes, even with an updated file hash.
    db.exec("BEGIN IMMEDIATE")
    const info = JSON.parse(db.prepare("SELECT info FROM builds WHERE id = ?").get(pin.request).info)
    info.rows[0].digest = digest("changed")
    db.prepare("UPDATE builds SET info = ? WHERE id = ?").run(JSON.stringify(info), pin.request)
    db.prepare("UPDATE outputs SET body = ? WHERE request = ?").run("changed", pin.request)
    db.exec("COMMIT")
    assert.throws(() => proposal(app, pin), /Review evidence changed/)
    info.rows[0].digest = digest(value)
    db.prepare("UPDATE builds SET info = ? WHERE id = ?").run(JSON.stringify(info), pin.request)
    db.prepare("UPDATE outputs SET body = ? WHERE request = ?").run(value, pin.request)
  } finally {
    db.close()
  }
  const ready = { ...pin, digest: preview.digest }
  assert.equal((await post("patch", { ...ready, outputs: true })).status, 400)
  assert.equal((await post("patch", { ...ready, digest: "stale" })).status, 400)
  const { patch } = await (await post("patch", ready)).json()
  assert.equal(digest(patch), preview.digest)
  assert.equal(cli("patch"), patch)
  assert.deepEqual(readFileSync(join(repo, ".git/index")), index)
  assert.equal(readFileSync(join(repo, "other"), "utf8"), "uncommitted")
  git(dir, "clone", "-q", "--local", repo, copy)
  function apply(body) {
    const file = join(dir, "change.patch")
    writeFileSync(file, body)
    git(copy, "apply", "--index", file)
    return git(copy, "write-tree")
  }
  assert.equal(apply(patch), preview.tree)
  const written = JSON.parse(readFileSync(join(copy, stackPath)))
  assert.equal(written.note, "keep")
  assert.equal(written.changes[0].annotation, "keep")
  assert.equal(written.changes[0].spec, "emit\n" + value)
  git(copy, "commit", "-qm", "Adopt recipe")
  const fresh = service(copy)
  try {
    const rebuilt = await build(fresh, "cold")
    assert.equal(fresh.snapshot().artifacts[0].digest, app.snapshot().artifacts[0].digest)
    assert.deepEqual(proposal(fresh, rebuilt).stats, [])
  } finally {
    fresh.close()
  }
  const outputs = JSON.parse(cli("diff", "--with-outputs"))
  const full = cli("patch", "--with-outputs")
  assert.equal(outputs.tree, tree(app).tree)
  git(copy, "checkout", "-q", "--detach", preview.base)
  assert.equal(apply(full), outputs.tree)
  assert.equal(readFileSync(join(copy, "factory-output/README.md"), "utf8"), value)
  await build(app, "second")
  assert.equal((await post("patch", ready)).status, 400)
  assert.throws(() => proposal(app, ready, true), /stale/)
  await app.gui("amend", { id, rev: "2", spec: "emit\nNew revision" })
  assert.throws(() => proposal(app, { ...ready, request: "second" }, true), /stale/)
  assert.ok(!readdirSync(app.repo.dir).some((name) => name.startsWith("compose-")))
})

test("Git composition refuses symlinks, mode changes, case aliases, and file/directory collisions", (t) => {
  const { app, repo, commit, git } = fixture(t)
  const out = join(repo, "factory-output")
  mkdirSync(join(out, "doc"), { recursive: true })
  writeFileSync(join(out, "doc/file"), "original")
  writeFileSync(join(out, "executable"), "original", { mode: 0o755 })
  symlinkSync("../other", join(out, "pointer"))
  commit()
  const base = app.repo.head()
  const before = git(repo, "count-objects", "-v")
  for (const output of ["doc", "doc/file/child", "Doc/file", "executable", "pointer", "pointer/file", ".git/config"]) {
    assert.throws(
      () =>
        compose(
          app.repo,
          { manifest: "test", evidence: { base }, artifacts: [{ output, body: "new" }] },
          { outputs: true }
        ),
      /Conflict|Invalid repository path/
    )
  }
  assert.equal(before, git(repo, "count-objects", "-v"))
  assert.equal(git(repo, "status", "--porcelain"), "")
})

test("a rebuilt old journal cannot silently replace a newer tracked recipe", async (t) => {
  const { app, save, commit, source } = fixture(t)
  save({ ...source, note: "Changed on main" })
  commit()
  const pin = await build(app, "new-base")
  assert.throws(() => proposal(app, pin), /tracked recipe changed/)
})

test("a second change follows the first one landed from the same workspace", { timeout: 180000 }, async (t) => {
  const { app, git, repo, save, commit } = fixture(t)
  const land = async (request, body) => {
    const [{ id, rev }] = app.snapshot().changes
    await agent(app, "amend", { id, rev: String(rev), spec: "emit\n" + body })
    const pin = await build(app, request)
    const [{ seal }] = app.snapshot().artifacts
    await app.gui("approve", { id, seal })
    const { patch } = proposal(app, proposal(app, pin), true)
    execFileSync("git", ["apply"], { cwd: repo, input: patch })
    commit()
  }
  await land("first", "One")
  await land("second", "Two")
  const landed = JSON.parse(git(repo, "show", "HEAD:" + stackPath))
  assert.equal(landed.changes[0].spec, "emit\nTwo")
  assert.equal(landed.note, "keep")

  // Someone else's change to the recipe is still not this workspace's to replace.
  save({ ...landed, changes: [{ ...landed.changes[0], spec: "emit\nTheirs" }] })
  commit()
  const pin = await build(app, "third")
  assert.throws(() => proposal(app, pin), /tracked recipe changed/)
})
