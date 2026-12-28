/**
 * Shared OTLP/HTTP JSON wire limits and field names.
 *
 * @since 1.0.0
 */

import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"

/**
 * The partial-success rejection field for each OTLP signal.
 *
 * @category constants
 * @since 1.0.0
 */
export const rejectedKey = {
  logs: "rejectedLogRecords",
  traces: "rejectedSpans",
  metrics: "rejectedDataPoints"
} as const

const route = /\/v1\/(logs|traces|metrics)$/

/**
 * Recognizes a terminal OTLP signal path, ignoring the query string.
 *
 * @category utilities
 * @since 1.0.0
 */
export const signalOf = (url: string) => route.exec(url.split("?")[0]!)?.[1] as keyof typeof rejectedKey | undefined

/**
 * Decodes UTF-8 across chunk boundaries. Fails with 413 above `limit` bytes
 * and 400 if the transport fails while reading the body.
 *
 * @category utilities
 * @since 1.0.0
 */
export const readText = (stream: Stream.Stream<Uint8Array, unknown>, limit: number): Effect.Effect<string, number> =>
  Effect.suspend(() => {
    const decoder = new TextDecoder()
    let bytes = 0
    let text = ""
    return stream.pipe(
      Stream.mapError(() => 400),
      Stream.runForEach((chunk) => {
        bytes += chunk.byteLength
        if (bytes > limit) return Effect.fail(413)
        text += decoder.decode(chunk, { stream: true })
        return Effect.void
      }),
      Effect.map(() => text + decoder.decode())
    )
  })
