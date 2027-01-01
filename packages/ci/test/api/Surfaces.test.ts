/**
 * P32 and P34 on each surface: the TypeScript client, the HTTP API with SSE, and signed outbound webhooks.
 */
import { createHmac } from "node:crypto"
import { describe, expect, it } from "vitest"
import { type Backend, connect, Factory, FactoryError, localBackend } from "../../src/api/Client.ts"
import {
  ERROR_STATUS,
  handle,
  HEARTBEAT_MS,
  type HttpHost,
  MAX_BODY_BYTES,
  SSE_HEARTBEAT,
  sseFrame
} from "../../src/api/Http.ts"
import * as Api from "../../src/api/index.ts"
import { METHODS } from "../../src/api/Schema.ts"
import {
  afterAttempt,
  delivery,
  DELIVERY_TIMEOUT_MS,
  hmacSha256,
  RETRY_SCHEDULE_MS,
  sign,
  SIGNATURE_HEADER,
  signedPayload,
  TOLERANCE_SECONDS,
  verify
} from "../../src/api/Webhooks.ts"
import type { Event, Operation } from "../../src/api/Wire.ts"
import { type Dispatch, execute, type LineStore, type Principal, settleOperation } from "../../src/factory/Commands.ts"
import { prune, RETENTION_MS } from "../../src/factory/Events.ts"
import { oidOf } from "../factory/fixtures.ts"
import { NOW, store, tipRevision } from "./fixtures.ts"

const owner: Principal = { id: "will", scopes: ["read", "attach", "run", "queue", "manage", "repair"] }

const local = (principal: Principal = owner) => {
  const dispatched: Array<Dispatch> = []
  const backend = localBackend({ store: store(), principal, clock: () => NOW, onDispatch: (d) => dispatched.push(d) })
  return { backend, client: connect(backend), dispatched }
}

describe("the TypeScript client", () => {
  it("exposes all 20 methods and recovers an unknown outcome by key", async () => {
    const { client, dispatched } = local()
    for (const name of METHODS) expect(typeof client[name]).toBe("function")
    const st = await client.status({})
    expect(st.scopes).toContain("run")
    const op = await client.verify({ key: "k-1", rev: st.rev, oid: st.unsafeHead!, cold: true })
    expect(op).toMatchObject({ state: "accepted", oid: tipRevision.oid })
    expect(dispatched).toHaveLength(1)
    expect(await client.operation({ key: "k-1" })).toEqual(op)
    expect(await client.verify({ key: "k-1", rev: st.rev, oid: st.unsafeHead!, cold: true })).toEqual(op)
    expect(dispatched).toHaveLength(1)
    expect(Factory.connect).toBe(connect)
    expect(Factory.local).toBe(localBackend)
    expect(Api.Factory).toBe(Factory)
  })

  it("throws a FactoryError with the wire body for domain errors and invalid input", async () => {
    const { client } = local({ id: "agent", scopes: ["read", "run"] })
    await expect(client.configure({ key: "c", rev: 0, patch: { ultra: "off" } })).rejects.toMatchObject({
      name: "FactoryError",
      body: { code: "denied" }
    })
    const error = await client.verify({ key: "k", rev: 0, oid: "HEAD" }).catch((cause: unknown) => cause)
    expect(error).toBeInstanceOf(FactoryError)
    expect((error as FactoryError).body).toMatchObject({ code: "invalid", retryable: false, request: "client" })
  })

  it("refuses a reply that fails the shared decoder", async () => {
    const lying: Backend = {
      call: async () => ({ ok: true, value: { version: 1 } }),
      wait: async () => false,
      close: async () => {}
    }
    await expect(connect(lying).status({})).rejects.toMatchObject({ body: { code: "unknown", retryable: true } })
  })

  it("watches ordered events until the backend closes, and stops when closed", async () => {
    const { backend, client } = local()
    const seen: Array<Event> = []
    const watching = (async () => {
      for await (const event of client.watch({})) {
        seen.push(event)
        if (event.type === "operation.changed" && (event.data as unknown as Operation).state === "done") break
      }
    })()
    const op = await client.sync({ key: "s", rev: 0 })
    backend.update((line) => settleOperation(line, op.id, { state: "done" }, NOW)!)
    await watching
    expect(seen.map((e) => [e.seq, (e.data as unknown as Operation).state])).toEqual([[1, "accepted"], [2, "done"]])
    const rest = (async () => {
      const after: Array<number> = []
      for await (const event of client.watch({ after: 2 })) after.push(event.seq)
      return after
    })()
    await client.close()
    expect(await rest).toEqual([])
    expect(await backend.wait(0)).toBe(false)
    await expect(client.status({})).rejects.toMatchObject({ body: { code: "unavailable" } })
    expect(backend.store().log.seq).toBe(2)
  })

  it("resolves a wait at once when events are already there, and wakes a waiter on a new event", async () => {
    const { backend, client } = local()
    await client.sync({ key: "s", rev: 0 })
    expect(await backend.wait(0)).toBe(true)
    const pending = backend.wait(1)
    await client.sync({ key: "s2", rev: 0 })
    expect(await pending).toBe(true)
    await client.status({})
  })
})

