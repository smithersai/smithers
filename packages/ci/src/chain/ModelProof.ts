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
 * An attested proof of one subject.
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
  issuedSeq: Count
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
 * The decoded `Proof`.
 *
 * @category models
 * @since 1.0.0
 */
export type Proof = typeof Proof.Type
