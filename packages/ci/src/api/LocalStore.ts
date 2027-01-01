/**
 * The local host's Layer 2 store: the `l2_*` tables in SQLite under the host's state directory, never in a checkout.
 * It keeps a line's settings and attachment, every idempotent request with its operation, the event log, and the
 * host's own facts about the line (sync progress, blockers, which steps came from folding history).
 *
 * Every change of a line is written in one `BEGIN IMMEDIATE` transaction that first reads the line back, so two
 * processes on one line (a CLI and an MCP server) serialize on SQLite's lock and never write over each other.
 *
 * @since 1.0.0
 */

import * as Fs from "node:fs"
import * as Path from "node:path"
import { DatabaseSync } from "node:sqlite"
import type { CacheSilenceRule, Incident } from "../chain/index.ts"
import type { SilenceMeta } from "../factory/CacheControl.ts"
import { IDEMPOTENCY_TTL_MS } from "../factory/Commands.ts"
import { emptyLog, type EventLog } from "../factory/Events.ts"
import { initialSettings, type SettingsRecord } from "../factory/Preferences.ts"
import { L2_DDL } from "../factory/Schema.ts"
import type { Event, Issue, Operation, Proof, Status } from "./Wire.ts"

/**
 * The local host's own facts about a line.
 *
 * @category models
 * @since 1.0.0
 */
export interface HostFacts {
  readonly sync: Status["sync"]
  readonly blockers: ReadonlyArray<Issue>
  /** When each revision's decision was recorded, and whether it came from folding history at attach. */
  readonly decided: ReadonlyArray<{ readonly oid: string; readonly at: number; readonly history: boolean }>
  readonly updatedAt: number
  /** The background jobs a process runs: an operation whose process is gone is settled `unknown` on open. */
  readonly jobs: ReadonlyArray<{ readonly operation: string; readonly pid: number }>
  /** The last seen record of every incident, so a closed one still shows its spine and probes. */
  readonly incidents: ReadonlyArray<{ readonly incident: Incident; readonly epoch: number; readonly at: number }>
  /** Every silence Layer 1 made and its wall-clock record, kept after Layer 1 drops the rule. */
  readonly silences: ReadonlyArray<{ readonly rule: CacheSilenceRule; readonly meta: SilenceMeta }>
  /** When each cache signal was first seen, by ledger id. */
  readonly signals: ReadonlyArray<{ readonly id: string; readonly at: number }>
}

/**
 * One terminal row of a measurement, as Smithers build answered it.
 *
 * @category models
 * @since 1.0.0
 */
export interface MeasuredRow {
  readonly unit: string
  readonly status: "passed_fresh" | "reused" | "failed" | "skipped" | "cancelled"
  readonly attempt: string
  readonly tries: ReadonlyArray<"pass" | "fail" | "infra">
  readonly failure: string | null
}

/**
 * One measurement of one revision: its proof summary, its rows, and whether the proof was complete for the line.
 *
 * @category models
 * @since 1.0.0
 */
export interface Measurement {
  readonly oid: string
  readonly proof: Proof
  readonly rows: ReadonlyArray<MeasuredRow>
  readonly complete: boolean
  readonly at: number
}

/**
 * One idempotent request and the operation it made.
 *
 * @category models
 * @since 1.0.0
 */
export interface RequestRow {
  readonly principal: string
  readonly key: string
  readonly body: string
  readonly operation: Operation
  readonly at: number
}

/**
 * Everything the store keeps for one line.
 *
 * @category models
 * @since 1.0.0
 */
export interface LineRecord {
  readonly settings: SettingsRecord
  readonly attachedAt: number | null
  readonly detachedAt: number | null
  readonly requests: ReadonlyArray<RequestRow>
  readonly log: EventLog
  readonly facts: HostFacts
}

/**
 * The facts of a line the host has not synced yet.
 *
 * @category constructors
 * @since 1.0.0
 */
export const emptyFacts = (at: number): HostFacts => ({
  sync: { done: 0, total: null, boundary: null, gap: 0 },
  blockers: [],
  decided: [],
  updatedAt: at,
  jobs: [],
  incidents: [],
  silences: [],
  signals: []
})

const LOCAL_DDL = `CREATE TABLE IF NOT EXISTS l2_factory_local (
  repo TEXT NOT NULL,
  line TEXT NOT NULL,
  facts TEXT NOT NULL,
  PRIMARY KEY (repo, line)
)`