/** An HTTP host over in-process lines. */
const host = (lines: Map<string, LineStore>): HttpHost => {
  let requests = 0
  return {
    authenticate: async (request) => request.headers.get("Authorization")?.replace(/^Bearer /, "") ?? null,
    requestId: () => `req_${++requests}`,
    call: async (target, name, input) => {
      const line = lines.get(`${target.repo}/${target.line}`)
      if (line === undefined) return null
      const result = execute(line, { id: target.principal, scopes: owner.scopes }, name, input, NOW, target.request)
      lines.set(`${target.repo}/${target.line}`, result.store)
      return result.outcome.ok
        ? { ok: true, value: result.outcome.value, rev: result.store.settings.rev }
        : result.outcome
    }
  }
}

const BASE = "https://smithers.sh/api/ci/v1/repos/orchard-press/lines/main"

const send = (
  h: HttpHost,
  path: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}
) =>
  handle(
    new Request(`${BASE}${path}`, {
      method: init.method ?? "GET",
      headers: { Authorization: "Bearer will", ...init.headers },
      ...(init.body === undefined
        ? {}
        : { body: typeof init.body === "string" ? init.body : JSON.stringify(init.body) })
    }),
    h
  )

const write = (key: string, rev: number | string) => ({ "Idempotency-Key": key, "If-Match": `"${rev}"` })

