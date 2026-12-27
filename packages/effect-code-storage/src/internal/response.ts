/**
 * Request lifetimes shared by Code Storage and smart HTTP.
 *
 * @since 0.2.0
 */

import type * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as HttpClient from "effect/http/HttpClient"
import type * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Metric from "effect/Metric"
import * as Option from "effect/Option"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"

/**
 * Abort the transport at scope close. Also cancel an unread Web body directly,
 * since an injected fetch can return a stream independent of the abort signal.
 *
 * @private
 * @since 0.2.0
 */
export const execute = (client: HttpClient.HttpClient, request: HttpClientRequest.HttpClientRequest) =>
  HttpClient.withScope(client).execute(request).pipe(
    Effect.tap((response) =>
      Effect.addFinalizer(() =>
        Effect.sync(() => {
          const web = Option.getOrUndefined(HttpClientResponse.toWeb(response))
          if (web?.body && !web.bodyUsed) {
            // Cancellation starts synchronously. A slow or failed underlying cleanup must not replace the result.
            void web.body.cancel().catch(() => undefined)
          }
        })
      )
    )
  )

/**
 * Transfer a successful exchange's scope to the returned body. Refused
 * responses and interrupted acquisitions release it before returning. Use
 * `release` to close an exchange without starting its body.
 *
 * @private
 * @since 0.2.0
 */
export const openStream = <E>(exchange: Effect.Effect<HttpClientResponse.HttpClientResponse, E, Scope.Scope>) =>
  Effect.gen(function*() {
    const scope = yield* Scope.make()
    return yield* exchange.pipe(
      Scope.provide(scope),
      Effect.map((response) => ({
        headers: response.headers,
        status: response.status,
        release: Effect.suspend(() => Scope.close(scope, Exit.void)),
        stream: response.stream.pipe(Stream.onExit((exit) => Scope.close(scope, exit)))
      })),
      Effect.onExit((exit) => (Exit.isFailure(exit) ? Scope.close(scope, exit) : Effect.void))
    )
  })

/**
 * Either the first pull or explicit disposal owns the response. Once the body
 * starts, its stream finalizers handle completion, failure and early stop.
 *
 * @private
 * @since 0.2.0
 */
export const ownBody = <A, E, F>(body: Stream.Stream<A, E>, discard: Effect.Effect<void>, closed: () => F) => {
  let claimed = false
  return {
    release: Effect.uninterruptible(Effect.suspend(() => {
      if (claimed) return Effect.void
      claimed = true
      return discard
    })),
    stream: Stream.suspend<A, E | F, never>(() => {
      if (claimed) return Stream.fail(closed())
      claimed = true
      return body
    })
  }
}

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
