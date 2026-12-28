/**
 * Timestamps a server sends: RFC 3339 dates, and `Retry-After`.
 *
 * @since 0.2.0
 */

/**
 * Whether `value` is a zoned RFC 3339 timestamp on a real calendar day. The day is checked on its own, since
 * `Date.parse` normalizes e.g. February 30.
 *
 * @private
 * @since 0.2.0
 */
export const isTimestamp = (value: string): boolean => {
  const match = /^(\d{4}-\d\d-\d\d)T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i
    .exec(value)
  if (match === null) return false
  const day = new Date(`${match[1]}T00:00:00Z`)
  return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === match[1]
}

/**
 * A commit's author date as RFC 3339, or `undefined` when it names no such instant. Git stores whatever clock and zone
 * the author's machine had: psf/requests' `5e6ecdad` is `2011-09-08T02:38:50+518:00`. A zone RFC 3339 can't write
 * becomes the same instant in UTC.
 *
 * @private
 * @since 0.2.0
 */
export const authorDate = (value: string): string | undefined => {
  if (isTimestamp(value)) return value
  const match = /^(.+)([+-])(\d+):(\d\d)$/.exec(value)
  if (match === null || !isTimestamp(`${match[1]}Z`)) return undefined
  const offsetMinutes = Number(`${match[2]}1`) * (Number(match[3]) * 60 + Number(match[4]))
  const instant = new Date(Date.parse(`${match[1]}Z`) - offsetMinutes * 60_000)
  // An offset can also carry the date out of range: past what `Date` holds, or into a year of more than four digits.
  const utc = Number.isNaN(instant.getTime()) ? "" : instant.toISOString()
  return isTimestamp(utc) ? utc : undefined
}

/**
 * `Retry-After` as milliseconds from `now`: delta-seconds or an HTTP date.
 *
 * @private
 * @since 0.2.0
 */
export const retryAfterMillis = (value: string | undefined, now: number): number | undefined => {
  if (value === undefined) return undefined
  if (/^\d+$/.test(value.trim())) return Number(value.trim()) * 1000
  const at = Date.parse(value)
  return Number.isNaN(at) ? undefined : Math.max(0, at - now)
}
