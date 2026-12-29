/**
 * Private guest SDK framing only. Native RPC, replay reconciliation and PTY
 * ownership remain in the official zmux SDK inside the container.
 *
 * @since 1.0.0-rc.24
 */

import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"

/**
 * Bounded sanitized failure codes emitted by the private zmux guest bridge.
 *
 * @category constants
 * @since 1.0.0-rc.24
 */
export const failureCodes = [
  "slow_reader",
  "initial_output_overflow",
  "output_gap",
  "session_replaced",
  "invalid_arguments",
  "daemon_disconnected",
  "input_overflow",
  "terminal_transport_failed",
  "invalid_frame",
  "incomplete_frame",
  "terminal_ready_timeout"
] as const
const allowed = new Set<string>(failureCodes)

/**
 * Typed failure raised when the private zmux guest bridge emits an error or malformed frame.
 *
 * @category errors
 * @since 1.0.0-rc.24
 */
export class BridgeFailure extends Schema.TaggedError<BridgeFailure>()("ZmuxBridgeFailure", { code: Schema.String }) {
}
const encoder = new TextEncoder()

/**
 * Encode a mode frame switching guest write authority on or off.
 *
 * @category constructors
 * @since 1.0.0-rc.24
 */
export const mode = (write: boolean) => encoder.encode(JSON.stringify({ type: "mode", write }) + "\n")

/**
 * Encode a terminal resize frame for the private zmux guest bridge.
 *
 * @category constructors
 * @since 1.0.0-rc.24
 */
export const resize = (cols: number, rows: number) =>
  encoder.encode(JSON.stringify({ type: "resize", cols, rows }) + "\n")

/**
 * Encode raw terminal input bytes into a base64 NDJSON frame for the private zmux guest bridge.
 *
 * @category constructors
 * @since 1.0.0-rc.24
 */
export const input = (bytes: Uint8Array) => {
  let raw = ""
  for (const value of bytes) {
    raw += String.fromCharCode(value)
  }
  return encoder.encode(JSON.stringify({ type: "input", data: btoa(raw) }) + "\n")
}
function* slices(bytes: Uint8Array) {
  for (let offset = 0; offset < bytes.length; offset += 65536) {
    yield bytes.subarray(offset, offset + 65536)
  }
}

/** One decoded step of the guest's output, in the order the guest wrote it. */
interface Frame {
  readonly data?: Uint8Array
  readonly end?: true
  readonly failure?: BridgeFailure
}

/**
 * Bounds each private frame before parsing; errors never carry its contents.
 *
 * @category streams
 * @since 1.0.0-rc.24
 */
export const output = <E, R>(
  stdout: Stream.Stream<Uint8Array, E, R>,
  onReady?: (exited: boolean) => void
): Stream.Stream<Uint8Array, E | BridgeFailure, R> =>
  Stream.suspend(() => {
    const decoder = new TextDecoder()
    let pending = ""
    let ready = false
    let frames: Array<Frame> = []
    return stdout.pipe(
      Stream.flatMap((chunk) => Stream.fromIterable(slices(chunk))),
      Stream.mapEffect((chunk) =>
        Effect.try({
          try: () => {
            pending += decoder.decode(chunk, { stream: true })
            frames = []
            for (;;) {
              const newline = pending.indexOf("\n")
              if (newline < 0) {
                break
              }
              if (newline > 128 * 1024) {
                throw new BridgeFailure({ code: "invalid_frame" })
              }
              const value: unknown = JSON.parse(pending.slice(0, newline))
              pending = pending.slice(newline + 1)
              if (!value || typeof value !== "object") {
                throw new BridgeFailure({ code: "invalid_frame" })
              }
              const frame = value as Record<string, unknown>
              if (frame.type === "ready" && typeof frame.exited === "boolean" && !ready) {
                ready = true
                onReady?.(frame.exited)
              } else if (frame.type === "output" && ready && typeof frame.data === "string") {
                const raw = atob(frame.data)
                if (raw.length > 65536) {
                  throw new BridgeFailure({ code: "invalid_frame" })
                }
                frames.push({ data: Uint8Array.from(raw, (char) => char.charCodeAt(0)) })
              } else if (frame.type === "ended" && ready) {
                frames.push({ end: true })
              } else if (frame.type === "error") {
                throw new BridgeFailure({
                  code: typeof frame.code === "string" && allowed.has(frame.code)
                    ? frame.code
                    : "terminal_transport_failed"
                })
              } else {
                throw new BridgeFailure({ code: "invalid_frame" })
              }
            }
            if (pending.length > 128 * 1024) {
              throw new BridgeFailure({ code: "invalid_frame" })
            }
            return frames
          },
          catch: (cause) => cause instanceof BridgeFailure ? cause : new BridgeFailure({ code: "invalid_frame" })
        }).pipe(
          // Frames decoded before the failure still go out, however the transport chunked them.
          Effect.catch((failure) => Effect.succeed<Array<Frame>>([...frames, { failure }]))
        )
      ),
      Stream.flatMap((frames) => Stream.fromIterable(frames)),
      Stream.mapEffect((frame) => frame.failure === undefined ? Effect.succeed(frame) : Effect.fail(frame.failure)),
      // A complete stream terminates at its explicit ended frame below. Reaching
      // transport EOF first always means the guest protocol was interrupted.
      Stream.concat(Stream.fromEffect(Effect.fail(new BridgeFailure({ code: "incomplete_frame" })))),
      Stream.takeWhile((frame) => frame.end !== true),
      Stream.map((frame) => frame.data!)
    )
  })
