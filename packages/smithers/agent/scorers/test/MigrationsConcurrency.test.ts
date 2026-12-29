import { describe, expect, it } from "@effect/vitest"
import * as NodeDatabase from "@smthrs/database/node/NodeDatabase"
import { Context, Deferred, Duration, Effect, Fiber, Layer } from "effect"
import * as SqlClient from "effect/sql/SqlClient"
import * as Statement from "effect/sql/Statement"
import { TestClock } from "effect/testing"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as Migrations from "../src/Migrations.ts"

const open = (filename: string) =>
  Layer.build(NodeDatabase.layer({ filename, settings: {}, sqlite: { busyTimeout: Duration.millis(1) } })).pipe(
    Effect.map((context) => Context.get(context, SqlClient.SqlClient))
  )

describe("score-store startup", () => {
  it.effect("retries a competing first migration and records each score migration once", () =>
    Effect.scoped(Effect.gen(function*() {
      const directory = yield* Effect.acquireRelease(
        Effect.sync(() => mkdtempSync(join(tmpdir(), "scorer-migrations-"))),
        (path) => Effect.sync(() => rmSync(path, { recursive: true, force: true }))
      )
      const filename = join(directory, "scores.sqlite")
      const a = yield* open(filename)
      const b = yield* open(filename)
      // SQLite starts write transactions with BEGIN IMMEDIATE. Let the peer
      // finish the shared ledger before contending for the scorer ledger.
      const entered = yield* Deferred.make<void>()
      const release = yield* Deferred.make<void>()
      const barrier: Statement.Transformer = (statement) =>
        statement.compile()[0].includes("flows_scorers_migrations")
          ? Deferred.succeed(entered, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.as(statement)
          )
          : Effect.succeed(statement)
      const peer = yield* Migrations.run.pipe(
        Effect.provideService(SqlClient.SqlClient, b),
        Effect.provideService(Statement.CurrentTransformer, barrier),
        Effect.forkChild({ startImmediately: true })
      )
      yield* Deferred.await(entered)
      const applied = yield* a.withTransaction(Effect.gen(function*() {
        const result = yield* Migrations.run
        yield* Deferred.succeed(release, undefined)
        yield* TestClock.adjust(0)
        return result
      })).pipe(Effect.provideService(SqlClient.SqlClient, a))
      yield* TestClock.adjust("1 second")
      expect(yield* Fiber.join(peer)).toEqual([])
      const ids = yield* b<
        { readonly migration_id: number }
      >`SELECT migration_id FROM flows_scorers_migrations ORDER BY migration_id`
      expect(ids.map((row) => row.migration_id)).toEqual([1, 2, 3, 4, 5])
      expect(applied.map(([id]) => id)).toEqual(ids.map((row) => row.migration_id))
    })))
})
