import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import * as NodePath from "@effect/platform-node/NodePath"
import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { isAbsolute, join, relative, sep } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { pathToFileURL } from "node:url"
import * as Detect from "../src/Detect.ts"
import * as RunState from "../src/RunState.ts"
import * as SqliteStore from "../src/SqliteStore.ts"
import { copyFixture, fixture, hashTree, nodeLayer } from "./fixtures/helpers.ts"

const buildDb = async (root: string, now: number): Promise<void> => {
  const module = await import(pathToFileURL(join(fixture("persisted-db"), "make-db.mjs")).href) as {
    build: (target: string, now: number) => string
  }
  module.build(root, now)
}

const now = 1_780_000_000_000

const report = (root: string, options: RunState.Options = {}) =>
  Effect.gen(function*() {
    const detection = yield* Detect.scan(root)
    return yield* RunState.scan(root, detection, { now, ...options })
  }).pipe(Effect.provide(nodeLayer))

describe("RunState.scan", () => {
  it.effect("reports clean when a project has no database and no state", () =>
    Effect.gen(function*() {
      const root = copyFixture("jsx-single")
      const result = yield* report(root)

      expect(result.verdict).toBe("clean")
      expect(result.databases).toEqual([])
      expect(result.instructions).toEqual([])
    }))

  it.effect("reports history-only for a database with tables and no rows, and for an empty database file", () =>
    Effect.gen(function*() {
      // A 0.x database is an archive-only file whatever it holds: a 1.0
      // runtime cannot read it, so the operator decides its fate even when
      // every table is empty. A zero-byte file at the conventional path is
      // the same decision.
      const empty = copyFixture("jsx-single")
      mkdirSync(join(empty, ".smithers"), { recursive: true })
      writeFileSync(join(empty, ".smithers", "smithers.db"), "")
      const zeroBytes = yield* report(empty)
      expect(zeroBytes.verdict).toBe("history-only")
      expect(zeroBytes.databases.map((database) => database.readable)).toEqual([true])
      expect(zeroBytes.instructions).toEqual([RunState.instructionText.archive])

      const schemaOnly = copyFixture("jsx-single")
      mkdirSync(join(schemaOnly, ".smithers"), { recursive: true })
      const { DatabaseSync } = yield* Effect.promise(() => import("node:sqlite"))
      const database = new DatabaseSync(join(schemaOnly, ".smithers", "smithers.db"))
      database.exec(readFileSync(join(fixture("persisted-db"), "old-schema.sql"), "utf8"))
      database.close()
      const noRows = yield* report(schemaOnly)
      expect(noRows.databases[0]?.runsByStatus).toEqual([])
      expect(noRows.databases[0]?.tables).toContain("_smithers_runs")
      expect(noRows.verdict).toBe("history-only")
    }))

  it.effect("reports history-only for execution logs with no database", () =>
    Effect.gen(function*() {
      const root = copyFixture("persisted-db")
      const result = yield* report(root)

      expect(result.verdict).toBe("history-only")
      // The mirror file is run state too: it names the sessions a run mirrored
      // to, and a 1.0 runtime never reads it.
      expect(result.stateDirs.map((entry) => entry.path)).toEqual([
        ".smithers/executions",
        ".smithers/workflows/run-1783757199651.log",
        ".smithers/claude-mirror-subscriptions.json"
      ])
      expect(result.stateDirs[0]?.files).toBe(1)
      // A loose `run-*.log` beside the workflows is run state too, and it is
      // the one 0.x leaves outside every state directory.
      expect(result.stateDirs[1]?.bytes).toBeGreaterThan(0)
      expect(result.stateDirs[2]?.bytes).toBeGreaterThan(0)
      expect(result.instructions).toEqual([RunState.instructionText.archive])
    }))

  it.effect("blocks on a live run and a parked run, with instructions in order", () =>
    Effect.gen(function*() {
      const root = copyFixture("persisted-db")
      yield* Effect.promise(() => buildDb(root, now))
      const result = yield* report(root)

      expect(result.verdict).toBe("blocked")
      const database = result.databases[0]
      expect(database?.path).toBe(".smithers/smithers.db")
      expect(database?.readable).toBe(true)
      expect(database?.tables).toEqual([
        "_smithers_attempts",
        "_smithers_events",
        "_smithers_nodes",
        "_smithers_runs",
        "_smithers_schema_migrations"
      ])
      expect(database?.migrations).toEqual({ count: 3, maxId: "0025_snapshot_contents" })
      expect(database?.runsByStatus).toEqual([
        { status: "failed", count: 1 },
        { status: "finished", count: 1 },
        { status: "running", count: 1 },
        { status: "waiting-quota", count: 1 }
      ])
      expect(database?.live.map((row) => row.runId)).toEqual(["run-live"])
      expect(database?.parked.map((row) => row.runId)).toEqual(["run-parked"])
      expect(database?.parked[0]?.status).toBe("waiting-quota")
      expect(result.instructions).toEqual([
        RunState.instructionText.live,
        RunState.instructionText.parked,
        RunState.instructionText.archive
      ])
    }))

  it.effect("reads the runs of an early 0.x database, which recorded no heartbeat or owner", () =>
    Effect.gen(function*() {
      const root = copyFixture("persisted-db")
      mkdirSync(join(root, ".smithers"), { recursive: true })
      const database = new DatabaseSync(join(root, ".smithers", "smithers.db"))
      // The schema of KasarLabs/cairo-coder's committed run database.
      database.exec(`
        CREATE TABLE _smithers_runs (
          run_id TEXT PRIMARY KEY, workflow_name TEXT NOT NULL, workflow_path TEXT, status TEXT NOT NULL,
          created_at_ms INTEGER NOT NULL, started_at_ms INTEGER, finished_at_ms INTEGER, error_json TEXT,
          config_json TEXT
        );
        INSERT INTO _smithers_runs (run_id, workflow_name, status, created_at_ms) VALUES
          ('run-early', 'review', 'running', 1), ('run-done', 'review', 'finished', 1);
      `)
      database.close()
      const result = yield* report(root)

      expect(result.databases[0]).toMatchObject({ readable: true, live: [] })
      expect(result.databases[0]?.parked.map((row) => [row.runId, row.status, row.heartbeatAtMs])).toEqual([
        ["run-early", "running", undefined]
      ])
      expect(result.verdict).toBe("blocked")
      expect(result.instructions).toEqual([RunState.instructionText.parked, RunState.instructionText.archive])
    }))

  it.effect("moves the live run to parked once its heartbeat falls outside the window", () =>
    Effect.gen(function*() {
      const root = copyFixture("persisted-db")
      yield* Effect.promise(() => buildDb(root, now))
      const result = yield* report(root, { now: now + 11 * 60 * 1000 })

      expect(result.databases[0]?.live).toEqual([])
      expect(result.databases[0]?.parked.map((row) => row.runId)).toEqual(["run-live", "run-parked"])
      expect(result.instructions).toEqual([
        RunState.instructionText.parked,
        RunState.instructionText.archive
      ])
    }))

  it.effect("keeps a cancellation request active through the heartbeat boundary until its terminal receipt exists", () =>
    Effect.gen(function*() {
      const root = copyFixture("persisted-db")
      yield* Effect.promise(() => buildDb(root, now))
      const path = join(root, ".smithers", "smithers.db")
      const { DatabaseSync } = yield* Effect.promise(() => import("node:sqlite"))
      const writable = new DatabaseSync(path)
      try {
        writable.prepare("UPDATE _smithers_runs SET cancel_requested_at_ms = ? WHERE run_id = ?")
          .run(now, "run-live")
      } finally {
        writable.close()
      }
      const before = hashTree(root)
      const atDeadline = yield* RunState.readDatabase(
        path,
        ".smithers/smithers.db",
        [],
        now + RunState.defaultLiveWindowMs,
        RunState.defaultLiveWindowMs
      ).pipe(Effect.provide(nodeLayer))
      expect(atDeadline.live.map((row) => row.runId)).toEqual(["run-live"])
      expect(atDeadline.live[0]?.cancelRequestedAtMs).toBe(now)
      expect(atDeadline.parked.map((row) => row.runId)).toEqual(["run-parked"])

      const afterDeadline = yield* RunState.readDatabase(
        path,
        ".smithers/smithers.db",
        [],
        now + RunState.defaultLiveWindowMs + 1,
        RunState.defaultLiveWindowMs
      ).pipe(Effect.provide(nodeLayer))
      expect(afterDeadline.live).toEqual([])
      expect(afterDeadline.parked.map((row) => row.runId)).toEqual(["run-live", "run-parked"])
      expect(hashTree(root)).toEqual(before)

      const complete = new DatabaseSync(path)
      try {
        complete.prepare("UPDATE _smithers_runs SET status = ? WHERE run_id = ?").run("cancelled", "run-live")
      } finally {
        complete.close()
      }
      const terminal = yield* RunState.readDatabase(
        path,
        ".smithers/smithers.db",
        [],
        now + 1,
        RunState.defaultLiveWindowMs
      )
        .pipe(Effect.provide(nodeLayer))
      expect(terminal.live).toEqual([])
      expect(terminal.parked.map((row) => row.runId)).toEqual(["run-parked"])
      expect(terminal.runsByStatus).toContainEqual({ status: "cancelled", count: 1 })
    }))

  it.effect("leaves every byte of the project unchanged", () =>
    Effect.gen(function*() {
      const root = copyFixture("persisted-db")
      yield* Effect.promise(() => buildDb(root, now))
      const before = hashTree(root)

      yield* report(root)

      expect(Object.fromEntries(hashTree(root))).toEqual(Object.fromEntries(before))
    }))

  it.effect("blocks on a Postgres backend without connecting to it", () =>
    Effect.gen(function*() {
      const root = copyFixture("persisted-db")
      writeFileSync(
        join(root, ".smithers", "smithers.config.ts"),
        "export const backend = \"postgres\";\n\nexport default { backend };\n"
      )
      const result = yield* report(root)

      expect(result.verdict).toBe("blocked")
      expect(result.postgres?.sources.map((entry) => entry.file)).toEqual([".smithers/smithers.config.ts"])
      expect(result.instructions).toContain(RunState.instructionText.backend)
      const instruction = result.instructions.join(" ")
      expect(instruction).toContain("1.0 does not import")
      expect(instruction).toContain("PostgreSQL state is supported")
      expect(instruction).toContain("@effect/sql-pg")
      expect(instruction).toContain("SMITHERS_POSTGRES_URL")
      expect(instruction).toContain("SMITHERS_BACKEND=postgres")
      expect(instruction).toContain("DATABASE_URL")
      expect(instruction).toContain("PGlite is unsupported")
      expect(instruction).toContain("--backend")
      expect(instruction).toContain("--acknowledge-run-state")
      expect(instruction).not.toContain("SQLite only")
      expect(instruction).not.toContain("remove the backend setting")
    }))

  it.effect("blocks on SMITHERS_BACKEND=pglite in a dotenv file", () =>
    Effect.gen(function*() {
      const root = copyFixture("persisted-db")
      writeFileSync(join(root, ".env"), "SMITHERS_BACKEND=pglite\n")
      const result = yield* report(root)

      expect(result.pglite?.sources[0]?.file).toBe(".env")
      expect(result.verdict).toBe("blocked")
    }))

  it.effect("blocks on a PGlite data directory", () =>
    Effect.gen(function*() {
      const root = copyFixture("persisted-db")
      mkdirSync(join(root, ".smithers", "pg"), { recursive: true })
      writeFileSync(join(root, ".smithers", "pg", "PG_VERSION"), "16\n")
      const result = yield* report(root)

      expect(result.pglite?.sources[0]?.file).toBe(".smithers/pg/PG_VERSION")
      expect(result.verdict).toBe("blocked")
    }))

  it.effect("blocks on a database it cannot open", () =>
    Effect.gen(function*() {
      const root = copyFixture("persisted-db")
      writeFileSync(join(root, "smithers.db"), "this is not a database")
      const result = yield* report(root)

      const broken = result.databases.find((database) => database.path === "smithers.db")
      expect(broken?.readable).toBe(false)
      expect(broken?.unreadableReason).toBeDefined()
      expect(result.verdict).toBe("blocked")
      expect(result.instructions.some((line) => line.includes("could not be opened read only"))).toBe(true)
    }))

  it.effect("blocks on a gateway state file that names this workspace", () =>
    Effect.gen(function*() {
      const root = copyFixture("persisted-db")
      const temporary = copyFixture("jsx-single")
      mkdirSync(join(temporary, "smithers-gateway"), { recursive: true })
      writeFileSync(
        join(temporary, "smithers-gateway", "gateway.json"),
        JSON.stringify({ workspace: root, port: 7331 })
      )
      const result = yield* report(root, { tmpdir: temporary })

      expect(result.gatewayState).toHaveLength(1)
      expect(result.verdict).toBe("blocked")
      expect(result.instructions.some((line) => line.includes("smithers down"))).toBe(true)
    }))

  for (const position of ["value", "key"] as const) {
    it.effect(`blocks on a JSON-escaped workspace path in a gateway ${position}`, () =>
      Effect.gen(function*() {
        const root = copyFixture("jsx-single")
        const temporary = copyFixture("jsx-single")
        const directory = join(temporary, "smithers-gateway")
        mkdirSync(directory, { recursive: true })
        const escaped = root.split("").map((unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`).join("")
        writeFileSync(
          join(directory, "gateway.json"),
          position === "value"
            ? `{"workspaces":[null,123,{"path":"${escaped}"}]}`
            : `{"workspaces":{"${escaped}":true}}`
        )
        writeFileSync(join(directory, "unrelated.json"), "{\"other\":[null,123,\"another workspace\"]}")
        writeFileSync(join(directory, "invalid.json"), "{invalid")
        const result = yield* report(root, { tmpdir: temporary })

        expect(result.gatewayState).toEqual([join(directory, "gateway.json")])
        expect(result.verdict).toBe("blocked")
      }))
  }

  for (const directory of ["C:\\state\\smithers-gateway", "\\\\server\\share\\smithers-gateway"]) {
    it.effect(`protects a native Windows gateway directory ${directory} and its descendants`, () =>
      Effect.gen(function*() {
        const result = yield* report(copyFixture("jsx-single"))
        expect(RunState.roots({
          ...result,
          gatewayState: [`${directory}\\gateway.json`, `${directory}\\nested\\another.json`]
        })).toEqual([directory])
      }))
  }

  it.effect("finds a database named by a dbPath literal in project source", () =>
    Effect.gen(function*() {
      const root = copyFixture("persisted-db")
      yield* Effect.promise(() => buildDb(root, now))
      writeFileSync(join(root, "smithers.db"), "")
      const result = yield* report(root)

      expect(result.databases.map((database) => database.path)).toEqual([".smithers/smithers.db", "smithers.db"])
    }))

  it.effect("tells the operator to archive the database the project names, not the default path", () =>
    Effect.gen(function*() {
      const root = copyFixture("persisted-db")
      mkdirSync(join(root, "run data"), { recursive: true })
      for (const file of ["workflow.db", "run data/old.db"]) new DatabaseSync(join(root, file)).close()
      writeFileSync(join(root, "one.ts"), "export const one = { dbPath: \"workflow.db\" }\n")
      writeFileSync(join(root, "two.ts"), "export const two = { dbPath: \"run data/old.db\" }\n")
      const [archive] = (yield* report(root)).instructions
      expect(archive).toContain("&& mv 'run data/old.db'* workflow.db* .smithers-migrate/archive/`")
    }))

  it.effect("records a database that resolves outside the project as external, and blocks on it", () =>
    Effect.gen(function*() {
      // Every consumer of a `DatabaseFinding.path` joins it onto the root: the
      // deny rule, the checkpoint digest, the membership walk, and the archive
      // refusal. An absolute or `../` spelling fed to any of them watches
      // nothing while the report claims the project is protected, so the scan
      // records it apart and blocks instead.
      const root = copyFixture("jsx-single")
      // The external databases live in a directory this test allocates, never
      // at a fixed path beside `root` that another process may own.
      const externalDir = mkdtempSync(join(tmpdir(), "smithers-migrate-external-"))
      const outside = join(externalDir, "outside.db")
      const absolute = join(externalDir, "absolute.db")
      const outsideDeclared = relative(root, outside)
      // `declared` is the text the configuration holds. In TypeScript source a
      // native Windows path has its separators escaped.
      const absoluteLiteral = JSON.stringify(absolute)
      const absoluteDeclared = absoluteLiteral.slice(1, -1)
      for (const path of [outside, absolute]) {
        expect(path.startsWith(`${externalDir}${sep}`)).toBe(true)
        expect(path.startsWith(`${root}${sep}`)).toBe(false)
      }
      expect(outsideDeclared.startsWith(`..${sep}`)).toBe(true)
      writeFileSync(outside, "")
      writeFileSync(join(root, ".env"), `SMITHERS_DB=${outsideDeclared}\n`)
      writeFileSync(
        join(root, "smithers.config.ts"),
        `export default { dbPath: ${absoluteLiteral} }\n`
      )
      writeFileSync(absolute, "")

      try {
        const result = yield* report(root)

        expect(result.external.map((entry) => entry.declared).sort()).toEqual([
          outsideDeclared,
          absoluteDeclared
        ].sort())
        // Each spelling names the real file, whatever separators it is written in.
        expect(Object.fromEntries(result.external.map((entry) => [entry.declared, entry.resolved]))).toEqual({
          [outsideDeclared]: realpathSync(outside),
          [absoluteDeclared]: realpathSync(absolute)
        })
        for (const entry of result.external) {
          expect(entry.resolved.startsWith(`${root}${sep}`)).toBe(false)
          expect(entry.resolved.startsWith(`${realpathSync(root)}${sep}`)).toBe(false)
        }
        // Nothing outside the root reaches a consumer that would join it back on.
        for (const database of result.databases) {
          expect(isAbsolute(database.path)).toBe(false)
          expect(database.path.includes("..")).toBe(false)
        }
        for (const walked of RunState.roots(result)) {
          expect(isAbsolute(walked)).toBe(false)
          expect(walked.includes("..")).toBe(false)
        }
        expect(result.verdict).toBe("blocked")
      } finally {
        rmSync(externalDir, { recursive: true, force: true })
      }
    }))
})

describe("RunState.scan over symbolic links", () => {
  it.effect("records a project-relative dbPath that links outside the project as external, and blocks", () =>
    Effect.gen(function*() {
      const root = copyFixture("jsx-single")
      const externalDir = mkdtempSync(join(tmpdir(), "smithers-migrate-linked-"))
      try {
        writeFileSync(join(externalDir, "old.db"), "")
        symlinkSync(join(externalDir, "old.db"), join(root, "link.db"))
        writeFileSync(join(root, "smithers.config.ts"), `export default { dbPath: "link.db" }\n`)

        const result = yield* report(root)

        expect(result.external).toEqual([{ declared: "link.db", resolved: realpathSync(join(externalDir, "old.db")) }])
        expect(result.databases.map((database) => database.path)).toEqual([])
        expect(result.verdict).toBe("blocked")
      } finally {
        rmSync(externalDir, { recursive: true, force: true })
      }
    }))

  it.effect("records a link that stays inside the project at its target's own path", () =>
    Effect.gen(function*() {
      const root = copyFixture("jsx-single")
      mkdirSync(join(root, "data"))
      writeFileSync(join(root, "data", "real.db"), "")
      symlinkSync(join(root, "data", "real.db"), join(root, "link.db"))
      writeFileSync(join(root, "smithers.config.ts"), `export default { dbPath: "link.db" }\n`)

      const result = yield* report(root)

      expect(result.external).toEqual([])
      expect(result.databases.map((database) => database.path)).toEqual(["data/real.db"])
    }))
})

describe("RunState.scan without a working SQLite engine", () => {
  const scanWith = (root: string, layer: Layer.Layer<never>) =>
    Effect.gen(function*() {
      const detection = yield* Detect.scan(root)
      return yield* RunState.scan(root, detection, { now })
    }).pipe(Effect.provide(layer), Effect.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)))

  it.effect("blocks on a database a faulty engine cannot read, names the engine's error, and asks it once", () =>
    Effect.gen(function*() {
      const root = copyFixture("persisted-db")
      yield* Effect.promise(() => buildDb(root, now))
      const before = hashTree(root)
      const asked: Array<string> = []
      const faulty = Layer.succeed(SqliteStore.SqliteStore, {
        read: (file) => {
          asked.push(file)
          return Effect.fail(new SqliteStore.SqliteError({ reason: "failed", cause: new Error("disk I/O error") }))
        },
        lock: () => Effect.die("a scan never takes a lock")
      })
      const result = yield* scanWith(root, faulty)

      expect(asked).toEqual([join(root, ".smithers", "smithers.db")])
      expect(result.databases).toEqual([{
        path: ".smithers/smithers.db",
        readable: false,
        unreadableReason: "Error: disk I/O error",
        tables: [],
        migrations: { count: 0, maxId: undefined },
        runsByStatus: [],
        live: [],
        parked: [],
        siblings: []
      }])
      expect(result.verdict).toBe("blocked")
      expect(result.instructions[0]).toContain(
        ".smithers/smithers.db could not be opened read only (Error: disk I/O error)"
      )
      expect(hashTree(root)).toEqual(before)
    }))

  it.effect("blocks on every database when the host provides no engine, and stays clean when there is none", () =>
    Effect.gen(function*() {
      const root = copyFixture("persisted-db")
      yield* Effect.promise(() => buildDb(root, now))
      const result = yield* scanWith(root, Layer.empty)
      expect(result.verdict).toBe("blocked")
      expect(result.databases.map((database) => database.readable)).toEqual([false])
      expect(result.databases[0]?.unreadableReason).toContain("no SQLite engine")

      // A project with no database never asks for an engine.
      const clean = yield* scanWith(copyFixture("jsx-single"), Layer.empty)
      expect(clean.verdict).toBe("clean")
    }))

  it.effect("maps rows of the wrong shape to empty fields instead of failing the scan", () =>
    Effect.gen(function*() {
      const root = copyFixture("persisted-db")
      yield* Effect.promise(() => buildDb(root, now))
      const odd = Layer.succeed(SqliteStore.SqliteStore, {
        read: (_file, use) =>
          Effect.sync(() =>
            use((sql) =>
              sql.includes("sqlite_master")
                ? [{ name: "_smithers_runs" }, { name: 7 }, { name: "_smithers_schema_migrations" }]
                : sql.includes("_smithers_schema_migrations")
                ? []
                : sql.includes("GROUP BY")
                ? [{ status: null, count: "many" }]
                : [{ run_id: 1, status: "running", heartbeat_at_ms: now }, { run_id: "run-b", heartbeat_at_ms: "soon" }]
            )
          ),
        lock: () => Effect.die("a scan never takes a lock")
      })
      const [database] = (yield* scanWith(root, odd)).databases

      expect(database?.tables).toEqual(["_smithers_runs", "_smithers_schema_migrations"])
      expect(database?.migrations).toEqual({ count: 0, maxId: undefined })
      expect(database?.runsByStatus).toEqual([{ status: "", count: 0 }])
      expect(database?.live.map((row) => [row.runId, row.status])).toEqual([["", "running"]])
      expect(database?.parked.map((row) => [row.runId, row.status, row.heartbeatAtMs])).toEqual([[
        "run-b",
        "",
        undefined
      ]])
    }))
})

describe("RunState.roots", () => {
  it.effect("walks the directory a loose state file lives in, never the file itself", () =>
    Effect.gen(function*() {
      // A file used as a walk root walks nothing, so the sibling `run-*.log`
      // 0.x writes next to an existing one would be invisible to the
      // membership half of the run-state check.
      const root = copyFixture("persisted-db")
      const result = yield* report(root)

      expect(result.stateDirs.map((entry) => [entry.path, entry.kind])).toEqual([
        [".smithers/executions", "directory"],
        [".smithers/workflows/run-1783757199651.log", "file"],
        [".smithers/claude-mirror-subscriptions.json", "file"]
      ])
      // `.smithers` is the parent of the mirror file, and it already covers
      // `.smithers/executions` and `.smithers/workflows`.
      expect(RunState.roots(result)).toEqual([".smithers"])
      for (const entry of RunState.roots(result)) {
        expect(statSync(join(root, ...entry.split("/"))).isDirectory(), entry).toBe(true)
      }
    }))

  it.effect("keeps the parent of a loose log when no state file sits beside it", () =>
    Effect.gen(function*() {
      const root = copyFixture("persisted-db")
      rmSync(join(root, ".smithers", "claude-mirror-subscriptions.json"))
      const result = yield* report(root)

      expect(RunState.roots(result)).toEqual([".smithers/executions", ".smithers/workflows"])
    }))
})

describe("RunState unreadable database", () => {
  it.effect("records an unopenable file rather than failing the scan", () =>
    Effect.gen(function*() {
      const root = copyFixture("persisted-db")
      yield* Effect.promise(() => buildDb(root, now))
      const database = join(root, ".smithers", "smithers.db")
      chmodSync(database, 0o000)
      const result = yield* report(root)
      chmodSync(database, 0o644)

      // Running as root defeats the permission bit; the scan must still be
      // honest either way, so both outcomes are asserted on their own terms.
      const finding = result.databases[0]
      if (finding?.readable === false) {
        expect(result.verdict).toBe("blocked")
        expect(result.instructions.some((line) => line.includes("could not be opened read only"))).toBe(true)
      } else {
        expect(finding?.live.map((row) => row.runId)).toEqual(["run-live"])
      }
    }))
})
