// What an answer is bound to: the version Will saw, the actions he was offered, and curator files that change, break or
// are half written under it.
//
//   node --test apps/maintainer-site/test/queue-integrity.test.mjs
import assert from "node:assert/strict"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { request } from "node:http"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { test } from "node:test"
import { startServer } from "../serve.mjs"

const COMMIT = "a".repeat(40)

async function open(t, items, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), "queue-integrity-"))
  const queueDir = join(dir, "queue")
  const repo = join(dir, "repo")
  mkdirSync(queueDir)
  mkdirSync(repo)
  writeFileSync(join(repo, "code.ts"), "export const working = 1\n")
  // The curator's atomic rename.
  const publish = (name, value) => {
    writeFileSync(join(queueDir, `${name}.tmp`), typeof value === "string" ? value : JSON.stringify(value))
    renameSync(join(queueDir, `${name}.tmp`), join(queueDir, name))
  }
  publish("queue.json", { items })
  for (const [name, value] of Object.entries(options.files ?? {})) publish(name, value)
  const app = startServer({ port: 0, repo, queueDir, site: join(dir, "site"), writeToken: "fixture", ...options })
  t.after(async () => {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const base = await app.ready
  const queue = async () => (await fetch(`${base}/api/queue`)).json()
  const send = async (body) => {
    const response = await fetch(`${base}/api/answer`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer fixture", "x-maintainer-write": "1" },
      body: JSON.stringify(body),
    })
    return { status: response.status, body: await response.json() }
  }
  return {
    base,
    dir,
    repo,
    publish,
    queue,
    ids: async () => (await queue()).items.map((item) => item.id),
    answer: async (itemId, action, extra = {}) => {
      const item = (await queue()).items.find((entry) => entry.id === itemId)
      const { digest, revision = null, commit = null, addedAt = null } = item ?? {}
      return send({ itemId, action, digest, revision, commit, addedAt, ...extra })
    },
    undo: async () => {
      const { last } = await queue()
      return send({ itemId: last.itemId, answerId: last.answerId, action: "undo" })
    },
    saved: () => {
      try {
        return readFileSync(join(queueDir, "answers.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line))
      } catch {
        return []
      }
    },
  }
}

test("an answered item stays answered when only its order or labels change, and returns when its content does", async (t) => {
  const item = { id: "design", kind: "design", title: "Pill", why: "Contrast", context: "Look", priority: 5 }
  const q = await open(t, [item])
  assert.equal((await q.answer("design", "approve")).status, 200)
  for (const change of [{ priority: 6 }, { confidence: 0.2 }, { area: "app" }]) {
    q.publish("queue.json", { items: [{ ...item, ...change }] })
    assert.deepEqual(await q.ids(), [], JSON.stringify(change))
  }
  for (const change of [{ why: "Size" }, { context: "Look again" }, { title: "Badge" }, { newField: true }]) {
    q.publish("queue.json", { items: [{ ...item, ...change }] })
    assert.deepEqual(await q.ids(), ["design"], JSON.stringify(change))
  }
})

test("a reorder while a card is open does not refuse its answer", async (t) => {
  const item = { id: "design", kind: "design", title: "Pill", priority: 5 }
  const q = await open(t, [item])
  const { digest } = (await q.queue()).items[0]
  q.publish("queue.json", { items: [{ ...item, priority: 9 }] })
  assert.equal((await q.answer("design", "approve", { digest })).status, 200)
})

test("a half-written coverage.json keeps an approved slice answered and its commit pinned", async (t) => {
  const coverage = { slices: { slice: { commit: COMMIT, lines: 10, status: "reviewed" } } }
  const q = await open(t, [{ id: "slice", kind: "code", title: "Slice", files: ["code.ts:1-1"] }], { files: { "coverage.json": coverage } })
  assert.equal((await q.answer("slice", "approve")).status, 200)
  assert.equal(q.saved()[0].commit, COMMIT)
  q.publish("coverage.json", JSON.stringify(coverage).slice(0, 40))
  const broken = await q.queue()
  assert.deepEqual(broken.items, [])
  assert.match(broken.error, /^coverage\.json: /)
  assert.equal((await (await fetch(`${q.base}/api/stats`)).json()).coverage, 100)
  q.publish("coverage.json", coverage)
  const repaired = await q.queue()
  assert.equal(repaired.error, null)
  assert.deepEqual(repaired.items, [])
})

test("with no readable coverage.json yet, a slice that names no commit refuses answers and other items take them", async (t) => {
  const q = await open(
    t,
    [
      { id: "slice", kind: "code", title: "Slice", files: [{ path: "code.ts" }] },
      { id: "pinned", kind: "code", title: "Pinned", commit: COMMIT, files: [{ path: "code.ts" }] },
      { id: "design", kind: "design", title: "Design" },
    ],
    { files: { "coverage.json": '{"slices":' } },
  )
  const refused = await q.answer("slice", "approve")
  assert.equal(refused.status, 409)
  assert.equal(refused.body.error, "coverage.json is unreadable")
  assert.equal((await q.answer("pinned", "approve")).status, 200)
  assert.equal((await q.answer("design", "approve")).status, 200)
  assert.deepEqual(q.saved().map((record) => record.itemId), ["pinned", "design"])
})

test("a malformed item is left out and named; the rest of the queue still answers", async (t) => {
  const good = { id: "good", kind: "design", title: "Good" }
  const q = await open(t, [
    { id: "null-file", kind: "code", files: [null] },
    { id: "object-files", kind: "code", files: { path: "x" } },
    { id: "pathless-media", kind: "design", media: [{ type: "video" }] },
    { id: "deep", kind: "design", context: ">".repeat(20_000) + "x" },
    { id: "ten", kind: "decision", options: Array.from({ length: 10 }, (_, index) => ({ label: `${index}` })) },
    { kind: "design", title: "No id" },
    null,
    good,
  ])
  const { items, invalid, error } = await q.queue()
  assert.equal(error, null)
  assert.deepEqual(items.map((item) => item.id), ["good"])
  assert.deepEqual(invalid.map((entry) => entry.id), ["null-file", "object-files", "pathless-media", "deep", "ten", null, null])
  assert.equal(invalid[0].error, "malformed files")
  assert.equal((await q.answer("null-file", "approve")).status, 409)
  assert.equal((await q.answer("good", "approve")).status, 200)
})

test("an unparsable queue.json keeps the last good items on screen and takes no answers", async (t) => {
  const q = await open(t, [{ id: "design", kind: "design", title: "Design" }])
  assert.deepEqual(await q.ids(), ["design"])
  q.publish("queue.json", '{"items":[')
  const { items, error } = await q.queue()
  assert.deepEqual(items.map((item) => item.id), ["design"])
  assert.match(error, /^queue\.json: /)
  assert.equal((await q.answer("design", "approve")).status, 409)
  assert.deepEqual(q.saved(), [])
})

test("a files entry written as text reaches the page as a path and its lines", async (t) => {
  const q = await open(t, [{ id: "slice", kind: "code", title: "Slice", files: ["a.ts:3-9", "b.ts:4", "c:1.ts", { path: "d.ts", from: 2 }] }])
  assert.deepEqual((await q.queue()).items[0].files, [{ path: "a.ts", from: 3, to: 9 }, { path: "b.ts", from: 4, to: 4 }, { path: "c:1.ts" }, { path: "d.ts", from: 2 }])
})

test("only the actions an item offers can be recorded", async (t) => {
  const options = [{ label: "One" }, { label: "Two" }]
  const q = await open(t, [
    { id: "decision", kind: "decision", title: "Decision", options },
    { id: "question", kind: "question", title: "Question" },
    { id: "design", kind: "design", title: "Design" },
  ])
  for (const [id, action, extra] of [["decision", "option", { option: "3" }], ["decision", "option", { option: "9" }], ["decision", "approve"], ["question", "approve"], ["question", "option", { option: "1" }]])
    assert.equal((await q.answer(id, action, extra)).status, 400, `${id} ${action} ${extra?.option ?? ""}`)
  assert.deepEqual(q.saved(), [])
  assert.equal((await q.answer("decision", "option", { option: "2" })).status, 200)
  assert.equal((await q.answer("question", "changes", { text: "Yes" })).status, 200)
  assert.equal((await q.answer("design", "approve")).status, 200)
})

test("a verify card quotes only a standing answer", async (t) => {
  const q = await open(t, [
    { id: "code", kind: "design", title: "Code" },
    { id: "verify", kind: "verify", title: "Fixed?", answerRef: "code" },
  ])
  const quoted = async () => (await q.queue()).items.find((item) => item.id === "verify").verifies?.text ?? null
  await q.answer("code", "changes", { text: "First note" })
  assert.equal(await quoted(), "First note")
  await q.undo()
  assert.equal(await quoted(), null)
  await q.answer("code", "changes", { text: "Second note" })
  assert.equal(await quoted(), "Second note")
})

test("an undo record names the version it retracts, even after the curator replaced the item", async (t) => {
  const v1 = { id: "design", kind: "design", title: "Old", revision: "v1", addedAt: "2026-10-20T10:00:00.000Z" }
  const q = await open(t, [v1])
  await q.answer("design", "approve")
  q.publish("queue.json", { items: [{ ...v1, title: "New", revision: "v2", addedAt: "2026-10-21T10:00:00.000Z" }] })
  assert.equal((await q.undo()).status, 200)
  const [approved, undone] = q.saved()
  for (const field of ["digest", "commit", "revision", "addedAt", "title"]) assert.equal(undone[field], approved[field], field)
  assert.equal(undone.revision, "v1")
})

test("links in an item's context: an item, a file without its anchor, and another site", async (t) => {
  const q = await open(t, [{ id: "design", kind: "design", title: "Design", context: "[item](#code) [file](docs/a.md#part) [site](https://example.com/#x)" }])
  const { contextHtml } = (await q.queue()).items[0]
  assert.match(contextHtml, /<a href="#code">item<\/a>/)
  assert.match(contextHtml, /href="\/api\/file\?path=docs%2Fa\.md" class="file" title="docs\/a\.md"/)
  assert.match(contextHtml, /href="https:\/\/example\.com\/#x"/)
})

test("a request target that names another site is a path here, so its Origin is still refused", async (t) => {
  const q = await open(t, [{ id: "design", kind: "design", title: "Design" }])
  const { port } = new URL(q.base)
  const raw = (path, method, headers = {}) =>
    new Promise((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port, path, method, headers: { host: `localhost:${port}`, ...headers } }, (response) => {
        response.resume()
        response.on("end", () => resolve(response.statusCode))
      })
      req.on("error", reject)
      req.end()
    })
  const headers = { origin: "http://other.example", authorization: "Bearer fixture", "x-maintainer-write": "1", "content-type": "application/json" }
  assert.equal(await raw("//other.example/api/answer", "POST", headers), 403)
  assert.equal(await raw("//", "GET"), 404)
  assert.equal(await raw("http://other.example/api/queue", "GET"), 400)
})

