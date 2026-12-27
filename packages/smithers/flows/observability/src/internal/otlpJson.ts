/** Shared OTLP/HTTP JSON wire limits and field names. */
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"

export const rejectedKey = {
  logs: "rejectedLogRecords",
  traces: "rejectedSpans",
  metrics: "rejectedDataPoints"
} as const

const route = /\/v1\/(logs|traces|metrics)$/
export const signalOf = (url: string) => route.exec(url.split("?")[0]!)?.[1] as keyof typeof rejectedKey | undefined

/** Reads the body as text, failing with 413 as soon as it passes `limit` bytes. */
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
