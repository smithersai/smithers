/**
 * Strict Layer 1 proof records: the immutable subject, one terminal result row
 * per planned unit, the run receipt and the proof itself.
 *
 * @since 1.0.0
 */

import * as Schema from "effect/Schema"
import { Count, Digest, Id, Oid } from "./ModelCore.ts"

/**
 * The immutable subject a proof speaks about.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Subject = Schema.Struct({
  lineage: Digest,
  epoch: Count,
  oid: Oid,
  tree: Oid,
  parents: Schema.Array(Oid),
  obligations: Digest,
  graph: Digest,
  plan: Digest,
  inputs: Digest,
  tools: Digest,
  platform: Digest,
  env: Digest,
  rules: Digest,
  trust: Digest
})

/**
 * Terminal status of one planned unit.
 *
 * @category schemas
 * @since 1.0.0
 */
export const ResultStatus = Schema.Literals(["passed_fresh", "reused", "failed", "skipped", "cancelled"])

/**
 * One attempt's outcome.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Try = Schema.Literals(["pass", "fail", "infra"])

/**
 * A full lowercase hex SHA-256: a resolved action key or an attested output digest. A blank, abbreviated or
 * free-text value is refused at decode.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Hex = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/))

/**
 * The terminal row of one planned unit, as the execution attested it. `inputs` is the digest of the unit's
 * effective inputs observed on the checkout the run executed, `key` the resolved action key it ran or was answered
 * under, and `outputs` the digest of the outputs it stored or replayed (`EMPTY_OUTPUTS` in `Proof.ts` when the
 * execution attested that it stored none). `complete(p, current)` checks each against the planned unit and, for a
 * reused row, against the source proof that proved the same unit under the same key.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Result = Schema.Struct({
  unit: Id,
  inputs: Digest,
  key: Hex,
  status: ResultStatus,
  attempt: Id,
  tries: Schema.Array(Try),
  exit: Schema.Int,
  outputs: Hex,
  witness: Digest,
  sourceProof: Schema.NullOr(Digest),
  failure: Schema.NullOr(Digest)
})

/**
 * The attested run receipt.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Receipt = Schema.Struct({ digest: Digest, ok: Schema.Boolean, units: Count })

/**
 * An attested proof of one subject. A signed proof names the issuer key that signed it (`issuerKeyId`, bound into
 * its content id) and carries `signature`, the `hmacSha256Hex` of its content id under that key; an unsigned proof
 * carries neither.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Proof = Schema.Struct({
  subject: Subject,
  id: Digest,
  required: Schema.Array(Id),
  rows: Schema.Array(Result),
  receipt: Receipt,
  coverage: Digest,
  recorder: Digest,
  fresh: Schema.Boolean,
  processExit: Schema.Int,
  issuer: Id,
  issuedSeq: Count,
  issuerKeyId: Schema.optionalKey(Id),
  signature: Schema.optionalKey(Hex)
})

/**
 * One issuer's proof signing key: the issuer it signs for, its id, and the secret an HMAC signature is made and
 * checked with. It lives with the host that issues and verifies the line's proofs, never in a proof, state or log.
 *
 * @category schemas
 * @since 1.0.0
 */
export const SigningKey = Schema.Struct({ issuer: Id, keyId: Id, secret: Schema.NonEmptyString })

/**
 * The proof signing policy of a line: the keys its issuers sign with, and whether every proof must be signed. When
 * `required`, an unsigned proof is denied, the line's first included.
 *
 * @category schemas
 * @since 1.0.0
 */
export const ProofSigning = Schema.Struct({ required: Schema.Boolean, keys: Schema.Array(SigningKey) })

/**
 * The signing policy a line's state records: whether every proof must be signed, and which issuer keys may sign,
 * by id only. The secrets stay with the host, which hands them to the reducer as a keyring; a key the keyring lacks
 * verifies nothing, so a signing line without its keyring promotes no proof.
 *
 * @category schemas
 * @since 1.0.0
 */
export const LineSigning = Schema.Struct({
  required: Schema.Boolean,
  keys: Schema.Array(Schema.Struct({ issuer: Id, keyId: Id }))
})

/**
 * The decoded `Subject`.
 *
 * @category models
 * @since 1.0.0
 */
export type Subject = typeof Subject.Type
/**
 * The decoded `Result`.
 *
 * @category models
 * @since 1.0.0
 */
export type Result = typeof Result.Type
/**
 * The decoded `Receipt`.
 *
 * @category models
 * @since 1.0.0
 */
export type Receipt = typeof Receipt.Type
/**
 * The decoded `SigningKey`.
 *
 * @category models
 * @since 1.0.0
 */
export type SigningKey = typeof SigningKey.Type
/**
 * The decoded `LineSigning`.
 *
 * @category models
 * @since 1.0.0
 */
export type LineSigning = typeof LineSigning.Type
/**
 * The decoded `ProofSigning`.
 *
 * @category models
 * @since 1.0.0
 */
export type ProofSigning = typeof ProofSigning.Type
/**
 * The decoded `Proof`.
 *
 * @category models
 * @since 1.0.0
 */
export type Proof = typeof Proof.Type
