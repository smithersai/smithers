import { expect, it } from "@effect/vitest"
import { Deferred, Effect, Fiber } from "effect"
import * as SqlClient from "effect/sql/SqlClient"
import * as SqlError from "effect/sql/SqlError"
import * as Dialect from "../src/Dialect.ts"
import * as TestDatabase from "../src/test/TestDatabase.ts"

it.effect("returns a typed read COMMIT failure and rolls back before connection reuse", () =>
  Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql`PRAGMA foreign_keys = ON`
    yield* sql`CREATE TABLE parent (id INTEGER PRIMARY KEY)`
    yield* sql`CREATE TABLE child (parent_id INTEGER REFERENCES parent(id) DEFERRABLE INITIALLY DEFERRED)`
    // SQLite allows a write in a deferred read transaction. Only COMMIT
    // checks this constraint, so the body succeeds.
    const error = yield* Effect.flip(Dialect.readTransaction(sql, sql`INSERT INTO child VALUES (999)`))
    expect(SqlError.isSqlError(error)).toBe(true)
    expect(yield* Dialect.readTransaction(sql, sql`SELECT * FROM child`)).toEqual([])
  }).pipe(Effect.provide(TestDatabase.sqliteLayer)))

it.effect("keeps the read body interruptible and rolls it back", () =>
  Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql`CREATE TABLE pending (id INTEGER)`
    const started = yield* Deferred.make<void>()
    const reader = yield* Dialect.readTransaction(
      sql,
      Effect.gen(function*() {
        yield* sql`INSERT INTO pending VALUES (1)`
        yield* Deferred.succeed(started, undefined)
        yield* Effect.never
      })
    ).pipe(Effect.forkChild({ startImmediately: true }))
    yield* Deferred.await(started)
    yield* Fiber.interrupt(reader)
    expect(yield* Dialect.readTransaction(sql, sql`SELECT * FROM pending`)).toEqual([])
  }).pipe(Effect.provide(TestDatabase.sqliteLayer)))
