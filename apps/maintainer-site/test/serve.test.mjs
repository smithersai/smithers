// The queue server: its API, the answers file (append-only, undo), live events and the file endpoint's refusals.
//
//   node --test apps/maintainer-site/test/serve.test.mjs
import assert from "node:assert/strict"
import { closeSync, copyFileSync, fstatSync, cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from "node:fs"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { Worker } from "node:worker_threads"
import { request } from "node:http"
import { tmpdir } from "node:os"
import { dirname, join, relative } from "node:path"
import { after, before, describe, test } from "node:test"
import { fileURLToPath } from "node:url"
import { VERSION_FIELDS, coveragePercent, isHidden, readAnswers, refusalFor, renderDocument, replay, resolveFile, startServer } from "../serve.mjs"

const here = dirname(fileURLToPath(import.meta.url))
const fixtures = join(here, "fixtures")
const HOUR = 60 * 60 * 1000

let base
let dir
let repo
let queueDir
let clock
let server

// A raw request, so tests can send any Host or Origin header.
function call(path, { method = "GET", headers = {}, body } = {}) {
  const { port } = new URL(base)
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method, headers: { authorization: "Bearer fixture", "x-maintainer-write": "1", host: `localhost:${port}`, ...headers } }, (res) => {
      const chunks = []
      res.on("data", (chunk) => chunks.push(chunk))
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8")
        let json = null
        try {
          json = JSON.parse(text)
        } catch {}
        resolve({ status: res.statusCode, headers: res.headers, text, json })
      })
    })
    req.on("error", reject)
    if (body !== undefined) req.write(typeof body === "string" ? body : JSON.stringify(body))
    req.end()
  })
}
// An answer names the version of the item Will opened, as the queue page does: here, the version queue.json holds now.
const seen = async (itemId) => {
  const item = (await call("/api/queue")).json.items.find((candidate) => candidate.id === itemId)
  return Object.fromEntries([...VERSION_FIELDS, "digest"].map((field) => [field, item?.[field] ?? null]))
}
const undoLast = async (itemId) => {
  const { last } = (await call("/api/queue")).json
  assert.equal(last.itemId, itemId)
  return post({ itemId, answerId: last.answerId, action: "undo" })
}
const post = async (body, headers = {}) => call("/api/answer", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: body && typeof body === "object" ? { ...await seen(body.itemId), ...body } : body })
const visibleIds = async () => (await call("/api/queue")).json.items.map((item) => item.id)
const answersText = () => readFileSync(join(queueDir, "answers.jsonl"), "utf8")

// Waits for the next `queue` event on an open SSE stream.
function events() {
  const { port } = new URL(base)
  let buffer = ""
  let waiters = []
  const req = request({ host: "127.0.0.1", port, path: "/api/events", headers: { authorization: "Bearer fixture", "x-maintainer-write": "1", host: `localhost:${port}` } }, (res) => {
    res.setEncoding("utf8")
    res.on("data", (chunk) => {
      buffer += chunk
      if (buffer.includes("event: queue")) {
        buffer = ""
        for (const resolve of waiters) resolve()
        waiters = []
      }
    })
  })
  req.on("error", () => {})
  req.end()
  return {
    next: (ms = 3000) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("no queue event")), ms)
        waiters.push(() => {
          clearTimeout(timer)
          resolve()
        })
      }),
    close: () => req.destroy(),
  }
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "queue-test-"))
  repo = join(dir, "repo")
  queueDir = join(dir, "queue")
  const site = join(dir, "site")
  const gifs = join(dir, "gifs")
  const videos = join(dir, "videos")
  const outside = join(dir, "outside")
  cpSync(join(fixtures, "repo"), repo, { recursive: true })
  mkdirSync(queueDir)
  mkdirSync(site)
  mkdirSync(gifs)
  mkdirSync(outside)
  mkdirSync(join(videos, "chat"), { recursive: true })
  copyFileSync(join(fixtures, "repo/videos/chat-shortcut.mp4"), join(videos, "chat/shortcut.mp4"))
  copyFileSync(join(fixtures, "repo/videos/chat-shortcut.mp4"), join(videos, "chat/auth-token-expires.mp4"))
  copyFileSync(join(fixtures, "repo/videos/chat-shortcut.chapters.json"), join(videos, "chat/auth-token-expires.chapters.json"))
  copyFileSync(join(fixtures, "queue.json"), join(queueDir, "queue.json"))
  copyFileSync(join(fixtures, "answers.jsonl"), join(queueDir, "answers.jsonl"))
  writeFileSync(join(site, "index.html"), "<!doctype html><title>Site</title>")
  copyFileSync(join(fixtures, "repo/gifs/flow.gif"), join(gifs, "walk.gif"))
  writeFileSync(join(outside, "secret.txt"), "outside the roots")
  // Things the file endpoint must never serve.
  writeFileSync(join(repo, ".env"), "KEY=1")
  writeFileSync(join(repo, ".env.local"), "KEY=1")
  writeFileSync(join(repo, ".dev.vars"), "KEY=1")
  mkdirSync(join(repo, ".git"))
  writeFileSync(join(repo, ".git/config"), "[core]")
  mkdirSync(join(repo, ".jj/repo"), { recursive: true })
  writeFileSync(join(repo, ".jj/repo/store"), "store")
  mkdirSync(join(repo, "node_modules/pkg"), { recursive: true })
  writeFileSync(join(repo, "node_modules/pkg/index.js"), "module.exports = 1")
  writeFileSync(join(repo, "secrets.json"), "{}")
  writeFileSync(join(repo, "id_rsa"), "key")
  writeFileSync(join(repo, "server.pem"), "key")
  mkdirSync(join(repo, "config"))
  writeFileSync(join(repo, "config/credentials.json"), "{}")
  writeFileSync(join(repo, "src/Secret.ts"), "export const Secret = 1\n")
  writeFileSync(join(repo, "src/PrivateKey.ts"), "export const PrivateKey = 1\n")
  writeFileSync(join(repo, "docs/private-key-rotation.md"), "# Rotation\n")
  writeFileSync(join(repo, "prod.env"), "KEY=1")
  writeFileSync(join(repo, ".git-credentials"), "KEY=1")
  // Other spellings: the same files on macOS, files of their own on Linux.
  for (const path of [".GIT/config", ".Ssh/known_hosts", "Node_Modules/pkg/index.js", "id_r\u017Fa", "server2.\u212Aey", "\u017Fecrets.json"]) {
    mkdirSync(dirname(join(repo, path)), { recursive: true })
    writeFileSync(join(repo, path), "KEY=1")
  }
  symlinkSync(join(outside, "secret.txt"), join(repo, "link-out.txt"))
  symlinkSync(outside, join(repo, "dir-out"))
  symlinkSync(join(repo, "src/shape-stream.ts"), join(repo, "link-in.ts"))
  symlinkSync(join(repo, ".env"), join(repo, "env-link.txt"))

  clock = { now: Date.parse("2026-10-20T15:00:00.000Z") }
  server = startServer({ writeToken: "fixture", port: 0, repo, gifs, videos, site, queueDir, now: () => clock.now, tickMs: 60_000 })
  base = await server.ready
})

