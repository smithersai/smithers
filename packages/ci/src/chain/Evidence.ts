/**
 * Durable join keys and reply admission. A reply is admitted only under its
 * exact key (which binds lineage, epoch, oid, subject, input, phase and
 * attempt), for its subject, from an issuer holding the capability, with a
 * value that is the canonical digest of its payload. Anything else is stale or
 * untrusted: it is reported, never applied.
 *
 * @since 1.0.0
 */

import { canonicalDigest, canonicalJson, utf8 } from "./Math.ts"
import type { Ref } from "./ModelCore.ts"
import type { Answer } from "./ModelEvents.ts"
import type { Capability, State } from "./ModelState.ts"

/**
 * The parts of a join key.
 *
 * @category keys
 * @since 1.0.0
 */
export interface JoinParts {
  readonly tenant: string
  readonly repo: string
  readonly line: string
  readonly epoch: number
  readonly oid: string
  readonly subject: string
  readonly input: string
  readonly phase: string
  readonly attempt: string
}

/**
 * `sha256(tenant, repo, line, epoch, oid, subjectDigest, inputDigest, phase, attemptId)`.
 *
 * @category keys
 * @since 1.0.0
 * @throws {never}
 */
export const joinKey = (parts: JoinParts): string =>
  canonicalDigest([
    "join",
    parts.tenant,
    parts.repo,
    parts.line,
    parts.epoch,
    parts.oid,
    parts.subject,
    parts.input,
    parts.phase,
    parts.attempt
  ])

/**
 * A join key scoped to a line state.
 *
 * @category keys
 * @since 1.0.0
 * @throws {never}
 */
export const keyOf = (
  state: State,
  oid: string,
  subject: string,
  input: string,
  phase: string,
  attempt: string | number
): string =>
  joinKey({
    tenant: state.tenant,
    repo: state.repo,
    line: state.line,
    epoch: state.epoch,
    oid,
    subject,
    input,
    phase,
    attempt: String(attempt)
  })

/**
 * Build an answer whose value is the canonical digest of its payload.
 *
 * @category replies
 * @since 1.0.0
 * @throws {never}
 */
export const answer = (key: string, subject: string, issuer: string, payload: unknown): Answer => ({
  key,
  subject,
  value: canonicalDigest(payload),
  issuer,
  payload
})

/**
 * Whether `issuer` holds `capability` on this line.
 *
 * @category replies
 * @since 1.0.0
 * @throws {never}
 */
export const authorized = (state: State, issuer: string, capability: Capability): boolean =>
  state.issuers.some((candidate) => candidate.id === issuer && candidate.capabilities.includes(capability))

/**
 * Why a reply is not admissible for the expected key, subject and capability, or `null`.
 *
 * @category replies
 * @since 1.0.0
 * @throws {never}
 */
export const rejectReply = (
  state: State,
  expected: { readonly key: string; readonly subject: string; readonly capability: Capability },
  reply: Answer
): string | null => {
  if (reply.key !== expected.key) return "wrong_key"
  if (reply.subject !== expected.subject) return "wrong_subject"
  if (!authorized(state, reply.issuer, expected.capability)) return "untrusted_issuer"
  if (reply.value !== canonicalDigest(reply.payload)) return "digest_mismatch"
  return null
}

/**
 * A canonical-JSON content reference to `value`.
 *
 * @category replies
 * @since 1.0.0
 * @throws {never}
 */
export const refOf = (value: unknown): Ref => ({
  digest: canonicalDigest(value),
  codec: "canonical-json",
  bytes: utf8(canonicalJson(value)).length
})
