import type { SqlExecutor } from "./MetadataStore.ts"

export interface DoSqlStorage {
  exec(
    query: string,
    ...bindings: Array<unknown>
  ): {
    toArray(): Array<Record<string, unknown>>
    readonly rowsWritten?: number
  }
}

/**
 * Atomic Cloudflare Durable Object SQLite adapter for Layer 1 CitC Hub (`@smithers/hub`).
 *
 * Uses literal binary `substr()` prefix matching (immune to SQL `LIKE` wildcards) and
 * atomic `INSERT OR IGNORE` / `UPDATE ... WHERE value_json = ?` CAS semantics inside
 * the single-threaded Durable Object SQLite engine.
 */
export const makeDoSqlExecutor = (sql: DoSqlStorage): SqlExecutor => {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS citc_kv (
      ns TEXT NOT NULL,
      k TEXT NOT NULL,
      value_json TEXT NOT NULL,
      PRIMARY KEY (ns, k)
    );
  `)

  return {
    async atomic(transaction) {
      if (transaction.writes.length === 0) throw new Error("Atomic metadata transaction requires writes")
      const checks = JSON.stringify(transaction.checks.map((check) => ({ ...check, expectedJson: check.expectedJson ?? null })))
      const writes = JSON.stringify(transaction.writes)
      // One SQLite statement: materialize every precondition before any row changes.
      const changed = sql.exec(`
        WITH eligible(ok) AS MATERIALIZED (
          SELECT NOT EXISTS (
            SELECT 1 FROM json_each(?) c
            LEFT JOIN citc_kv existing ON existing.ns = json_extract(c.value, '$.namespace') AND existing.k = json_extract(c.value, '$.key')
            WHERE existing.value_json IS NOT json_extract(c.value, '$.expectedJson')
          )
        )
        INSERT INTO citc_kv (ns, k, value_json)
        SELECT json_extract(w.value, '$.namespace'), json_extract(w.value, '$.key'), json_extract(w.value, '$.valueJson')
        FROM json_each(?) w WHERE (SELECT ok FROM eligible)
        ON CONFLICT(ns, k) DO UPDATE SET value_json = excluded.value_json
        RETURNING ns, k
      `, checks, writes).toArray()
      return changed.length === transaction.writes.length
    },
    async get(namespace, key) {
      const rows = sql
        .exec("SELECT value_json FROM citc_kv WHERE ns = ? AND k = ?", namespace, key)
        .toArray()
      return rows[0] ? String(rows[0]["value_json"]) : undefined
    },
    async put(namespace, key, valueJson) {
      sql.exec(
        "INSERT INTO citc_kv (ns, k, value_json) VALUES (?, ?, ?) ON CONFLICT(ns, k) DO UPDATE SET value_json = excluded.value_json",
        namespace,
        key,
        valueJson,
      )
    },
    async createIfAbsent(namespace, key, valueJson) {
      const existing = sql
        .exec("SELECT 1 FROM citc_kv WHERE ns = ? AND k = ?", namespace, key)
        .toArray()
      if (existing.length > 0) return false
      sql.exec(
        "INSERT OR IGNORE INTO citc_kv (ns, k, value_json) VALUES (?, ?, ?)",
        namespace,
        key,
        valueJson,
      )
      return true
    },
    async compareAndSwap(namespace, key, expectedJson, nextJson) {
      const rows = sql
        .exec("SELECT value_json FROM citc_kv WHERE ns = ? AND k = ?", namespace, key)
        .toArray()
      const current = rows[0] ? String(rows[0]["value_json"]) : undefined
      if (expectedJson === undefined) {
        if (current !== undefined) return false
        sql.exec(
          "INSERT INTO citc_kv (ns, k, value_json) VALUES (?, ?, ?)",
          namespace,
          key,
          nextJson,
        )
        return true
      }
      if (current !== expectedJson) return false
      sql.exec(
        "UPDATE citc_kv SET value_json = ? WHERE ns = ? AND k = ? AND value_json = ?",
        nextJson,
        namespace,
        key,
        expectedJson,
      )
      return true
    },
    async del(namespace, key) {
      sql.exec("DELETE FROM citc_kv WHERE ns = ? AND k = ?", namespace, key)
    },
    async list(namespace, prefix) {
      if (prefix !== undefined && prefix.length > 0) {
        const rows = sql
          .exec(
            "SELECT value_json FROM citc_kv WHERE ns = ? AND substr(k, 1, ?) = ? ORDER BY k ASC",
            namespace,
            prefix.length,
            prefix,
          )
          .toArray()
        return rows.map((r) => String(r["value_json"]))
      }
      const rows = sql
        .exec("SELECT value_json FROM citc_kv WHERE ns = ? ORDER BY k ASC", namespace)
        .toArray()
      return rows.map((r) => String(r["value_json"]))
    },
  }
}
