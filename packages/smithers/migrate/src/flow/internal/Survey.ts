/**
 * Layout checks and inventory shared by the standalone planner and the migration workflow.
 *
 * @since 1.0.0-rc.30
 */

import * as Effect from "effect/Effect"
import type * as FileSystem from "effect/FileSystem"
import type * as Path from "effect/Path"
import { make, type MigrateError } from "../../MigrateError.ts"
import * as RunState from "../../RunState.ts"
import * as Scan from "../../Scan.ts"
import * as Options from "../Options.ts"

/**
 * The files SQLite keeps beside a database: the rollback journal, the
 * shared-memory index, and the write-ahead log. WAL frames hold whole database
 * pages, so each one is as private as the database it belongs to.
 */
const sqliteSidecars = ["-journal", "-shm", "-wal"] as const

/**
 * Every path that holds 0.x run state, which no unit may read, write, move,
 * or resume.
 *
 * Each database brings its SQLite sidecars, whether or not they exist at scan
 * time: a connection that opens during the run creates them.
 *
 * Project-relative, except the gateway state files, which live outside the
 * project and stay absolute on purpose: the deny rules and the run-state
 * digests both take an absolute entry as it is, so the files that are really
 * on disk are the ones covered.
 *
 * @category combinators
 * @since 1.0.0-rc.0
 */
export const runStatePaths = (result: Scan.ScanResult): ReadonlyArray<string> =>
  [
    ...result.runState.databases.flatMap((database) => [
      database.path,
      ...sqliteSidecars.map((suffix) => `${database.path}${suffix}`)
    ]),
    ...result.runState.stateDirs.map((entry) => entry.path),
    ...result.runState.gatewayState
  ].sort()

const scanOptions = (options: Options.MigrateOptions): Scan.Options => ({
  // The tool's own directory is never project source: it holds the archive
  // of what a previous run replaced, and a second run must not plan to
  // migrate the archive.
  ignore: [Options.reportDir(options)],
  // The host's state paths reach the scanners here, so the global state
  // directory and the gateway's temporary files are found by the run's own
  // scan and not only by a scanner test that passed them by hand.
  environment: Options.scanEnvironment(options.state),
  ...(options.state?.tmpdir === undefined ? {} : { runState: { tmpdir: options.state.tmpdir } }),
  flowsDir: Options.flowsDir(options),
  ...(options.units === undefined ? {} : { units: options.units }),
  ...(options.commands === undefined ? {} : {
    commands: {
      ...(options.commands.install === undefined ? {} : { install: options.commands.install }),
      ...(options.commands.format === undefined ? {} : { format: options.commands.format }),
      ...(options.commands.typecheck === undefined ? {} : { typecheck: options.commands.typecheck }),
      ...(options.commands.test === undefined ? {} : { test: options.commands.test })
    }
  })
})

/**
 * Why the report directory or the flows directory collides with what the
 * scan found, or `undefined` when neither does.
 *
 * The text checks in {@link module:Options.layoutIssue} and the filesystem
 * checks in {@link module:Options.validateLayout} run before anything is read.
 * This one needs the scan: a flows directory or a report directory under a
 * 0.x run-state root, or holding one, would write where the tool has promised
 * never to write.
 *
 * @category checks
 * @since 1.0.0-rc.0
 */
export const layoutConflict = (
  result: Scan.ScanResult,
  options: Options.MigrateOptions
): string | undefined => {
  const report = Options.reportDir(options)
  const flows = Options.flowsDir(options)
  const under = (inner: string, outer: string): boolean => inner === outer || inner.startsWith(`${outer}/`)
  const paths = runStatePaths(result)
  const guarded = [...new Set([...RunState.roots(result.runState), ...paths])].sort()
  for (const [label, directory] of [["reportDir", report], ["layout.flowsDir", flows]] as const) {
    for (const root of guarded) {
      // The flows directory may sit inside a root that is only a database's or
      // a state file's parent directory: the checkpoint carves it out of that
      // root (`Checkpoint.carveRoots`). It may not sit inside run state itself.
      const inside = label === "layout.flowsDir" && !paths.includes(root) ? false : under(directory, root)
      if (inside || under(root, directory)) {
        return `${label} "${directory}" overlaps the 0.x run-state path "${root}"`
      }
    }
  }
  return undefined
}

/**
 * Scans the project and renders the plan report.
 *
 * The layout is validated first, before a byte is read, and again against
 * what the scan found, before a byte is written: the report directory and the
 * flows directory have to name places inside the project that hold nothing
 * the migration reads or protects.
 *
 * @category execution
 * @since 1.0.0-rc.0
 */
export const scan = (
  options: Options.MigrateOptions
): Effect.Effect<Scan.ScanResult, MigrateError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    yield* Options.validateLayout(options)
    const result = yield* Scan.scan(options.root, scanOptions(options))
    const conflict = layoutConflict(result, options)
    if (conflict !== undefined) return yield* Effect.fail(make("invalid-layout", conflict))
    return result
  })

/**
 * Converts the validated survey to a report, including any outstanding run-state decisions.
 *
 * @category execution
 * @since 1.0.0-rc.30
 */
export const report = (options: Options.MigrateOptions, generatedAt: string) =>
  Effect.map(scan(options), (result) =>
    Scan.toReport(result, options.mode, generatedAt, {
      ...(options.acknowledgeRunState === undefined ? {} : { acknowledgeRunState: options.acknowledgeRunState })
    }))
