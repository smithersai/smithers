/**
 * Strict Layer 1 cache triage records: the lookup ledger, the catastrophic and
 * non-catastrophic signal union, scoped silence rules and improvement cases.
 *
 * The signal is a discriminated union on `severity`, so a soundness break
 * labelled `non_catastrophic` fails to decode, and a silence rule's
 * `allowedSeverity` is the single literal `non_catastrophic`, so no rule can
 * name a catastrophic event. Rules are scoped by digests and line order, never
 * by a wall clock.
 *
 * @since 1.0.0
 */

import * as Schema from "effect/Schema"
import { Count, Digest, Id, Oid } from "./ModelCore.ts"

/**
 * Which layer observed a cache lookup: the classifier (`unsafeHead`) or the strict Bazel engine (`safeHead`).
 *
 * @category schemas
 * @since 1.0.0
 */
export const CacheSource = Schema.Literals(["classifier", "strict_bazel"])

/**
 * Soundness breaks: always reconciled, never silenced.
 *
 * @category schemas
 * @since 1.0.0
 */
export const CatastrophicCacheKind = Schema.Literals([
  "false_hit_soundness_break",
  "false_omission_soundness_break",
  "cas_integrity_mismatch"
])

/**
 * Efficiency losses and recurring benign outcomes.
 *
 * @category schemas
 * @since 1.0.0
 */
export const NonCatastrophicCacheKind = Schema.Literals([
  "unexpected_cache_miss",
  "over_invalidation",
  "classifier_over_execution",
  "unnecessary_recompute",
  "recurring_benign_hit",
  "recurring_benign_miss"
])

/**
 * A catastrophic cache signal.
 *
 * @category schemas
 * @since 1.0.0
 */
export const CatastrophicCacheEvent = Schema.Struct({
  severity: Schema.Literal("catastrophic"),
  kind: CatastrophicCacheKind,
  source: CacheSource,
  decisionId: Schema.NonEmptyString,
  epoch: Schema.Int,
  oid: Schema.NonEmptyString,
  target: Schema.NonEmptyString,
  causeFingerprint: Schema.NonEmptyString,
  quarantinedKeys: Schema.Array(Schema.NonEmptyString),
  detail: Schema.NonEmptyString
})

/**
 * A non-catastrophic cache signal.
 *
 * @category schemas
 * @since 1.0.0
 */
export const NonCatastrophicCacheEvent = Schema.Struct({
  severity: Schema.Literal("non_catastrophic"),
  kind: NonCatastrophicCacheKind,
  source: CacheSource,
  decisionId: Schema.NonEmptyString,
  epoch: Schema.Int,
  oid: Schema.NonEmptyString,
  target: Schema.NonEmptyString,
  causeFingerprint: Schema.NonEmptyString,
  notReusedReason: Schema.optionalKey(Schema.NonEmptyString),
  detail: Schema.NonEmptyString
})

/**
 * Either cache signal; a catastrophic kind with `severity: "non_catastrophic"` is unrepresentable.
 *
 * @category schemas
 * @since 1.0.0
 */
export const CacheSignalEvent = Schema.Union([CatastrophicCacheEvent, NonCatastrophicCacheEvent])

/**
 * A scoped rule that silences duplicate agent investigation of one recurring benign pattern.
 *
 * @category schemas
 * @since 1.0.0
 */
export const CacheSilenceRule = Schema.Struct({
  id: Schema.NonEmptyString,
  source: CacheSource,
  allowedSeverity: Schema.Literal("non_catastrophic"),
  kind: NonCatastrophicCacheKind,
  targetPattern: Schema.NonEmptyString,
  causeFingerprint: Schema.NonEmptyString,
  obligationScope: Schema.NonEmptyString,
  scopeDigest: Schema.NonEmptyString,
  rationale: Schema.NonEmptyString,
  modelDigest: Schema.NonEmptyString,
  distinctCommitsAtSilence: Schema.Int.check(Schema.isGreaterThanOrEqualTo(2)),
  silencedAtOrder: Schema.Int,
  silencedAtOid: Schema.NonEmptyString
})

/**
 * What a lookup actually did.
 *
 * @category schemas
 * @since 1.0.0
 */
export const CacheOutcome = Schema.Literals(["hit", "miss", "memo_hit", "predicted_omission", "bypass", "not_executed"])

/**
 * Whether the green result of a looked-up target was published; `fenced` is a publication a quarantine refused.
 *
 * @category schemas
 * @since 1.0.0
 */
export const CachePublication = Schema.Literals(["stored", "not_stored", "fenced", "not_applicable"])

/**
 * One ledger row: every lookup, including normal expected hits and misses, so denominators are provable.
 *
 * `key`, `outputs` and `generation` tie the lookup to the truth it rests on: the key the cache was asked under, the
 * outputs it replayed or stored, and the quarantine generation it read. A hit whose `outputs` differ from what the
 * line's proofs stored under `key` is a catastrophic integrity break. Records written before these fields existed
 * decode without them.
 *
 * @category schemas
 * @since 1.0.0
 */
