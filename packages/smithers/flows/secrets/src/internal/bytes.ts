/**
 * UTF-8 and base64 helpers over the web-standard globals every host ships.
 *
 * @since 0.1.0
 */

const encoder = new TextEncoder()

/**
 * The UTF-8 bytes of `text`.
 *
 * @private
 * @since 0.1.0
 */
export const utf8 = (text: string): Uint8Array<ArrayBuffer> => encoder.encode(text)

/**
 * `bytes` as text, keeping a leading U+FEFF and replacing malformed UTF-8 with U+FFFD.
 *
 * @private
 * @since 0.1.0
 */
export const text = (bytes: Uint8Array): string => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes)

/**
 * `bytes` as base64 in `alphabet`, with `=` padding only when `padded`.
 *
 * @private
 * @since 0.1.0
 */
export const base64 = (bytes: Uint8Array, alphabet: "standard" | "url", padded: boolean): string => {
  let binary = ""
  for (const byte of bytes) binary += String.fromCharCode(byte)
  const standard = btoa(binary)
  const bare = padded ? standard : standard.replace(/=+$/, "")
  return alphabet === "standard" ? bare : bare.replace(/\+/g, "-").replace(/\//g, "_")
}

/**
 * The text `encoded` holds as standard base64 of UTF-8, or `undefined` when it is neither.
 *
 * @private
 * @since 0.1.0
 */
export const fromBase64 = (encoded: string): string | undefined => {
  let binary: string
  try {
    binary = atob(encoded)
  } catch {
    return undefined
  }
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0))
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  } catch {
    return undefined
  }
}

/**
 * `parts` joined into one array.
 *
 * @private
 * @since 0.1.0
 */
export const concat = (parts: ReadonlyArray<Uint8Array>): Uint8Array => {
  let length = 0
  for (const part of parts) length += part.length
  const joined = new Uint8Array(length)
  let offset = 0
  for (const part of parts) {
    joined.set(part, offset)
    offset += part.length
  }
  return joined
}
