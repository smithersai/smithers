/**
 * shell_command flow declaration and portable handler.
 *
 * A Codex CLI clone of the `shell_command` tool: string command, `workdir`,
 * `timeout_ms`, and the Codex output format (`Exit code:` / `Wall time:` /
 * `Output:` with middle token-budget truncation).
 *
 * Codex's `sandbox_permissions` / `justification` / `prefix_rule` approval
 * parameters are deliberately absent: the permission kernel owns
 * sandboxing and escalation in this harness.
 *
 * @since 1.0.0
 */

import type * as ChildProcessSpawner from "@smthrs/kernel/ChildProcessSpawner"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { formatExecOutputForModel } from "./internal/CodexText.ts"
import { capability, envelope } from "./internal/Declaration.ts"
import * as Exec from "./internal/Exec.ts"
import * as Timeout from "./internal/TimeoutMs.ts"
import type * as StdError from "./StdError.ts"

/**
 * Registry name for the shell_command flow. Matches the Codex CLI tool name.
 *
 * @category identifiers
 * @since 1.0.0
 */
export const name = "shell_command"

/**
 * Model-facing description of the shell_command flow. Matches the Codex CLI
 * (non-Windows) description.
 *
 * @category descriptions
 * @since 1.0.0
 */
export const description = "Runs a shell command and returns its output.\n" +
  "- Always set the `workdir` param when using the shell_command function. Do not use `cd` unless absolutely necessary."

/**
 * Default command timeout in milliseconds, matching Codex.
 *
 * @category constants
 * @since 1.0.0
 */
export const DEFAULT_TIMEOUT_MS = 10_000

/**
 * Maximum bytes retained from each stream while a shell command executes.
 *
 * Both capture and model display preserve the head and tail. Capture loss
 * is disclosed separately from the 10,000-token display budget, whose counts
 * describe only the retained output.
 *
 * @category constants
 * @since 1.0.0
 */
export const MAX_CAPTURE_BYTES = 8_000_000

/**
 * Default output token budget, matching Codex.
 *
 * @category constants
 * @since 1.0.0
 */
export const DEFAULT_MAX_OUTPUT_TOKENS = 10_000

/**
 * Timeout exit code reported to the model, matching Codex exec.
 *
 * @category constants
 * @since 1.0.0
 */
export const TIMEOUT_EXIT_CODE = 124

/**
 * Input schema for the shell_command flow.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Input = Schema.Struct({
  command: Schema.String.annotate({ description: "Shell script to run in the user's default shell." }),
  workdir: Schema.optional(
    Schema.String.annotate({ description: "Working directory for the command. Defaults to the turn cwd." })
  ),
  timeout_ms: Schema.optional(
    Timeout.TimeoutMs.annotate({
      description: "Maximum runtime: positive finite milliseconds up to 600000. Defaults to 10000 ms."
    })
  )
})

/**
 * Decoded input accepted by the `shell_command` flow.
 *
 * @category models
 * @since 1.0.0
 */
export type Input = typeof Input.Type

/**
 * Output schema for the shell_command flow.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Output = Schema.Struct({
  output: Schema.String.annotate({
    description: "Codex-formatted result: exit code, wall time, and possibly middle-truncated output"
  }),
  exitCode: Schema.Number.annotate({ description: "Command exit code; 124 when the command timed out" })
})

/**
 * Decoded output returned by the `shell_command` flow.
 *
 * @category models
 * @since 1.0.0
 */
export type Output = typeof Output.Type

/**
 * Static conservative effect envelope for the shell_command flow.
 *
 * @category effects
 * @since 1.0.0
 */
export const effects = envelope({ tier: "irreversible", mode: "expected", reads: [], writes: [] })

/**
 * Narrows the effect envelope for a decoded invocation.
 *
 * A command line carries no declared envelope, so an invocation says nothing
 * the registry-time worst case does not already say.
 *
 * @category effects
 * @since 1.0.0
 */
export const effectsFor = (_input: typeof Input.Type) => effects

/**
 * Capabilities required by the shell_command flow.
 *
 * @category capabilities
 * @since 1.0.0
 */
export const capabilities = [capability("proc:spawn", "*")]

/**
 * Declaration-only shell_command flow.
 *
 * @category flows
 * @since 1.0.0
 */
