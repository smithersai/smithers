import { Effect, Logger, Metric, Schema } from "effect"
import { DatabaseSync, type SQLInputValue } from "node:sqlite"
import { expect, test } from "vitest"
import * as Migrations from "../src/Migrations.ts"

const Before = Schema.Struct({ id: Schema.Union([Schema.Number, Schema.String]) })
const After = Schema.Struct({ id: Schema.Number, seen: Schema.Boolean })
const store = (id: string) =>
  Migrations.local({
    id,
    versions: [Before, After],
    migrations: [Migrations.step(Before, After, (row) => ({ id: Number(row.id), seen: false }))],
    getKey: (row) => row.id
  })

test("a deferred SQLite commit failure rolls back only its collection, including its archive and versions", async () => {
  const db = new DatabaseSync(":memory:")
  try {
    // Only (b, 2) is missing from the allowed versions. SQLite accepts every statement up to COMMIT.
    db.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE allowed (id TEXT, version INTEGER, PRIMARY KEY (id, version));
      INSERT INTO allowed VALUES ('a', 1), ('a', 2), ('b', 1);
      CREATE TABLE collection_registry (
        collection_id TEXT PRIMARY KEY, table_name TEXT, schema_version INTEGER,
        FOREIGN KEY (collection_id, schema_version) REFERENCES allowed(id, version) DEFERRABLE INITIALLY DEFERRED
      );
      INSERT INTO collection_registry VALUES ('a', 'first_rows', 1), ('b', 'notes "local"', 1);
      CREATE TABLE collection_version (collection_id TEXT PRIMARY KEY, latest_row_version INTEGER);
      INSERT INTO collection_version VALUES ('a', 11), ('b', 10);
      CREATE TABLE collection_expected_keys (collection_id TEXT, key TEXT, PRIMARY KEY (collection_id, key));
      INSERT INTO collection_expected_keys VALUES ('a', 'n:1'), ('b', 'n:1'), ('b', 's:1');
      CREATE TABLE first_rows (key TEXT PRIMARY KEY, value TEXT, row_version INTEGER);
      CREATE TABLE [notes "local"] (key TEXT PRIMARY KEY, value TEXT, row_version INTEGER);
      INSERT INTO first_rows VALUES ('n:1', '{"id":1}', 4);
      INSERT INTO [notes "local"] VALUES ('n:1', '{"id":1}', 3), ('s:1', '{ "id": "1" }', 17);
    `)
    const sql = Migrations.promiseSql({
      execute: async (statement, params = []) => db.prepare(statement).all(...params as SQLInputValue[])
    })
    const registry = Migrations.registry({ stores: [store("b"), store("a")] })
    const apply = Migrations.apply(registry, sql).pipe(
      Effect.provideService(Metric.MetricRegistry, new Map()),
      Effect.provide(Logger.layer([]))
    )
    const state = () => ({
      versions: db.prepare(`
        SELECT collection_id, schema_version, latest_row_version
        FROM collection_registry JOIN collection_version USING (collection_id) ORDER BY collection_id
      `).all(),
      first: db.prepare("SELECT * FROM first_rows").all(),
      second: db.prepare("SELECT * FROM [notes \"local\"] ORDER BY key").all(),
      expected: db.prepare("SELECT * FROM collection_expected_keys ORDER BY collection_id, key").all(),
      archive: db.prepare("SELECT collection_id, key, version, value, reason FROM device_kept").all()
    })

    const failure = await Effect.runPromise(Effect.flip(apply))
    expect(failure).toMatchObject({
      _tag: "MigrationFailed",
      collection: "b",
      cause: { cause: { message: expect.stringContaining("FOREIGN KEY constraint failed") } }
    })
    expect(db.isTransaction).toBe(false)
    const first = { collection_id: "a", schema_version: 2, latest_row_version: 12 }
    const migrated = { key: "n:1", value: JSON.stringify({ id: 1, seen: false }) }
    const retained = [{ collection_id: "a", key: "n:1" }, { collection_id: "b", key: "n:1" }]
    const original = { key: "s:1", value: "{ \"id\": \"1\" }" }
    expect(state()).toEqual({
      versions: [first, { collection_id: "b", schema_version: 1, latest_row_version: 10 }],
      first: [{ ...migrated, row_version: 12 }],
      second: [{ key: "n:1", value: "{\"id\":1}", row_version: 3 }, { ...original, row_version: 17 }],
      expected: [...retained, { collection_id: "b", key: "s:1" }],
      archive: []
    })

    db.exec("INSERT INTO allowed VALUES ('b', 2)")
    expect((await Effect.runPromise(apply)).collections).toMatchObject([
      { collection: "a", outcome: "current" },
      { collection: "b", outcome: "migrated", migrated: 1, kept: 1, dropped: 0 }
    ])
    // The string key would collide with its numeric sibling. Its row version still sets the floor after archival.
    const committed = state()
    expect(committed).toEqual({
      versions: [first, { collection_id: "b", schema_version: 2, latest_row_version: 18 }],
      first: [{ ...migrated, row_version: 12 }],
      second: [{ ...migrated, row_version: 18 }],
      expected: retained,
      archive: [{ ...original, collection_id: "b", version: 1, reason: "key" }]
    })
    const changes = db.prepare("SELECT total_changes() AS writes")
    const beforeReplay = changes.get()
    expect((await Effect.runPromise(apply)).collections.map((row) => row.outcome)).toEqual(["current", "current"])
    expect(changes.get()).toEqual(beforeReplay)
    expect(state()).toEqual(committed)
  } finally {
    db.close()
  }
})