export const CacheLookupRecord = Schema.Struct({
  lineage: Digest,
  epoch: Count,
  oid: Oid,
  decisionId: Id,
  source: CacheSource,
  obligation: Id,
  target: Id,
  keyClass: Schema.NonEmptyString,
  inputFingerprint: Digest,
  expectedReuse: Schema.Boolean,
  actualOutcome: CacheOutcome,
  notReusedReason: Schema.NullOr(Schema.NonEmptyString),
  witnessDigest: Digest,
  attempt: Id,
  signal: Schema.optionalKey(CacheSignalEvent),
  key: Schema.optionalKey(Digest),
  plannedKey: Schema.optionalKey(Digest),
  cause: Schema.optionalKey(Schema.Struct({ kind: Schema.NonEmptyString, fingerprint: Digest })),
  publication: Schema.optionalKey(CachePublication),
  notStoredFingerprint: Schema.optionalKey(Schema.NullOr(Digest)),
  outputs: Schema.optionalKey(Schema.NullOr(Digest)),
  generation: Schema.optionalKey(Schema.NullOr(Schema.NonEmptyString))
})

/**
 * Status of a durable cache optimization case.
 *
 * @category schemas
 * @since 1.0.0
 */
export const CaseStatus = Schema.Literals(["open", "accepted", "rejected", "no_fix", "unavailable"])

/**
 * The independent validation of a proposed cache fix.
 *
 * @category schemas
 * @since 1.0.0
 */
export const FixValidation = Schema.Struct({
  structural: Schema.Boolean,
  perturbed: Schema.Boolean,
  coldParity: Schema.Boolean,
  reuseGainPpm: Schema.Int
})

/**
 * A durable cache optimization case opened by an actionable non-catastrophic signal.
 *
 * @category schemas
 * @since 1.0.0
 */
export const CacheImprovementCase = Schema.Struct({
  id: Id,
  fingerprint: Digest,
  source: CacheSource,
  kind: NonCatastrophicCacheKind,
  target: Id,
  causeFingerprint: Schema.NonEmptyString,
  scopeDigest: Digest,
  openedAtOrder: Count,
  openedAtOid: Oid,
  status: CaseStatus,
  fix: Schema.NullOr(Digest),
  validation: Schema.NullOr(FixValidation)
})

/**
 * Distinct accepted commits seen for one `(fingerprint, scopeDigest)` pattern.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Recurrence = Schema.Struct({
  fingerprint: Digest,
  source: CacheSource,
  kind: NonCatastrophicCacheKind,
  target: Id,
  causeFingerprint: Schema.NonEmptyString,
  obligationScope: Digest,
  scopeDigest: Digest,
  commits: Schema.Array(Oid),
  judging: Schema.Boolean,
  verdict: Schema.NullOr(Schema.Literals(["inherent", "actionable", "uncertain", "unavailable"]))
})

/**
 * An accepted cache fix and the one target whose scope it changes.
 *
 * @category schemas
 * @since 1.0.0
 */
export const CacheFix = Schema.Struct({ caseId: Id, target: Id, fix: Digest })

/**
 * All cache triage state of one line.
 *
 * @category schemas
 * @since 1.0.0
 */
export const CacheState = Schema.Struct({
  ledger: Schema.Array(Schema.Struct({ id: Digest, record: CacheLookupRecord })),
  silences: Schema.Array(CacheSilenceRule),
  cases: Schema.Array(CacheImprovementCase),
  recurrences: Schema.Array(Recurrence),
  quarantined: Schema.Array(Digest),
  fixes: Schema.Array(CacheFix),
  suppressedInvestigations: Count,
  passive: Count,
  catastrophic: Count
})

/**
 * The decoded `CacheSource`.
 *
 * @category models
 * @since 1.0.0
 */
export type CacheSource = typeof CacheSource.Type
/**
 * The decoded `CatastrophicCacheEvent`.
 *
 * @category models
 * @since 1.0.0
 */
export type CatastrophicCacheEvent = typeof CatastrophicCacheEvent.Type
/**
 * The decoded `NonCatastrophicCacheEvent`.
 *
 * @category models
 * @since 1.0.0
 */
export type NonCatastrophicCacheEvent = typeof NonCatastrophicCacheEvent.Type
/**
 * The decoded `CacheSignalEvent`.
 *
 * @category models
 * @since 1.0.0
 */
export type CacheSignalEvent = typeof CacheSignalEvent.Type
/**
 * The decoded `CacheSilenceRule`.
 *
 * @category models
 * @since 1.0.0
 */
export type CacheSilenceRule = typeof CacheSilenceRule.Type
/**
 * The decoded `CacheLookupRecord`.
 *
 * @category models
 * @since 1.0.0
 */
export type CacheLookupRecord = typeof CacheLookupRecord.Type
/**
 * The decoded `CacheImprovementCase`.
 *
 * @category models
 * @since 1.0.0
 */
export type CacheImprovementCase = typeof CacheImprovementCase.Type
/**
 * The decoded `FixValidation`.
 *
 * @category models
 * @since 1.0.0
 */
export type FixValidation = typeof FixValidation.Type
/**
 * The decoded `Recurrence`.
 *
 * @category models
 * @since 1.0.0
 */
export type Recurrence = typeof Recurrence.Type
/**
 * The decoded `CacheFix`.
 *
 * @category models
 * @since 1.0.0
 */
export type CacheFix = typeof CacheFix.Type
/**
 * The decoded `CacheState`.
 *
 * @category models
 * @since 1.0.0
 */
export type CacheState = typeof CacheState.Type
