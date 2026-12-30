/**
 * `smthrs runs export` and `smthrs runs import`: carry a project's runs to
 * another machine and finish them there.
 *
 * Copying `.flows/` by hand works only when three things go right. The
 * write-ahead logs must travel with the databases, or the newest runs are
 * missing without an error. No process may still drive a run, or both machines
 * finish it. And a run parked by a process on the first machine must not wait
 * for that process on the second, where nothing can prove it dead. An export
 * checks the first two on one consistent snapshot of each store, and an import
 * clears the owners the snapshot recorded, so `runs resume` takes a run there
 * without a lease to wait out or a process id to mistake for a local one.
 *
 * The mechanics are `@smthrs/engine-store`'s `DisasterRecovery`: a digest-checked
 * snapshot, a verified restore, and an ownership fence. An import does not
 * change what a resume may repeat. A step that finished is replayed from its
 * recorded result, and an irreversible step whose outcome is unknown still
 * refuses to run again.
 *
 * @since 1.0.0
 */

import * as NodeCrypto from "@effect/platform-node/NodeCrypto"
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import { DurableWriter } from "@smthrs/database"
import * as NodeDatabase from "@smthrs/database/node/NodeDatabase"
import * as DisasterRecovery from "@smthrs/engine-store/DisasterRecovery"
import { HostLiveness } from "@smthrs/platform-node"
import { Ownership } from "@smthrs/run-store"
import { Context, Duration, Effect, Layer, Option, Schema } from "effect"
import { SqlClient } from "effect/sql/SqlClient"
import { createHash } from "node:crypto"
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from "node:fs"
import { hostname } from "node:os"
import { dirname, join } from "node:path"
import * as CliError from "../CliError.ts"
import * as DatabaseLocation from "../internal/DatabaseLocation.ts"
import * as NodeControl from "../NodeControl.ts"
import { packageVersion } from "../Version.ts"

/** The file an export writes last, so its presence marks a complete one. */
const manifestName = "runs.json"

const Unfinished = Schema.Struct({ runId: Schema.String, status: Schema.String })

const Manifest = Schema.Struct({
  formatVersion: Schema.Literal(1),
  smithersVersion: Schema.String,
  exportedAtMs: Schema.Number,
  engine: Schema.Boolean,
  unfinished: Schema.Array(Unfinished),
  /** The saved flow code runs execute from, which no database holds. */
  executions: Schema.Array(Schema.Struct({ file: Schema.String, sha256: Schema.String }))
})

/**
 * What an export or an import reports.
 *
 * @category models
 * @since 1.0.0
 */
export interface Report {
  readonly directory: string
  /** Every run that has not settled, which is what the other machine can resume. */
  readonly unfinished: ReadonlyArray<typeof Unfinished.Type>
  readonly next: string
}

const refused = (code: string, message: string, fault: "user" | "infra" = "user") =>
  new CliError.Refused({ fault, code, message })

const stores = (root: string) => {
  const control = NodeControl.databasePath(root)
  const engine = NodeControl.executionDatabasePath(root)
  return { control, engine, state: dirname(control), objects: join(dirname(engine), "objects") }
}

const sqliteOnly = (root: string): Effect.Effect<ReturnType<typeof stores>, CliError.Refused> => {
  const paths = stores(root)
  return DatabaseLocation.postgres(paths.control)
    ? Effect.fail(refused(
      "store_shared",
      "This project keeps its runs in PostgreSQL. Point the other machine at the same database instead of copying it."
    ))
    : Effect.succeed(paths)
}

interface RunRow {
  readonly runId: string
  readonly status: string
  readonly hostId: string | null
  readonly pid: number | null
  readonly nonce: string | null
  readonly heartbeatAtMs: number | null
  readonly parkedBy: string | null
}

const decodeOwner = Schema.decodeUnknownOption(Schema.fromJsonString(Ownership.OwnerId))

/** Every unsettled run one snapshot holds. */
const unsettled = (database: string) =>
  Effect.flatMap(SqlClient, (sql) =>
    sql<RunRow>`
      SELECT run_id AS "runId", status, owner_host_id AS "hostId", owner_pid AS "pid", owner_nonce AS "nonce",
        heartbeat_at_ms AS "heartbeatAtMs", json_extract(state_json, '$.parkedBy') AS "parkedBy"
      FROM flows_runs WHERE status NOT IN ('completed', 'failed', 'cancelled') ORDER BY created_at_ms, run_id
    `).pipe(Effect.provide(NodeDatabase.layer({ filename: database, readOnly: true })))

/**
 * The process that may still drive `row`, or `undefined` when none can.
 *
 * On this host the process table answers. A run another host drives is live
 * while its lease is fresh, and a park another host left says nothing about
 * that host, so it does not hold an export back.
 */
