/**
 * Public collection kinds for logs, metrics and spans.
 *
 * @since 0.4.0
 */

import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Metric from "effect/Metric"

/**
 * A small, static list of public prefixes for qualified collection ids.
 * Provide it when creating collections. The default list is empty.
 *
 * @category configuration
 * @since 0.4.0
 */
export const TelemetryKinds: Context.Reference<ReadonlyArray<string>> = Context.Reference<ReadonlyArray<string>>(
  "@smthrs/effect-tanstack-db/Collection/TelemetryKinds",
  { defaultValue: () => [] }
)

/**
 * Select a label from TelemetryKinds for a qualified id, or "unknown".
 * Public kinds are lowercase ASCII words joined by hyphens, at most 32
 * characters in total. Never use the id itself as a fallback.
 *
 * @category diagnostics
 * @since 0.4.0
 */
export const telemetryKind = (id: string): Effect.Effect<string> =>
  Effect.map(
    TelemetryKinds,
    (kinds) =>
      kinds.find((kind) =>
        kind.length <= 32 && /^[a-z]+(?:-[a-z]+)*$/.test(kind) && id.startsWith(`${kind}:`) &&
        id.length > kind.length + 1
      ) ?? "unknown"
  )

/**
 * Closed categories for collection diagnostics. Never evaluate a user-defined
 * name, tag or cause while reporting a failure.
 *
 * @private
 * @since 0.4.0
 */
export const errorCategory = (cause: unknown): string => {
  try {
    if (cause instanceof TypeError) return "TypeError"
    if (cause instanceof RangeError) return "RangeError"
    if (cause instanceof SyntaxError) return "SyntaxError"
  } catch {
    // A revoked proxy can throw even during an instanceof check.
    return "Error"
  }
  return "Error"
}

/**
 * Observers that failed while TanStack DB published to them, by `collection`
 * kind and `observer`: `observeSync` or `onSyncCommit`. TanStack DB calls an
 * observer inside the writer's own call, so its failure is recorded here and
 * never reaches the write, which was already applied.
 *
 * @category metrics
 * @since 0.4.0
 */
export const observerFailures: Metric.Counter<number> = Metric.counter("collection_observer_failures", {
  description: "Collection observers that failed while a change was published, by collection kind and observer",
  incremental: true
})

/**
 * Logs and counts an observer's failure, by its fixed category alone.
 *
 * @private
 * @since 0.4.0
 */
export const observerFailed = (
  id: string,
  observer: "observeSync" | "onSyncCommit",
  cause: unknown
): Effect.Effect<void> =>
  Effect.flatMap(telemetryKind(id), (collection) =>
    Effect.andThen(
      Metric.update(Metric.withAttributes(observerFailures, { collection, observer }), 1),
      Effect.logWarning("collection observer failed").pipe(
        Effect.annotateLogs({ collection, observer, error: errorCategory(cause) })
      )
    ))
