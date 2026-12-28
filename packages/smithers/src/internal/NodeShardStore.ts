/** The SQLite file one local node keeps its shard in.
 * @since 1.0.0
 */

import type { Core } from "@smthrs/app-core"
import { ShardClient, type ShardProtocol, type ShardServer } from "@smthrs/sync"
import { Effect } from "effect"
import { DatabaseSync } from "node:sqlite"
import * as CliError from "../CliError.ts"

/** A flow run the authority committed, as its append answered it.
 * @private
 * @since 1.0.0
 */
export type AuthorityRun = Core.Requested & { readonly position: ShardProtocol.ShardPosition }

/** What a file is opened as: it belongs to one shard, node and mode, and a replica's to one hub.
 * @private
 * @since 1.0.0
 */
export interface Identity {
  readonly shard: string
  readonly node: string
  /** The hub a replica follows; `null` for an authority. */
  readonly hubOrigin: string | null
}

/** The part of a node's state that stays small: everything that grows is a row of its own table. */
interface Data {
  readonly shard: string
  readonly node: string
  readonly mode: "authority" | "replica"
  readonly head: ShardServer.Head
  readonly client: ShardClient.ClientState
}

/** A file written before entries, receipts and runs had tables: all of them in the one state document. */
interface Whole extends Data {
  readonly entries?: ReadonlyArray<ShardProtocol.Entry>
  readonly receipts?: Readonly<Record<string, ShardServer.Receipt>>
  readonly authorityRuns?: Readonly<Record<string, AuthorityRun>>
}

/**
 * One node's shard on disk: the sequencer's store, the hub client's, and the runs an authority committed.
 *
 * @category models
 * @since 1.0.0
 */
export interface NodeShardStore {
  readonly server: ShardServer.ShardStore
  readonly client: ShardClient.ClientStore
  readonly clientState: () => ShardClient.ClientState
  /** Makes a delivery from the hub the file's history, in one transaction. */
  readonly apply: (delivery: ShardClient.Delivery) => void
  readonly run: (key: ShardProtocol.CommandKey) => AuthorityRun | undefined
  readonly putRun: (key: ShardProtocol.CommandKey, run: AuthorityRun) => void
  /** Every run, in the order they were committed. */
  readonly runs: () => ReadonlyArray<AuthorityRun>
  readonly close: () => void
}

const refused = (code: string, message: string) => new CliError.Refused({ fault: "user", code, message })

const keyText = (key: ShardProtocol.CommandKey) => JSON.stringify(key)

/**
 * Opens `file` as `identity`, creating it or moving an older file's history into its tables. A file of another shard,
 * node, mode or hub is refused, its history as it was.
 *
 * @category constructors
 * @since 1.0.0
 */
