/**
 * `smthrs try`: a failing check, one edit and a passing recheck, in a scratch
 * directory this module creates and removes.
 *
 * The exercise shows the loop Smithers runs in a repository, before anyone
 * signs in to a model. The edit is scripted and every report says so. Each
 * check is a new process that computes its answer from the file on disk, and
 * the exercise fails unless the first one fails for the planted bug and the
 * second one passes with the check itself unchanged.
 *
 * It does not start a durable run: nothing outlives the command, so there is
 * nothing to resume, and it must work where no engine store can be opened.
 *
 * @since 1.0.0
 */

import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import { Context, Effect, Layer } from "effect"
import * as FileSystem from "effect/FileSystem"
import { execFile } from "node:child_process"
import { join } from "node:path"
import * as CliError from "./CliError.ts"
import type * as Environment from "./Environment.ts"

/** The module with the planted bug, and the check that catches it. */
const sourceFile = "cart.mjs"
const checkFile = "check.mjs"

const brokenLine = "  items.reduce((sum, item) => sum + item.price, 0)"
const repairedLine = "  items.reduce((sum, item) => sum + item.price * item.quantity, 0)"

const source = `export const total = (items) =>\n${brokenLine}\n`
const check = `import { total } from "./${sourceFile}"

const expected = 10
const actual = total([{ price: 3, quantity: 2 }, { price: 4, quantity: 1 }])
console.log(\`expected \${expected}, got \${actual}\`)
process.exitCode = actual === expected ? 0 : 1
`

/** What the check prints for the planted bug, and for the repair. */
const failingOutput = "expected 10, got 7"
const passingOutput = "expected 10, got 10"

/** How long one check may take before it is stopped. */
const checkTimeoutMillis = 30_000

/**
 * One run of the check.
 *
 * @category models
 * @since 1.0.0
 */
export interface Check {
  /** The exit status, or `null` when a signal ended the process. */
  readonly exitCode: number | null
  /** What the check printed, trimmed. */
  readonly output: string
}

/**
 * The one line the exercise changes.
 *
 * @category models
 * @since 1.0.0
 */
export interface Edit {
  readonly file: string
  readonly before: string
  readonly after: string
}

/**
 * A completed exercise. There is no report for one that did not pass.
 *
 * @category models
 * @since 1.0.0
 */
export interface Report {
  readonly status: "passed"
  /** The edit is scripted, so a pass says nothing about a model. */
  readonly modelUsed: false
  readonly check: string
  readonly before: Check
  readonly edit: Edit
  readonly after: Check
}

/**
 * The scripted repair.
 *
 * @category constants
 * @since 1.0.0
 */
export const edit: Edit = { file: sourceFile, before: brokenLine, after: repairedLine }

/**
 * Runs the exercise's check in a directory, each time in a new process.
 *
 * @category services
 * @since 1.0.0
 */
export class Checker extends Context.Service<Checker, {
  readonly check: (directory: string) => Effect.Effect<Check, CliError.Refused>
}>()("@smthrs/cli/Try/Checker") {}

const unavailable = (message: string) =>
  new CliError.Refused({ fault: "infra", code: "practice_unavailable", message })

/**
 * The check on this process's own runtime. The child receives none of the
 * caller's environment except the variable Windows needs to start a program,
 * so it sees no credential and no `NODE_OPTIONS`.
 */
