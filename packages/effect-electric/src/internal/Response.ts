/**
 * The shape proxy's response handling for buffered and streaming bodies.
 *
 * @since 0.2.0
 */

import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import type * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Stream from "effect/Stream"
import type { Options } from "../ShapeProxy.ts"
import { isMessage } from "./Batch.ts"

/**
 * Closed, content-free causes of a 503 response or a guarded 502.
 *
 * @private
 * @since 0.2.0
 */
export type Reason =
  | "sse_refused"
  | "shape_refused"
  | "electric_unavailable"
  | "electric_503"
  | "validate_failed"
  | "validate_superseded"
  | "replay_required"
  | "guarded_body_too_large"

/**
 * How the request ended.
 *
 * @private
 * @since 0.2.0
 */
export type Outcome = "complete" | "aborted" | "failed" | "superseded"

/** Headers of Electric's connection to the proxy. The host's server frames its own response to the browser. */
const hopByHop: ReadonlySet<string> = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade"
])

/** Headers that change the browser's state for the origin that answers, which is the app's, not the gateway's. */
const originState: ReadonlySet<string> = new Set(["set-cookie", "clear-site-data", "strict-transport-security"])

/**
 * Electric's headers that aren't passed on: `fetch` has already decoded the
 * body, so its encoding and length no longer hold, and the proxy is the
 * browser's own origin, so Electric's CORS headers would only open it to
 * other sites, and a gateway's cookie would become the app's.
 */
const dropped = (name: string) =>
  hopByHop.has(name) || originState.has(name) || name === "content-encoding" || name === "content-length" ||
  name.startsWith("access-control-")

/** Electric's headers that let a browser or CDN keep or revalidate a response; a `"no-store"` shape drops them. */
const caching: ReadonlySet<string> = new Set([
  "cache-control",
  "etag",
  "last-modified",
  "age",
  "surrogate-control",
  "cdn-cache-control",
  "expires"
])

/**
 * Reads an upstream body in a fiber of its own, and answers once `onChunk` fails or the body ends. Ending a body early
 * waits for its `cancel()`, which can stall, so no answer to the browser waits for that.
 */
const read = <E, F>(
  stream: Stream.Stream<Uint8Array, E>,
  onChunk: (chunk: Uint8Array) => Effect.Effect<void, F>
): Effect.Effect<void, E | F> =>
  Effect.gen(function*() {
    const answer = yield* Deferred.make<void, E | F>()
    const reading = yield* Stream.runForEach(
      stream,
      (chunk) => onChunk(chunk).pipe(Effect.tapError((failure) => Deferred.fail(answer, failure)))
    ).pipe(Effect.onExit((exit) => Deferred.done(answer, exit)), Effect.forkDetach)
    return yield* Deferred.await(answer).pipe(
      Effect.onInterrupt(() => Effect.forkDetach(Fiber.interrupt(reading)))
    )
  })

/**
 * Cancels a body nobody reads, so it holds no upstream connection open. A short one is read to its end instead.
 *
 * @private
 * @since 0.2.0
 */
export const discard = (stream: Stream.Stream<Uint8Array, unknown>): Effect.Effect<void> =>
  read(stream, () => Effect.void).pipe(Effect.timeout("10 millis"), Effect.ignore)

/** The request parameters Electric's 400 can name. The log takes a name only from here, so it carries no content. */
const parameterNames = [
  "table",
  "where",
  "params",
  "columns",
  "replica",
  "offset",
  "handle",
  "live",
  "cursor",
  "log",
  "secret",
  "source_id"
]

/** The parameters Electric's 400 refused. Its body also quotes the host's predicate and table, and stays here. */
const refusedParameters = (stream: Stream.Stream<Uint8Array, unknown>) => {
  const decoder = new TextDecoder()
  let text = ""
  return read(stream, (chunk) => {
    text += decoder.decode(chunk, { stream: true })
    return text.length > 16_384 ? Effect.fail("too_large" as const) : Effect.void
  }).pipe(
    Effect.timeout("1 second"),
    Effect.andThen(Effect.try(() => Object.keys(Object(Object(JSON.parse(text)).errors)))),
    Effect.map((names) => parameterNames.filter((name) => names.includes(name)).join(",")),
    Effect.orElseSucceed(() => "")
  )
}