const driver = (row: RunRow, nowMs: number): Effect.Effect<Ownership.OwnerId | undefined> => {
  const owner = row.hostId !== null && row.pid !== null
    ? { hostId: row.hostId, pid: row.pid, nonce: row.nonce ?? "" }
    : Option.getOrUndefined(decodeOwner(row.parkedBy))
  if (owner === undefined) return Effect.succeed(undefined)
  if (owner.hostId === hostname()) {
    return Effect.map(
      HostLiveness.isAlive({ hostId: hostname(), samePidPolicy: "probe" })(owner),
      (alive) => alive ? owner : undefined
    )
  }
  const fresh = row.heartbeatAtMs !== null &&
    row.heartbeatAtMs >= nowMs - Duration.toMillis(Ownership.heartbeatStaleAfter)
  return Effect.succeed(fresh ? owner : undefined)
}

const digestOf = (file: string): string => createHash("sha256").update(readFileSync(file)).digest("hex")

const filesUnder = (directory: string): ReadonlyArray<string> =>
  existsSync(directory)
    ? readdirSync(directory, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name).slice(directory.length + 1).replaceAll("\\", "/")).sort()
    : []

const host = Layer.mergeAll(NodeFileSystem.layer, NodeCrypto.layer)

/** A project's stores are as large as its history, and every byte is hashed in chunks. */
const maxFileSizeBytes = Number.MAX_SAFE_INTEGER

// A driver can commit a step after VACUUM takes its snapshot and die before
// the liveness probe. Compare data_version on the same read-only connection
// across the entire copy, so that step cannot disappear from a successful export.
const watchStore = (filename: string) =>
  Effect.gen(function*() {
    const sql = Context.get(yield* Layer.build(NodeDatabase.layer({ filename, readOnly: true })), SqlClient)
    const version = sql<{ data_version: number }>`PRAGMA data_version`.pipe(Effect.map((rows) => rows[0]!.data_version))
    const start = yield* version
    return Effect.map(version, (current) => current === start)
  })

const snapshot = (database: string, directory: string, objectsDirectory?: string) =>
  DisasterRecovery.backup({
    directory,
    objectsDirectory,
    maxFileSizeBytes,
    snapshotDatabaseLayer: (filename) => NodeDatabase.layer({ filename })
  }).pipe(Effect.provide(Layer.mergeAll(host, NodeDatabase.layer({ filename: database }))))

const failure = (code: string, what: string) => (cause: unknown) =>
  cause instanceof CliError.Refused
    ? cause
    : refused(code, `${what}: ${cause instanceof Error ? cause.message : String(cause)}`, "infra")

const empty = (directory: string): boolean => !existsSync(directory) || readdirSync(directory).length === 0

/**
 * Writes every run of the project at `root` into an empty `directory`.
 *
 * The owners are read from the snapshot, not from the live store, so a run
 * that starts during the export cannot slip between the check and the copy.
 *
 * @category constructors
 * @since 1.0.0
 */
export const exportRuns = (root: string, directory: string): Effect.Effect<Report, CliError.Refused> =>
  Effect.gen(function*() {
    const paths = yield* sqliteOnly(root)
    if (!existsSync(paths.control)) {
      return yield* Effect.fail(refused("runs_missing", `No runs are recorded under ${paths.state}.`))
    }
    if (!empty(directory)) {
      return yield* Effect.fail(refused("not_empty", `${directory} is not empty. Name a new directory.`))
    }
    const hasEngine = existsSync(paths.engine)
    return yield* Effect.gen(function*() {
      mkdirSync(directory, { recursive: true, mode: 0o700 })
      const controlStable = yield* watchStore(paths.control)
      const engineStable = hasEngine ? yield* watchStore(paths.engine) : Effect.sync(() => !existsSync(paths.engine))
      const control = join(directory, "control")
      const engine = join(directory, "engine")
      yield* snapshot(paths.control, control)
      if (hasEngine) yield* snapshot(paths.engine, engine, existsSync(paths.objects) ? paths.objects : undefined)
      const nowMs = Date.now()
      const listed = yield* unsettled(join(control, DisasterRecovery.databaseFileName))
      const native = hasEngine ? yield* unsettled(join(engine, DisasterRecovery.databaseFileName)) : []
      for (const row of [...listed, ...native]) {
        const owner = yield* driver(row, nowMs)
        if (owner === undefined) continue
        return yield* Effect.fail(refused(
          "run_active",
          `Run ${row.runId} is still held by process ${owner.pid} on ${owner.hostId}. A copy would let two machines ` +
            `finish it. Wait for the run to settle, or stop that process, then export again.`
        ))
      }
      // After the databases, because a run saves its code before it records it.
      const source = join(paths.state, "executions")
      const executions = filesUnder(source).map((file) => {
        const target = join(directory, "executions", file)
        mkdirSync(dirname(target), { recursive: true })
        copyFileSync(join(source, file), target)
        return { file, sha256: digestOf(target) }
      })
      if (!(yield* controlStable) || !(yield* engineStable)) {
        return yield* Effect.fail(refused(
          "runs_changed",
          "The run stores changed during export. Wait for the workers to settle, then export again."
        ))
      }
      const unfinished = listed.map(({ runId, status }) => ({ runId, status }))
      writeFileSync(
        join(directory, manifestName),
        `${
          JSON.stringify(
            {
              formatVersion: 1,
              smithersVersion: packageVersion,
              exportedAtMs: nowMs,
              engine: hasEngine,
              unfinished,
              executions
            } satisfies typeof Manifest.Type,
            null,
            2
          )
        }\n`,
        { mode: 0o600 }
      )
      return {
        directory,
        unfinished,
        next: unfinished.length === 0
          ? "Import this directory in a checkout of the same commit."
          : "Import this directory in a checkout of the same commit, and resume each run there only. " +
            "Cancel it here with `smthrs runs cancel <run>` so this machine cannot finish it too."
      }
    }).pipe(
      Effect.scoped,
      Effect.onError(() => Effect.sync(() => rmSync(directory, { recursive: true, force: true }))),
      Effect.mapError(failure("export_failed", "The runs could not be exported"))
    )
  })

