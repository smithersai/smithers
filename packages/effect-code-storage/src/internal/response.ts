/**
 * Request lifetimes shared by Code Storage and smart HTTP.
 *
 * @since 0.2.0
 */

import type * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import type * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Metric from "effect/Metric"
import * as Stream from "effect/Stream"
import { ownBody } from "./responseScope.ts"

export { execute, openStream, ownBody } from "./responseScope.ts"

/**
 * Expose a single-use file stream with its opening metric registry. A
 * discarded body counts as a cancellation without reading a byte.
 *
 * @private
 * @since 0.2.0
 */
export const fileDownload = <E>(
  response: Pick<HttpClientResponse.HttpClientResponse, "headers" | "stream"> & {
    readonly release: Effect.Effect<void>
  },
  options: {
    readonly context: Context.Context<never>
    readonly declared: number | undefined
    readonly bytesRead: Metric.Counter<number>
    readonly transfers: Metric.Counter<number>
    readonly error: (code: "transport" | "invalid_response") => E
  }
) => {
  const context = options.context
  const bytes = Metric.withAttributes(options.bytesRead, { operation: "readFile" })
  const record = (outcome: string) =>
    Metric.update(Metric.withAttributes(options.transfers, { outcome }), 1).pipe(Effect.provideContext(context))
  // Only the end marker proves completion. A downstream take can succeed without reaching EOF.
  let outcome = "cancelled"
  let received = 0
  const body = response.stream.pipe(
    Stream.tap((chunk) => {
      received += chunk.length
      return Metric.update(bytes, chunk.length).pipe(Effect.provideContext(context))
    }),
    Stream.mapError(() => {
      outcome = "transport"
      return options.error("transport")
    }),
    Stream.concat(Stream.suspend(() => {
      if (options.declared !== undefined && received !== options.declared) {
        outcome = "invalid_response"
        return Stream.fail(options.error("invalid_response"))
      }
      outcome = "ok"
      return Stream.empty
    })),
    Stream.onExit(() => record(outcome))
  )
  return {
    blobSha: response.headers["x-blob-sha"],
    ...ownBody(body, response.release.pipe(Effect.andThen(record("cancelled"))), () => options.error("transport"))
  }
}
