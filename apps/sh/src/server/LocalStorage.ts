import { DatabaseSync } from "node:sqlite"
import type { R2BucketBinding } from "../../worker/citc/index.ts"

/** Local composition root for the same SQL metadata and content-integrity storage used by the Worker. */
export const openLocalStorage = (filename: string) => {
  const database = new DatabaseSync(filename)
  database.exec("PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS local_objects (key TEXT PRIMARY KEY, bytes BLOB NOT NULL)")
  const sql = {
    exec(query: string, ...bindings: unknown[]) {
      if (bindings.length === 0 && query.includes(";")) { database.exec(query); return { toArray: () => [] } }
      const statement = database.prepare(query)
      if (/^\s*(SELECT|PRAGMA|WITH|EXPLAIN)/i.test(query)) {
        const rows = statement.all(...bindings as (string | number | null | Uint8Array)[]) as Record<string, unknown>[]
        return { toArray: () => rows }
      }
      const result = statement.run(...bindings as (string | number | null | Uint8Array)[])
      return { toArray: () => [], rowsWritten: Number(result.changes) }
    },
  }
  const objects: R2BucketBinding = {
    async get(key) {
      const row = database.prepare("SELECT bytes FROM local_objects WHERE key=?").get(key)
      if (!row) return null
      const bytes = new Uint8Array(row["bytes"] as Uint8Array)
      return { size: bytes.byteLength, arrayBuffer: async () => bytes.buffer as ArrayBuffer }
    },
    async put(key, bytes) { database.prepare("INSERT OR REPLACE INTO local_objects (key,bytes) VALUES (?,?)").run(key, bytes) },
    async head(key) { return database.prepare("SELECT key FROM local_objects WHERE key=?").get(key) ?? null },
  }
  const transactionSync = <A>(body: () => A): A => {
    database.exec("BEGIN IMMEDIATE")
    try { const result = body(); database.exec("COMMIT"); return result }
    catch (error) { database.exec("ROLLBACK"); throw error }
  }
  return { sql, objects, transactionSync, close: () => database.close() }
}