export const flow = { name, description, input: Input, output: Output, capabilities, effects } as const

// These observations are advice for the caller, never a verdict on whether
// a check ran. Keep raw process bytes separate and do no extra IO on failure.
const recoveryContext = (
  workdir: string | undefined,
  result: Pick<Exec.ExecResult, "exitCode" | "stdout" | "stderr">
): ReadonlyArray<string> => {
  if (result.exitCode === 0) return []
  const err = result.stderr.slice(0, 2048)
  const emptySuite = /(?:^|\n)(?:error: )?no (?:test files|tests) found\b/i
  let check: string
  if (result.exitCode === 127 && /: (?:command )?not found(?:\r?\n|$)|: command not found: /i.test(err)) {
    check = "executable lookup in the command environment"
  } else if (emptySuite.test(err) || emptySuite.test(result.stdout.slice(0, 2048))) {
    check = "test discovery and the filter relative to the starting directory"
  } else if (/\b(?:unknown|unrecognized|invalid) (?:option|flag)\b/i.test(err)) {
    check = "supported options for the installed version"
  } else if (/\bno such file or directory\b/i.test(err)) {
    check = "relative paths from the starting directory"
  } else {
    return []
  }

  // Only repeat short, plain relative directory names already supplied by
  // the caller. Host paths, shell text and process output stay out of hints.
  const context = workdir === undefined
    ? "Using default workdir"
    : /^[a-zA-Z0-9._-][a-zA-Z0-9._/-]{0,63}$/.test(workdir) && !workdir.split("/").includes("..")
    ? `Requested workdir "${workdir}"`
    : "Using explicit workdir"
  return [`Check ${check}. ${context}.`]
}

/**
 * Executes a shell command through the permission-aware kernel service and
 * renders the Codex model-facing output format.
 *
 * Non-zero exit codes and timeouts remain successful values, exactly as in
 * Codex; only host and permission failures use the typed error channel. A
 * timeout's output is what the command printed before it was stopped.
 *
 * @category handlers
 * @since 1.0.0
 */
export const run = Effect.fn("ShellCommand.run")(function*(
  input: typeof Input.Type
): Effect.fn.Return<typeof Output.Type, StdError.StdError, ChildProcessSpawner.ChildProcessSpawner> {
  const timeoutMs = input.timeout_ms ?? DEFAULT_TIMEOUT_MS
  yield* Timeout.validate(timeoutMs)
  const startedAt = Date.now()
  const result = yield* Exec.exec(input.command, {
    ...(input.workdir === undefined ? {} : { cwd: input.workdir }),
    timeoutMs,
    maxCaptureBytes: MAX_CAPTURE_BYTES,
    overflow: "ends"
  }).pipe(
    Effect.map((value) => ({ timedOut: false, value })),
    // A timeout always captures, so `captured` is present here.
    Effect.catchIf(
      (error) => error.code === "timeout",
      (error) => Effect.succeed({ timedOut: true, value: { exitCode: TIMEOUT_EXIT_CODE, ...error.captured! } })
    ),
    Effect.mapError((error) => Exec.toStdError(input.command, error))
  )
  const durationSeconds = (Date.now() - startedAt) / 1_000
  const aggregated = result.value.stderr === ""
    ? result.value.stdout
    : result.value.stdout === ""
    ? result.value.stderr
    : `${result.value.stdout}${result.value.stderr}`
  const captureNotices = ([
    ["stdout", result.value.stdoutDroppedBytes],
    ["stderr", result.value.stderrDroppedBytes]
  ] as const).flatMap(([stream, dropped]) =>
    dropped === 0
      ? []
      : [stream + " omitted " + dropped + " bytes during capture; line and token counts describe retained output."]
  )
  return {
    exitCode: result.value.exitCode,
    output: [
      ...captureNotices,
      ...(result.timedOut ? [] : recoveryContext(input.workdir, result.value)),
      formatExecOutputForModel({
        durationSeconds,
        exitCode: result.value.exitCode,
        maxOutputTokens: DEFAULT_MAX_OUTPUT_TOKENS,
        output: aggregated,
        ...(result.timedOut ? { timedOutAfterMs: timeoutMs } : {})
      })
    ].join("\n")
  }
})