export const open = (file: string, identity: Identity): NodeShardStore => {
  const { hubOrigin, node, shard } = identity
  const db = new DatabaseSync(file)
  try {
    db.exec("PRAGMA locking_mode = EXCLUSIVE")
    db.exec("BEGIN EXCLUSIVE; COMMIT")
    db.exec("CREATE TABLE IF NOT EXISTS node_shard (id INTEGER PRIMARY KEY CHECK (id = 1), state TEXT NOT NULL)")
    db.exec(
      "CREATE TABLE IF NOT EXISTS node_replica_metadata (id INTEGER PRIMARY KEY CHECK (id = 1), hub_origin TEXT NOT NULL)"
    )
    db.exec("CREATE TABLE IF NOT EXISTS node_entry (seq INTEGER PRIMARY KEY, entry TEXT NOT NULL)")
    db.exec("CREATE TABLE IF NOT EXISTS node_receipt (key TEXT PRIMARY KEY, receipt TEXT NOT NULL)")
    db.exec(
      "CREATE TABLE IF NOT EXISTS node_authority_run (id INTEGER PRIMARY KEY, key TEXT UNIQUE NOT NULL, run TEXT NOT NULL)"
    )
    const writeState = db.prepare("INSERT OR REPLACE INTO node_shard (id, state) VALUES (1, ?)")
    const insertEntry = db.prepare("INSERT INTO node_entry (seq, entry) VALUES (?, ?)")
    const selectEntries = db.prepare("SELECT entry FROM node_entry WHERE seq > ? ORDER BY seq LIMIT ?")
    const dropThrough = db.prepare("DELETE FROM node_entry WHERE seq <= ?")
    const dropFrom = db.prepare("DELETE FROM node_entry WHERE seq >= ?")
    const writeReceipt = db.prepare("INSERT OR REPLACE INTO node_receipt (key, receipt) VALUES (?, ?)")
    const selectReceipt = db.prepare("SELECT receipt FROM node_receipt WHERE key = ?")
    const writeRun = db.prepare("INSERT INTO node_authority_run (key, run) VALUES (?, ?)")
    const selectRun = db.prepare("SELECT run FROM node_authority_run WHERE key = ?")
    const selectRuns = db.prepare("SELECT run FROM node_authority_run ORDER BY id")

    const append = (entry: ShardProtocol.Entry) => void insertEntry.run(entry.seq, JSON.stringify(entry))
    const putReceipt = (key: string, receipt: ShardServer.Receipt) =>
      void writeReceipt.run(key, JSON.stringify(receipt))
    const putRun = (key: string, run: AuthorityRun) => void writeRun.run(key, JSON.stringify(run))

    const mode = hubOrigin === null ? "authority" as const : "replica" as const
    const saved = db.prepare("SELECT state FROM node_shard WHERE id = 1").get() as { state: string } | undefined
    const { authorityRuns, entries, receipts, ...state }: Whole = saved === undefined
      ? {
        shard,
        node,
        mode,
        head: { epoch: 0, head: 0, floor: 0, snapshot: null },
        client: ShardClient.initialState
      }
      : JSON.parse(saved.state) as Whole
    let data: Data = state
    if (data.shard !== shard || data.node !== node || data.mode !== mode) {
      throw refused("node_sqlite_mismatch", "SQLite belongs to a different shard, node or mode")
    }
    const metadata = db.prepare("SELECT hub_origin FROM node_replica_metadata WHERE id = 1")
      .get() as { hub_origin: string } | undefined
    if (mode === "replica" && saved !== undefined && metadata?.hub_origin !== hubOrigin) {
      throw refused(
        "node_replica_hub_mismatch",
        "SQLite replica belongs to another hub or has no recorded hub identity"
      )
    }
    const atomic = <A>(body: () => A): A => {
      const previous = data
      db.exec("BEGIN IMMEDIATE")
      try {
        const value = body()
        if (data !== previous) writeState.run(JSON.stringify(data))
        db.exec("COMMIT")
        return value
      } catch (error) {
        data = previous
        db.exec("ROLLBACK")
        throw error
      }
    }
    if (saved === undefined || entries !== undefined) {
      atomic(() => {
        for (const entry of entries ?? []) append(entry)
        for (const [key, receipt] of Object.entries(receipts ?? {})) putReceipt(key, receipt)
        for (const [key, run] of Object.entries(authorityRuns ?? {})) putRun(key, run)
        writeState.run(JSON.stringify(data))
        if (saved === undefined && hubOrigin !== null) {
          db.prepare("INSERT INTO node_replica_metadata (id, hub_origin) VALUES (1, ?)").run(hubOrigin)
        }
      })
    }
    return {
      server: {
        atomic,
        head: () => data.head,
        setHead: (head) => {
          data = { ...data, head }
        },
        receipt: (key) => {
          const row = selectReceipt.get(keyText(key)) as { receipt: string } | undefined
          return row === undefined ? undefined : JSON.parse(row.receipt) as ShardServer.Receipt
        },
        putReceipt: (key, receipt) => putReceipt(keyText(key), receipt),
        append,
        read: (after, limit) =>
          (selectEntries.all(after, limit) as Array<{ entry: string }>).map((row) =>
            JSON.parse(row.entry) as ShardProtocol.Entry
          ),
        dropThrough: (seq) => void dropThrough.run(seq)
      },
      client: {
        load: Effect.sync(() => data.client),
        modify: (f) =>
          Effect.sync(() =>
            atomic(() => {
              const [value, client] = f(data.client)
              data = { ...data, client }
              return value
            })
          )
      },
      clientState: () => data.client,
      apply: (delivery) =>
        atomic(() => {
          if (delivery._tag === "Reset") {
            const { position, state } = delivery.snapshot
            dropFrom.run(0)
            data = {
              ...data,
              head: { epoch: position.epoch, head: position.seq, floor: position.seq, snapshot: state }
            }
          } else {
            dropFrom.run(delivery.entries[0]!.seq)
            for (const entry of delivery.entries) append(entry)
            data = {
              ...data,
              head: { ...data.head, head: delivery.through.seq, epoch: delivery.through.epoch }
            }
          }
        }),
      run: (key) => {
        const row = selectRun.get(keyText(key)) as { run: string } | undefined
        return row === undefined ? undefined : JSON.parse(row.run) as AuthorityRun
      },
      putRun: (key, run) => putRun(keyText(key), run),
      runs: () => (selectRuns.all() as Array<{ run: string }>).map((row) => JSON.parse(row.run) as AuthorityRun),
      close: () => db.close()
    }
  } catch (error) {
    db.close()
    throw error
  }
}
