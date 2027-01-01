/**
 * Pure deterministic math for Layer 1: ordinal text comparison, canonical JSON,
 * SHA-256 content digests, HMAC-SHA256 proof signatures, the Wilson lower
 * bound, risk density, logistic helpers and the population stability index.
 *
 * Every function here is total, clock-free and host-free, so `chain/` never
 * reaches `predictive/Rules.ts`, a host crypto module or a `TextEncoder` global. The
 * SHA-256 below repeats FIPS 180-4 because `@smthrs/crypto/Sha256` encodes text
 * with the host's `TextEncoder`, which the `tsconfig.chain.json` boundary
 * (no DOM, no Node types) does not declare; `test/chain/Boundary.test.ts` pins
 * its output byte for byte to `@smthrs/crypto`'s `digestSync`.
 *
 * @since 1.0.0
 */

/**
 * Ordinal (code-unit) comparison, identical to `@smthrs/targets/Analysis`'s `compareText`.
 *
 * @category ordering
 * @since 1.0.0
 * @throws {never}
 */
export const compareText = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0)

/**
 * Sort a copy of `values` ordinally and drop duplicates.
 *
 * @category ordering
 * @since 1.0.0
 * @throws {never}
 */
export const sortedUnique = (values: Iterable<string>): ReadonlyArray<string> => [...new Set(values)].sort(compareText)

/**
 * Deterministic canonical JSON serializer sorting object keys recursively and dropping `undefined` members.
 *
 * @category hashing
 * @since 1.0.0
 * @throws {never}
 */
export const canonicalJson = (value: unknown): string => {
  if (value === null || typeof value !== "object") return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`
  const entries = Object.entries(value as Readonly<Record<string, unknown>>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([a], [b]) => compareText(a, b))
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(",")}}`
}

const ROUNDS = Uint32Array.from([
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

const INITIAL = [
  0x6a09e667,
  0xbb67ae85,
  0x3c6ef372,
  0xa54ff53a,
  0x510e527f,
  0x9b05688c,
  0x1f83d9ab,
  0x5be0cd19
] as const

const rotateRight = (value: number, bits: number): number => (value >>> bits) | (value << (32 - bits))

/**
 * UTF-8 bytes of `text`; a lone surrogate encodes as U+FFFD, as the WHATWG encoder does.
 *
 * @category hashing
 * @since 1.0.0
 * @throws {never}
 */
export const utf8 = (text: string): Uint8Array => {
  const bytes = new Uint8Array(text.length * 3)
  let at = 0
  for (let index = 0; index < text.length; index++) {
    let code = text.charCodeAt(index)
    if (code < 0x80) {
      bytes[at++] = code
      continue
    }
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00)
        index++
      } else code = 0xfffd
    } else if (code >= 0xdc00 && code <= 0xdfff) code = 0xfffd
    if (code < 0x800) {
      bytes[at++] = 0xc0 | (code >> 6)
    } else if (code < 0x10000) {
      bytes[at++] = 0xe0 | (code >> 12)
      bytes[at++] = 0x80 | ((code >> 6) & 0x3f)
    } else {
      bytes[at++] = 0xf0 | (code >> 18)
      bytes[at++] = 0x80 | ((code >> 12) & 0x3f)
      bytes[at++] = 0x80 | ((code >> 6) & 0x3f)
    }
    bytes[at++] = 0x80 | (code & 0x3f)
  }
  return bytes.subarray(0, at)
}

/**
 * FIPS 180-4 SHA-256 of `message` as 64 lowercase hexadecimal characters.
 *
 * @category hashing
 * @since 1.0.0
 * @throws {never}
 */
export const sha256Bytes = (message: Uint8Array): string => {
  const blocks = Math.floor((message.length + 8) / 64) + 1
  const padded = new Uint8Array(blocks * 64)
  padded.set(message)
  padded[message.length] = 0x80
  const view = new DataView(padded.buffer)
  view.setUint32(padded.length - 8, Math.floor(message.length / 0x20000000), false)
  view.setUint32(padded.length - 4, (message.length << 3) >>> 0, false)
  const hash = Uint32Array.from(INITIAL)
  const w = new Uint32Array(64)
  for (let block = 0; block < blocks; block++) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(block * 64 + i * 4, false)
    for (let i = 16; i < 64; i++) {
      const p = w[i - 15]!, r = w[i - 2]!
      const s0 = rotateRight(p, 7) ^ rotateRight(p, 18) ^ (p >>> 3)
      const s1 = rotateRight(r, 17) ^ rotateRight(r, 19) ^ (r >>> 10)
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0
    }
    let a = hash[0]!, b = hash[1]!, c = hash[2]!, d = hash[3]!, e = hash[4]!, f = hash[5]!, g = hash[6]!, h = hash[7]!
    for (let i = 0; i < 64; i++) {
      const t1 = (h + (rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25)) + ((e & f) ^ (~e & g)) +
        ROUNDS[i]! + w[i]!) >>> 0
      const t2 = ((rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0
      h = g
      g = f
      f = e
      e = (d + t1) >>> 0
      d = c
      c = b
      b = a
      a = (t1 + t2) >>> 0
    }
    hash[0] = hash[0]! + a
    hash[1] = hash[1]! + b
    hash[2] = hash[2]! + c
    hash[3] = hash[3]! + d
    hash[4] = hash[4]! + e
    hash[5] = hash[5]! + f
    hash[6] = hash[6]! + g
    hash[7] = hash[7]! + h
  }
  let hex = ""
  for (let i = 0; i < 8; i++) hex += hash[i]!.toString(16).padStart(8, "0")
  return hex
}

/**
 * SHA-256 of `message` (text as its UTF-8 bytes) as 64 lowercase hexadecimal characters.
 *
 * @category hashing
 * @since 1.0.0
 * @throws {never}
 */
