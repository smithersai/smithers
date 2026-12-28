/**
 * The intake in local workerd, with real SQLite Durable Objects, alarms and KV.
 * The Bun suite fires alarms by hand and serializes on another engine's stack,
 * so what depends on either is proved here.
 */
import { build } from "esbuild"
import { Miniflare } from "miniflare"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { after, before, test } from "node:test"
import { setTimeout as pause } from "node:timers/promises"
import { fileURLToPath } from "node:url"

const HOUR_MS = 3_600_000
const LIMIT = 20

/** The deployed compatibility date, read from the stack that sets it. */
const compatibilityDate = readFileSync(new URL("../alchemy.run.ts", import.meta.url), "utf8")
  .match(/compatibility: \{ date: "([^"]+)" \}/)![1]!

let mf: Miniflare
before(async () => {
  // Each test charges one hour, so none may start seconds before it turns.
  const left = HOUR_MS - Date.now() % HOUR_MS
  if (left < 20_000) await pause(left)
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL("./worker.ts", import.meta.url))],
    bundle: true,
    write: false,
    format: "esm",
    target: "es2022",
    conditions: ["workerd", "worker", "browser"],
    logLevel: "silent"
  })
  mf = new Miniflare({
    workers: [{
      config: {
        name: "bug",
        compatibilityDate,
        manifest: {
          mainModule: "worker.js",
          modules: { "worker.js": { type: "esm", contents: bundle.outputFiles[0]!.text } }
        },
        env: {
          BUGS: { type: "kv" },
          RATE_LIMITS: { type: "durable-object", worker: "bug", exportName: "RateLimiter" },
          BUG_ADMIN_TOKEN: { type: "text", value: "admin" }
        },
        exports: { RateLimiter: { type: "durable-object", storage: "sqlite" } }
      }
    }]
  })
  await mf.ready
})
after(() => mf?.dispose())

const file = async (ip: string, body = "{\"summary\":\"x\"}", lag = 0) => {
  const response = await mf.dispatchFetch("https://bug.example/api/bugs", {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": ip, "x-test-clock-lag": String(lag) },
    body
  })
  await response.arrayBuffer()
  return response.status
}
const keys = async (object: string) =>
  await (await mf.dispatchFetch("https://bug.example/", { headers: { "x-test-keys": object } })).json() as string[]

test("a concurrent burst from one client stores exactly the hourly budget", async () => {
  const codes = await Promise.all(Array.from({ length: 60 }, () => file("203.0.113.1")))
  assert.equal(codes.filter((code) => code === 201).length, LIMIT)
  assert.equal(codes.filter((code) => code === 429).length, 60 - LIMIT)
})

test("reports charged to an hour that has ended share one budget, though its alarm is due at once", async () => {
  const codes: number[] = []
  for (let i = 0; i < 60; i++) codes.push(await file("203.0.113.2", undefined, HOUR_MS))
  assert.deepEqual(codes, codes.map((_, i) => (i < LIMIT ? 201 : 429)))
})

test("a report nested too deeply to store is refused 400 and spends no budget", async () => {
  const depth = 100_000
  const deep = `{"summary":"deep","x":${"[".repeat(depth)}${"]".repeat(depth)}}`
  assert.equal(await file("203.0.113.3", deep), 400)
  assert.deepEqual(await keys("bugs:203.0.113.3"), [])
  assert.equal(await file("203.0.113.3"), 201)
})

test("a demo hour's alarm deletes its client hashes and keeps its tickets", async () => {
  const response = await mf.dispatchFetch("https://bug.example/api/demo-requests", {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.4", "x-test-clock-lag": String(HOUR_MS) },
    body: JSON.stringify({
      firstName: "Jane",
      lastName: "Smith",
      workEmail: "jane@example.com",
      message: "A demo, please",
      submissionId: crypto.randomUUID()
    })
  })
  assert.equal(response.status, 201)
  const { id } = await response.json() as { id: string }
  const object = `demo-hour:${Math.floor(Date.now() / HOUR_MS) - 1}`
  const deadline = Date.now() + 10_000
  while ((await keys(object)).includes("clients")) {
    assert.ok(Date.now() < deadline, "the hour's alarm did not delete the client counts")
    await pause(50)
  }
  assert.deepEqual((await keys(object)).sort(), [`ticket:${id}`, "total"])
})