describe("the HTTP API", () => {
  it("serves every read route with an ETag and no caching", async () => {
    const h = host(new Map([["orchard-press/main", store()]]))
    for (
      const path of [
        "/status",
        "/settings",
        `/revisions/${tipRevision.oid}?limit=2&epoch=2`,
        "/queue?limit=2",
        "/repairs",
        "/repairs/r7?limit=1&probesAfter=o1",
        "/cache/signals?severity=catastrophic",
        "/cache/silences?activeOnly=true",
        "/cache/silences?activeOnly=false",
        "/events?after=0&limit=5"
      ]
    ) {
      const response = await send(h, path)
      expect([path, response.status]).toEqual([path, 200])
      expect(response.headers.get("ETag")).toBe("\"0\"")
      expect(response.headers.get("Cache-Control")).toBe("no-store")
    }
    const signals = await (await send(h, "/cache/signals?severity=catastrophic")).json() as {
      items: Array<{ id: string }>
    }
    expect(signals.items.map((s) => s.id)).toEqual(["sig-901"])
  })

  it("runs every write route and answers 202 with the operation's Location", async () => {
    const h = host(new Map([["orchard-press/main", store()]]))
    const writes: ReadonlyArray<[string, string, unknown]> = [
      ["POST", "/attach", { history: 100 }],
      ["POST", "/sync", undefined],
      ["POST", "/verify", { oid: tipRevision.oid, cold: true }],
      ["POST", "/queue", { pr: 46, source: oidOf("s46") }],
      ["POST", "/queue/42/withdraw", { source: oidOf("source2") }],
      ["POST", "/repairs/r7/retry", ""],
      ["POST", "/cache/silences/sil-019/unsilence", { reason: "Investigate again" }],
      ["POST", "/detach", {}]
    ]
    for (const [method, path, body] of writes) {
      const key = `k${path.replace(/[^A-Za-z0-9]/g, "-")}`
      const response = await send(h, path, { method, body, headers: write(key, 0) })
      expect([path, response.status]).toEqual([path, 202])
      const op = await response.json() as Operation
      expect(response.headers.get("Location")).toBe(`/api/ci/v1/repos/orchard-press/lines/main/operations/${op.id}`)
      expect((await send(h, `/operations/${op.id}`)).status).toBe(200)
      expect(await (await send(h, `/operations?key=${key}`)).json()).toMatchObject({ id: op.id })
    }
    const hint = await send(h, "/hint", { method: "POST", body: { text: "fragile" }, headers: write("h", "0") })
    expect(hint.headers.get("ETag")).toBe("\"1\"")
    const patched = await send(h, "/settings", {
      method: "PATCH",
      body: { confidenceBps: 9500 },
      headers: { "Idempotency-Key": "p", "If-Match": "W/\"1\"" }
    })
    expect(patched.status).toBe(202)
    expect(await (await send(h, "/settings")).json()).toMatchObject({ confidenceBps: 9500, hasHint: true, rev: 2 })
  })

  it("replays before checking the revision, then answers 409 and 412 with the current revision", async () => {
    const h = host(new Map([["orchard-press/main", store()]]))
    const first = await send(h, "/settings", { method: "PATCH", body: { coldHours: 6 }, headers: write("req_41", 0) })
    expect(first.status).toBe(202)
    const op = await first.json()
    const replay = await send(h, "/settings", { method: "PATCH", body: { coldHours: 6 }, headers: write("req_41", 0) })
    expect([replay.status, await replay.json()]).toEqual([202, op])
    const conflict = await send(h, "/settings", {
      method: "PATCH",
      body: { coldHours: 7 },
      headers: write("req_41", 0)
    })
    expect(conflict.status).toBe(409)
    for (let rev = 1; rev < 8; rev++) {
      await send(h, "/settings", { method: "PATCH", body: { coldHours: rev + 1 }, headers: write(`bump${rev}`, rev) })
    }
    const stale = await send(h, "/settings", { method: "PATCH", body: { coldHours: 9 }, headers: write("req_42", 7) })
    expect(stale.status).toBe(412)
    expect(await stale.json()).toEqual({
      code: "stale",
      message: "The line advanced to revision 8.",
      remedy: "Refresh status and retry with a new key.",
      retryable: false,
      request: "req_11",
      currentRev: 8
    })
  })

  it("maps every refusal to its status", async () => {
    const lines = new Map([["orchard-press/main", store()]])
    const h = host(lines)
    expect((await handle(new Request(`${BASE}/status`), h)).status).toBe(401)
    expect(
      (await handle(new Request("https://smithers.sh/api/other", { headers: { Authorization: "Bearer w" } }), h)).status
    )
      .toBe(404)
    expect(
      (await handle(
        new Request(`${BASE.replace("main", "dev")}/status`, { headers: { Authorization: "Bearer w" } }),
        h
      )).status
    )
      .toBe(404)
    expect((await send(h, "/nope")).status).toBe(404)
    expect((await send(h, "/nope", { method: "POST", body: {} })).status).toBe(404)
    expect((await send(h, "/status", { method: "DELETE" })).status).toBe(404)
    expect((await send(h, "/revisions/HEAD")).status).toBe(400)
    expect((await send(h, "/queue?limit=many")).status).toBe(400)
    expect((await send(h, `/revisions/${oidOf("missing")}`)).status).toBe(404)
    expect((await send(h, "/sync", { method: "POST" })).status).toBe(400)
    expect((await send(h, "/sync", { method: "POST", headers: { "Idempotency-Key": "k" } })).status).toBe(400)
    const tooBig = await send(h, "/sync", {
      method: "POST",
      body: "x".repeat(MAX_BODY_BYTES + 1),
      headers: write("k", 0)
    })
    expect([tooBig.status, (await tooBig.json() as { message: string }).message]).toEqual([
      400,
      "The body is too large."
    ])
    const notJson = await send(h, "/sync", { method: "POST", body: "{", headers: write("k", 0) })
    expect((await notJson.json() as { message: string }).message).toBe("The body is not JSON.")
    const notObject = await send(h, "/sync", { method: "POST", body: "[1]", headers: write("k", 0) })
    expect((await notObject.json() as { message: string }).message).toBe("The body is not an object.")
    const nothing = await send(h, "/sync", { method: "POST", body: "null", headers: write("k", 0) })
    expect(nothing.status).toBe(400)
    expect(ERROR_STATUS).toMatchObject({
      invalid: 400,
      conflict: 409,
      expired: 410,
      stale: 412,
      locked: 423,
      unknown: 503
    })
  })

  it("streams events as SSE from the cursor or Last-Event-ID, and answers 410 for an expired cursor", async () => {
    const lines = new Map([["orchard-press/main", store()]])
    const h = host(lines)
    for (const key of ["a", "b", "c"]) await send(h, "/sync", { method: "POST", headers: write(key, 0) })
    const sse = await send(h, "/events", { headers: { Accept: "text/event-stream", "Last-Event-ID": "1" } })
    expect(sse.headers.get("Content-Type")).toBe("text/event-stream")
    const text = await sse.text()
    expect(text.startsWith(`retry: ${HEARTBEAT_MS}\n\n`)).toBe(true)
    expect([...text.matchAll(/^id: (\d+)$/gm)].map((m) => Number(m[1]))).toEqual([2, 3])
    expect(text).toContain("event: operation.changed\n")
    const cursor = await send(h, "/events?after=2", { headers: { Accept: "text/event-stream", "Last-Event-ID": "0" } })
    expect([...(await cursor.text()).matchAll(/^id: (\d+)$/gm)].map((m) => Number(m[1]))).toEqual([3])
    const line = lines.get("orchard-press/main")!
    lines.set("orchard-press/main", { ...line, log: prune(line.log, NOW + RETENTION_MS + 1) })
    expect((await send(h, "/events?after=1")).status).toBe(410)
    expect(SSE_HEARTBEAT).toBe(": heartbeat\n\n")
    const event = line.log.events[0]!.event
    expect(sseFrame(event)).toBe(`id: 1\nevent: operation.changed\ndata: ${JSON.stringify(event)}\n\n`)
  })
})

