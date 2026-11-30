import { Effect } from "effect"
import { ChangesetConflictError, SandboxNotFoundError } from "../src/protocol/Errors.ts"
import { reconcileChangesetMerge } from "./ChangesetReconciliation.ts"
import type { Changeset, Sandbox } from "../src/protocol/Schemas.ts"
import { HubCore, type HubStore, type UserUsageCounters } from "./HubCore.ts"
import { sourceRequestKey } from "./RepositoryAdmission.ts"

interface SqlCursor {
  toArray(): Array<Record<string, unknown>>
}

interface DoSqlStorage {
  exec(query: string, ...bindings: Array<unknown>): SqlCursor
}

/** A successful explicit Add publishes admission together with the source receipt. */
export const operatorAddedRepository = (sql: DoSqlStorage) => (slug: string): string | undefined => {
  const [row] = sql.exec(
    `SELECT json_extract(value, '$.input.actorLogin') AS operator FROM changeset_flow_journal
       WHERE key = ? AND json_extract(value, '$.state') = 'ready' AND json_extract(value, '$.operatorAdded') = 1
       AND json_extract(value, '$.receipt.canonicalRepo') = ? AND json_extract(value, '$.receipt.repoId') = ?`,
    sourceRequestKey(slug), slug, slug,
  ).toArray()
  return typeof row?.["operator"] === "string" ? row["operator"] : undefined
}

/**
 * Durable Object SQLite-backed HubStore for Cloudflare Workers.
 * Keeps sandboxes, commits, stacked changesets, and daily user quotas durable with zero external DB setup.
 */
