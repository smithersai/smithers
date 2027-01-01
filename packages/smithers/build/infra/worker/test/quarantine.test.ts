/**
 * Trust-scoped quarantine (ADR-05, C02, P26): a suspect key is fenced by a
 * durable tombstone before its row is deleted, so no read between the two
 * answers with it and a delayed old writer cannot resurrect it afterwards.
 */
import { createHash } from "node:crypto"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { makeActionCache } from "../D1ActionCache.ts"
import { type ActionCache, type ActionCachePublication, type ContentStore, createHandler } from "../protocol.ts"
import { makeTestDatabase, type TestDatabase } from "./d1.ts"

const publication = (result = "{\"exitOk\":true}"): ActionCachePublication => ({
  body: `{"result":${result}}`,
  resultJson: result,
  createdAtMs: 0,
  recordedRunId: null,
  recordedEventSeq: null
})

/** A legacy row that carries the journal provenance a fenced delete names. */
const legacyRow = (d1: TestDatabase, key: string, runId: string, eventSeq: number): void => {
  d1.sqlite.prepare(
    `INSERT INTO smithers_build_cache_entry
      (key_digest, entry_json, result_json, created_at_ms, recorded_run_id, recorded_event_seq)
      VALUES (?, ?, ?, ?, ?, ?)`
  ).run(key, "{\"result\":{\"poisoned\":true}}", "{\"poisoned\":true}", 0, runId, eventSeq)
}

const tombstones = (d1: TestDatabase): ReadonlyArray<string> =>
  (d1.sqlite.prepare("SELECT key_digest FROM smithers_build_cache_quarantine ORDER BY key_digest").all() as Array<{
    readonly key_digest: string
  }>).map((row) => row.key_digest)

