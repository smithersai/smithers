/**
 * Outbound webhooks: every event is delivered as its `Event` JSON, signed
 * `Smithers-Signature: v1=<hex HMAC-SHA256(timestamp + "." + deliveryId + "." + rawBody)>`, accepted within ±300 s
 * of its timestamp, sent with a 10 s timeout and no redirects, and retried after 1 min, 5 min, 30 min, 2 h and 12 h on
 * a timeout, a 408, a 429 or a 5xx before it is parked.
 *
 * The host integration service owns destinations and delivery; this module owns the signature and the retry
 * policy so the sender and every receiver agree on them. HMAC-SHA256 is computed over the core's own SHA-256, so it
 * runs unchanged in a browser, a Worker, Node and Bun.
 *
 * @since 1.0.0
 */

import { constantTimeEqual, hmacSha256Hex } from "../chain/Math.ts"
import type { Event } from "./Wire.ts"

/**
 * The signature header.
 *
 * @category constants
 * @since 1.0.0
 */
export const SIGNATURE_HEADER = "Smithers-Signature"

/**
 * How far a delivery's timestamp may be from the receiver's clock, in seconds.
 *
 * @category constants
 * @since 1.0.0
 */
export const TOLERANCE_SECONDS = 300

/**
 * How long one delivery attempt may take.
 *
 * @category constants
 * @since 1.0.0
 */
export const DELIVERY_TIMEOUT_MS = 10_000

/**
 * The waits before each retry.
 *
 * @category constants
 * @since 1.0.0
 */
export const RETRY_SCHEDULE_MS = [60_000, 300_000, 1_800_000, 7_200_000, 43_200_000] as const

/**
 * HMAC-SHA256 (RFC 2104) of `message` under `secret`, as lowercase hexadecimal: the core's `hmacSha256Hex`, the one
 * implementation proofs are signed with too.
 *
 * @category signing
 * @since 1.0.0
 * @throws {never}
 */
export const hmacSha256 = (secret: string, message: string): string => hmacSha256Hex(secret, message)

/**
 * The signed string of one delivery.
 *
 * @category signing
 * @since 1.0.0
 * @throws {never}
 */
export const signedPayload = (timestamp: number, deliveryId: string, rawBody: string): string =>
  `${timestamp}.${deliveryId}.${rawBody}`

/**
 * The signature header value of one delivery.
 *
 * @category signing
 * @since 1.0.0
 * @throws {never}
 */
export const sign = (secret: string, timestamp: number, deliveryId: string, rawBody: string): string =>
  `v1=${hmacSha256(secret, signedPayload(timestamp, deliveryId, rawBody))}`

/**
 * Why a delivery was refused.
 *
 * @category models
 * @since 1.0.0
 */
export type Refusal = "malformed" | "expired" | "mismatch"

/**
 * Verify one received delivery at `nowSeconds`. The header may carry several `v1=` signatures, for secret rotation.
 *
 * @category signing
 * @since 1.0.0
 * @throws {never}
 */
export const verify = (
  secret: string,
  delivery: {
    readonly header: string | null
    readonly timestamp: string | null
    readonly deliveryId: string | null
    readonly rawBody: string
  },
  nowSeconds: number
): { readonly ok: true } | { readonly ok: false; readonly reason: Refusal } => {
  const { header, timestamp, deliveryId } = delivery
  if (header === null || timestamp === null || deliveryId === null || !/^\d{1,12}$/.test(timestamp)) {
    return { ok: false, reason: "malformed" }
  }
  const signatures = header.split(",").map((part) => part.trim()).filter((part) => part.startsWith("v1="))
  if (signatures.length === 0) return { ok: false, reason: "malformed" }
  if (Math.abs(nowSeconds - Number(timestamp)) > TOLERANCE_SECONDS) return { ok: false, reason: "expired" }
  const expected = sign(secret, Number(timestamp), deliveryId, delivery.rawBody)
  return signatures.some((candidate) => constantTimeEqual(candidate, expected))
    ? { ok: true }
    : { ok: false, reason: "mismatch" }
}

/**
 * One outbound request.
 *
 * @category models
 * @since 1.0.0
 */
export interface Delivery {
  readonly headers: Readonly<Record<string, string>>
  readonly body: string
}

/**
 * Build the signed delivery of one event.
 *
 * @category delivery
 * @since 1.0.0
 * @throws {never}
 */
export const delivery = (secret: string, event: Event, deliveryId: string, nowSeconds: number): Delivery => {
  const body = JSON.stringify(event)
  return {
    body,
    headers: {
      "Content-Type": "application/json",
      "Smithers-Event": event.type,
      "Smithers-Delivery": deliveryId,
      "Smithers-Timestamp": String(nowSeconds),
      [SIGNATURE_HEADER]: sign(secret, nowSeconds, deliveryId, body)
    }
  }
}

/**
 * What to do after an attempt: `done`, `retry` after a wait, or `park`. `status` is `null` when the attempt timed
 * out or never reached the receiver; `attempt` counts from 1.
 *
 * @category delivery
 * @since 1.0.0
 * @throws {never}
 */
export const afterAttempt = (
  attempt: number,
  status: number | null
): { readonly kind: "done" } | { readonly kind: "retry"; readonly afterMs: number } | { readonly kind: "park" } => {
  if (status !== null && status >= 200 && status < 300) return { kind: "done" }
  const retryable = status === null || status === 408 || status === 429 || status >= 500
  const wait = RETRY_SCHEDULE_MS[attempt - 1]
  return retryable && wait !== undefined ? { kind: "retry", afterMs: wait } : { kind: "park" }
}
