import { Effect } from "effect"
import type { Changeset, Sandbox } from "../src/protocol/Schemas.ts"
import { HubCore, type HubStore, type UserUsageCounters } from "./HubCore.ts"

interface SqlCursor {
  toArray(): Array<Record<string, unknown>>
}

interface DoSqlStorage {
  exec(query: string, ...bindings: Array<unknown>): SqlCursor
}

/**
 * Durable Object SQLite-backed HubStore for Cloudflare Workers.
 * Keeps sandboxes, commits, stacked changesets, and daily user quotas durable with zero external DB setup.
 */
export const makeDurableObjectHubStore = (sql: DoSqlStorage): HubStore => {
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