const MEASUREMENT_DDL = `CREATE TABLE IF NOT EXISTS l2_factory_measurement (
  repo TEXT NOT NULL,
  line TEXT NOT NULL,
  proof_id TEXT NOT NULL,
  oid TEXT NOT NULL,
  at INTEGER NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY (repo, line, proof_id)
)`

/**
 * The local Layer 2 store.
 *
 * @category models
 * @since 1.0.0
 */
export interface LocalStore {
  readonly db: DatabaseSync
  /** Read the line, run `change` over it and write what it answers, in one transaction. */
  readonly update: <A>(change: (record: LineRecord) => { readonly record: LineRecord; readonly result: A }) => A
  readonly read: () => LineRecord
  /** Keep one measurement; measuring the same proof again keeps the first record. */
  readonly measured: (measurement: Measurement) => void
  /** Every measurement of the line, oldest first. */
  readonly measurements: () => ReadonlyArray<Measurement>
  readonly close: () => void
}

type Row = Readonly<Record<string, unknown>>

const json = (value: unknown): string => JSON.stringify(value)

/**
 * The schema version this release writes into the store's `PRAGMA user_version`. A store with no version was written
 * before versions were stamped and has this schema; it is stamped on open.
 *
 * @category constants
 * @since 1.0.0
 */
export const LOCAL_STORE_VERSION = 1

/**
 * The store was written by a newer release. It is left untouched, never opened.
 *
 * @category errors
 * @since 1.0.0
 */
export class LocalStoreVersionError extends Error {
  readonly _tag = "LocalStoreVersionError"
  readonly file: string
  readonly found: number
  readonly supported: number
  constructor(file: string, found: number, supported: number) {
    super(
      `The factory store ${file} has schema version ${found}, newer than version ${supported} this release reads. ` +
        "Upgrade smithers-ci to open it."
    )
    this.name = "LocalStoreVersionError"
    this.file = file
    this.found = found
    this.supported = supported
  }
}

/**
 * Open (or create) the store for one line under `directory`.
 *
 * @category constructors
 * @since 1.0.0
 * @throws {LocalStoreVersionError} when a newer release wrote the store; the file is left as it was.
 * @throws {Error} when the database cannot be opened.
 */
