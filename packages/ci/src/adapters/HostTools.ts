/**
 * The versions of the host's own tools, detected once by asking each tool on
 * the `PATH` the checks run with. A tool that is missing, fails or does not
 * answer in time is left out, so no request for it is ever satisfied.
 *
 * @since 1.0.0
 */

import * as Effect from "effect/Effect"
import * as Os from "node:os"
import { run } from "./Process.ts"
import { type HostTools, versionIn } from "./Toolchains.ts"

/**
 * Each tool with the command that reports its version.
 *
 * @category constants
 * @since 1.0.0
 */
export const PROBES: ReadonlyArray<readonly [tool: string, command: string, args: ReadonlyArray<string>]> = [
  ["node", "node", ["--version"]],
  ["pnpm", "pnpm", ["--version"]],
  ["bun", "bun", ["--version"]],
  ["go", "go", ["version"]],
  ["python", "python3", ["--version"]],
  ["rust", "rustc", ["--version"]],
  // `java -version` answers on standard error.
  ["java", "java", ["-version"]],
  ["zig", "zig", ["version"]],
  ["ruby", "ruby", ["--version"]],
  ["dotnet", "dotnet", ["--version"]]
]

/**
 * How long one tool has to report its version.
 *
 * @category constants
 * @since 1.0.0
 */
export const PROBE_TIMEOUT = "5 seconds"

/**
 * The version one probe reports under `environment`, or `null` when it reports none.
 *
 * @category detection
 * @since 1.0.0
 * @throws {never}
 */
export const probe = (
  command: string,
  args: ReadonlyArray<string>,
  environment: Readonly<Record<string, string>>
): Effect.Effect<string | null> =>
  run(command, args, { cwd: Os.tmpdir(), env: environment }).pipe(
    Effect.timeout(PROBE_TIMEOUT),
    Effect.map((exited) => exited.code === 0 ? versionIn(`${exited.stdout}\n${exited.stderr}`) : null),
    // A tool the host does not have is the common case, not a failure: it is left out and logged.
    Effect.catch((error) => Effect.as(Effect.logDebug(`no version from ${command}`, error), null))
  )

/**
 * The host's tool versions under `environment`, the one the checks run with, probed at once.
 *
 * @category detection
 * @since 1.0.0
 * @throws {never}
 */
export const detectHostTools = (environment: Readonly<Record<string, string>>): Effect.Effect<HostTools> =>
  Effect.map(
    Effect.forEach(PROBES, ([tool, command, args]) =>
      Effect.map(probe(command, args, environment), (version) =>
        version === null ? [] : [[tool, version] as const]), {
      concurrency: "unbounded"
    }),
    (found) =>
      Object.fromEntries(found.flat())
  )