describe("D1 action cache quarantine", () => {
  let d1: TestDatabase
  let cache: ActionCache
  const order: Array<string> = []
  let parked: { readonly release: () => void } | undefined
  let arrived: (() => void) | undefined
  let hold: string | undefined

  beforeEach(async () => {
    order.length = 0
    hold = undefined
    d1 = await makeTestDatabase({
      beforeQuery: (query) => {
        order.push(query.trim().split(/\s+/).slice(0, 3).join(" "))
        if (hold === undefined || !query.includes(hold)) return
        hold = undefined
        return new Promise<void>((resolve) => {
          parked = { release: resolve }
          arrived?.()
        })
      }
    })
    cache = makeActionCache(d1.database)
  })

  afterEach(() => d1.close())

  it("fences reads and writes of the key before its recorded row is deleted", async () => {
    legacyRow(d1, "ns-a/key", "run-poison", 7)
    expect(await cache.get("ns-a/key")).not.toBeNull()
    order.length = 0
    expect(await cache.quarantine!("ns-a/key", { runId: "run-poison", eventSeq: 7 })).toBe(true)
    // The tombstone statement runs before the conditional delete.
    expect(order).toEqual([
      "INSERT INTO smithers_build_cache_quarantine",
      "DELETE FROM smithers_build_cache_entry"
    ])
    expect(tombstones(d1)).toEqual(["ns-a/key"])
    expect(await cache.get("ns-a/key")).toBeNull()
  })

  it("answers no read with the suspect row while the delete is still pending", async () => {
    legacyRow(d1, "key", "run-poison", 7)
    hold = "DELETE FROM smithers_build_cache_entry"
    const delivered = new Promise<void>((resolve) => {
      arrived = resolve
    })
    const quarantining = cache.quarantine!("key", { runId: "run-poison", eventSeq: 7 })
    await delivered
    // The row is still in the table, but the tombstone already fences it.
    expect(d1.sqlite.prepare("SELECT count(*) AS n FROM smithers_build_cache_entry").get()).toEqual({ n: 1 })
    expect(await cache.get("key")).toBeNull()
    parked!.release()
    expect(await quarantining).toBe(true)
  })

  it("refuses a delayed old writer after the delete, fenced or not", async () => {
    legacyRow(d1, "key", "run-poison", 7)
    await cache.quarantine!("key", { runId: "run-poison", eventSeq: 7 })
    expect(await cache.put("key", publication("{\"poisoned\":true}"))).toBe("quarantined")
    expect(await cache.put("key", publication())).toBe("quarantined")
    d1.sqlite.prepare(
      "INSERT INTO smithers_build_cobuild_lease (cobuild_id, status, owner, expires_at_ms, updated_at_ms) VALUES (?, 'leased', ?, ?, 0)"
    ).run("c".repeat(64), "d".repeat(32), Number.MAX_SAFE_INTEGER)
    expect(
      await cache.put("key", { ...publication(), cobuildFence: { cobuildId: "c".repeat(64), owner: "d".repeat(32) } })
    ).toBe("quarantined")
    expect(d1.sqlite.prepare("SELECT count(*) AS n FROM smithers_build_cache_entry").get()).toEqual({ n: 0 })
    expect(await cache.get("key")).toBeNull()
  })

  it("keeps the key fenced when the recorded row is not the one the event named", async () => {
    legacyRow(d1, "key", "run-honest", 3)
    expect(await cache.quarantine!("key", { runId: "run-poison", eventSeq: 7 })).toBe(false)
    expect(d1.sqlite.prepare("SELECT count(*) AS n FROM smithers_build_cache_entry").get()).toEqual({ n: 1 })
    expect(await cache.get("key")).toBeNull()
    // A second quarantine of the same key is idempotent.
    expect(await cache.quarantine!("key", null)).toBe(true)
    expect(tombstones(d1)).toEqual(["key"])
  })

  it("fences only its own trust partition", async () => {
    expect(await cache.put("tenant-a/key", publication())).toBe("inserted")
    expect(await cache.put("tenant-b/key", publication())).toBe("inserted")
    await cache.quarantine!("tenant-a/key", null)
    expect(await cache.get("tenant-a/key")).toBeNull()
    expect(await cache.get("tenant-b/key")).toBe("{\"result\":{\"exitOk\":true}}")
    expect(await cache.put("tenant-b/key", publication())).toBe("identical")
    expect(await cache.put("tenant-b/other", publication())).toBe("inserted")
  })

  it("leaves unquarantined publication and deletion unchanged", async () => {
    expect(await cache.put("key", publication())).toBe("inserted")
    expect(await cache.put("key", publication())).toBe("identical")
    expect(await cache.put("key", publication("{\"other\":true}"))).toBe("conflict")
    expect(await cache.delete("key", null)).toBe(true)
    expect(await cache.put("key", publication())).toBe("inserted")
    expect(tombstones(d1)).toEqual([])
  })
})