after(async () => {
  await server.close()
  rmSync(dir, { recursive: true, force: true })
})

describe("GET /api/queue", () => {
  test("returns the items by priority, highest first, with their context rendered", async () => {
    const response = await call("/api/queue")
    assert.equal(response.status, 200)
    const priorities = response.json.items.map((item) => item.priority)
    assert.deepEqual(priorities, [...priorities].sort((a, b) => b - a))
    assert.equal(response.json.items[0].id, "decision:electric-shapes")
    const decision = response.json.items[0]
    assert.match(decision.contextHtml, /<strong>shape<\/strong>/)
    assert.match(decision.contextHtml, /class="file"/)
  })

  test("each queue snapshot reads the coverage index once and preserves review pins", async (t) => {
    const snapshot = mkdtempSync(join(tmpdir(), "queue-coverage-"))
    const items = JSON.parse(readFileSync(join(fixtures, "queue.json"))).items
    const coverage = { slices: {} }
    const inherited = ["first", "second"].map((name) => ({
      id: "coverage-test:" + name, kind: "code", files: ["code.ts"],
    }))
    for (const [i, item] of inherited.entries()) {
      items.push(item)
      coverage.slices[item.id] = { commit: (i + 1).toString(16).padStart(40, "0") }
    }
    writeFileSync(join(snapshot, "queue.json"), JSON.stringify({ items }))
    writeFileSync(join(snapshot, "coverage.json"), JSON.stringify(coverage))
    let reads = 0
    const app = startServer({ port: 0, queueDir: snapshot, repo, readCoverageFile(file, encoding) {
      reads++
      return readFileSync(file, encoding)
    } })
    t.after(async () => { await app.close(); rmSync(snapshot, { recursive: true, force: true }) })
    await app.ready
    for (let snapshot = 0; snapshot < 2; snapshot++) {
      const { queue } = app.state()
      assert.equal(reads, 1, "an unchanged index is not read again")
      for (const raw of inherited) {
        const item = queue.items.find((entry) => entry.id === raw.id)
        const commit = coverage.slices[raw.id].commit
        const reviewed = { ...raw, files: [{ path: "code.ts" }], commit }
        assert.equal(item.commit, commit)
        assert.equal(item.digest, createHash("sha256").update(JSON.stringify([reviewed, {}])).digest("hex"))
      }
    }
  })

  test("a verify item carries the answer it verifies", async () => {
    const verify = (await call("/api/queue")).json.items.find((item) => item.id === "verify:shape-stream-limit")
    assert.equal(verify.verifies.itemId, "code:shape-stream@old")
    assert.match(verify.verifies.text, /^L12:/)
  })

  test("a missing queue.json is an empty queue, not an error", async () => {
    const empty = mkdtempSync(join(tmpdir(), "queue-empty-"))
    const other = startServer({ port: 0, repo, gifs: repo, site: repo, queueDir: empty })
    try {
      const url = await other.ready
      const response = await fetch(`${url.replace("localhost", "127.0.0.1")}/api/queue`, { headers: { authorization: "Bearer fixture", "x-maintainer-write": "1", host: new URL(url).host } })
      const body = await response.json()
      assert.equal(body.items.length, 0)
      assert.equal(body.missing, true)
    } finally {
      await other.close()
      rmSync(empty, { recursive: true, force: true })
    }
  })
})

