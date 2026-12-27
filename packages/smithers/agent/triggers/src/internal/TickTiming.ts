/**
 * Timing of durable scheduler rounds.
 *
 * @since 1.0.0-rc.18
 */

import * as Duration from "effect/Duration"

/**
 * The usual launch deadline.
 *
 * @private
 * @since 1.0.0-rc.18
 */
export const defaultStartTimeout = Duration.minutes(4)

/**
 * Default freshness window before accounting for the layer's own waits.
 *
 * @private
 * @since 1.0.0-rc.18
 */
export const defaultStaleAfter = Duration.minutes(5)

/**
 * The durable timer accepts integer milliseconds. Round up so even a
 * sub-millisecond poll waits. The usual five-minute allowance already covers
 * one four-minute start. Add only the excess for a longer deadline.
 *
 * @private
 * @since 1.0.0-rc.18
 */
export const forLayer = (
  pollInterval: Duration.Duration,
  startTimeout: Duration.Duration,
  staleAfter?: Duration.Duration
) => {
  const pollMillis = Math.ceil(Duration.toMillis(pollInterval))
  const extra = Math.max(0, Duration.toMillis(startTimeout) - Duration.toMillis(defaultStartTimeout))
  return {
    pollMillis,
    staleAfter: staleAfter ?? Duration.millis(Duration.toMillis(defaultStaleAfter) + pollMillis + extra)
  }
}