describe("DELETE /ac/{key}?quarantine=1", () => {
  const contentStore: ContentStore = {
    get: async () => null,
    has: async () => false,
    put: async () => "inserted",
    presentDigests: async () => new Set()
  }
  let d1: TestDatabase
  let handler: ReturnType<typeof createHandler>
  const make = (actionCache: ActionCache) =>
    createHandler({
      actionCache,
      contentStore,
      readTokenHash: createHash("sha256").update("reader").digest("hex"),
      writeTokenHash: createHash("sha256").update("writer").digest("hex")
    })

  beforeEach(async () => {
    d1 = await makeTestDatabase()
    handler = make(makeActionCache(d1.database))
  })

  afterEach(() => d1.close())

  const send = (method: string, query = "", token = "writer", body?: unknown) =>
    handler(
      new Request(`https://cache.test/ac/key${query}`, {
        method,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
      })
    )

  it("quarantines before the conditional fenced delete and refuses the delayed writer with 410", async () => {
    legacyRow(d1, "key", "run-poison", 7)
    expect((await send("GET")).status).toBe(200)
    const response = await send("DELETE", "?recordedRunId=run-poison&recordedEventSeq=7&quarantine=1")
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ quarantined: true, deleted: true })
    expect((await send("GET")).status).toBe(404)
    const late = await send("PUT", "", "writer", { keyDigest: "key", result: { poisoned: true } })
    expect(late.status).toBe(410)
    expect(await late.json()).toMatchObject({ code: "KEY_QUARANTINED" })
    expect((await send("GET")).status).toBe(404)
  })

  it("reports a quarantine whose fence matched no row as fenced but not deleted", async () => {
    const response = await send("DELETE", "?quarantine=1")
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ quarantined: true, deleted: false })
    expect(tombstones(d1)).toEqual(["key"])
  })

  it("lets only the write credential quarantine", async () => {
    expect((await send("DELETE", "?quarantine=1", "reader")).status).toBe(403)
    expect((await send("DELETE", "?quarantine=1", "nobody")).status).toBe(401)
    expect(tombstones(d1)).toEqual([])
  })

  it("refuses a malformed or repeated quarantine parameter before touching the store", async () => {
    for (const query of ["?quarantine=0", "?quarantine=true", "?quarantine=1&quarantine=1", "?quarantine="]) {
      const response = await send("DELETE", query)
      expect(response.status, query).toBe(400)
      expect(await response.json()).toEqual({ error: "quarantine must be supplied once, as 1" })
    }
    expect(tombstones(d1)).toEqual([])
    // The quarantine still takes the delete fence's own validation.
    expect((await send("DELETE", "?quarantine=1&recordedRunId=run")).status).toBe(400)
    expect(tombstones(d1)).toEqual([])
  })

  it("refuses quarantine on a store that cannot fence, and keeps the bare delete", async () => {
    const plain = makeActionCache(d1.database)
    const { quarantine: _dropped, ...withoutQuarantine } = plain
    handler = make(withoutQuarantine)
    const refused = await send("DELETE", "?quarantine=1")
    expect(refused.status).toBe(501)
    expect(await refused.json()).toMatchObject({ code: "QUARANTINE_UNSUPPORTED" })
    expect((await send("DELETE")).status).toBe(404)
  })

  it("attributes an invalid quarantine outcome to actionCache.quarantine, never to a bare delete", async () => {
    const plain = makeActionCache(d1.database)
    const answering = (outcome: unknown) =>
      make({
        ...plain,
        delete: async () => outcome as boolean,
        quarantine: async () => outcome as boolean
      })
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined)
    try {
      handler = answering("yes")
      expect((await send("DELETE", "?quarantine=1")).status).toBe(503)
      expect((await send("DELETE")).status).toBe(503)
      expect(error.mock.calls.map((call) => String(call[0]))).toEqual([
        "smithers build cache: request failed (name=CacheFailure code=AC_QUARANTINE_INVALID operation=actionCache.quarantine)",
        "smithers build cache: request failed (name=CacheFailure code=AC_DELETION_INVALID operation=actionCache.delete)"
      ])
      // A quarantine whose store fails is attributed to the quarantine too.
      error.mockClear()
      handler = make({ ...plain, quarantine: () => Promise.reject(Object.assign(new Error("secret"), { code: "EIO" })) })
      expect((await send("DELETE", "?quarantine=1")).status).toBe(503)
      expect(error.mock.calls.map((call) => String(call[0]))).toEqual([
        "smithers build cache: request failed (name=CacheFailure code=DEPENDENCY_FAILED operation=actionCache.quarantine cause1.code=EIO)"
      ])
    } finally {
      error.mockRestore()
    }
  })

  it("refuses a quarantine member that is not a method when the handler is built", () => {
    const plain = makeActionCache(d1.database)
    expect(() => make({ ...plain, quarantine: 42 } as unknown as ActionCache)).toThrow(
      "actionCache.quarantine must be a data method"
    )
  })
})