describe("POST /api/answer", () => {
  test("appends one fsynced line, keeps every earlier byte, and hides the item", async () => {
    const before = answersText()
    const response = await post({ itemId: "decision:electric-shapes", action: "option", option: "1", text: "Shapes, with a retry." })
    assert.equal(response.status, 200)
    const after = answersText()
    assert.ok(after.startsWith(before), "the file is appended to, never rewritten")
    const line = JSON.parse(after.slice(before.length))
    assert.deepEqual(Object.keys(line), ["itemId", "answerId", "at", "action", "option", "text", "digest", "commit", "revision", "addedAt", "title"])
    assert.equal(line.at, new Date(clock.now).toISOString())
    assert.equal(line.title, "Read rows through Electric shapes, not polling")
    assert.equal(line.text, "Shapes, with a retry.")
    assert.ok(!(await visibleIds()).includes("decision:electric-shapes"))
  })

  test("undo is an appended record that returns the item to the queue", async () => {
    const before = answersText()
    const response = await undoLast("decision:electric-shapes")
    assert.equal(response.status, 200)
    const after = answersText()
    assert.ok(after.startsWith(before))
    assert.equal(JSON.parse(after.slice(before.length)).action, "undo")
    assert.ok((await visibleIds()).includes("decision:electric-shapes"))
  })

  test("a note that applies to all items of a kind records the scope and the item's kind; undo retracts it", async () => {
    const before = answersText()
    const response = await post({ itemId: "code:shape-stream@3f2a", action: "changes", scope: "all", kind: "design", text: "Show a diagram first." })
    assert.equal(response.status, 200)
    const line = JSON.parse(answersText().slice(before.length))
    assert.deepEqual(Object.keys(line), ["itemId", "answerId", "at", "action", "scope", "kind", "text", "digest", "commit", "revision", "addedAt", "title"])
    assert.equal(line.scope, "all")
    assert.equal(line.kind, "code", "the kind comes from the item, not the client")
    assert.ok(!(await visibleIds()).includes("code:shape-stream@3f2a"))
    await undoLast("code:shape-stream@3f2a")
    assert.ok((await visibleIds()).includes("code:shape-stream@3f2a"))
    assert.equal((await post({ itemId: "code:shape-stream@3f2a", action: "approve", scope: "everything" })).status, 400)
  })

  test("undo with nothing to undo is refused and writes nothing", async () => {
    const before = answersText()
    const response = await post({ itemId: "design:status-pill@9124", action: "undo" })
    assert.equal(response.status, 409)
    assert.equal(answersText(), before)
  })

  test("concurrent answers and a lost-response retry append only one decision; one undo retracts it", async () => {
    const itemId = "design:status-pill@9124"
    const input = { itemId, action: "changes", text: "Use the shared component." }
    const before = answersText()
    const statsBefore = (await call("/api/stats")).json
    const responses = await Promise.all([post(input), post(input)])
    assert.deepEqual(responses.map((response) => response.status).sort(), [200, 409])
    assert.deepEqual(responses.find((response) => response.status === 409).json, { error: "already answered" })
    const saved = answersText()
    assert.equal(saved.slice(before.length).trim().split("\n").length, 1)
    assert.equal((await post(input)).status, 409, "retry after a lost response cannot append twice")
    assert.equal((await post({ ...input, action: "approve" })).status, 409, "a second tab cannot replace a standing answer")
    assert.equal(answersText(), saved)
    assert.equal((await call("/api/stats")).json.doneToday, statsBefore.doneToday + 1)
    assert.equal((await undoLast(itemId)).status, 200)
    assert.ok((await visibleIds()).includes(itemId))
    assert.equal((await call("/api/stats")).json.doneToday, statsBefore.doneToday)
    assert.equal((await post(input)).status, 200, "answering again after undo is allowed")
    await undoLast(itemId)
  })

  test("historical duplicate answers remain undoable, newest first", async () => {
    const records = [
      { itemId: "design:status-pill@9124", action: "changes", text: "first", at: new Date(clock.now).toISOString() },
      { itemId: "design:status-pill@9124", action: "approve", text: "second", at: new Date(clock.now + 1000).toISOString() },
    ]
    writeFileSync(join(queueDir, "answers.jsonl"), records.map((record) => JSON.stringify(record) + "\n").join(""), { flag: "a" })
    const { stacks } = replay(readAnswers(join(queueDir, "answers.jsonl")))
    assert.deepEqual(stacks.get("design:status-pill@9124").map((answer) => answer.text), ["first", "second"])
    await undoLast("design:status-pill@9124")
    assert.deepEqual(replay(readAnswers(join(queueDir, "answers.jsonl"))).stacks.get("design:status-pill@9124").map((answer) => answer.text), ["first"])
    assert.ok(!(await visibleIds()).includes("design:status-pill@9124"))
    await undoLast("design:status-pill@9124")
    assert.ok((await visibleIds()).includes("design:status-pill@9124"))
  })

  test("later hides an item for 24 hours", async () => {
    const start = clock.now
    await post({ itemId: "gif:chat-shortcut@bf47", action: "later" })
    assert.ok(!(await visibleIds()).includes("gif:chat-shortcut@bf47"))
    assert.equal((await post({ itemId: "gif:chat-shortcut@bf47", action: "approve" })).status, 409, "a standing snooze must be undone before answering")
    clock.now = start + 23 * HOUR
    assert.ok(!(await visibleIds()).includes("gif:chat-shortcut@bf47"))
    clock.now = start + 24 * HOUR + 1
    assert.ok((await visibleIds()).includes("gif:chat-shortcut@bf47"))
    assert.equal((await post({ itemId: "gif:chat-shortcut@bf47", action: "approve" })).status, 200, "an expired snooze permits an answer")
    await undoLast("gif:chat-shortcut@bf47")
    clock.now = start
    await undoLast("gif:chat-shortcut@bf47")
  })

  test("an item the curator re-adds after the answer can be answered once again", async () => {
    const v1 = await post({ itemId: "verify:shape-stream-limit", action: "approve" })
    assert.equal(v1.status, 200)
    assert.ok(!(await visibleIds()).includes("verify:shape-stream-limit"))
    const queue = JSON.parse(readFileSync(join(queueDir, "queue.json"), "utf8"))
    queue.items.find((item) => item.id === "verify:shape-stream-limit").addedAt = new Date(clock.now + HOUR).toISOString()
    writeFileSync(join(queueDir, "queue.json.tmp"), JSON.stringify(queue))
    renameSync(join(queueDir, "queue.json.tmp"), join(queueDir, "queue.json"))
    assert.ok((await visibleIds()).includes("verify:shape-stream-limit"))
    const itemId = "verify:shape-stream-limit"
    const v2 = await post({ itemId, action: "approve" })
    assert.equal(v2.status, 200)
    assert.notEqual(v1.json.answer.answerId, v2.json.answer.answerId)
    const beforeUndo = answersText()
    for (const answerId of [v1.json.answer.answerId, undefined]) {
      assert.equal((await post({ itemId, action: "undo", answerId })).status, 409)
      assert.equal(answersText(), beforeUndo)
      assert.equal((await call("/api/queue")).json.last.answerId, v2.json.answer.answerId)
    }
    assert.ok(!(await visibleIds()).includes("verify:shape-stream-limit"), "the recorded generation hides the item even when the curator's clock is ahead")
    assert.equal((await post({ itemId: "verify:shape-stream-limit", action: "approve" })).status, 409)
    const undo = await post({ itemId, action: "undo", answerId: v2.json.answer.answerId })
    assert.equal(undo.status, 200)
    assert.equal(undo.json.answer.undoes, v2.json.answer.answerId)
    assert.ok((await visibleIds()).includes("verify:shape-stream-limit"))
    copyFileSync(join(fixtures, "queue.json"), join(queueDir, "queue.json"))
    await undoLast("verify:shape-stream-limit")
  })

  test("new answer generations and legacy timestamps both distinguish curator re-additions", () => {
    const item = { id: "generation", addedAt: "2026-10-20T14:00:00.000Z" }
    const legacy = { itemId: item.id, action: "approve", at: "2026-10-20T15:00:00.000Z" }
    const stacks = new Map([[item.id, [legacy]]])
    assert.equal(isHidden(item, stacks, clock.now), true)
    const readded = { ...item, addedAt: "2026-10-20T16:00:00.000Z" }
    assert.equal(isHidden(readded, stacks, clock.now), false)
    stacks.set(item.id, [{ ...legacy, addedAt: readded.addedAt }])
    assert.equal(isHidden(readded, stacks, clock.now), true, "generation identity survives clock skew")
    assert.equal(isHidden({ ...readded, addedAt: "2026-10-20T17:00:00.000Z" }, stacks, clock.now), false)
  })

  test("an answer to a version the curator replaced is refused with the new version, and writes nothing", async () => {
    const opened = await seen("code:shape-stream@3f2a")
    let queueMtime = statSync(join(queueDir, "queue.json")).mtimeMs
    const replace = (change) => {
      const queue = JSON.parse(readFileSync(join(fixtures, "queue.json"), "utf8"))
      Object.assign(queue.items.find((item) => item.id === "code:shape-stream@3f2a"), { title: "Changed after review opened" }, change)
      writeFileSync(join(queueDir, "queue.json.tmp"), JSON.stringify(queue))
      // Give each simulated curator edit its own cache identity, including equal-sized edits in one clock tick.
      queueMtime += 1000
      utimesSync(join(queueDir, "queue.json.tmp"), queueMtime / 1000, queueMtime / 1000)
      renameSync(join(queueDir, "queue.json.tmp"), join(queueDir, "queue.json"))
    }
    try {
      for (const change of [{ revision: "new-digest" }, { commit: "0123456789abcdef" }, { addedAt: "2026-10-21T12:00:00Z" }]) {
        replace(change)
        const before = answersText()
        const response = await post({ itemId: "code:shape-stream@3f2a", action: "approve", ...opened })
        assert.equal(response.status, 409, JSON.stringify(change))
        assert.equal(response.json.item.title, "Changed after review opened")
        assert.equal(response.json.item[Object.keys(change)[0]], Object.values(change)[0])
        assert.equal(answersText(), before)
        assert.ok((await visibleIds()).includes("code:shape-stream@3f2a"), "nobody reviewed the new version")
      }
      replace({ revision: "new-digest" })
      const response = await post({ itemId: "code:shape-stream@3f2a", action: "approve", revision: "new-digest" })
      assert.equal(response.status, 200, response.text)
      assert.equal(response.json.answer.revision, "new-digest")
      await undoLast("code:shape-stream@3f2a")
    } finally {
      copyFileSync(join(fixtures, "queue.json"), join(queueDir, "queue.json"))
    }
  })

  test("atomic replacement with identical size and mtime invalidates the queue cache (#5451)", async () => {
    const fixed = new Date("2026-10-21T12:00:00.000Z")
    const writeWithFixedTime = (revision) => {
      const payload = JSON.stringify({ version: 1, items: [{ id: "review-atomic", kind: "code", revision }] })
      const tmp = join(queueDir, "queue.json.atomic")
      writeFileSync(tmp, payload)
      utimesSync(tmp, fixed, fixed)
      renameSync(tmp, join(queueDir, "queue.json"))
    }
    try {
      writeWithFixedTime("aaaaaaaaaa")
      const first = await call("/api/queue")
      assert.equal(first.status, 200)
      assert.equal(first.json.items[0].revision, "aaaaaaaaaa")
      writeWithFixedTime("bbbbbbbbbb")
      const response = await call("/api/answer", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: { ...await seen("review-atomic"), itemId: "review-atomic", action: "approve", revision: "bbbbbbbbbb", commit: null, addedAt: null },
      })
      assert.equal(response.status, 200, response.text)
      assert.equal(response.json.answer.revision, "bbbbbbbbbb")
      await call("/api/answer", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: { itemId: "review-atomic", action: "undo", answerId: response.json.answer.answerId },
      })
    } finally {
      copyFileSync(join(fixtures, "queue.json"), join(queueDir, "queue.json"))
    }
  })

  test("stats count today's answers and what remains by kind", async () => {
    const before = (await call("/api/stats")).json
    await post({ itemId: "question:scratch-repo", action: "option", option: "2" })
    const after = (await call("/api/stats")).json
    assert.equal(after.doneToday, before.doneToday + 1)
    assert.equal(after.remaining.question ?? 0, (before.remaining.question ?? 0) - 1)
    assert.equal(after.total, before.total - 1)
    await undoLast("question:scratch-repo")
    assert.equal((await call("/api/stats")).json.doneToday, before.doneToday)
  })

  test("coverage is the share of slice lines reviewed", () => {
    const slices = { a: { lines: 300, status: "reviewed" }, b: { lines: 100, status: "unreviewed" }, c: { lines: 600, status: "stale" } }
    assert.equal(coveragePercent({ slices }), 30)
    assert.equal(coveragePercent({ slices: {} }), null)
    assert.equal(coveragePercent({ percent: 12.34 }), 12.3)
    assert.equal(coveragePercent(null), null)
  })

  test("refuses bad input and writes nothing", async () => {
    const before = answersText()
    assert.equal((await post({ itemId: "x", action: "delete" })).status, 400)
    assert.equal((await post({ action: "approve" })).status, 400)
    assert.equal((await post({ itemId: "x", action: "option", option: "<script>" })).status, 400)
    assert.equal((await post({ itemId: "x", action: "approve", text: 42 })).status, 400)
    assert.equal((await post("{not json")).status, 400)
    assert.equal((await call("/api/answer", { method: "POST", headers: { "content-type": "text/plain" }, body: "{}" })).status, 415)
    assert.equal((await post({ itemId: "x", action: "approve", text: "x".repeat(300_000) })).status, 413)
    assert.equal(answersText(), before)
  })

  test("refuses another site's page and another host name", async () => {
    const before = answersText()
    assert.equal((await post({ itemId: "x", action: "approve" }, { origin: "https://evil.example" })).status, 403)
    assert.equal((await post({ itemId: "x", action: "approve" }, { origin: "null" })).status, 403)
    assert.equal((await call("/api/queue", { headers: { authorization: "Bearer fixture", "x-maintainer-write": "1", host: "evil.example" } })).status, 403)
    assert.equal(answersText(), before)
  })

  test("a torn last line is skipped and the next answer starts a fresh line", async () => {
    const file = join(queueDir, "answers.jsonl")
    writeFileSync(file, `${answersText()}{"itemId":"torn","act`, { flag: "w" })
    await post({ itemId: "code:shape-stream@3f2a", action: "approve" })
    const lines = answersText().trimEnd().split("\n")
    assert.equal(JSON.parse(lines.at(-1)).itemId, "code:shape-stream@3f2a")
    assert.ok(!readAnswers(file).some((answer) => answer.itemId === "torn"))
    await undoLast("code:shape-stream@3f2a")
  })
})

