/**
 * Pure synchronous RFC 8785 canonical JSON serialization and SHA-256 hashing.
 *
 * @since 1.0.0
 */

/**
 * Canonical JSON (RFC 8785, JCS) and SHA-256, both pure and synchronous.
 *
 * `canonicalJson` sorts object keys by UTF-16 code unit, serializes numbers and
 * strings as ECMAScript `JSON.stringify` does (which RFC 8785 specifies), and
 * emits no whitespace. Records with the default Object tag, including class
 * instances, contribute their own enumerable string keys. `undefined` fields
 * are omitted. Sparse arrays, undefined elements and non-record objects such
 * as `Map` and `Date` throw `TypeError`.
 *
 * @since 1.0.0
 * @category utilities
 */
export const canonicalJson = (value: unknown): string => {
  if (value === null) return "null"
  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false"
    case "string":
      return JSON.stringify(value)
    case "number":
      if (!Number.isFinite(value)) throw new TypeError("canonicalJson: non-finite number")
      return JSON.stringify(value)
    case "object": {
      const parts: Array<string> = []
      if (Array.isArray(value)) {
        for (let index = 0; index < value.length; index++) {
          if (!Object.hasOwn(value, index)) throw new TypeError("canonicalJson: sparse array")
          parts.push(canonicalJson(value[index]))
        }
        return `[${parts.join(",")}]`
      }
      const tag = Object.prototype.toString.call(value)
      if (tag !== "[object Object]") throw new TypeError(`canonicalJson: unsupported ${tag}`)
      const record = value as { readonly [key: string]: unknown }
      for (const key of Object.keys(record).sort()) {
        const item = record[key]
        if (item !== undefined) parts.push(`${JSON.stringify(key)}:${canonicalJson(item)}`)
      }
      return `{${parts.join(",")}}`
    }
    default:
      throw new TypeError(`canonicalJson: unsupported ${typeof value}`)
  }
}

const K = new Uint32Array([
  0x428a2f98,
  0x71374491,
  0xb5c0fbcf,
  0xe9b5dba5,
  0x3956c25b,
  0x59f111f1,
  0x923f82a4,
  0xab1c5ed5,
  0xd807aa98,
  0x12835b01,
  0x243185be,
  0x550c7dc3,
  0x72be5d74,
  0x80deb1fe,
  0x9bdc06a7,
  0xc19bf174,
  0xe49b69c1,
  0xefbe4786,
  0x0fc19dc6,
  0x240ca1cc,
  0x2de92c6f,
  0x4a7484aa,
  0x5cb0a9dc,
  0x76f988da,
  0x983e5152,
  0xa831c66d,
  0xb00327c8,
  0xbf597fc7,
  0xc6e00bf3,
  0xd5a79147,
  0x06ca6351,
  0x14292967,
  0x27b70a85,
  0x2e1b2138,
  0x4d2c6dfc,
  0x53380d13,
  0x650a7354,
  0x766a0abb,
  0x81c2c92e,
  0x92722c85,
  0xa2bfe8a1,
  0xa81a664b,
  0xc24b8b70,
  0xc76c51a3,
  0xd192e819,
  0xd6990624,
  0xf40e3585,
  0x106aa070,
  0x19a4c116,
  0x1e376c08,
  0x2748774c,
  0x34b0bcb5,
  0x391c0cb3,
  0x4ed8aa4a,
  0x5b9cca4f,
  0x682e6ff3,
  0x748f82ee,
  0x78a5636f,
  0x84c87814,
  0x8cc70208,
  0x90befffa,
  0xa4506ceb,
  0xbef9a3f7,
  0xc67178f2
])

const rotr = (x: number, n: number): number => (x >>> n) | (x << (32 - n))

/**
 * SHA-256 of the UTF-8 encoding of `text`, as lowercase hex.
 *
 * @since 1.0.0
 * @category utilities
 */
export const sha256Hex = (text: string): string => {
  const bytes = new TextEncoder().encode(text)
  const paddedLength = ((bytes.length + 9 + 63) >> 6) << 6
  const padded = new Uint8Array(paddedLength)
  padded.set(bytes)
  padded[bytes.length] = 0x80
  const view = new DataView(padded.buffer)
  view.setUint32(paddedLength - 8, Math.floor(bytes.length / 0x20000000))
  view.setUint32(paddedLength - 4, (bytes.length << 3) >>> 0)
  const h = new Uint32Array([
    0x6a09e667,
    0xbb67ae85,
    0x3c6ef372,
    0xa54ff53a,
    0x510e527f,
    0x9b05688c,
    0x1f83d9ab,
    0x5be0cd19
  ])
  const w = new Uint32Array(64)
  let offset = 0
  while (offset < paddedLength) {
    let i = 0
    while (i < 16) {
      w[i] = view.getUint32(offset + i * 4)
      i++
    }
    while (i < 64) {
      const w15 = w[i - 15]!
      const w2 = w[i - 2]!
      const s0 = rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3)
      const s1 = rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10)
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) | 0
      i++
    }
    let a = h[0]!
    let b = h[1]!
    let c = h[2]!
    let d = h[3]!
    let e = h[4]!
    let f = h[5]!
    let g = h[6]!
    let hh = h[7]!
    i = 0
    while (i < 64) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const t1 = (hh + s1 + ch + K[i]! + w[i]!) | 0
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const t2 = (s0 + maj) | 0
      hh = g
      g = f
      f = e
      e = (d + t1) | 0
      d = c
      c = b
      b = a
      a = (t1 + t2) | 0
      i++
    }
    h[0] = (h[0]! + a) | 0
    h[1] = (h[1]! + b) | 0
    h[2] = (h[2]! + c) | 0
    h[3] = (h[3]! + d) | 0
    h[4] = (h[4]! + e) | 0
    h[5] = (h[5]! + f) | 0
    h[6] = (h[6]! + g) | 0
    h[7] = (h[7]! + hh) | 0
    offset += 64
  }
  let out = ""
  for (const word of h) out += word.toString(16).padStart(8, "0")
  return out
}

/**
 * Deterministic state hash: SHA-256 over the RFC 8785 canonical JSON.
 *
 * @since 1.0.0
 * @category utilities
 */
export const canonicalHash = (state: unknown): string => sha256Hex(canonicalJson(state))