describe("signed outbound webhooks", () => {
  const secret = "whsec_test"
  const node = (key: string, message: string) => createHmac("sha256", key).update(message).digest("hex")

  it("computes HMAC-SHA256 exactly as node:crypto does, for short, long and non-ASCII keys", () => {
    for (const key of [secret, "k".repeat(64), "k".repeat(200), "clé-秘密", ""]) {
      for (const message of ["", "hello", "x".repeat(1000), "naïve ☃"]) {
        expect(hmacSha256(key, message)).toBe(node(key, message))
      }
    }
  })

  it("signs the timestamp, delivery id and raw body, and verifies within ±300 s", () => {
    const at = 1_767_100_000
    const header = sign(secret, at, "dlv_1", "{}")
    expect(header).toBe(`v1=${node(secret, signedPayload(at, "dlv_1", "{}"))}`)
    const received = { header, timestamp: String(at), deliveryId: "dlv_1", rawBody: "{}" }
    expect(verify(secret, received, at + TOLERANCE_SECONDS)).toEqual({ ok: true })
    expect(verify(secret, received, at - TOLERANCE_SECONDS)).toEqual({ ok: true })
    expect(verify(secret, received, at + TOLERANCE_SECONDS + 1)).toEqual({ ok: false, reason: "expired" })
    expect(verify(secret, { ...received, rawBody: "{ }" }, at)).toEqual({ ok: false, reason: "mismatch" })
    expect(verify("other", received, at)).toEqual({ ok: false, reason: "mismatch" })
    expect(verify(secret, { ...received, header: `v1=${"0".repeat(64)}, ${header}` }, at)).toEqual({ ok: true })
    expect(verify(secret, { ...received, header: `${header}00` }, at)).toEqual({ ok: false, reason: "mismatch" })
    for (
      const broken of [
        { ...received, header: null },
        { ...received, timestamp: null },
        { ...received, deliveryId: null },
        { ...received, timestamp: "soon" },
        { ...received, header: "v0=abc" }
      ]
    ) {
      expect(verify(secret, broken, at)).toEqual({ ok: false, reason: "malformed" })
    }
  })

  it("builds a signed delivery of the event JSON", async () => {
    const { client, backend } = local()
    await client.sync({ key: "s", rev: 0 })
    const event = backend.store().log.events[0]!.event
    const sent = delivery(secret, event, "dlv_9", 1_767_100_000)
    expect(JSON.parse(sent.body)).toEqual(event)
    expect(sent.headers).toMatchObject({
      "Content-Type": "application/json",
      "Smithers-Event": "operation.changed",
      "Smithers-Delivery": "dlv_9",
      "Smithers-Timestamp": "1767100000"
    })
    expect(verify(secret, {
      header: sent.headers[SIGNATURE_HEADER]!,
      timestamp: sent.headers["Smithers-Timestamp"]!,
      deliveryId: "dlv_9",
      rawBody: sent.body
    }, 1_767_100_010)).toEqual({ ok: true })
  })

  it("retries on timeouts, 408, 429 and 5xx on schedule, then parks", () => {
    expect(DELIVERY_TIMEOUT_MS).toBe(10_000)
    expect(afterAttempt(1, 204)).toEqual({ kind: "done" })
    expect([null, 408, 429, 500, 503].map((status) => afterAttempt(1, status))).toEqual(
      Array.from({ length: 5 }, () => ({ kind: "retry", afterMs: 60_000 }))
    )
    expect(RETRY_SCHEDULE_MS.map((_, i) => afterAttempt(i + 1, 502))).toEqual(
      [60_000, 300_000, 1_800_000, 7_200_000, 43_200_000].map((afterMs) => ({ kind: "retry", afterMs }))
    )
    expect(afterAttempt(6, 502)).toEqual({ kind: "park" })
    expect(afterAttempt(1, 301)).toEqual({ kind: "park" })
    expect(afterAttempt(1, 404)).toEqual({ kind: "park" })
    expect(afterAttempt(1, 199)).toEqual({ kind: "park" })
  })
})
