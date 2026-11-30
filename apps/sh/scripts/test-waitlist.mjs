import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { fileURLToPath } from "node:url"
import { materialize } from "../../gui-assets/release.mjs"
import { Effect, Layer } from "effect"
import { HttpEffect } from "effect/http"
import { SqlClient } from "effect/sql"
import * as TestDatabase from "../../mvp/db/TestDatabase.ts"
import { signedOut } from "../../mvp/worker/Actor.vibe"
import * as Waitlist from "../../mvp/worker/waitlist/Waitlist.vibe"
import { startLocalServer } from "../src/server/LocalServer.ts"

const appDir = fileURLToPath(new URL("../", import.meta.url))
const staticDir = await materialize("terminal", appDir)
const verify = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const join = HttpEffect.toWebHandler(Waitlist.join.pipe(Effect.provide(signedOut),
    Effect.provideService(SqlClient.SqlClient, sql)))
  const receipts = []
  const api = yield* Effect.acquireRelease(Effect.promise(() => startLocalServer({
    host: "127.0.0.1", port: 0,
    staticDir,
    publicApprovedRepositories: "", repositoryProvisioners: "",
    auth: { chatApi: { fetch: async (input, init) => {
      const request = new Request(input, init)
      if (!Waitlist.handles(new URL(request.url).pathname)) return new Response(null, { status: 404 })
      const response = await join(request)
      if (request.method === "POST" && response.ok) receipts.push(await response.clone().json())
      return response
    } } },
  })), server => Effect.promise(() => server.close()))

  const before = yield* sql`SELECT position FROM waitlist_entries`
  assert.equal(before.length, 0)
  yield* Effect.promise(async signal => {
    const child = spawn("pnpm", ["exec", "playwright", "test", "--grep",
      "public waitlist is reachable|a real repository request receipt"], {
      cwd: appDir, env: { ...process.env, BASE_URL: api.url, E2E_WAITLIST_REAL_UPSTREAM: "1" },
      stdio: "inherit", signal,
    })
    const [code] = await once(child, "exit")
    assert.equal(code, 0, "waitlist browser checks failed")
  })

  assert.equal(receipts.length, 2)
  assert.deepEqual(receipts[0], receipts[1])
  const { position, repoUrl } = receipts[0]
  assert.ok(Number.isSafeInteger(position) && position > 0)
  const rows = yield* sql`SELECT position, normalized_url, created_at
    FROM waitlist_entries WHERE position = ${position}`
  assert.equal(rows.length, 1, "a reviewer must find the request by the visitor's receipt")
  assert.equal(rows[0].normalized_url, repoUrl)
  assert.match(repoUrl, /^https:\/\/github\.com\/gh14-[a-f0-9]{32}\/\.github$/)
  const [{ count }] = yield* sql`SELECT count(*)::int AS count FROM waitlist_entries`
  assert.equal(count, 1, "aliases and duplicate submissions must leave one reviewable request")
})
await Effect.runPromise(Effect.scoped(verify.pipe(Effect.provide(TestDatabase.layer("sh_waitlist")))))
