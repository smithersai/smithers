/** Text limits shared by the jj adapters.
 * @since 1.0.0
 */

/**
 * `text` cut to `limit` UTF-16 code units, ending in an ellipsis that counts
 * toward the limit. A surrogate pair at the cut is dropped whole: `JjError`
 * fields are journaled, and PostgreSQL rejects a lone surrogate in JSON.
 *
 * @since 1.0.0
 * @private
 */
export const cutText = (text: string, limit: number): string =>
  text.length > limit ? `${text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, "")}…` : text
