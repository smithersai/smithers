/**
 * What counts as the end of a line in text this package puts in a prompt or a one-line label.
 * @since 1.0.0
 */

/**
 * Every character Unicode ends a line with, CRLF being one break: LF, CR, vertical tab, form feed, NEL (U+0085) and
 * the line and paragraph separators (U+2028, U+2029). `\s` leaves out NEL, and `\n` alone leaves out six of them.
 * @since 1.0.0
 * @category constants
 */
export const LINE_BREAK = /\r\n|[\r\n\v\f\u0085\u2028\u2029]/

/**
 * The lines of a text, whichever break ends each.
 * @since 1.0.0
 * @category utilities
 */
export const splitLines = (text: string): Array<string> => text.split(LINE_BREAK)

/**
 * A value as JSON that is one line. JSON escapes the control characters, but leaves U+0085, U+2028 and U+2029 raw.
 * @since 1.0.0
 * @category utilities
 */
export const jsonLine = (value: unknown): string =>
  JSON.stringify(value).replace(
    /[\u0085\u2028\u2029]/g,
    (separator) => `\\u${separator.charCodeAt(0).toString(16).padStart(4, "0")}`
  )