export const openLocalStore = (directory: string, repo: string, line: string, now: () => number): LocalStore => {
  Fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
  const file = Path.join(directory, "l2.sqlite")
  const db = new DatabaseSync(file)
  // Read the version before any pragma or DDL writes to the file.
  const found = Number((db.prepare("PRAGMA user_version").get() as Row)["user_version"])
  if (found > LOCAL_STORE_VERSION) {
    db.close()
    throw new LocalStoreVersionError(file, found, LOCAL_STORE_VERSION)
  }
  db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 10000; PRAGMA foreign_keys = ON;")
  for (const statement of [...L2_DDL, LOCAL_DDL, MEASUREMENT_DDL]) db.exec(statement)
  if (found < LOCAL_STORE_VERSION) db.exec(`PRAGMA user_version = ${LOCAL_STORE_VERSION}`)

  const read = (): LineRecord => {
    const row = db.prepare("SELECT * FROM l2_factory_line WHERE repo = ? AND line = ?").get(repo, line) as
      | Row
      | undefined
    const settings: SettingsRecord = row === undefined
      ? initialSettings()
      : { ...JSON.parse(String(row["settings"])), hint: row["hint"] ?? null, rev: Number(row["rev"]) }
    const requests = (db.prepare(
      "SELECT principal, idempotency_key, body_digest, operation, created_at FROM l2_factory_request " +
        "WHERE repo = ? AND line = ? ORDER BY created_at, rowid"
    ).all(repo, line) as ReadonlyArray<Row>).map((r): RequestRow => ({
      principal: String(r["principal"]),
      key: String(r["idempotency_key"]),
      body: String(r["body_digest"]),
      operation: JSON.parse(String(r["operation"])) as Operation,
      at: Number(r["created_at"])
    }))
    const events = (db.prepare("SELECT body, at FROM l2_factory_event WHERE repo = ? AND line = ? ORDER BY seq")
      .all(repo, line) as ReadonlyArray<Row>).map((r) => ({
        event: JSON.parse(String(r["body"])) as Event,
        atMs: Number(r["at"])
      }))
    const log: EventLog = events.length === 0
      ? emptyLog()
      : { seq: events.at(-1)!.event.seq, floor: events[0]!.event.seq - 1, events }
    const local = db.prepare("SELECT facts FROM l2_factory_local WHERE repo = ? AND line = ?").get(repo, line) as
      | Row
      | undefined
    return {
      settings,
      attachedAt: row === undefined ? null : Number(row["attached_at"]),
      detachedAt: row === undefined || row["detached_at"] === null ? null : Number(row["detached_at"]),
      requests,
      log,
      facts: local === undefined
        ? emptyFacts(now())
        : { ...emptyFacts(now()), ...JSON.parse(String(local["facts"])) as Partial<HostFacts> }
    }
  }

  const write = (before: LineRecord, after: LineRecord): void => {
    const { hint, rev, ...preferences } = after.settings
    const attachedAt = after.attachedAt ?? now()
    db.prepare(
      "INSERT INTO l2_factory_line (repo, line, rev, settings, hint, attached_at, detached_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (repo, line) DO UPDATE SET rev = excluded.rev, " +
        "settings = excluded.settings, hint = excluded.hint, attached_at = excluded.attached_at, " +
        "detached_at = excluded.detached_at"
    ).run(repo, line, rev, json(preferences), hint, attachedAt, after.detachedAt)
    const known = new Map(before.requests.map((r) => [r.operation.id, json(r.operation)]))
    for (const request of after.requests) {
      if (known.get(request.operation.id) === json(request.operation)) continue
      // A key reused after its idempotency window names a new operation: its expired request is retired in this same
      // transaction, so the new one never collides with it and a live one is never touched.
      db.prepare(
        "DELETE FROM l2_factory_request WHERE principal = ? AND repo = ? AND line = ? AND idempotency_key = ? " +
          "AND operation_id <> ? AND created_at <= ?"
      ).run(request.principal, repo, line, request.key, request.operation.id, request.at - IDEMPOTENCY_TTL_MS)
      db.prepare(
        "INSERT INTO l2_factory_request (principal, repo, line, idempotency_key, body_digest, operation_id, " +
          "operation, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (repo, line, operation_id) " +
          "DO UPDATE SET operation = excluded.operation"
      ).run(
        request.principal,
        repo,
        line,
        request.key,
        request.body,
        request.operation.id,
        json(request.operation),
        request.at
      )
    }
    for (const { event, atMs } of after.log.events) {
      if (event.seq <= before.log.seq) continue
      db.prepare("INSERT INTO l2_factory_event (repo, line, seq, type, body, at) VALUES (?, ?, ?, ?, ?, ?)")
        .run(repo, line, event.seq, event.type, json(event), atMs)
    }
    if (after.log.floor > before.log.floor) {
      db.prepare("DELETE FROM l2_factory_event WHERE repo = ? AND line = ? AND seq <= ?").run(
        repo,
        line,
        after.log.floor
      )
    }
    db.prepare(
      "INSERT INTO l2_factory_local (repo, line, facts) VALUES (?, ?, ?) ON CONFLICT (repo, line) DO UPDATE " +
        "SET facts = excluded.facts"
    ).run(repo, line, json(after.facts))
  }

  const update = <A>(change: (record: LineRecord) => { readonly record: LineRecord; readonly result: A }): A => {
    db.exec("BEGIN IMMEDIATE")
    try {
      const before = read()
      const { record, result } = change(before)
      if (record !== before) write(before, record)
      db.exec("COMMIT")
      return result
    } catch (error) {
      db.exec("ROLLBACK")
      throw error
    }
  }

  const measured = (measurement: Measurement): void => {
    db.prepare("INSERT OR IGNORE INTO l2_factory_measurement VALUES (?, ?, ?, ?, ?, ?)").run(
      repo,
      line,
      measurement.proof.id,
      measurement.oid,
      measurement.at,
      json(measurement)
    )
  }

  const measurements = (): ReadonlyArray<Measurement> =>
    (db.prepare("SELECT body FROM l2_factory_measurement WHERE repo = ? AND line = ? ORDER BY at, rowid")
      .all(repo, line) as ReadonlyArray<Row>).map((row) => JSON.parse(String(row["body"])) as Measurement)

  return { db, update, read, measured, measurements, close: () => db.close() }
}