export const makeDurableObjectHubStore = (sql: DoSqlStorage, transactionSync?: <A>(body: () => A) => A): HubStore => {
  if (!sql || typeof sql.exec !== "function") {
    throw new Error("DurableObject raw SQLite storage is unavailable (missing sql.exec)")
  }
  const probe = sql.exec("SELECT 1 AS ok")
  if (!probe || typeof probe.toArray !== "function") {
    throw new Error(
      "DurableObject sql.exec did not return a synchronous SqlCursor (pass state.storage.sql.raw, not Alchemy's Effect wrapper)",
    )
  }
  probe.toArray()

  sql.exec(`
    CREATE TABLE IF NOT EXISTS changeset_flow_journal (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sandboxes (
      id TEXT PRIMARY KEY,
      json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS changesets (
      id TEXT PRIMARY KEY,
      repo_key TEXT NOT NULL,
      stack_index INTEGER NOT NULL,
      json TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS user_usage (
      user_id TEXT NOT NULL,
      day_key TEXT NOT NULL,
      forks_today INTEGER NOT NULL,
      compute_minutes_today INTEGER NOT NULL,
      PRIMARY KEY (user_id, day_key)
    );
  `).toArray()

  return {
    listSandboxes: () =>
      Effect.sync(() => {
        const rows = sql.exec("SELECT json FROM sandboxes ORDER BY updated_at DESC").toArray()
        return rows.map((r) => JSON.parse(String(r["json"])) as Sandbox)
      }),
    getSandbox: (id) =>
      Effect.sync(() => {
        const rows = sql.exec("SELECT json FROM sandboxes WHERE id = ?", id).toArray()
        return rows[0] ? (JSON.parse(String(rows[0]["json"])) as Sandbox) : null
      }),
    saveSandbox: (sb) =>
      Effect.sync(() => {
        sql.exec(
          "INSERT OR REPLACE INTO sandboxes (id, json, updated_at) VALUES (?, ?, ?)",
          sb.id,
          JSON.stringify(sb),
          sb.updatedAt,
        )
      }),
    insertSandboxIfAbsent: (sandbox) => Effect.sync(() => {
      sql.exec("INSERT OR IGNORE INTO sandboxes (id, json, updated_at) VALUES (?, ?, ?)", sandbox.id, JSON.stringify(sandbox), sandbox.updatedAt)
      const row = sql.exec("SELECT json FROM sandboxes WHERE id = ?", sandbox.id).toArray()[0]
      if (!row) throw new Error("Sandbox insertion did not produce a row")
      return JSON.parse(String(row["json"])) as Sandbox
    }),
    modifySandbox: (id, update) => Effect.try({
      try: () => {
        const rows = sql.exec("SELECT json FROM sandboxes WHERE id = ?", id).toArray()
        if (!rows[0]) throw new SandboxNotFoundError({ sandboxId: id })
        const next = update(JSON.parse(String(rows[0]["json"])) as Sandbox)
        sql.exec("UPDATE sandboxes SET json = ?, updated_at = ? WHERE id = ?", JSON.stringify(next), next.updatedAt, id)
        return next
      }, catch: (error) => error instanceof SandboxNotFoundError || error instanceof ChangesetConflictError ? error : new ChangesetConflictError({ message: "Sandbox changed." }),
    }),
    listChangesets: (repoKey) =>
      Effect.sync(() => {
        const rows = repoKey
          ? sql
              .exec(
                "SELECT json FROM changesets WHERE repo_key = ? ORDER BY stack_index ASC, created_at ASC",
                repoKey.toLowerCase(),
              )
              .toArray()
          : sql
              .exec("SELECT json FROM changesets ORDER BY stack_index ASC, created_at ASC")
              .toArray()
        return rows.map((r) => JSON.parse(String(r["json"])) as Changeset)
      }),
    getChangeset: (id) =>
      Effect.sync(() => {
        const rows = sql.exec("SELECT json FROM changesets WHERE id = ?", id).toArray()
        return rows[0] ? (JSON.parse(String(rows[0]["json"])) as Changeset) : null
      }),
    saveChangeset: (cs) =>
      Effect.sync(() => {
        const repoKey = `${cs.repo.org.toLowerCase()}/${cs.repo.repo.toLowerCase()}`
        sql.exec(
          "INSERT OR REPLACE INTO changesets (id, repo_key, stack_index, json, created_at) VALUES (?, ?, ?, ?, ?)",
          cs.id,
          repoKey,
          cs.stackIndex,
          JSON.stringify(cs),
          cs.createdAt,
        )
      }),
    compareAndSwapChangeset: (id, expected, next, runnableSandboxId) => Effect.sync(() => {
      if (expected === null) {
        const repoKey = `${next.repo.org}/${next.repo.repo}`.toLowerCase()
        if (runnableSandboxId === undefined) sql.exec("INSERT OR IGNORE INTO changesets (id, repo_key, stack_index, json, created_at) VALUES (?, ?, ?, ?, ?)", id, repoKey, next.stackIndex, JSON.stringify(next), next.createdAt)
        else sql.exec("INSERT OR IGNORE INTO changesets (id, repo_key, stack_index, json, created_at) SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM sandboxes WHERE id = ? AND json_extract(json, '$.status') NOT IN ('stopping', 'stopped', 'recovery-required'))", id, repoKey, next.stackIndex, JSON.stringify(next), next.createdAt, runnableSandboxId)
      } else if (runnableSandboxId === undefined) sql.exec("UPDATE changesets SET json = ? WHERE id = ? AND json = ?", JSON.stringify(next), id, JSON.stringify(expected))
      else sql.exec("UPDATE changesets SET json = ? WHERE id = ? AND json = ? AND EXISTS (SELECT 1 FROM sandboxes WHERE id = ? AND json_extract(json, '$.status') NOT IN ('stopping', 'stopped', 'recovery-required'))", JSON.stringify(next), id, JSON.stringify(expected), runnableSandboxId)
      return Number(sql.exec("SELECT changes() AS n").toArray()[0]?.["n"] ?? 0) === 1
    }),
    reconcileMerge: (input) => Effect.try({
      try: () => {
        if (!transactionSync) throw new ChangesetConflictError({ message: "Atomic merge reconciliation is unavailable." })
        return transactionSync(() => {
          const csRows = sql.exec("SELECT json FROM changesets WHERE id = ?", input.changesetId).toArray()
          const mainRows = sql.exec("SELECT json FROM sandboxes WHERE id = ?", input.mainSandboxId).toArray()
          const projected = reconcileChangesetMerge(
            csRows[0] ? JSON.parse(String(csRows[0]["json"])) as Changeset : null,
            mainRows[0] ? JSON.parse(String(mainRows[0]["json"])) as Sandbox : null, input,
          )
          sql.exec("UPDATE changesets SET json = ? WHERE id = ?", JSON.stringify(projected.changeset), projected.changeset.id)
          sql.exec("UPDATE sandboxes SET json = ?, updated_at = ? WHERE id = ?", JSON.stringify(projected.mainSandbox), projected.mainSandbox.updatedAt, projected.mainSandbox.id)
          const repoKey = `${projected.changeset.repo.org}/${projected.changeset.repo.repo}`.toLowerCase()
          for (const row of sql.exec("SELECT json FROM changesets WHERE repo_key = ?", repoKey).toArray()) {
            const child = JSON.parse(String(row["json"])) as Changeset
            if (child.parentChangesetId === projected.changeset.id && child.status === "open") {
              sql.exec("UPDATE changesets SET json = ? WHERE id = ?", JSON.stringify({ ...child, baseBranch: projected.changeset.repo.defaultBranch }), child.id)
            }
          }
          return projected
        })
      }, catch: (error) => error instanceof ChangesetConflictError ? error : new ChangesetConflictError({ message: "Could not reconcile storage landing." }),
    }),
    journal: {
      get: (key) => Effect.sync(() => {
        const rows = sql.exec("SELECT value FROM changeset_flow_journal WHERE key = ?", key).toArray()
        return rows[0] ? String(rows[0]["value"]) : null
      }),
      put: (key, value) => Effect.sync(() => { sql.exec("INSERT OR REPLACE INTO changeset_flow_journal (key,value) VALUES (?,?)", key, value) }),
      compareAndSwap: (key, expected, value) => Effect.sync(() => {
        if (expected === null) sql.exec("INSERT OR IGNORE INTO changeset_flow_journal (key,value) VALUES (?,?)", key, value)
        else sql.exec("UPDATE changeset_flow_journal SET value = ? WHERE key = ? AND value = ?", value, key, expected)
        // This synchronous statement is in the same input gate as the mutation.
        const changed = sql.exec("SELECT changes() AS n").toArray()[0]
        return Number(changed?.["n"] ?? 0) === 1
      }),
    },
    getUsage: (userId, dayKey) =>
      Effect.sync(() => {
        const rows = sql
          .exec(
            "SELECT forks_today, compute_minutes_today FROM user_usage WHERE user_id = ? AND day_key = ?",
            userId,
            dayKey,
          )
          .toArray()
        if (!rows[0]) return { forksToday: 0, computeMinutesToday: 0, dayKey }
        return {
          forksToday: Number(rows[0]["forks_today"] ?? 0),
          computeMinutesToday: Number(rows[0]["compute_minutes_today"] ?? 0),
          dayKey,
        } satisfies UserUsageCounters
      }),
    saveUsage: (userId, usage) =>
      Effect.sync(() => {
        sql.exec(
          "INSERT OR REPLACE INTO user_usage (user_id, day_key, forks_today, compute_minutes_today) VALUES (?, ?, ?, ?)",
          userId,
          usage.dayKey,
          usage.forksToday,
          usage.computeMinutesToday,
        )
      }),
  }
}

/**
 * Singleton Hub Durable Object on Cloudflare (`idFromName("hub")`).
 * Wraps `HubCore` over Durable Object SQLite storage.
 */
export class ShHubDurableObject {
  readonly #hub: HubCore

  constructor(ctx: { storage: { sql: DoSqlStorage } }) {
    this.#hub = new HubCore({ store: makeDurableObjectHubStore(ctx.storage.sql) })
  }

  get hub(): HubCore {
    return this.#hub
  }
}