const restore = (backupDirectory: string, targetDirectory: string) =>
  DisasterRecovery.restoreAndFence({
    backupDirectory,
    targetDirectory,
    maxFileSizeBytes,
    databaseLayer: (filename) => Layer.provideMerge(DurableWriter.layer(), NodeDatabase.layer({ filename }))
  }).pipe(Effect.provide(host))

/**
 * Forgets which process parked each run. Its host is the exporting machine,
 * whose process table this one cannot read, so a resume would be handed to it
 * forever. The export established that the process is gone.
 */
const releaseParks = (database: string) =>
  Effect.flatMap(
    SqlClient,
    (sql) =>
      sql`UPDATE flows_runs SET state_json = json_remove(state_json, '$.parkedBy', '$.ownerId')
      WHERE status NOT IN ('completed', 'failed', 'cancelled')
        AND (json_extract(state_json, '$.parkedBy') IS NOT NULL OR json_extract(state_json, '$.ownerId') IS NOT NULL)`
  )
    .pipe(Effect.provide(NodeDatabase.layer({ filename: database })))

/**
 * Restores an export into the project at `root`, which must hold no runs yet.
 *
 * Everything is verified and fenced in a staging directory beside the stores
 * and then renamed into place, so a refused import leaves the project as it was.
 *
 * @category constructors
 * @since 1.0.0
 */
export const importRuns = (root: string, directory: string): Effect.Effect<Report, CliError.Refused> =>
  Effect.gen(function*() {
    const paths = yield* sqliteOnly(root)
    const occupied = [paths.control, paths.engine, paths.objects, join(paths.state, "executions")]
      .find((path) => existsSync(path) && (path.endsWith(".db") || !empty(path)))
    if (occupied !== undefined) {
      return yield* Effect.fail(refused(
        "runs_exist",
        `This project already holds runs (${occupied}). Import into a fresh checkout.`
      ))
    }
    const manifestFile = join(directory, manifestName)
    if (!existsSync(manifestFile)) {
      return yield* Effect.fail(
        refused("not_an_export", `${directory} holds no ${manifestName}. Run runs export first.`)
      )
    }
    const staging = join(paths.state, `import-${process.pid}`)
    return yield* Effect.gen(function*() {
      const manifest = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Manifest))(
        readFileSync(manifestFile, "utf8")
      )
      mkdirSync(paths.state, { recursive: true, mode: 0o700 })
      mkdirSync(staging, { mode: 0o700 })
      const control = join(staging, "control")
      const engine = join(staging, "engine")
      yield* restore(join(directory, "control"), control)
      yield* releaseParks(join(control, DisasterRecovery.databaseFileName))
      if (manifest.engine) yield* restore(join(directory, "engine"), engine)
      for (const { file, sha256 } of manifest.executions) {
        const target = join(staging, "executions", file)
        if (!target.startsWith(join(staging, "executions") + "/")) {
          return yield* Effect.fail(refused("invalid_export", `${file} leaves the export directory`))
        }
        mkdirSync(dirname(target), { recursive: true })
        copyFileSync(join(directory, "executions", file), target)
        if (digestOf(target) !== sha256) {
          return yield* Effect.fail(refused("invalid_export", `executions/${file} does not match its recorded digest`))
        }
      }
      if (existsSync(join(staging, "executions"))) {
        renameSync(join(staging, "executions"), join(paths.state, "executions"))
      }
      if (existsSync(join(engine, "objects"))) renameSync(join(engine, "objects"), paths.objects)
      // The control store last: it is what makes the runs visible.
      for (const [from, to] of [...(manifest.engine ? [[engine, paths.engine]] : []), [control, paths.control]]) {
        const database = join(from!, DisasterRecovery.databaseFileName)
        chmodSync(database, 0o600)
        renameSync(database, to!)
      }
      return {
        directory,
        unfinished: manifest.unfinished,
        next: manifest.unfinished.length === 0
          ? "Every imported run has settled. Read one with `smthrs runs show <run>`."
          : "Check unfinished writes at their destination, then run `smthrs runs resume <run>`."
      }
    }).pipe(
      Effect.ensuring(Effect.sync(() => rmSync(staging, { recursive: true, force: true }))),
      Effect.mapError(failure("import_failed", "The runs could not be imported"))
    )
  })