export const sha256Hex = (message: string | Uint8Array): string =>
  sha256Bytes(typeof message === "string" ? utf8(message) : message)

const hexToBytes = (hex: string): Uint8Array => {
  const bytes = new Uint8Array(hex.length / 2)
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  return bytes
}

const joined = (left: Uint8Array, right: Uint8Array): Uint8Array => {
  const out = new Uint8Array(left.length + right.length)
  out.set(left)
  out.set(right, left.length)
  return out
}

/**
 * HMAC-SHA256 (RFC 2104) of `message` under `key`, each text as its UTF-8 bytes, as 64 lowercase hexadecimal
 * characters.
 *
 * @category hashing
 * @since 1.0.0
 * @throws {never}
 */
export const hmacSha256Hex = (key: string | Uint8Array, message: string | Uint8Array): string => {
  const raw = typeof key === "string" ? utf8(key) : key
  const block = new Uint8Array(64)
  block.set(raw.length > 64 ? hexToBytes(sha256Hex(raw)) : raw)
  const pad = (byte: number): Uint8Array => block.map((value) => value ^ byte)
  const inner = hexToBytes(sha256Hex(joined(pad(0x36), typeof message === "string" ? utf8(message) : message)))
  return sha256Hex(joined(pad(0x5c), inner))
}

/**
 * Whether two texts are equal, comparing every code unit whatever the first difference, so the time a signature
 * check takes does not say how much of a forgery was right.
 *
 * @category hashing
 * @since 1.0.0
 * @throws {never}
 */
export const constantTimeEqual = (left: string, right: string): boolean => {
  let difference = left.length ^ right.length
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    difference |= (left.charCodeAt(i) | 0) ^ (right.charCodeAt(i) | 0)
  }
  return difference === 0
}

/**
 * SHA-256 of the UTF-8 bytes of `text`.
 *
 * @category hashing
 * @since 1.0.0
 * @throws {never}
 */
export const sha256Text = (text: string): string => sha256Bytes(utf8(text))

/**
 * Deterministic SHA-256 hex digest of any canonicalizable JSON value.
 *
 * @category hashing
 * @since 1.0.0
 * @throws {never}
 */
export const canonicalDigest = (value: unknown): string => sha256Text(canonicalJson(value))

/**
 * Wilson one-sided 95% lower bound for `caught` of `total`; `0` when either is nonpositive.
 *
 * @category statistics
 * @since 1.0.0
 * @throws {never}
 */
export const wilsonLower95 = (caught: number, total: number): number => {
  if (caught <= 0 || total <= 0) return 0
  const z = 1.6448536269514722
  const p = Math.min(1, caught / total)
  const z2 = z * z
  const denom = 1 + z2 / total
  const center = p + z2 / (2 * total)
  const spread = z * Math.sqrt((p * (1 - p)) / total + z2 / (4 * total * total))
  return Math.max(0, (center - spread) / denom)
}

/**
 * Risk density `probability / max(0.5, durationSec)^exponent`; the probability itself when `exponent <= 0`.
 *
 * @category statistics
 * @since 1.0.0
 * @throws {never}
 */
export const riskDensityOf = (probability: number, durationMs: number, exponent: number): number => {
  if (exponent <= 0) return probability
  return probability / Math.pow(Math.max(0.5, durationMs / 1000), exponent)
}

/**
 * Numerically stable logistic sigmoid bounded to `[1e-9, 1 - 1e-9]`.
 *
 * @category statistics
 * @since 1.0.0
 * @throws {never}
 */
export const sigmoid = (value: number): number => {
  if (value >= 20) return 1 - 1e-9
  if (value <= -20) return 1e-9
  const prob = 1 / (1 + Math.exp(-value))
  return Math.max(1e-9, Math.min(1 - 1e-9, prob))
}

/**
 * Log-odds inverse of `sigmoid`, clamped away from infinities.
 *
 * @category statistics
 * @since 1.0.0
 * @throws {never}
 */
export const logit = (probability: number): number => {
  const clamped = Math.max(1e-6, Math.min(1 - 1e-6, probability))
  return Math.log(clamped / (1 - clamped))
}

/**
 * Ten-bin normalized histogram of probabilities in `[0, 1]`; uniform when empty.
 *
 * @category statistics
 * @since 1.0.0
 * @throws {never}
 */
export const scoreHistogram = (probabilities: ReadonlyArray<number>): ReadonlyArray<number> => {
  const bins = Array.from({ length: 10 }, () => 0)
  if (probabilities.length === 0) return bins.map(() => 0.1)
  for (const p of probabilities) {
    const index = Math.max(0, Math.min(9, Math.floor(p * 10)))
    bins[index] = bins[index]! + 1
  }
  return bins.map((count) => count / probabilities.length)
}

/**
 * Population Stability Index between the `expected` and `actual` histograms (bins floored at `1e-4`).
 *
 * @category statistics
 * @since 1.0.0
 * @throws {never}
 */
export const populationStabilityIndex = (
  expected: ReadonlyArray<number>,
  actual: ReadonlyArray<number>
): number => {
  const eps = 1e-4
  let psi = 0
  const len = Math.min(expected.length, actual.length)
  for (let i = 0; i < len; i++) {
    const e = Math.max(eps, expected[i]!)
    const a = Math.max(eps, actual[i]!)
    psi += (a - e) * Math.log(a / e)
  }
  return Math.max(0, psi)
}

/**
 * Parts per million of a probability, rounded and clamped to `[0, 1_000_000]`.
 *
 * @category statistics
 * @since 1.0.0
 * @throws {never}
 */
export const toPpm = (probability: number): number => Math.max(0, Math.min(1_000_000, Math.round(probability * 1e6)))