// Called only after the wire check. Changes have a value record, controls and events have none.
const hasKeys = (message: Record<string, unknown>, keys: ReadonlyArray<string>) =>
  "key" in message ? keys.every((key) => Object.hasOwn(message.value as object, key)) : !("value" in message)

/**
 * Buffer a guarded response before calling host callbacks. Only wire failures become an upstream 502.
 *
 * @private
 * @since 0.2.0
 */
export const proxyResponse = <R>(input: {
  readonly response: HttpClientResponse.HttpClientResponse
  readonly rowAccess: Options<R>["rowAccess"]
  readonly limit: number
  readonly keeps: boolean
  readonly ownHeaders: Readonly<Record<string, string>>
  readonly correlationId: string
  readonly ended: (
    status: number,
    upstream: string,
    outcome?: Outcome,
    reason?: Reason,
    rejected?: string
  ) => Effect.Effect<void>
  readonly record: (bytes: number, outcome: Outcome) => Effect.Effect<void>
}) =>
  Effect.gen(function*() {
    const { response, rowAccess, limit, keeps, ownHeaders, correlationId, ended, record } = input
    const { status, headers, stream } = response
    const responseHeaders: Readonly<Record<string, string>> = {
      ...Object.fromEntries(
        Object.entries(headers).filter(([key]) => !dropped(key) && (keeps || !caching.has(key)))
      ),
      ...ownHeaders
    }
    // Buffering and the current access check share one completion boundary, before any cursor is returned.
    const buffered = yield* Effect.gen(function*() {
      const retryLater = (seconds = 1) =>
        HttpServerResponse.empty({ status: 503, headers: { ...ownHeaders, "retry-after": String(seconds) } })
      const validateRows = Effect.gen(function*() {
        const valid = yield* Effect.result(
          (rowAccess?.validate ?? Effect.succeed(true)).pipe(Effect.annotateLogs({ correlationId }))
        )
        if (Result.isFailure(valid)) {
          // Always a 503: the retry asks the shape Effect again, and only that decides a 401 or 403.
          yield* ended(503, valid.failure.upstream ?? "access", "failed", "validate_failed")
          return retryLater(valid.failure.retryAfter)
        }
        if (!valid.success) {
          yield* ended(503, "access", "superseded", "validate_superseded")
          return retryLater()
        }
        return undefined
      })
      // Idle polls must reconcile authority too: suppressed rows otherwise cannot generate the insert that wakes
      // this subscriber after permission renewal. Bodyless responses have nothing left to buffer.
      if ([204, 205, 304].includes(status)) {
        const refused = rowAccess === undefined ? undefined : yield* validateRows
        if (refused !== undefined) return refused
        yield* record(0, "complete")
        return HttpServerResponse.empty({ status, headers: responseHeaders })
      }
      if (status === 200 && rowAccess !== undefined) {
        const guard = rowAccess
        // The body is counted as it arrives, before any of it is decoded as JSON: one oversized answer would otherwise
        // be held whole, and again as parsed rows, even when the guard goes on to drop every row. Failing the read
        // ends the stream, which cancels the upstream body. A limit that is no number admits nothing.
        const decoder = new TextDecoder("utf-8", { fatal: true })
        let size = 0
        let text = ""
        const body = yield* read(stream, (chunk): Effect.Effect<void, "too_large" | "invalid_utf8"> => {
          size += chunk.byteLength
          if (!(size <= limit)) return Effect.fail("too_large" as const)
          return Effect.try({
            try: () => {
              text += decoder.decode(chunk, { stream: true })
            },
            catch: () => "invalid_utf8" as const
          })
        }).pipe(Effect.result)
        if (Result.isFailure(body) && body.failure === "too_large") {
          yield* ended(502, "electric", "failed", "guarded_body_too_large")
          return HttpServerResponse.empty({ status: 502, headers: ownHeaders })
        }
        const messages = Result.isFailure(body)
          ? Option.none<unknown>()
          : yield* Effect.try(() => JSON.parse(text + decoder.decode()) as unknown).pipe(Effect.option)
        if (Option.isNone(messages) || !Array.isArray(messages.value) || guard.keyColumns.length === 0) {
          yield* ended(502, "electric", "failed")
          return HttpServerResponse.empty({ status: 502, headers: ownHeaders })
        }
        // The host takes its current authority snapshot only after buffering, before any payload is authorized.
        // A cursor fence failure must withhold the entire cursor so a projection change cannot skip its deletes.
        const refused = yield* validateRows
        if (refused !== undefined) return refused
        let requiresReplay = false
        const filtered: Array<unknown> = []
        for (const message of messages.value as Array<unknown>) {
          if (!isMessage(message) || !hasKeys(message, guard.keyColumns)) {
            yield* ended(502, "electric", "failed")
            return HttpServerResponse.empty({ status: 502, headers: ownHeaders })
          }
          // Earlier values were never presented to the guard. Only a change carries a current value.
          const { old_value: _old, ...row } = message
          if (!("key" in row)) {
            filtered.push(row)
            continue
          }
          const value = row.value as Record<string, unknown>
          if ((row.headers as Record<string, unknown>).operation === "delete") {
            filtered.push({ ...row, value: Object.fromEntries(guard.keyColumns.map((key) => [key, value[key]])) })
          } else if (guard.allows(value)) {
            filtered.push(row)
          } else if (guard.retryIfDenied?.(value) === true) requiresReplay = true
        }
        if (requiresReplay) {
          yield* ended(503, "access", "superseded", "replay_required")
          return retryLater()
        }
        const rows = new TextEncoder().encode(JSON.stringify(filtered))
        const guarded = HttpServerResponse.uint8Array(rows, {
          status,
          headers: { ...responseHeaders, "content-type": "application/json" }
        })
        yield* record(rows.byteLength, "complete")
        return guarded
      }
      // An error body describes the host's own request: a 400 quotes its predicate and names its table. The client
      // reads only a 409's, which tells it to fetch the shape again.
      if (status >= 400 && status !== 409) {
        // Interruptible even where the host's handler isn't: a browser that already left is recorded as gone, not answered.
        const rejected = yield* Effect.interruptible(
          status === 400 ? refusedParameters(stream) : Effect.as(discard(stream), "")
        )
        yield* ended(status, "electric", "complete", status === 503 ? "electric_503" : undefined, rejected)
        const { "content-type": _type, ...bodyless } = responseHeaders
        return HttpServerResponse.empty({ status, headers: bodyless })
      }
      // Any other successful answer (a 206 from a cache in between, a 201) would stream rows the guard never saw,
      // with Electric's cursor. Only the forms above are permitted.
      if (rowAccess !== undefined && status >= 200 && status < 300) {
        yield* discard(stream)
        yield* ended(502, "electric", "failed")
        return HttpServerResponse.empty({ status: 502, headers: ownHeaders })
      }
      return undefined
    }).pipe(
      Effect.catchDefect(() =>
        Effect.gen(function*() {
          yield* ended(500, "access")
          return HttpServerResponse.empty({ status: 500, headers: ownHeaders })
        })
      ),
      Effect.onInterrupt(() => ended(499, status >= 400 ? "electric" : "access", "aborted"))
    )
    if (buffered !== undefined) return buffered
    // The body streams after this handler and its span end, outside its services, so the record runs with them.
    const context = yield* Effect.context<never>()
    let bytes = 0
    const body = stream.pipe(
      // Fetch represents a bodyless answer as null; Effect's stream adapter reports EmptyBodyError for it.
      // Preserve that valid empty answer (notably a gateway's 503), while retaining real mid-body failures.
      Stream.catch((error) => error.reason._tag === "EmptyBodyError" ? Stream.empty : Stream.fail(error)),
      Stream.tap((chunk) => Effect.sync(() => (bytes += chunk.byteLength))),
      Stream.onExit((exit) =>
        record(bytes, Exit.isSuccess(exit) ? "complete" : Exit.hasInterrupts(exit) ? "aborted" : "failed").pipe(
          Effect.provideContext(context)
        )
      ),
      // A bounded lookahead lets a finite upstream reply finish and release its
      // connection even while the downstream holds its final chunk. Cancellation
      // still interrupts the producer; larger replies keep backpressure.
      Stream.buffer({ capacity: 1 })
    )
    return HttpServerResponse.stream(body, {
      status,
      headers: responseHeaders
    })
  })
