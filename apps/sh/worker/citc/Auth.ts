/**
 * HMAC-SHA256 signed bearer tokens for Layer 1 (`@smithers/hub`).
 *
 * Token wire format: `sh1.<base64url(jsonPayload)>.<base64url(hmacSha256(secret, payloadB64))>`
 * Constant-time signature verification via `crypto.timingSafeEqual`.
 * Both signing and verification enforce minimum 16-byte secret strength.
 */
import * as nodeCrypto from "node:crypto"

export interface AuthTokenPayload {
  readonly actor: string
  readonly sandbox?: string
  readonly iatMs: number
  readonly expMs: number
  readonly repos?: ReadonlyArray<string> | undefined
}

export type VerifyTokenResult =
  | { readonly ok: true; readonly payload: AuthTokenPayload }
  | { readonly ok: false; readonly reason: string }

const TOKEN_PREFIX = "sh1."
const MIN_SECRET_BYTES = 16
const VALID_ACTOR_RE = /^[A-Za-z0-9._@:-]{1,128}$/

function toBase64Url(buf: Uint8Array): string {
  return Buffer.from(buf)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "")
}

function fromBase64Url(str: string): Buffer | undefined {
  if (!/^[A-Za-z0-9_-]+$/.test(str)) return undefined
  const pad = str.length % 4 === 0 ? "" : "=".repeat(4 - (str.length % 4))
  return Buffer.from(str.replace(/-/g, "+").replace(/_/g, "/") + pad, "base64")
}

export function assertValidAuthSecret(secret: string): void {
  if (typeof secret !== "string" || Buffer.byteLength(secret, "utf8") < MIN_SECRET_BYTES) {
    throw new Error(`Hub auth secret must be at least ${MIN_SECRET_BYTES} bytes`)
  }
}

export function signAuthToken(secret: string, payload: AuthTokenPayload): string {
  assertValidAuthSecret(secret)
  if (!payload.actor || !VALID_ACTOR_RE.test(payload.actor)) {
    throw new Error("AuthTokenPayload.actor must match /^[A-Za-z0-9._@:-]{1,128}$/ (no slashes)")
  }
  if (payload.repos !== undefined) {
    if (!Array.isArray(payload.repos) || !payload.repos.every((r) => typeof r === "string" && r.length > 0)) {
      throw new Error("AuthTokenPayload.repos must be an array of non-empty strings")
    }
  }
  if (payload.sandbox !== undefined && (!/^[A-Za-z0-9._:-]{1,128}$/.test(payload.sandbox) ||
      payload.repos === undefined || payload.expMs - payload.iatMs > 60_000 || payload.expMs <= payload.iatMs)) {
    throw new Error("Invalid sandbox delegation")
  }
  const payloadJson = JSON.stringify(payload)
  const payloadB64 = toBase64Url(new TextEncoder().encode(payloadJson))
  const mac = nodeCrypto.createHmac("sha256", secret).update(payloadB64).digest()
  return `${TOKEN_PREFIX}${payloadB64}.${toBase64Url(mac)}`
}

export function verifyAuthToken(secret: string, token: string, nowMs = Date.now()): VerifyTokenResult {
  if (typeof secret !== "string" || Buffer.byteLength(secret, "utf8") < MIN_SECRET_BYTES) {
    return { ok: false, reason: "invalid_server_secret" }
  }
  if (!token.startsWith(TOKEN_PREFIX)) {
    return { ok: false, reason: "missing_sh1_prefix" }
  }
  const rest = token.slice(TOKEN_PREFIX.length)
  const dot = rest.indexOf(".")
  if (dot <= 0 || dot !== rest.lastIndexOf(".")) {
    return { ok: false, reason: "malformed_token_structure" }
  }
  const payloadB64 = rest.slice(0, dot)
  const sigB64 = rest.slice(dot + 1)
  const providedMac = fromBase64Url(sigB64)
  if (!providedMac || providedMac.byteLength !== 32) {
    return { ok: false, reason: "malformed_signature" }
  }
  const expectedMac = nodeCrypto.createHmac("sha256", secret).update(payloadB64).digest()
  if (!nodeCrypto.timingSafeEqual(providedMac, expectedMac)) {
    return { ok: false, reason: "invalid_signature" }
  }
  const payloadBuf = fromBase64Url(payloadB64)
  if (!payloadBuf) {
    return { ok: false, reason: "malformed_payload_encoding" }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(payloadBuf.toString("utf8"))
  } catch {
    return { ok: false, reason: "malformed_payload_json" }
  }
  if (!parsed || typeof parsed !== "object") {
    return { ok: false, reason: "invalid_payload_object" }
  }
  const obj = parsed as Record<string, unknown>
  if (typeof obj.actor !== "string" || !VALID_ACTOR_RE.test(obj.actor)) {
    return { ok: false, reason: "invalid_actor" }
  }
  if (typeof obj.iatMs !== "number" || typeof obj.expMs !== "number" || !Number.isFinite(obj.expMs)) {
    return { ok: false, reason: "invalid_timestamps" }
  }
  if (nowMs > obj.expMs) {
    return { ok: false, reason: "expired" }
  }
  let repos: ReadonlyArray<string> | undefined
  if (obj.repos !== undefined) {
    if (!Array.isArray(obj.repos) || !obj.repos.every((r) => typeof r === "string" && r.length > 0)) {
      return { ok: false, reason: "invalid_repos_scope" }
    }
    repos = obj.repos as ReadonlyArray<string>
  }
  if (obj.sandbox !== undefined && (typeof obj.sandbox !== "string" || !/^[A-Za-z0-9._:-]{1,128}$/.test(obj.sandbox) ||
      repos === undefined || obj.expMs - obj.iatMs > 60_000 || obj.expMs <= obj.iatMs || obj.iatMs > nowMs)) {
    return { ok: false, reason: "invalid_sandbox_delegation" }
  }
  return {
    ok: true,
    payload: {
      actor: obj.actor,
      iatMs: obj.iatMs,
      expMs: obj.expMs,
      repos,
      ...(typeof obj.sandbox === "string" ? { sandbox: obj.sandbox } : {}),    }
  }
}
