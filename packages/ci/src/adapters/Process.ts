/**
 * One child process, started by argv (never through a shell), with its exit
 * status and captured output.
 *
 * @since 1.0.0
 */

import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process"

/**
 * How a child process ended.
 *
 * @category models
 * @since 1.0.0
 */
export interface Exited {
  readonly code: number | null
  readonly signal: string | null
  readonly stdout: string
  readonly stderr: string
}

/**
 * Why a child process could not start.
 *
 * @category errors
 * @since 1.0.0
 */
export class SpawnError extends Data.TaggedError("SpawnError")<{
  readonly command: string
  readonly detail: string
}> {}

/**
 * Where and how a child runs.
 *
 * @category models
 * @since 1.0.0
 */
export interface RunOptions {
  readonly cwd?: string | undefined
  readonly env: Readonly<Record<string, string>>
  readonly input?: string | undefined
}

/**
 * Run `command` with `args` to completion.
 *
 * @category processes
 * @since 1.0.0
 * @throws {never}
 */
export const run = (
  command: string,
  args: ReadonlyArray<string>,
  options: RunOptions
): Effect.Effect<Exited, SpawnError> =>
  Effect.callback<Exited, SpawnError>((resume) => {
    let child: ChildProcessWithoutNullStreams
    try {
      child = spawn(command, [...args], { cwd: options.cwd, env: { ...options.env }, stdio: ["pipe", "pipe", "pipe"] })
    } catch (error) {
      // An argument or variable Node refuses (a NUL byte) fails before any process exists.
      resume(Effect.fail(new SpawnError({ command, detail: String(error) })))
      return
    }
    const stdout: Array<Buffer> = []
    const stderr: Array<Buffer> = []
    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk))
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk))
    child.on("error", (error) => resume(Effect.fail(new SpawnError({ command, detail: error.message }))))
    child.on("close", (code, signal) =>
      resume(Effect.succeed({
        code,
        signal,
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8")
      })))
    // A child may exit before it reads its input (git exits at once on a missing object). Writing to its closed pipe
    // fails with EPIPE, which its exit status already answers; left unheard, it would end this process instead.
    child.stdin.on("error", () => undefined)
    child.stdin.end(options.input ?? "")
  })
