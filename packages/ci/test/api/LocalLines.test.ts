/**
 * Two lines of one host share one Layer 2 SQLite file. Each line's operations keep their own ids and request records:
 * no write of one line reaches another's, and an idempotency key replays its own line's operation.
 */
import * as Fs from "node:fs"
import * as Path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { describe, expect, it } from "vitest"
import { type LineRecord, openLocalStore } from "../../src/api/LocalStore.ts"
import type { Operation } from "../../src/api/Wire.ts"
import { canonicalDigest } from "../../src/chain/index.ts"
import { execute, IDEMPOTENCY_TTL_MS, type LineStore, type Principal } from "../../src/factory/Commands.ts"
import { initialSettings } from "../../src/factory/Preferences.ts"
import { L2_DDL } from "../../src/factory/Schema.ts"
import { temp } from "../execution/host.ts"
import { NOW, status, view } from "./fixtures.ts"

const REPO = "orchard-press"
const OID = "a".repeat(40)
const owner: Principal = { id: "will", scopes: ["read", "attach", "run", "queue", "manage", "repair"] }

const storeOf = (record: LineRecord, line: string): LineStore => ({
  settings: record.settings,
  view: { ...view, status: { ...status, repo: REPO, line } },
  log: record.log,
  requests: record.requests.map((r) => ({
    principal: r.principal,
    key: r.key,
    body: r.body,
    operation: r.operation.id,
    at: r.at
  })),
  operations: record.requests.map((r) => r.operation)
})

const recordOf = (record: LineRecord, store: LineStore): LineRecord => ({
  ...record,
  settings: store.settings,
  log: store.log,
  requests: store.requests.map((r) => ({
    principal: r.principal,
    key: r.key,
    body: r.body,
    at: r.at,
    operation: store.operations.find((o) => o.id === r.operation)!
  }))
})

/** Run one method on `line` of the host at `directory`, in one transaction of the real store. */
const call = (
  directory: string,
  line: string,
  name: "attach" | "verify" | "operation",
  input: object,
  at = NOW
) => {
  const l2 = openLocalStore(directory, REPO, line, () => at)
  try {
    return l2.update((record) => {
      const before = storeOf(record, line)
      const result = execute(before, owner, name, input, at, "r")
      if (!result.outcome.ok) throw new Error(result.outcome.error.message)
      const next = result.store === before ? record : recordOf(record, result.store)
      return { record: next, result: { value: result.outcome.value as Operation, replayed: result.outcome.replayed } }
    })
  } finally {
    l2.close()
  }
}

interface RequestEntry {
  readonly line: string
  readonly idempotency_key: string
  readonly operation_id: string
  readonly operation: string
}

const entries = (directory: string): ReadonlyArray<RequestEntry> => {
  const db = new DatabaseSync(Path.join(directory, "l2.sqlite"))
  try {
    return db.prepare(
      "SELECT line, idempotency_key, operation_id, operation FROM l2_factory_request ORDER BY line, rowid"
    ).all() as unknown as ReadonlyArray<RequestEntry>
  } finally {
    db.close()
  }
}

const prefixOf = (line: string) => `op_${canonicalDigest(["operation", REPO, line]).slice(0, 8)}`

