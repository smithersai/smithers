/**
 * The local host's Layer 1 store: SQLite under the host's state directory
 * (never in a checkout) in the `l1_*` namespace alone, beside immutable
 * content-addressed blobs.
 *
 * A blob is published atomically: written to a temporary file, read back and
 * verified by length and SHA-256, renamed into place, then recorded. A line
 * step commits in one transaction: the step, the line's new head, its outbox
 * and the projections of its proofs, incidents and cache records. A crash at
 * any boundary leaves either the previous commit or the new one; a replayed
 * commit of an already committed step is a no-op, and an interrupted effect
 * stays `unknown` until it is settled.
 *
 * @since 1.0.0
 */

import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { createHash, randomUUID } from "node:crypto"
import * as Fs from "node:fs"
import * as Path from "node:path"
import { DatabaseSync } from "node:sqlite"
import type { Requested, State as StateType } from "../chain/index.ts"
import { canonicalJson, decodeStrict, Demand, State, stateDigest } from "../chain/index.ts"
import { type Committed, Journal, JournalError, type JournalShape } from "../ports/index.ts"

/**
 * Every Layer 1 table. Layer 1 never reads or joins a table outside this namespace.
 *
 * @category constants
 * @since 1.0.0
 */
export const TABLES = [
  "l1_line",
  "l1_step",
  "l1_blob",
  "l1_effect",
  "l1_proof",
  "l1_uses",
  "l1_incident",
  "l1_cache_lookup",
  "l1_cache_signal",
  "l1_cache_silence",
  "l1_cache_improvement",
  "l1_outbox"
] as const

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;
CREATE TABLE IF NOT EXISTS l1_blob (digest TEXT PRIMARY KEY, bytes INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS l1_line (lineage TEXT PRIMARY KEY, digest TEXT NOT NULL, blob TEXT NOT NULL,
  seq INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS l1_step (lineage TEXT NOT NULL, seq INTEGER NOT NULL, before TEXT NOT NULL,
  after TEXT NOT NULL, verdict TEXT, decision TEXT, facts TEXT NOT NULL, PRIMARY KEY (lineage, seq));
CREATE TABLE IF NOT EXISTS l1_outbox (lineage TEXT NOT NULL, key TEXT NOT NULL, seq INTEGER NOT NULL,
  ordinal INTEGER NOT NULL, demand TEXT NOT NULL, acked INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (lineage, key));
CREATE TABLE IF NOT EXISTS l1_effect (lineage TEXT NOT NULL, key TEXT NOT NULL, status TEXT NOT NULL,
  result TEXT, PRIMARY KEY (lineage, key));
CREATE TABLE IF NOT EXISTS l1_proof (id TEXT NOT NULL, lineage TEXT NOT NULL, oid TEXT NOT NULL,
  epoch INTEGER NOT NULL, revoked INTEGER NOT NULL, PRIMARY KEY (lineage, id));
CREATE TABLE IF NOT EXISTS l1_uses (lineage TEXT NOT NULL, proof TEXT NOT NULL, key TEXT NOT NULL,
  PRIMARY KEY (lineage, proof, key));
CREATE TABLE IF NOT EXISTS l1_incident (id TEXT NOT NULL, lineage TEXT NOT NULL, trigger TEXT NOT NULL,
  status TEXT NOT NULL, record TEXT NOT NULL, PRIMARY KEY (lineage, id));
CREATE TABLE IF NOT EXISTS l1_cache_lookup (id TEXT NOT NULL, lineage TEXT NOT NULL, oid TEXT NOT NULL,
  outcome TEXT NOT NULL, record TEXT NOT NULL, PRIMARY KEY (lineage, id));
CREATE TABLE IF NOT EXISTS l1_cache_signal (id TEXT NOT NULL, lineage TEXT NOT NULL, severity TEXT NOT NULL,
  record TEXT NOT NULL, PRIMARY KEY (lineage, id));
CREATE TABLE IF NOT EXISTS l1_cache_silence (id TEXT NOT NULL, lineage TEXT NOT NULL, record TEXT NOT NULL,
  PRIMARY KEY (lineage, id));
CREATE TABLE IF NOT EXISTS l1_cache_improvement (id TEXT NOT NULL, lineage TEXT NOT NULL, status TEXT NOT NULL,
  record TEXT NOT NULL, PRIMARY KEY (lineage, id));
`

/**
 * Why the store could not read or write.
 *
 * @category errors
 * @since 1.0.0
 */
export class StateError extends Data.TaggedError("StateError")<{
  readonly reason: "corrupt_write" | "io"
  readonly detail: string
}> {}

/**
 * Where an effect keyed by a join key stands: never attempted, attempted without a known result, or settled.
 *
 * @category models
 * @since 1.0.0
 */
export type EffectStatus =
  | { readonly status: "new" }
  | { readonly status: "unknown" }
  | { readonly status: "settled"; readonly result: string }

/**
 * The local Layer 1 store.
 *
 * @category models
 * @since 1.0.0
 */
export interface StateStore {
  readonly db: DatabaseSync
  readonly directory: string
  readonly journal: JournalShape
  /** Publish bytes atomically and answer their SHA-256. */
  readonly putBlob: (bytes: Uint8Array) => Effect.Effect<string, StateError>
  /** The verified bytes of a blob, or `null` when it is missing or corrupt (a corrupt file is removed). */
  readonly getBlob: (digest: string) => Effect.Effect<Uint8Array | null>
  /** Claim an effect before attempting it; a second claim answers `unknown` until it is settled. */
  readonly claimEffect: (lineage: string, key: string) => Effect.Effect<EffectStatus>
  /** Record the result of a claimed effect; the first settlement wins. */
  readonly settleEffect: (lineage: string, key: string, result: string) => Effect.Effect<void>
  /** Remove temporary files and drop every blob whose bytes no longer verify. */
  readonly recover: () => Effect.Effect<{ readonly temporaries: number; readonly dropped: ReadonlyArray<string> }>
  /** Forget a line's derived state so the host rebuilds it from Git; its step history stays. */
  readonly forget: (lineage: string) => Effect.Effect<void>
  readonly close: () => void
}

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex")

const decodeState = decodeStrict(State)
const decodeDemand = decodeStrict(Demand)

const text = (value: unknown): string => canonicalJson(value)

const projectSql = {
  proof: "INSERT INTO l1_proof VALUES (?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET revoked = excluded.revoked",
  uses: "INSERT OR IGNORE INTO l1_uses VALUES (?, ?, ?)",
  incident: "INSERT INTO l1_incident VALUES (?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET status = excluded.status, " +
    "record = excluded.record",
  lookup: "INSERT OR IGNORE INTO l1_cache_lookup VALUES (?, ?, ?, ?, ?)",
  signal: "INSERT OR IGNORE INTO l1_cache_signal VALUES (?, ?, ?, ?)",
  silence: "INSERT INTO l1_cache_silence VALUES (?, ?, ?)",
  improvement: "INSERT INTO l1_cache_improvement VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET " +
    "status = excluded.status, record = excluded.record"
} as const

// Project what a committed state says into the queryable l1 tables, inside the commit's transaction.
const project = (db: DatabaseSync, lineage: string, state: StateType): void => {
  const revoked = new Set(state.revoked)
  for (const proof of state.proofs) {
    db.prepare(projectSql.proof).run(proof.id, lineage, proof.oid, proof.epoch, revoked.has(proof.id) ? 1 : 0)
    for (const key of proof.keys) db.prepare(projectSql.uses).run(lineage, proof.id, key)
  }
  for (const closed of state.closed) {
    db.prepare(projectSql.incident).run(closed.id, lineage, closed.trigger, closed.outcome, text(closed))
  }
  const open = state.incident
  if (open !== null) db.prepare(projectSql.incident).run(open.id, lineage, open.trigger, open.phase, text(open))
  for (const { id, record } of state.cache.ledger) {
    db.prepare(projectSql.lookup).run(id, lineage, record.oid, record.actualOutcome, text(record))
    if (record.signal !== undefined) {
      db.prepare(projectSql.signal).run(id, lineage, record.signal.severity, text(record.signal))
    }
  }
  db.prepare("DELETE FROM l1_cache_silence WHERE lineage = ?").run(lineage)
  for (const rule of state.cache.silences) db.prepare(projectSql.silence).run(rule.id, lineage, text(rule))
  for (const found of state.cache.cases) {
    db.prepare(projectSql.improvement).run(found.id, lineage, found.status, text(found))
  }
}

const inTransaction = <A>(db: DatabaseSync, body: () => A): A => {
  db.exec("BEGIN IMMEDIATE")
  try {
    const result = body()
    db.exec("COMMIT")
    return result
  } catch (error) {
    db.exec("ROLLBACK")
    throw error
  }
}

class Conflict extends Error {}

/**
 * The store's one write seam: how a temporary blob file receives its bytes (a torn write is read back and refused).
 *
 * @category models
 * @since 1.0.0
 */
export interface StoreOptions {
  readonly write?: (handle: number, bytes: Uint8Array) => void
}

/**
 * Open (or create) the store under `directory`.
 *
 * @category constructors
 * @since 1.0.0
 * @throws {never}
 */
export const openState = (directory: string, options: StoreOptions = {}): Effect.Effect<StateStore, StateError> =>
  Effect.try({
    try: () => {
      Fs.mkdirSync(Path.join(directory, "blobs", "tmp"), { recursive: true })
      const db = new DatabaseSync(Path.join(directory, "l1.sqlite"))
      db.exec(SCHEMA)
      return makeStore(directory, db, options.write ?? ((handle, bytes) => Fs.writeSync(handle, bytes)))
    },
    catch: (cause) => new StateError({ reason: "io", detail: String(cause) })
  })

const makeStore = (
  directory: string,
  db: DatabaseSync,
  write: (handle: number, bytes: Uint8Array) => void
): StateStore => {
  const blobs = Path.join(directory, "blobs")
  const blobPath = (digest: string) => Path.join(blobs, digest.slice(0, 2), digest)
  const verified = (digest: string): Uint8Array | null => {
    const file = blobPath(digest)
    if (!Fs.existsSync(file)) return null
    const bytes = Fs.readFileSync(file)
    if (sha256(bytes) === digest) return bytes
    Fs.rmSync(file, { force: true })
    return null
  }

  const putBlob = (bytes: Uint8Array) =>
    Effect.try({
      try: () => {
        const digest = sha256(bytes)
        if (verified(digest) === null) {
          const temporary = Path.join(blobs, "tmp", `${digest}.${randomUUID()}.tmp`)
          const handle = Fs.openSync(temporary, "wx", 0o444)
          try {
            write(handle, bytes)
            Fs.fsyncSync(handle)
          } finally {
            Fs.closeSync(handle)
          }
          const written = Fs.readFileSync(temporary)
          if (written.length !== bytes.length || sha256(written) !== digest) {
            Fs.rmSync(temporary, { force: true })
            throw new StateError({ reason: "corrupt_write", detail: digest })
          }
          Fs.mkdirSync(Path.dirname(blobPath(digest)), { recursive: true })
          Fs.renameSync(temporary, blobPath(digest))
        }
        db.prepare("INSERT OR IGNORE INTO l1_blob VALUES (?, ?)").run(digest, bytes.length)
        return digest
      },
      catch: (cause) => cause instanceof StateError ? cause : new StateError({ reason: "io", detail: String(cause) })
    })

  const lineRow = (lineage: string) =>
    db.prepare("SELECT digest, blob FROM l1_line WHERE lineage = ?").get(lineage) as
      | { readonly digest: string; readonly blob: string }
      | undefined

  // Only a line with no row is absent: a store that cannot be read is unavailable and bytes that do not decode to the
  // recorded digest are corrupt, never an empty line.
  const load = (lineage: string) =>
    Effect.gen(function*() {
      const unavailable = () => new JournalError({ reason: "unavailable", lineage })
      const row = yield* Effect.try({ try: () => lineRow(lineage), catch: unavailable })
      if (row === undefined) return null
      const bytes = yield* Effect.try({ try: () => verified(row.blob), catch: unavailable })
      const decoded = bytes === null ? { ok: false as const } : yield* Effect.try({
        try: () => decodeState(JSON.parse(new TextDecoder().decode(bytes))),
        catch: () => new JournalError({ reason: "corrupt", lineage })
      })
      if (!decoded.ok || stateDigest(decoded.value) !== row.digest) {
        return yield* new JournalError({ reason: "corrupt", lineage })
      }
      return decoded.value
    })

  const commit = (step: Committed) =>
    Effect.gen(function*() {
      const lineage = step.state.lineage
      const after = stateDigest(step.state)
      const blob = yield* Effect.mapError(
        putBlob(new TextEncoder().encode(text(step.state))),
        () => new JournalError({ reason: "unavailable", lineage })
      )
      yield* Effect.try({
        try: () =>
          inTransaction(db, () => {
            const current = lineRow(lineage)
            if (current !== undefined && current.digest !== step.before) {
              const replay = db.prepare("SELECT 1 AS found FROM l1_step WHERE lineage = ? AND before = ? AND after = ?")
                .get(lineage, step.before, after)
              if (current.digest === after && replay !== undefined) return
              throw new Conflict()
            }
            const { next } = db.prepare("SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM l1_step WHERE lineage = ?")
              .get(lineage) as { readonly next: number }
            db.prepare("INSERT INTO l1_step VALUES (?, ?, ?, ?, ?, ?, ?)").run(
              lineage,
              next,
              step.before,
              after,
              step.verdict === null ? null : text(step.verdict),
              step.decision === null ? null : text(step.decision),
              text(step.facts)
            )
            db.prepare(
              "INSERT INTO l1_line VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET digest = excluded.digest, " +
                "blob = excluded.blob, seq = excluded.seq"
            ).run(lineage, after, blob, next)
            step.requests.forEach((request, ordinal) => {
              db.prepare("INSERT OR IGNORE INTO l1_outbox (lineage, key, seq, ordinal, demand) VALUES (?, ?, ?, ?, ?)")
                .run(lineage, request.key, next, ordinal, text(request.demand))
            })
            project(db, lineage, step.state)
          }),
        catch: (cause) => new JournalError({ reason: cause instanceof Conflict ? "conflict" : "unavailable", lineage })
      })
    })

  const outbox = (lineage: string) =>
    Effect.sync(() =>
      (db.prepare("SELECT key, demand FROM l1_outbox WHERE lineage = ? AND acked = 0 ORDER BY seq, ordinal")
        .all(lineage) as unknown as ReadonlyArray<{ readonly key: string; readonly demand: string }>)
        .flatMap((row): ReadonlyArray<Requested> => {
          const decoded = decodeDemand(JSON.parse(row.demand))
          return decoded.ok ? [{ key: row.key, demand: decoded.value }] : []
        })
    )

  const acknowledge = (lineage: string, key: string) =>
    Effect.sync(() => {
      db.prepare("UPDATE l1_outbox SET acked = 1 WHERE lineage = ? AND key = ?").run(lineage, key)
    })

  const claimEffect = (lineage: string, key: string) =>
    Effect.sync((): EffectStatus => {
      const row = db.prepare("SELECT status, result FROM l1_effect WHERE lineage = ? AND key = ?").get(lineage, key) as
        | { readonly status: string; readonly result: string | null }
        | undefined
      if (row === undefined) {
        db.prepare("INSERT INTO l1_effect VALUES (?, ?, 'claimed', NULL)").run(lineage, key)
        return { status: "new" }
      }
      return row.result === null ? { status: "unknown" } : { status: "settled", result: row.result }
    })

  const settleEffect = (lineage: string, key: string, result: string) =>
    Effect.sync(() => {
      db.prepare("UPDATE l1_effect SET status = 'settled', result = ? WHERE lineage = ? AND key = ? AND result IS NULL")
        .run(result, lineage, key)
    })

  const recover = () =>
    Effect.sync(() => {
      const temporaries = Fs.readdirSync(Path.join(blobs, "tmp"))
      for (const name of temporaries) Fs.rmSync(Path.join(blobs, "tmp", name), { force: true })
      const dropped = (db.prepare("SELECT digest FROM l1_blob ORDER BY digest").all() as unknown as ReadonlyArray<
        { readonly digest: string }
      >)
        .map((row) => row.digest)
        .filter((digest) => verified(digest) === null)
      for (const digest of dropped) db.prepare("DELETE FROM l1_blob WHERE digest = ?").run(digest)
      return { temporaries: temporaries.length, dropped }
    })

  const forget = (lineage: string) =>
    Effect.sync(() => {
      inTransaction(db, () => {
        db.prepare("DELETE FROM l1_line WHERE lineage = ?").run(lineage)
        db.prepare("DELETE FROM l1_outbox WHERE lineage = ?").run(lineage)
      })
    })

  return {
    db,
    directory,
    journal: { load, commit, outbox, acknowledge },
    putBlob,
    getBlob: (digest) => Effect.sync(() => verified(digest)),
    claimEffect,
    settleEffect,
    recover,
    forget,
    close: () => db.close()
  }
}

/**
 * The journal port over a store.
 *
 * @category layers
 * @since 1.0.0
 * @throws {never}
 */
export const layerJournal = (store: StateStore): Layer.Layer<Journal> => Layer.succeed(Journal, store.journal)
