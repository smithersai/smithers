/** One command's limits and result, shared by the local and hosted terminal bridges. */
import { Effect, Stream } from "effect"
import { HubTransportError } from "../src/protocol/Errors.ts"
import type { SandboxExecResponse } from "../src/protocol/Schemas.ts"
import { redactCredentials } from "./Redaction.ts"

/** Longer than the longest agent CI run (900 seconds plus its shutdown grace). */
export const MAX_EXEC_TIMEOUT_MS = 16 * 60_000
export const MAX_EXEC_OUTPUT_BYTES = 256 * 1024

/** A caller's limit within the ceiling. A missing or malformed one never means unlimited. */
export const execTimeoutMs = (requested: unknown, fallback = MAX_EXEC_TIMEOUT_MS): number =>
  typeof requested === "number" && Number.isFinite(requested)
    ? Math.min(Math.max(1, Math.trunc(requested)), MAX_EXEC_TIMEOUT_MS)
    : fallback

export interface RunningCommand<E, R> {
  readonly stdout: Stream.Stream<Uint8Array, E, R>
  readonly stderr: Stream.Stream<Uint8Array, E, R>
  readonly exitCode: Effect.Effect<number, E, R>
}

const collect = <E, R>(stream: Stream.Stream<Uint8Array, E, R>, maxBytes: number) =>
  Effect.suspend(() => {
    const chunks: Array<Uint8Array> = []
    let total = 0
    let truncated = false
    return Stream.runForEach(stream, (chunk) => Effect.sync(() => {
      const kept = chunk.subarray(0, maxBytes - total)
      if (kept.byteLength < chunk.byteLength) truncated = true
      if (kept.byteLength === 0) return
      // A producer may reuse its buffer, so keep a copy.
      chunks.push(kept.slice())
      total += kept.byteLength
    })).pipe(
      Effect.mapError(() => new HubTransportError({
        status: 503, code: "exec_output_failed", message: "Command output was interrupted. The result is incomplete.",
      })),
      Effect.map(() => {
        const merged = new Uint8Array(total)
        let offset = 0
        for (const chunk of chunks) { merged.set(chunk, offset); offset += chunk.byteLength }
        return { text: new TextDecoder().decode(merged), truncated }
      }),
    )
  })

/**
 * Wait for a spawned command. The caller owns its scope: closing the scope after
 * `exec_timeout` is what ends the process.
 */
export const collectCommand = <E, R>(
  command: RunningCommand<E, R>,
  options: { readonly timeoutMs: number; readonly startedAt: number; readonly maxOutputBytes?: number },
): Effect.Effect<SandboxExecResponse, E | HubTransportError, R> => {
  const maxBytes = options.maxOutputBytes ?? MAX_EXEC_OUTPUT_BYTES
  return Effect.all([collect(command.stdout, maxBytes), collect(command.stderr, maxBytes), command.exitCode], { concurrency: "unbounded" }).pipe(
    Effect.map(([stdout, stderr, exitCode]) => ({
      exitCode,
      output: redactCredentials(stdout.text + stderr.text),
      durationMs: Date.now() - options.startedAt,
      ...(stdout.truncated || stderr.truncated ? { truncated: true as const } : {}),
    })),
    Effect.timeoutOrElse({
      duration: options.timeoutMs,
      orElse: () => Effect.fail(new HubTransportError({
        status: 504, code: "exec_timeout", message: `Command stopped after ${options.timeoutMs} ms.`,
      })),
    }),
  )
}
