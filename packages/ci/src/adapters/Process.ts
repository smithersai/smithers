/**
 * One child process, started by argv (never through a shell) by the host's
 * process spawner, with its exit status and captured output.
 *
 * @since 1.0.0
 */

import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import type * as PlatformError from "effect/PlatformError"
import * as ChildProcess from "effect/process/ChildProcess"
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner"
import * as Stream from "effect/Stream"
import { bytesOf, endOf, onHost, textOf } from "./ChildIO.ts"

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
 * Why a child process could not start, or could not be followed to its end.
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

// The operating system's own words (`spawn git ENOENT`) where the spawner kept them.
const spawnError = (command: string) => (error: PlatformError.PlatformError): SpawnError => {
  const cause = error.reason.cause
  return new SpawnError({ command, detail: cause instanceof Error ? cause.message : error.message })
}

/**
 * How a child process ended, with its output's exact bytes.
 *
 * @category models
 * @since 1.0.0
 */
export interface ExitedBytes extends Omit<Exited, "stdout"> {
  readonly stdout: Uint8Array
}

const started = <A>(
  command: string,
  args: ReadonlyArray<string>,
  options: RunOptions,
  collect: (stream: Stream.Stream<Uint8Array, PlatformError.PlatformError>) => Effect.Effect<
    A,
    PlatformError.PlatformError
  >
): Effect.Effect<Omit<Exited, "stdout"> & { readonly stdout: A }, SpawnError> =>
  onHost(Effect.scoped(Effect.gen(function*() {
    // Keep the same diagnostic on every host and never pass invalid argv to a custom spawner.
    if (args.some((arg) => arg.includes("\u0000"))) {
      return yield* new SpawnError({ command, detail: "Arguments must not contain null bytes" })
    }
    const spawner = yield* ChildProcessSpawner
    const handle = yield* spawner.spawn(ChildProcess.make(command, [...args], {
      cwd: options.cwd,
      env: { ...options.env },
      extendEnv: false,
      // A child may exit before it reads its input (git exits at once on a missing object). The spawner's writer takes
      // the closed pipe's EPIPE, which the exit status already answers.
      stdin: Stream.make(new TextEncoder().encode(options.input ?? "")),
      forceKillAfter: "5 seconds"
    })).pipe(
      Effect.mapError(spawnError(command)),
      // Node throws on an argument or variable it refuses (a NUL byte), before any process exists.
      Effect.catchDefect((defect) => Effect.fail(new SpawnError({ command, detail: String(defect) })))
    )
    const [stdout, stderr, end] = yield* Effect.all([
      collect(handle.stdout),
      textOf(handle.stderr),
      endOf(handle)
    ], { concurrency: "unbounded" }).pipe(Effect.mapError(spawnError(command)))
    return { ...end, stdout, stderr }
  })))

/**
 * Run `command` with `args` to completion, in exactly the environment `options.env` names. Interrupting it stops the
 * child, and kills one that outlives its stop signal.
 *
 * @category processes
 * @since 1.0.0
 * @throws {never}
 */
export const run = (
  command: string,
  args: ReadonlyArray<string>,
  options: RunOptions
): Effect.Effect<Exited, SpawnError> => started(command, args, options, textOf)

/**
 * Run `command` like `run`, answering its output's exact bytes: a reader that frames output by byte counts (`git
 * cat-file --batch`) never sees a length shifted by decoding.
 *
 * @category processes
 * @since 1.0.0
 * @throws {never}
 */
export const runBytes = (
  command: string,
  args: ReadonlyArray<string>,
  options: RunOptions
): Effect.Effect<ExitedBytes, SpawnError> => started(command, args, options, bytesOf)