describe("GET /api/events", () => {
  test("sends a queue event when the curator renames a new queue.json into place", async () => {
    const stream = events()
    await new Promise((resolve) => setTimeout(resolve, 100))
    const next = stream.next()
    writeFileSync(join(queueDir, "queue.json.tmp"), readFileSync(join(fixtures, "queue.json")))
    renameSync(join(queueDir, "queue.json.tmp"), join(queueDir, "queue.json"))
    await next
    stream.close()
  })

  test("tells a new page the client's version, so open pages reload between items after an update", async () => {
    const { port } = new URL(base)
    const text = await new Promise((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port, path: "/api/events", headers: { authorization: "Bearer fixture", "x-maintainer-write": "1", host: `localhost:${port}` } }, (res) => {
        res.setEncoding("utf8")
        res.once("data", (chunk) => {
          req.destroy()
          resolve(chunk)
        })
      })
      req.on("error", reject)
      req.end()
    })
    assert.match(text, /event: client\ndata: \{"version":"\d+(\.\d+)?"\}/)
  })

  test("sends a queue event when an answer is appended", async () => {
    const stream = events()
    await new Promise((resolve) => setTimeout(resolve, 100))
    const next = stream.next()
    await post({ itemId: "gif:chat-shortcut@bf47", action: "approve" })
    await next
    stream.close()
    await undoLast("gif:chat-shortcut@bf47")
  })
})