const spawnCheck = (environment: Environment.Source, directory: string): Effect.Effect<Check, CliError.Refused> =>
  Effect.callback<Check, CliError.Refused>((resume, signal) => {
    const systemRoot = environment["SystemRoot"]
    const child = execFile(
      process.execPath,
      [checkFile],
      {
        cwd: directory,
        encoding: "utf8",
        // A compiled TUI is its own executable; this makes it act as Bun. Node and Bun ignore it.
        env: { BUN_BE_BUN: "1", ...(systemRoot === undefined ? {} : { SystemRoot: systemRoot }) },
        signal,
        timeout: checkTimeoutMillis,
        windowsHide: true
      },
      (error, stdout, stderr) => {
        const exitCode = error === null ? 0 : error.code ?? null
        // A string is a system error code such as ENOENT, not an exit status.
        if (typeof exitCode === "string") {
          resume(Effect.fail(unavailable(`The practice check could not start: ${error?.message ?? exitCode}`)))
          return
        }
        resume(Effect.succeed({ exitCode, output: `${stdout}${stderr}`.trim() }))
      }
    )
    // An abort reaches the callback above before the process has ended, so wait for the exit itself.
    const ended = new Promise<void>((resolve) => {
      child.once("exit", () => resolve())
      child.once("error", () => {
        if (child.pid === undefined) resolve()
      })
    })
    // The scratch directory is removed only after the stopped check has left it.
    return Effect.promise(() => ended)
  })

/**
 * The exercise's host: this machine's files, and checks on this process's own
 * runtime.
 *
 * @category layers
 * @since 1.0.0
 */
export const layer = (environment: Environment.Source): Layer.Layer<Checker | FileSystem.FileSystem> =>
  Layer.merge(
    NodeFileSystem.layer,
    Layer.succeed(Checker)({ check: (directory) => spawnCheck(environment, directory) })
  )

const described = (result: Check): string =>
  `${result.exitCode === null ? "stopped by a signal" : `exit ${result.exitCode}`}${
    result.output === "" ? ", no output" : `: ${result.output}`
  }`

/**
 * Runs the exercise and removes its scratch directory, however it ends.
 *
 * @category execution
 * @since 1.0.0
 */
export const run: Effect.Effect<Report, CliError.Refused, Checker | FileSystem.FileSystem> = Effect.gen(function*() {
  const files = yield* FileSystem.FileSystem
  const checker = yield* Checker
  const directory = yield* files.makeTempDirectoryScoped({ prefix: "smthrs-try-" })
  const sourcePath = join(directory, sourceFile)
  const checkPath = join(directory, checkFile)
  yield* files.writeFileString(sourcePath, source)
  yield* files.writeFileString(checkPath, check)

  const before = yield* checker.check(directory)
  if (before.exitCode !== 1 || before.output !== failingOutput) {
    return yield* new CliError.Refused({
      fault: "bug",
      code: "practice_check_unexpected",
      message: `The practice check should fail with "${failingOutput}" before the repair (${described(before)}).`
    })
  }

  yield* files.writeFileString(sourcePath, (yield* files.readFileString(sourcePath)).replace(edit.before, edit.after))

  const after = yield* checker.check(directory)
  // Exit 0 alone is not a pass: the same check must have computed the right total.
  const unchanged = (yield* files.readFileString(checkPath)) === check
  if (after.exitCode !== 0 || after.output !== passingOutput || !unchanged) {
    return yield* new CliError.Refused({
      fault: "bug",
      code: "practice_recheck_failed",
      message: unchanged
        ? `The practice repair did not pass its recheck (${described(after)}).`
        : "The practice check changed during the exercise, so its result does not count."
    })
  }
  return { status: "passed", modelUsed: false, check: checkFile, before, edit, after } as const
}).pipe(
  Effect.scoped,
  Effect.catchTag("PlatformError", (error) =>
    Effect.fail(
      unavailable(`The practice repair needs a writable temporary directory; set TMPDIR to one. ${error.message}`)
    ))
)

/**
 * The report as a person reads it.
 *
 * @category conversions
 * @since 1.0.0
 */
export const render = (report: Report): string =>
  [
    "Practice repair in a scratch directory.",
    "The edit is scripted; no model ran.",
    "",
    `${report.check} failed: ${report.before.output}`,
    "",
    report.edit.file,
    `- ${report.edit.before.trim()}`,
    `+ ${report.edit.after.trim()}`,
    "",
    `${report.check} passed in a new process: ${report.after.output}`,
    "",
    "The scratch directory is removed. Your files are unchanged."
  ].join("\n")