test("the queue and the site run only their own scripts and cannot be framed", async (t) => {
  const q = await open(t, [])
  mkdirSync(join(q.dir, "site"))
  writeFileSync(join(q.dir, "site/index.html"), "<!doctype html><title>Site</title>")
  for (const path of ["/", "/queue"]) {
    const response = await fetch(q.base + path, { headers: { authorization: "Bearer fixture" } })
    assert.equal(response.status, 200)
    const policy = response.headers.get("content-security-policy") ?? ""
    for (const rule of ["script-src 'self'", "object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'"]) assert.ok(policy.split("; ").includes(rule), `${path} ${rule}`)
  }
})

test("a Markdown file over the render limit is refused, and still opens as source", async (t) => {
  const q = await open(t, [])
  writeFileSync(join(q.repo, "big.md"), "x".repeat(8 * 1024 * 1024 + 1))
  assert.equal((await fetch(`${q.base}/api/markdown?path=big.md`)).status, 413)
  assert.equal((await fetch(`${q.base}/api/file?path=big.md`)).status, 200)
})

test("a stuck jj releases the server", async (t) => {
  const q = await open(t, [{ id: "slice", kind: "code", commit: COMMIT, files: [{ path: "code.ts" }] }], { jjTimeoutMs: 200 })
  const bin = join(q.dir, "bin")
  mkdirSync(bin)
  writeFileSync(join(bin, "jj"), "#!/bin/sh\nexec sleep 20\n")
  chmodSync(join(bin, "jj"), 0o755)
  const path = process.env.PATH
  process.env.PATH = bin + delimiter + path
  t.after(() => (process.env.PATH = path))
  const started = Date.now()
  assert.equal((await fetch(`${q.base}/api/file?slice=slice&path=code.ts`)).status, 404)
  assert.ok(Date.now() - started < 10_000)
})

test("the log names answers, failed requests and unreadable files, never what they say", async (t) => {
  const entries = []
  const q = await open(t, [{ id: "design", kind: "design", title: "Private title" }], { log: (entry) => entries.push(entry) })
  await q.answer("design", "changes", { text: "Private note" })
  await fetch(`${q.base}/api/file?path=Private-path.ts`)
  q.publish("queue.json", '{"items": Private')
  await q.queue()
  const { answerId } = q.saved()[0]
  assert.deepEqual(entries.filter((entry) => entry.event === "answer"), [{ event: "answer", itemId: "design", action: "changes", answerId }])
  assert.deepEqual(entries.filter((entry) => entry.event === "request"), [{ event: "request", method: "GET", path: "/api/file", status: 404 }])
  assert.deepEqual(entries.filter((entry) => entry.event === "file"), [{ event: "file", file: "queue.json", error: "SyntaxError" }])
  assert.doesNotMatch(JSON.stringify(entries), /Private/)
})
