import { expect, it } from "@effect/vitest"
import { Effect } from "effect"
import * as SqlClient from "effect/sql/SqlClient"
import { DatabaseSync } from "node:sqlite"
import * as DurableWriter from "../src/DurableWriter.ts"
import * as NodeDatabase from "../src/node/NodeDatabase.ts"
import { tempDirectoryFixture } from "./harness/tempDirectoryFixture.ts"

const { file } = tempDirectoryFixture("flows-controls-", "writes.sqlite")

it.effect.each([
  { cache: "default", prepareCacheSize: undefined, pairs: 1 },
  { cache: "one statement", prepareCacheSize: 1, pairs: 4 }
])("commits each write to a separate WAL reader with a $cache cache", ({ pairs, prepareCacheSize }) => {
  const filename = file()
  return Effect.scoped(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const writer = DurableWriter.make(sql)
    yield* sql`CREATE TABLE events (n INTEGER PRIMARY KEY)`
    expect(yield* sql`PRAGMA journal_mode`).toEqual([{ journal_mode: "wal" }])
    expect(yield* sql`PRAGMA synchronous`).toEqual([{ synchronous: 2 }])
    const reader = yield* Effect.acquireRelease(
      Effect.sync(() => new DatabaseSync(filename, { readOnly: true })),
      (db) => Effect.sync(() => db.close())
    )
    const count = reader.prepare("SELECT COUNT(*) AS n FROM events")
    const prepare = DatabaseSync.prototype.prepare
    const controls: Array<string> = []
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        DatabaseSync.prototype.prepare = prepare
      })
    )
    DatabaseSync.prototype.prepare = function(statement) {
      if (statement === "BEGIN IMMEDIATE" || statement === "COMMIT") controls.push(statement)
      return prepare.call(this, statement)
    }
    for (let n = 1; n <= 4; n++) {
      yield* writer.write(Effect.gen(function*() {
        yield* sql`INSERT INTO events VALUES (${n})`
        expect(count.get()).toEqual({ n: n - 1 })
      }))
      expect(count.get()).toEqual({ n })
    }
    expect(controls).toEqual(Array.from({ length: pairs }, () => ["BEGIN IMMEDIATE", "COMMIT"]).flat())
  })).pipe(Effect.provide(NodeDatabase.layer({ filename, sqlite: { prepareCacheSize } })))
})