describe("built-site paths", () => {
  test("malformed percent-encoding is a bad path on the site and file routes", async () => {
    for (const method of ["GET", "HEAD"]) {
      for (const path of ["/%E0%A4%A", "/%", "/%GG", "/%C0%AF"]) {
        for (const route of [path, "/api/file" + path]) {
          const response = await call(route, { method })
          assert.equal(response.status, 400, method + " " + route)
          if (method === "GET") assert.deepEqual(response.json, { error: "bad path" })
          else assert.equal(response.text, "")
        }
      }
    }
  })

  test("root, plain and percent-encoded site paths still serve files", async () => {
    writeFileSync(join(dir, "site", "a b.html"), "<title>Encoded</title>")
    for (const path of ["/", "/index.html", "/%69ndex.html", "/a%20b.html"]) {
      const response = await call(path)
      assert.equal(response.status, 200, path)
      assert.match(response.text, /<title>(Site|Encoded)<\/title>/)
    }
  })
})

describe("GET /api/file", () => {
  const file = (path) => call(`/api/file?path=${encodeURIComponent(path)}`)

  test("serves repository text as text", async () => {
    const response = await file("src/shape-stream.ts")
    assert.equal(response.status, 200)
    assert.match(response.headers["content-type"], /^text\/plain/)
    assert.match(response.text, /export class ShapeStream/)
  })

  test("serves images and GIFs with their type, from the repository and the GIF folder", async () => {
    assert.equal((await file("gifs/flow.gif")).headers["content-type"], "image/gif")
    const walk = await file(join(dirname(repo), "gifs/walk.gif"))
    assert.equal(walk.status, 200)
    assert.equal(walk.headers["content-type"], "image/gif")
  })

  test("serves HTML as HTML, sandboxed, and by path so its relative styles resolve", async () => {
    const page = await file("design/status.html")
    assert.match(page.headers["content-type"], /^text\/html/)
    assert.match(page.headers["content-security-policy"], /sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' 'self'; style-src 'unsafe-inline' 'self'; img-src 'self' data:/)
    const byPath = await call("/api/file/design/status.html")
    assert.equal(byPath.status, 200)
    const { json: { items } } = await call("/api/queue")
    const design = items.find((item) => item.media?.some((media) => media.path === "design/status.html"))
    const query = new URLSearchParams({ slice: design.id, digest: design.digest })
    const path = "/api/file/design/status.html?" + query
    assert.equal((await call(path)).status, 200)
    assert.equal((await call(path + "stale")).status, 409)
    for (const [relative, type] of [["status.css", "text/css; charset=utf-8"], ["status.svg", "image/svg+xml"]]) {
      const asset = await call(new URL(relative, base + path).pathname)
      assert.equal(asset.status, 200)
      assert.equal(asset.headers["content-type"], type)
      assert.equal(asset.headers["content-security-policy"], page.headers["content-security-policy"])
    }
    const api = await call("/api/queue", { headers: { origin: "null" } })
    assert.equal(api.headers["access-control-allow-origin"], undefined)
  })

  test("serves recordings from the videos folder, with chapters, even when a test name says token", async () => {
    const video = await file(join(dirname(repo), "videos/chat/shortcut.mp4"))
    assert.equal(video.status, 200)
    assert.equal(video.headers["content-type"], "video/mp4")
    assert.equal(video.headers["accept-ranges"], "bytes")
    assert.equal((await file(join(dirname(repo), "videos/chat/auth-token-expires.mp4"))).status, 200)
    const chapters = await file(join(dirname(repo), "videos/chat/auth-token-expires.chapters.json"))
    assert.equal(chapters.status, 200)
    assert.equal(chapters.json[2].label, "Open chat")
  })

  test("answers byte ranges, so a video can seek", async () => {
    const path = `/api/file?path=${encodeURIComponent("videos/chat-shortcut.mp4")}`
    const whole = readFileSync(join(repo, "videos/chat-shortcut.mp4"))
    const size = whole.length
    const first = await call(path, { headers: { range: "bytes=0-9" } })
    assert.equal(first.status, 206)
    assert.equal(first.headers["content-range"], `bytes 0-9/${size}`)
    assert.equal(first.headers["content-length"], "10")
    const open = await call(path, { headers: { range: `bytes=${size - 5}-` } })
    assert.equal(open.status, 206)
    assert.equal(open.headers["content-range"], `bytes ${size - 5}-${size - 1}/${size}`)
    const suffix = await call(path, { headers: { range: "bytes=-4" } })
    assert.equal(suffix.headers["content-range"], `bytes ${size - 4}-${size - 1}/${size}`)
    assert.equal(suffix.headers["content-length"], "4")
    const past = await call(path, { headers: { range: `bytes=${size}-` } })
    assert.equal(past.status, 416)
    assert.equal(past.headers["content-range"], `bytes */${size}`)
    const clipped = await call(path, { headers: { range: `bytes=${size - 2}-${size + 100}` } })
    assert.equal(clipped.headers["content-length"], "2")
    const all = await call(path)
    assert.equal(all.status, 200)
    assert.equal(all.headers["content-length"], String(size))
  })

  test("a range of text is the exact bytes", async () => {
    const response = await call(`/api/file?path=${encodeURIComponent("src/shape-stream.ts")}`, { headers: { range: "bytes=3-8" } })
    assert.equal(response.status, 206)
    assert.equal(response.text, readFileSync(join(repo, "src/shape-stream.ts"), "utf8").slice(3, 9))
  })

  test("HEAD answers the headers without the body", async () => {
    const response = await call(`/api/file?path=${encodeURIComponent("videos/chat-shortcut.mp4")}`, { method: "HEAD" })
    assert.equal(response.status, 200)
    assert.equal(response.text, "")
    assert.equal(response.headers["content-type"], "video/mp4")
  })

  test("serves queue/before, where the curator keeps old recordings, with the same refusals", async () => {
    const folder = join(queueDir, "before/verify-x")
    mkdirSync(folder, { recursive: true })
    copyFileSync(join(fixtures, "repo/videos/chat-shortcut.mp4"), join(folder, "old.mp4"))
    writeFileSync(join(folder, ".env"), "KEY=1")
    symlinkSync(join(dirname(repo), "outside/secret.txt"), join(folder, "out.txt"))
    const video = await file(join(folder, "old.mp4"))
    assert.equal(video.status, 200)
    assert.equal(video.headers["content-type"], "video/mp4")
    assert.equal((await file(join(folder, ".env"))).status, 403)
    assert.equal((await file(join(folder, "out.txt"))).status, 403)
    assert.equal((await file(join(queueDir, "before/../answers.jsonl"))).status, 403)
  })

  test("follows a symlink that stays inside the roots", async () => {
    assert.equal((await file("link-in.ts")).status, 200)
  })


  test("a resolved file keeps its checked bytes when its path becomes an outside symlink", () => {
    const path = join(repo, "checked.md")
    writeFileSync(path, "# Allowed document\n")
    const found = resolveFile(path, [{ path: repo, real: realpathSync(repo) }])
    try {
      renameSync(path, path + ".old")
      symlinkSync(join(dirname(repo), "outside/secret.txt"), path)
      // Exercise the read the endpoint makes after resolution, including Markdown's link base.
      assert.equal(readFileSync(found.fd ?? found.real, "utf8"), "# Allowed document\n")
    } finally {
      if (found.fd !== undefined) closeSync(found.fd)
      rmSync(path, { force: true })
      rmSync(path + ".old", { force: true })
    }
  })

  test("Markdown renders the checked descriptor after the source path is replaced", () => {
    const path = join(repo, "checked-render.md")
    writeFileSync(path, "# Allowed document\n[Code](src/shape-stream.ts)\n")
    const found = resolveFile(path, [{ path: repo, real: realpathSync(repo) }])
    try {
      renameSync(path, path + ".old")
      symlinkSync(join(dirname(repo), "outside/secret.txt"), path)
      const rendered = renderDocument(found.real, repo, found.fd)
      assert.equal(rendered.title, "Allowed document")
      assert.match(rendered.html, /src%2Fshape-stream\.ts/)
      assert.doesNotMatch(rendered.html, /outside the roots/)
    } finally {
      if (found.fd !== undefined) closeSync(found.fd)
      rmSync(path, { force: true })
      rmSync(path + ".old", { force: true })
    }
  })


  for (const replacement of ["file", "directory", "secret-directory"])
    test(`file, Markdown and outline responses reject a concurrently replaced ${replacement}`, async () => {
      const folder = join(repo, `racing-${replacement}`)
      const path = replacement === "file" ? folder + ".ts" : join(folder, "source.ts")
      const outsideFolder = replacement === "secret-directory"
        ? join(repo, ".ssh/racing")
        : join(dirname(repo), "outside", replacement)
      mkdirSync(outsideFolder, { recursive: true })
      mkdirSync(dirname(path), { recursive: true })
      const outside = join(outsideFolder, "source.ts")
      const allowed = "export const allowed = 1\n"
      writeFileSync(path, allowed)
      writeFileSync(outside, "export const PRIVATE_OUTSIDE_BYTES = 1\n")
      const stop = new SharedArrayBuffer(8)
      const state = new Int32Array(stop)
      const worker = new Worker(`
        const { writeFileSync, symlinkSync, renameSync, unlinkSync } = require("node:fs")
        const { parentPort, workerData } = require("node:worker_threads")
        const { path, folder, outside, outsideFolder, replacement, allowed, stop } = workerData
        const state = new Int32Array(stop)
        parentPort.postMessage("ready")
        while (!Atomics.load(state, 0)) {
          if (replacement === "file") {
            writeFileSync(path + ".next", allowed)
            renameSync(path + ".next", path)
            symlinkSync(outside, path + ".next")
            renameSync(path + ".next", path)
          } else {
            renameSync(folder, folder + ".held")
            symlinkSync(outsideFolder, folder, "dir")
            unlinkSync(folder)
            renameSync(folder + ".held", folder)
          }
          Atomics.add(state, 1, 1)
        }
      `, { eval: true, workerData: { path, folder, outside, outsideFolder, replacement, allowed, stop } })
      const exited = once(worker, "exit")
      try {
        await once(worker, "message")
        for (const endpoint of ["/api/file?path=", "/api/file/", "/api/markdown?path=", "/api/outline?path="]) {
          for (let attempt = 0; attempt < 150; attempt++) {
            const response = await call(endpoint + encodeURIComponent(relative(repo, path)))
            assert.doesNotMatch(response.text, /PRIVATE_OUTSIDE_BYTES/, `${endpoint} attempt ${attempt}`)
            assert.ok([200, 403, 404].includes(response.status), `${endpoint} returned ${response.status}: ${response.text}`)
            if (response.status === 200 && endpoint.startsWith("/api/file")) assert.equal(response.text, allowed)
          }
        }
        assert.ok(Atomics.load(state, 1) > 0, "the worker actually replaced the path")
      } finally {
        Atomics.store(state, 0, 1)
        await exited
        rmSync(path, { force: true })
        rmSync(path + ".next", { force: true })
        rmSync(folder, { recursive: true, force: true })
        rmSync(outsideFolder, { recursive: true, force: true })
      }
    })

  test("empty files and oversized files retain their responses", async () => {
    const path = join(repo, "sized.txt")
    writeFileSync(path, "")
    assert.equal((await file("sized.txt")).text, "")
    assert.equal((await file("sized.txt")).status, 200)
    truncateSync(path, 64 * 1024 * 1024 + 1)
    assert.equal((await file("sized.txt")).status, 413)
    rmSync(path)
  })

  test("file descriptors close after HEAD, empty files, invalid ranges, Markdown and outlines", async () => {
    const path = join(repo, "descriptor.ts")
    writeFileSync(path, "export const descriptor = 1\n")
    const identity = resolveFile(path, [{ path: repo, real: realpathSync(repo) }])
    const checked = identity.fd === undefined ? null : fstatSync(identity.fd)
    if (identity.fd !== undefined) closeSync(identity.fd)
    // Compare this fixture's inode across live descriptors, without counting concurrent sockets.
    const descriptors = process.platform === "linux" ? "/proc/self/fd" : "/dev/fd"
    const count = () => readdirSync(descriptors).filter((fd) => {
      try {
        const stat = fstatSync(Number(fd))
        return checked && stat.dev === checked.dev && stat.ino === checked.ino
      } catch { return false }
    }).length
    const before = count()
    for (let attempt = 0; attempt < 10; attempt++) {
      assert.equal((await call("/api/file?path=descriptor.ts", { method: "HEAD" })).status, 200)
      assert.equal((await call("/api/file?path=descriptor.ts", { headers: { range: "bytes=999-" } })).status, 416)
      assert.equal((await call("/api/markdown?path=descriptor.ts")).status, 200)
      assert.equal((await call("/api/outline?path=descriptor.ts")).status, 200)
      assert.equal((await call("/api/outline?path=src/shape-stream.css")).status, 200)
    }
    writeFileSync(path, "")
    assert.equal((await file("descriptor.ts")).status, 200)
    assert.equal(count(), before, "no descriptor remains held by a completed response")
    rmSync(path)
  })

  test("serves source code whose name mentions a secret", async () => {
    for (const path of ["src/Secret.ts", "src/PrivateKey.ts", "docs/private-key-rotation.md"]) assert.equal((await file(path)).status, 200, path)
  })

  test("a repository path typed in another case still serves its files", { skip: process.platform !== "darwin" }, () => {
    const typed = repo.toUpperCase()
    const found = resolveFile("src/Secret.ts", [{ path: typed, real: realpathSync.native(typed) }])
    assert.equal(found.error, undefined)
    closeSync(found.fd)
  })

  for (const [path, why] of [
    ["../outside/secret.txt", "traversal"],
    ["src/../../outside/secret.txt", "traversal through a folder"],
    ["/etc/hosts", "an absolute path outside the roots"],
    ["link-out.txt", "a symlink out of the roots"],
    ["dir-out/secret.txt", "a symlinked folder out of the roots"],
    ["env-link.txt", "a symlink to .env"],
    [".env", ".env"],
    [".env.local", ".env.local"],
    [".dev.vars", ".dev.vars"],
    [".git/config", ".git"],
    [".jj/repo/store", ".jj"],
    ["node_modules/pkg/index.js", "node_modules"],
    ["secrets.json", "a secret name"],
    ["id_rsa", "an SSH key"],
    ["server.pem", "a PEM file"],
    ["config/credentials.json", "credentials"],
    ["prod.env", "an environment file with a name"],
    [".git-credentials", "stored Git credentials"],
    [".GIT/config", ".git in capitals"],
    [".Ssh/known_hosts", ".ssh in another case"],
    ["Node_Modules/pkg/index.js", "node_modules in another case"],
    ["id_r\u017Fa", "an SSH key spelled with a long s"],
    ["server2.\u212Aey", "a key file spelled with a Kelvin sign"],
    ["\u017Fecrets.json", "a secret name spelled with a long s"],
  ])
    test(`refuses ${why}: ${path}`, async () => {
      const response = await file(path)
      assert.equal(response.status, 403, `${path} gave ${response.status}`)
      assert.doesNotMatch(response.text, /outside the roots$|KEY=1|\[core\]|store|module\.exports/)
    })

  test("refuses the path form of a traversal", async () => {
    assert.notEqual((await call("/api/file/..%2Foutside%2Fsecret.txt")).status, 200)
    assert.notEqual((await call("/api/file/%2E%2E/outside/secret.txt")).status, 200)
  })

  test("answers 404 for a missing file or a folder, 400 for no path", async () => {
    assert.equal((await file("src/nope.ts")).status, 404)
    assert.equal((await file("src")).status, 404)
    assert.equal((await call("/api/file")).status, 400)
  })

  test("refusalFor names the forbidden segment", () => {
    assert.equal(refusalFor(["a", ".git", "config"]), "refused: .git")
    assert.equal(refusalFor(["packages", "secrets", "src", "Secret.ts"]), null)
    assert.equal(refusalFor(["deploy", "prod.tfvars"]), "refused: secret name")
    assert.equal(refusalFor(["apps", "tokens.json"]), "refused: secret name")
    assert.equal(refusalFor(["chat", "auth-token.mp4"]), null)
    assert.equal(refusalFor(["chat", "auth-token.chapters.json"]), null)
    assert.equal(refusalFor(["secrets", "id_rsa.mp4"]), null)
  })
})

describe("GET /api/markdown", () => {
  const doc = (path) => call(`/api/markdown?path=${encodeURIComponent(path)}`)

  test("renders a README: headings, code, tables, lists, and links and images resolved beside the file", async () => {
    const response = await doc("docs/README.md")
    assert.equal(response.status, 200)
    const { html, title } = response.json
    assert.equal(title, "ShapeStream")
    assert.match(html, /<h2 id="install">Install<\/h2>/)
    assert.match(html, /<pre data-lang="ts"><code class="language-ts">/)
    assert.match(html, /<th>Option<\/th>/)
    assert.match(html, /<li>Rows arrive in order\.<\/li>/)
    assert.match(html, /href="\/api\/file\?path=src%2Fshape-stream\.ts"/, "a relative link resolves beside the file")
    assert.match(html, /src="\/api\/file\?path=design%2Fstatus\.svg"/, "an image resolves beside the file")
    assert.match(html, /href="https:\/\/electric-sql\.com\/docs"/)
    assert.match(html, /href="#install"/)
    assert.match(html, /class="callout callout-note"/)
  })

  test("never passes raw script through", async () => {
    const { html } = (await doc("docs/README.md")).json
    assert.doesNotMatch(html, /<script/i)
  })

  test("keeps the file endpoint's refusals", async () => {
    writeFileSync(join(repo, ".env.md"), "# KEY=1")
    assert.equal((await doc(".env.md")).status, 403)
    assert.equal((await doc("../outside/secret.txt")).status, 403)
    assert.equal((await doc("node_modules/pkg/index.js")).status, 403)
    assert.equal((await doc("docs/missing.md")).status, 404)
  })
})

describe("GET /api/outline", () => {
  const outline = (path) => call(`/api/outline?path=${encodeURIComponent(path)}`)

  test("parses a TypeScript file: comment lines, folds and symbols", async () => {
    const response = await outline("src/shape-stream.ts")
    assert.equal(response.status, 200)
    const { supported, comments, folds, symbols } = response.json
    assert.equal(supported, true)
    assert.deepEqual(comments.lines, [[1, 1], [4, 4], [18, 18], [44, 44]])
    assert.ok(folds.some((fold) => fold.from === 13 && fold.to === 28 && fold.kind === "class"))
    assert.deepEqual(symbols.find((symbol) => symbol.name === "ShapeStream"), { name: "ShapeStream", kind: "class", line: 13, depth: 0, exported: true })
  })

  test("answers again after the file changes, from a fresh parse", async () => {
    writeFileSync(join(repo, "src/changing.ts"), "export const a = 1\n")
    assert.deepEqual((await outline("src/changing.ts")).json.symbols.map((symbol) => symbol.name), ["a"])
    writeFileSync(join(repo, "src/changing.ts"), "// now longer\nexport const a = 1\nexport const b = 2\n")
    const again = (await outline("src/changing.ts")).json
    assert.deepEqual(again.symbols.map((symbol) => symbol.name), ["a", "b"])
    assert.deepEqual(again.comments.lines, [[1, 1]])
  })


  test("replacing a file with the same size and mtime invalidates its cached outline", async () => {
    const path = join(repo, "src/replaced.ts")
    writeFileSync(path, "export const first = 1\n")
    // A whole-second timestamp survives a round trip through utimes on every host.
    const stamp = new Date("2026-01-01T00:00:00Z")
    utimesSync(path, stamp, stamp)
    assert.deepEqual((await outline("src/replaced.ts")).json.symbols.map((symbol) => symbol.name), ["first"])
    const before = statSync(path)
    writeFileSync(path + ".next", "export const other = 1\n")
    utimesSync(path + ".next", stamp, stamp)
    renameSync(path + ".next", path)
    assert.equal(statSync(path).size, before.size)
    assert.equal(statSync(path).mtimeMs, before.mtimeMs)
    assert.deepEqual((await outline("src/replaced.ts")).json.symbols.map((symbol) => symbol.name), ["other"])
    rmSync(path)
  })

  test("says a file it cannot parse is unsupported", async () => {
    const response = await outline("src/shape-stream.css")
    assert.equal(response.status, 200)
    assert.deepEqual(response.json, { supported: false })
  })

  test("keeps the file endpoint's refusals", async () => {
    assert.equal((await outline(".env")).status, 403)
    assert.equal((await outline("node_modules/pkg/index.js")).status, 403)
    assert.equal((await outline("../outside/secret.txt")).status, 403)
    assert.equal((await outline("src/missing.ts")).status, 404)
    assert.equal((await call("/api/outline")).status, 400)
  })
})

describe("pages", () => {
  test("serves the queue client and the built site", async () => {
    const queue = await call("/queue")
    assert.equal(queue.status, 200)
    assert.match(queue.text, /queue\.js/)
    assert.match((await call("/queue/queue.css")).headers["content-type"], /^text\/css/)
    assert.equal((await call("/queue/serve.mjs")).status, 404)
    assert.match((await call("/")).text, /<title>Site<\/title>/)
    assert.notEqual((await call("/../repo/.env")).status, 200)
  })
})

test("credentials and the write header are required for answers and undo", async () => {
  const before = answersText()
  for (const action of ["approve", "undo"]) {
    for (const [headers, expected] of [[{ authorization: "" }, 401], [{ authorization: "Bearer wrong" }, 401], [{ "x-maintainer-write": "" }, 403]]) {
      assert.equal((await post({ itemId: "decision:electric-shapes", action }, headers)).status, expected)
    }
  }
  assert.equal(answersText(), before)
  const readOnly = startServer({ port: 0, repo, queueDir, writeToken: "" })
  try {
    const res = await fetch((await readOnly.ready) + "/api/answer", { method: "POST", headers: { authorization: "Bearer fixture", "x-maintainer-write": "1" } })
    assert.equal(res.status, 403)
    assert.equal(answersText(), before)
  } finally { await readOnly.close() }
})

test("replacing content invalidates open cards, file and outline reads, and standing approvals", async () => {
  const queue = join(queueDir, "queue.json")
  const original = readFileSync(queue)
  const item = { id: "pin", title: "Original", commit: null, files: [{ path: "pin.ts" }] }
  const publish = (items) => writeFileSync(queue, JSON.stringify({ items }))
  writeFileSync(join(repo, "pin.ts"), "export const original = 1")
  try {
    publish([item])
    const opened = await seen(item.id)
    const read = (endpoint) => call(`/api/${endpoint}?slice=pin&path=pin.ts&digest=${opened.digest}`)
    assert.match((await read("file")).text, /original/)
    assert.equal((await read("outline")).json.symbols[0].name, "original")
    await post({ itemId: item.id, action: "approve", ...opened })
    assert.ok(!(await visibleIds()).includes(item.id))
    publish([{ ...item, title: "Edited" }])
    assert.ok((await visibleIds()).includes(item.id))
    for (const change of [() => {}, () => { publish([item]); writeFileSync(join(repo, "pin.ts"), "export const replaced = 2") }, () => publish([])]) {
      change()
      const before = answersText()
      for (const endpoint of ["file", "outline"]) assert.equal((await read(endpoint)).status, 409)
      assert.equal((await post({ itemId: item.id, action: "approve", ...opened })).status, 409)
      assert.equal(answersText(), before)
    }
  } finally { writeFileSync(queue, original) }
})

test("uploaded documents get an opaque sandbox and uppercase raster images retain their MIME", async () => {
  for (const name of ["sample.html", "sample.svg", "sample.PNG"]) {
    writeFileSync(join(dir, "site", name), "sample")
    const res = await call("/" + name)
    assert.equal(res.headers["x-content-type-options"], "nosniff")
    assert.match(res.headers["content-security-policy"], /sandbox allow-scripts;/)
    assert.doesNotMatch(res.headers["content-security-policy"], /allow-same-origin/)
    if (name.endsWith("PNG")) assert.equal(res.headers["content-type"], "image/png")
  }
  const { safeUrl } = await import("../markdown.mjs")
  assert.equal(safeUrl("file:///etc/passwd"), null)
  assert.equal(safeUrl("fi\nle:///etc/passwd"), null)
})

test("GET /queue/ redirects to /queue before Basic Auth and unauthenticated POST /api/answer returns 401 when writeToken is set", async () => {
  const redir = await fetch(base + "/queue/", { redirect: "manual" })
  assert.equal(redir.status, 308)
  assert.equal(redir.headers.get("location"), "/queue")

  const unauth = await fetch(base + "/api/answer", {
    method: "POST",
    headers: { "content-type": "application/json", "x-maintainer-write": "1" },
    body: JSON.stringify({ itemId: "s1", action: "approve" }),
  })
  assert.equal(unauth.status, 401)
  assert.match(String(unauth.headers.get("www-authenticate")), /Basic realm=/)
})

test("/api/markdown renders the committed Markdown of a pinned slice, not the working copy", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "queue-markdown-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const pinned = join(root, "repo")
  const queue = join(root, "queue")
  mkdirSync(pinned)
  mkdirSync(queue)
  const jj = (...args) => execFileSync("jj", args, { cwd: pinned, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
  jj("git", "init")
  writeFileSync(join(pinned, "note.md"), "# Committed\n")
  jj("describe", "-m", "committed")
  const commit = jj("log", "-r", "@", "--no-graph", "-T", "commit_id")
  jj("new")
  writeFileSync(join(pinned, "note.md"), "# Working copy\n")
  writeFileSync(join(queue, "queue.json"), JSON.stringify({ items: [{ id: "md-pin", kind: "code", commit, files: [{ path: "note.md" }] }] }))
  const app = startServer({ port: 0, repo: pinned, queueDir: queue })
  t.after(() => app.close())
  const url = await app.ready
  const { digest } = (await (await fetch(url + "/api/queue")).json()).items[0]
  const response = await fetch(`${url}/api/markdown?slice=md-pin&path=note.md&digest=${digest}`)
  assert.equal(response.status, 200)
  assert.equal((await response.json()).html, '<h1 id="committed">Committed</h1>')
})
