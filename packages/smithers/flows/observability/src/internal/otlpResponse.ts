/**
 * OTLP collector acknowledgements and transport-local diagnostics.
 *
 * @since 1.0.0
 */

import { Clock } from "effect/Clock"
import * as Effect from "effect/Effect"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Logger from "effect/Logger"
import * as Metric from "effect/Metric"
import * as References from "effect/References"
import * as Schema from "effect/Schema"
import { readText, rejectedKey, signalOf } from "./otlpJson.ts"

const diagnosticIntervalMillis = 60_000
const maxResponseBytes = 8 * 1024

/**
 * Why the exporter reports a lost batch or record.
 *
 * @category models
 * @since 1.0.0
 */
export type LossReason = "oversized" | "stalled" | "saturated" | "transform" | "refused" | "failed"

/**
 * A collector's answer reduced to what the exporter acts on: its status and
 * its `retry-after` delay, with no body.
 *
 * `Response` refuses a status outside 200 to 599 and a malformed header value.
 * Neither is a collector's answer, so `Response.error()` reports it as status
 * 0, which the exporter fails without retrying. A browser already reports a
 * refused redirect that way.
 */
const withoutBody = (response: HttpClientResponse.HttpClientResponse): HttpClientResponse.HttpClientResponse => {
  const retryAfter = response.headers["retry-after"]
  let answer: Response
  try {
    answer = new Response(null, {
      status: response.status,
      headers: retryAfter === undefined ? {} : { "retry-after": retryAfter }
    })
  } catch {
    answer = Response.error()
  }
  return HttpClientResponse.fromWeb(response.request, answer)
}

/**
 * Checks HTTP success only. A successful response can still report rejected records.
 *
 * @category predicates
 * @since 1.0.0
 */
export const accepted = (answer: HttpClientResponse.HttpClientResponse) => answer.status >= 200 && answer.status < 300

// OTLP int64 fields can be JSON numbers or decimal strings. Ignore the
// collector's free-form errorMessage, including on zero-count warnings.
const count = Schema.optionalKey(Schema.Union([
  Schema.Natural,
  Schema.String.check(Schema.isPattern(/^\d{1,16}$/))
]))
const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Struct({
  partialSuccess: Schema.optionalKey(Schema.Struct({
    rejectedLogRecords: count,
    rejectedSpans: count,
    rejectedDataPoints: count
  }))
})))

/**
 * Creates response inspection and loss reporting for one exporter. Counters
 * include every loss, even when repeated warnings are rate limited.
 *
 * @category constructors
 * @since 1.0.0
 */
export const make = (limit: number) =>
  Effect.gen(function*() {
    const clock = yield* Clock
    // Capture the loggers before installing this exporter, even for a
    // manual flush from a fiber that now includes it.
    const ambient = yield* Logger.CurrentLoggers
    const nextWarning = new Map<string, number>()
    const record = (
      metric: Metric.Counter<number>,
      amount: number,
      key: string,
      message: string,
      annotations: (total: number) => Record<string, unknown>
    ) =>
      Effect.gen(function*() {
        yield* Metric.update(metric, amount)
        const now = clock.currentTimeMillisUnsafe()
        if (now < (nextWarning.get(key) ?? -Infinity)) return
        nextWarning.set(key, now + diagnosticIntervalMillis)
        const total = yield* Metric.value(metric)
        yield* Effect.logWarning(message).pipe(
          Effect.provideService(References.CurrentLogSpans, []),
          Effect.provideService(References.CurrentLogAnnotations, annotations(total.count)),
          Effect.provideService(Logger.CurrentLoggers, ambient)
        )
      }).pipe(Effect.provideService(Metric.CurrentMetricAttributes, {}))

    const dropped = Metric.counter("flows_observability_otlp_dropped")
    const rejected = Metric.counter("flows_observability_otlp_rejected")
    const invalid = Metric.counter("flows_observability_otlp_invalid_responses")
    const report = (reason: LossReason, bytes: number, status?: number) =>
      record(dropped, 1, "discarded", "An OTLP export batch was discarded", (total) => ({
        code: "otlp_export_discarded",
        reason,
        ...(status === undefined ? {} : { status }),
        bytes,
        limit,
        dropped: total
      }))

    const inspect = (response: HttpClientResponse.HttpClientResponse, url: string) => {
      const answer = withoutBody(response)
      if (
        !accepted(answer) || answer.status === 204 || answer.status === 205
        || !/^application\/json(?:\s*;|$)/i.test(response.headers["content-type"] ?? "")
      ) {
        const read = Effect.succeed(answer)
        return { read, timedOut: read }
      }
      // layerJson supplies the signal path, never the collector.
      const signal = signalOf(url)!
      const unreadable = record(
        Metric.withAttributes(invalid, { signal }),
        1,
        "invalid:" + signal,
        "An OTLP collector acknowledgement was unreadable",
        (total) => ({ code: "otlp_export_invalid_response", signal, total })
      ).pipe(Effect.as(answer))
      const read = readText(response.stream, maxResponseBytes).pipe(
        Effect.flatMap(decode),
        // A transport can also defect while closing an oversized stream.
        // Never expose that cause to the upstream retry or debug logger.
        Effect.matchCauseEffect({
          onFailure: () => unreadable,
          onSuccess: ({ partialSuccess }) => {
            const n = Number(partialSuccess?.[rejectedKey[signal]] ?? 0)
            if (!Number.isSafeInteger(n)) return unreadable
            if (n === 0) return Effect.succeed(answer)
            return record(
              Metric.withAttributes(rejected, { signal }),
              n,
              "rejected:" + signal,
              "An OTLP collector rejected records",
              (total) => ({ code: "otlp_export_rejected", signal, rejected: n, total })
            ).pipe(Effect.as(answer))
          }
        })
      )
      return { read, timedOut: unreadable }
    }
    return { report, inspect }
  })
