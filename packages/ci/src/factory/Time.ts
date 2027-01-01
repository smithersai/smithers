/**
 * Wire time: UTC RFC 3339 with milliseconds, from epoch milliseconds the host supplies. Nothing here reads a clock.
 *
 * @since 1.0.0
 */

/**
 * Epoch milliseconds as `YYYY-MM-DDTHH:MM:SS.mmmZ`.
 *
 * @category time
 * @since 1.0.0
 * @throws {RangeError} when `ms` is outside the representable date range
 */
export const isoTime = (ms: number): string => new Date(ms).toISOString()

/**
 * One day in milliseconds.
 *
 * @category time
 * @since 1.0.0
 */
export const DAY_MS = 86_400_000