describe("two lines of one host", () => {
  it("keep distinct operation ids and request records in one SQLite store", () => {
    const directory = temp("local-lines")
    const main = call(directory, "main", "attach", { key: "attach-main", rev: 0 })
    const other = call(directory, "other", "attach", { key: "attach-other", rev: 0 })
    expect([main.value.id, other.value.id]).toEqual([`${prefixOf("main")}_1`, `${prefixOf("other")}_1`])
    expect(main.value.id).not.toBe(other.value.id)
    expect([main.value.key, other.value.key]).toEqual(["attach-main", "attach-other"])

    const stored = entries(directory)
    expect(stored.map((e) => [e.line, e.idempotency_key, e.operation_id])).toEqual([
      ["main", "attach-main", main.value.id],
      ["other", "attach-other", other.value.id]
    ])
    expect(stored.map((e) => JSON.parse(e.operation) as Operation)).toEqual([main.value, other.value])

    // Replaying each key answers that line's own operation, never the other line's.
    const replayedMain = call(directory, "main", "attach", { key: "attach-main", rev: 0 })
    const replayedOther = call(directory, "other", "attach", { key: "attach-other", rev: 0 })
    expect([replayedMain, replayedOther]).toEqual([
      { value: main.value, replayed: true },
      { value: other.value, replayed: true }
    ])
    expect(call(directory, "main", "operation", { key: "attach-main" }).value).toEqual(main.value)
    expect(call(directory, "other", "operation", { key: "attach-other" }).value).toEqual(other.value)
    expect(call(directory, "other", "operation", { id: other.value.id }).value).toEqual(other.value)
    expect(() => call(directory, "other", "operation", { id: main.value.id })).toThrow("Not found.")
    expect(entries(directory)).toEqual(stored)
  })

  it("count each line's operations on their own, and settle one line without touching the other", () => {
    const directory = temp("local-lines")
    call(directory, "main", "attach", { key: "attach-main", rev: 0 })
    call(directory, "other", "attach", { key: "attach-other", rev: 0 })
    const verified = call(directory, "other", "verify", { key: "verify-other", rev: 0, oid: OID })
    const again = call(directory, "main", "verify", { key: "verify-main", rev: 0, oid: OID })
    expect([verified.value.id, again.value.id]).toEqual([`${prefixOf("other")}_2`, `${prefixOf("main")}_2`])

    // Settle the other line's operation through the same upsert a host uses.
    const l2 = openLocalStore(directory, REPO, "other", () => NOW)
    try {
      l2.update((record) => ({
        record: {
          ...record,
          requests: record.requests.map((r) =>
            r.operation.id === verified.value.id ? { ...r, operation: { ...r.operation, state: "done" as const } } : r
          )
        },
        result: undefined
      }))
    } finally {
      l2.close()
    }
    const stored = entries(directory)
    expect(stored.map((e) => [e.line, e.idempotency_key, (JSON.parse(e.operation) as Operation).state])).toEqual([
      ["main", "attach-main", "accepted"],
      ["main", "verify-main", "accepted"],
      ["other", "attach-other", "accepted"],
      ["other", "verify-other", "done"]
    ])
    expect(new Set(stored.map((e) => e.operation_id)).size).toBe(4)
  })

  it("keeps reading a store made before ids named their line, and never writes over its requests", () => {
    const directory = temp("local-lines")
    Fs.mkdirSync(directory, { recursive: true })
    const db = new DatabaseSync(Path.join(directory, "l2.sqlite"))
    const { hint: _hint, rev: _rev, ...preferences } = initialSettings()
    const legacy = L2_DDL.filter((statement) => !statement.startsWith("CREATE UNIQUE INDEX"))
      .map((statement) => statement.replace("operation_id TEXT NOT NULL,", "operation_id TEXT NOT NULL UNIQUE,"))
    for (const statement of legacy) db.exec(statement)
    const old: Operation = {
      id: "op_1",
      key: "attach-main",
      rev: 0,
      seq: 1,
      oid: null,
      state: "done",
      issue: null,
      proof: null,
      repair: null
    }
    db.prepare(
      "INSERT INTO l2_factory_line (repo, line, rev, settings, hint, attached_at, detached_at) VALUES (?, ?, 0, ?, " +
        "NULL, ?, NULL)"
    ).run(REPO, "main", JSON.stringify(preferences), NOW)
    db.prepare("INSERT INTO l2_factory_request VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(owner.id, REPO, "main", "attach-main", "digest", "op_1", JSON.stringify(old), NOW)
    db.close()

    const other = call(directory, "other", "attach", { key: "attach-other", rev: 0 })
    const main = call(directory, "main", "verify", { key: "verify-main", rev: 0, oid: OID })
    expect([other.value.id, main.value.id]).toEqual([`${prefixOf("other")}_1`, `${prefixOf("main")}_2`])
    expect(entries(directory).map((e) => [e.line, e.idempotency_key, e.operation_id])).toEqual([
      ["main", "attach-main", "op_1"],
      ["main", "verify-main", main.value.id],
      ["other", "attach-other", other.value.id]
    ])
    expect(call(directory, "main", "operation", { id: "op_1" }).value).toEqual(old)
  })

  it("retires a key's expired request when the key is reused, in the same transaction, and keeps live ones", () => {
    const directory = temp("l2-expiry")
    const first = call(directory, "main", "attach", { key: "k", rev: 0 })
    // Within the window the key replays its operation.
    expect(call(directory, "main", "attach", { key: "k", rev: 0 }, NOW + IDEMPOTENCY_TTL_MS - 1)).toEqual({
      value: first.value,
      replayed: true
    })
    // After it, the same key starts a new operation instead of failing on the expired request.
    const later = call(directory, "main", "verify", { key: "k", rev: 0, oid: OID }, NOW + IDEMPOTENCY_TTL_MS)
    expect(later.replayed).toBe(false)
    expect(later.value.id).not.toBe(first.value.id)
    const keyed = entries(directory).filter((entry) => entry.idempotency_key === "k")
    expect(keyed.map((entry) => entry.operation_id)).toEqual([later.value.id])
  })
})
