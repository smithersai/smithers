/** Node SQLite driver. Domain stores depend on Effect SqlClient, not this module.
 * @since 1.0.0
 */

import * as SqliteClient from "@effect/sql-sqlite-node/SqliteClient"
import { Context, type Duration, Effect, Layer } from "effect"
import * as SqlClient from "effect/sql/SqlClient"
import { statSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import * as PostgresSelection from "../internal/PostgresSelection.ts"
import * as ReleasePolicy from "../internal/ReleasePolicy.ts"
import * as SqliteOpen from "../internal/SqliteOpen.ts"
import { UnsupportedDatabase } from "../internal/UnsupportedDatabase.ts"

export { isUnsupportedDatabase, UnsupportedDatabase, UnsupportedDatabaseCode } from "../internal/UnsupportedDatabase.ts"

/**
 * The settings that select where a store lives: `SMITHERS_BACKEND`,
 * `SMITHERS_POSTGRES_URL`, `DATABASE_URL` and `SMITHERS_POSTGRES_SCHEMA`.
 *
 * @since 1.0.0
 * @category models
 */
export type DatabaseSettings = PostgresSelection.Settings

/**
 * Where the store at `filename` lives on PostgreSQL, as this module would open
 * it: the connection URL without its `schema` parameter, and the schema. It is
 * `undefined` for a store SQLite keeps. `postgres://…?schema=<schema>` opens
 * that exact schema, so a caller holding a copy of a store in another schema
 * addresses it by URL. `settings` defaults to this host's process environment,
 * as `layer` does.
 *
 * @since 1.0.0
 * @category getters
 */
export const postgresLocation = (
  filename: string,
  settings?: DatabaseSettings | undefined
): { readonly url: string; readonly schema: string } | undefined =>
  PostgresSelection.location(filename, settings ?? process.env)

/** Connection settings; write policy is supplied separately by DurableWriter.
 * @since 1.0.0
 * @category models
 */
export interface NodeDatabaseOptions {
  readonly filename: string
  /** Creation mode for new plain-path files, subject to umask. Defaults to 0o600. */
  readonly mode?: number | undefined
  /** Synchronous lock wait. Defaults to one second for read-only opens, zero otherwise; overrides sqlite.busyTimeout when supplied. */
  readonly busyTimeout?: Duration.Input | undefined
  readonly sqlite?: Omit<SqliteClient.SqliteClientConfig, "filename"> | undefined
  /**
   * Opens an existing store for reading only: SQLite read-only without WAL
   * conversion, PostgreSQL read-only transactions without schema creation.
   * Nothing is created, migrated or locked for writing.
   */
  readonly readOnly?: boolean | undefined
  /**
   * The settings that select SQLite or PostgreSQL for this store. Defaults to
   * this host's process environment, read when the layer is built. Two layers
   * given different settings select independently in one process.
   */
  readonly settings?: DatabaseSettings | undefined
}

const readTableNames = (filename: string): ReadonlyArray<string> | undefined => {
  // Filesystem errors quote caller-chosen paths, so lock text in a path is
  // not evidence of SQLite contention. Only classify the driver's errors.
  if (!filename.startsWith("file:")) {
    try {
      if (!statSync(filename, { throwIfNoEntry: false })?.isFile()) return undefined
    } catch {
      return undefined
    }
  }
  let db: DatabaseSync | undefined
  try {
    db = new DatabaseSync(filename, { readOnly: true })
    return db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`)
      .all()
      .map((row) => String((row as { readonly name: unknown }).name))
  } catch (error) {
    if (SqliteOpen.isLockedError(error)) throw error
    return undefined
  } finally {
    db?.close()
  }
}

/**
 * Creates the file as part of building the client, so it happens after the
 * guard has inspected an existing database and never for an open the guard or
 * the runtime check refused.
 */
const client = (options: NodeDatabaseOptions): Layer.Layer<SqlClient.SqlClient> =>
  Layer.unwrap(Effect.sync(() => {
    SqliteOpen.createDatabaseFile(options.filename, !options.sqlite?.readonly, options.mode)
    return SqliteClient.layer({
      ...options.sqlite,
      busyTimeout: options.busyTimeout ?? options.sqlite?.busyTimeout ??
        (options.readOnly || options.sqlite?.readonly ? 1_000 : 0),
      filename: options.filename
    }).pipe(
      // The Node driver uses one serialized connection. Its SqlClient does
      // not expose prepareTransactionControls, so route just the two fixed
      // write controls through the driver's bounded cache before first use.
      // Keep rollback and savepoint cleanup independent of that cache.
      Layer.tap((context) =>
        Effect.scoped(Effect.map(Context.get(context, SqlClient.SqlClient).reserve, (connection) => {
          const unprepared = connection.executeUnprepared.bind(connection)
          const executeUnprepared: typeof unprepared = (statement, params, transform) =>
            statement === "BEGIN IMMEDIATE" || statement === "COMMIT"
              ? connection.execute(statement, params, transform)
              : unprepared(statement, params, transform)
          Object.assign(connection, { executeUnprepared })
        }))
      ),
      // Effect 4.0 reports a failed open or PRAGMA as a typed `SqlError`.
      // `SqliteOpen` classifies the driver's raw throw as a defect, so the
      // wrapped cause is re-raised as one.
      Layer.catch((error): Layer.Layer<SqlClient.SqlClient> => Layer.effectContext(Effect.die(error.reason.cause)))
    )
  }))

/** Provides the Node SQLite client with the shared schema guard and open retries.
 * @since 1.0.0
 * @category layers
 */
export const layer = (options: NodeDatabaseOptions): Layer.Layer<SqlClient.SqlClient> =>
  Layer.unwrap(Effect.sync(() => {
    if (process.versions.bun !== undefined) {
      throw new UnsupportedDatabase({
        code: "unsupported_runtime",
        message:
          `Use @smthrs/database/bun/BunDatabase under Bun; NodeDatabase requires Node.js ${ReleasePolicy.nodeFloor}`
      })
    }
    const readOnly = options.readOnly === true
    const postgres = PostgresSelection.layer(options.filename, readOnly, options.settings ?? process.env)
    if (postgres !== undefined) return postgres
    return SqliteOpen.layer(
      options.filename,
      readTableNames,
      client(readOnly ? { ...options, sqlite: { ...options.sqlite, readonly: true, disableWAL: true } } : options),
      readOnly
    )
  }))
