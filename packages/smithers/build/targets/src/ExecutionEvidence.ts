/**
 * Attested execution evidence: a sidecar recorded beside the portable
 * `Execution.Receipt` at the moment each target settles.
 *
 * The receipt stays the public status projection; its ABI is unchanged. The
 * evidence adds what a proof needs and a receipt never carried: the full
 * resolved action key of every target (never a blank `keyPreview`), the key
 * its plan predicted, a digest of its effective inputs, the digest of the
 * output it stored or replayed, the digest of the reads that witness the
 * output, whether it passed fresh or was reused, and one structured cache
 * lookup row for every lookup the run made or bypassed.
 *
 * Lookup rows record normal expected hits and misses too, so a triage layer
 * has exact denominators, and they bridge the free-text `notReused` and
 * `notStored` diagnostics into typed causes with stable fingerprints.
 *
 * Every schema here is closed: contradictory rows (a cold run with a hit, a
 * reused row without a stored output, a lookup for a target that never
 * settled) fail to decode.
 *
 * @since 1.0.0
 */

import * as Schema from "effect/Schema"
import { TargetStatus } from "./Execution.ts"

const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
const elapsed = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))

/**
 * A lowercase hex SHA-256 digest.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Digest = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/))

/**
 * A decoded {@link Digest}.
 *
 * @category models
 * @since 1.0.0
 */
export type Digest = typeof Digest.Type

/**
 * A full resolved action key: the SHA-256 of the key material the target
 * actually ran or was answered under. A blank or abbreviated key is refused.
 *
 * @category schemas
 * @since 1.0.0
 */
export const ResolvedKey = Digest.annotate({ description: "a full resolved action key, never blank" })

/**
 * How one target's evidence settled. `passed_fresh` ran and passed in this
 * execution, `reused` was answered by a stored result, and the rest carry the
 * receipt's meaning.
 *
 * @category schemas
 * @since 1.0.0
 */
export const EvidenceStatus = Schema.Literals(["passed_fresh", "reused", "failed", "skipped", "cancelled"])

/**
 * A decoded {@link EvidenceStatus}.
 *
 * @category models
 * @since 1.0.0
 */
export type EvidenceStatus = typeof EvidenceStatus.Type

const evidenceStatuses: { readonly [S in TargetStatus]: EvidenceStatus } = {
  hit: "reused",
  ran: "passed_fresh",
  failed: "failed",
  skipped: "skipped",
  cancelled: "cancelled"
}

/**
 * The evidence status of a receipt status.
 *
 * @category accessors
 * @since 1.0.0
 * @throws {never}
 */
export const statusOf = (status: TargetStatus): EvidenceStatus => evidenceStatuses[status]

/**
 * Which layer looked the result up: the strict content-addressed engine, or a
 * classifier's memo.
 *
 * @category schemas
 * @since 1.0.0
 */
export const CacheLookupSource = Schema.Literals(["strict_bazel", "classifier"])

/**
 * What a lookup answered. `hit` read a stored result, `miss` read nothing
 * usable, `bypassed` read no cache at all, and `fenced` was refused by a
 * trust-scoped quarantine before any entry was read.
 *
 * @category schemas
 * @since 1.0.0
 */
export const CacheLookupOutcome = Schema.Literals(["hit", "miss", "bypassed", "fenced"])

/**
 * A decoded {@link CacheLookupOutcome}.
 *
 * @category models
 * @since 1.0.0
 */
export type CacheLookupOutcome = typeof CacheLookupOutcome.Type

/**
 * The typed cause of one lookup outcome.
 *
 * - `expected_hit`: a stored result answered.
 * - `first_run`: nothing was stored for this target before, an expected miss.
 * - `inputs_changed`: a named input differs from the last stored result.
 * - `not_reused`: a stored result could not be used, for the reason given.
 * - `cold_bypass`: the run reads no cache (`--no-cache`, a cold audit).
 * - `not_cacheable`: the target's rule reuses no result.
 * - `quarantined`: a trust-scoped quarantine fenced the key or its generation.
 *
 * @category schemas
 * @since 1.0.0
 */
export const CacheLookupCauseKind = Schema.Literals([
  "expected_hit",
  "first_run",
  "inputs_changed",
  "not_reused",
  "cold_bypass",
  "not_cacheable",
  "quarantined"
])

/**
 * A decoded {@link CacheLookupCauseKind}.
 *
 * @category models
 * @since 1.0.0
 */
export type CacheLookupCauseKind = typeof CacheLookupCauseKind.Type

const outcomeOfCause: { readonly [K in CacheLookupCauseKind]: CacheLookupOutcome } = {
  expected_hit: "hit",
  first_run: "miss",
  inputs_changed: "miss",
  not_reused: "miss",
  cold_bypass: "bypassed",
  not_cacheable: "bypassed",
  quarantined: "fenced"
}

/**
 * The outcome a cause implies; a row whose outcome disagrees is refused.
 *
 * @category accessors
 * @since 1.0.0
 * @throws {never}
 */
export const outcomeOf = (cause: CacheLookupCauseKind): CacheLookupOutcome => outcomeOfCause[cause]

/**
 * Whether the green result of a looked-up target was published. `fenced` is
 * a publication a trust-scoped quarantine refused: nothing was stored, and it
 * carries its reason like `not_stored`.
 *
 * @category schemas
 * @since 1.0.0
 */
export const CachePublication = Schema.Literals(["stored", "not_stored", "fenced", "not_applicable"])

/**
 * A decoded {@link CachePublication}.
 *
 * @category models
 * @since 1.0.0
 */
export type CachePublication = typeof CachePublication.Type

/**
 * One structured cache lookup, recorded when its target settled.
 *
 * `cause.fingerprint` is stable across runs for the same cause: the digest of
 * the cause kind and its normalized diagnostic, so recurring causes group
 * without reading prose. `inputFingerprint` digests the target's effective
 * inputs; `witnessDigest` the reads that witness a stored or replayed output.
 *
 * @category schemas
 * @since 1.0.0
 */
export const CacheLookupEmission = Schema.Struct({
  sequence: count,
  session: Schema.NonEmptyString,
  label: Schema.NonEmptyString,
  rule: Schema.NonEmptyString,
  source: CacheLookupSource,
  keyClass: Schema.Literals(["planned", "resolved_at_run"]),
  key: ResolvedKey,
  plannedKey: ResolvedKey,
  inputFingerprint: Digest,
  expectedReuse: Schema.Boolean,
  outcome: CacheLookupOutcome,
  cause: Schema.Struct({ kind: CacheLookupCauseKind, fingerprint: Digest }),
  notReusedReason: Schema.optionalKey(Schema.NonEmptyString),
  publication: CachePublication,
  notStoredReason: Schema.optionalKey(Schema.NonEmptyString),
  notStoredFingerprint: Schema.optionalKey(Digest),
  witnessDigest: Schema.NullOr(Digest)
}).check(Schema.makeFilter((row) => emissionProblem(row) === undefined, { expected: "a consistent cache lookup" }))

/**
 * A decoded {@link CacheLookupEmission}.
 *
 * @category models
 * @since 1.0.0
 */
export type CacheLookupEmission = typeof CacheLookupEmission.Type

/**
 * Why one lookup row contradicts itself, or undefined when it does not.
 *
 * @category validation
 * @since 1.0.0
 * @throws {never}
 */
export const emissionProblem = (row: {
  readonly outcome: CacheLookupOutcome
  readonly cause: { readonly kind: CacheLookupCauseKind }
  readonly keyClass: "planned" | "resolved_at_run"
  readonly key: string
  readonly plannedKey: string
  readonly notReusedReason?: string | undefined
  readonly publication: CachePublication
  readonly notStoredReason?: string | undefined
  readonly notStoredFingerprint?: string | undefined
}): string | undefined => {
  if (outcomeOf(row.cause.kind) !== row.outcome) return `${row.cause.kind} is not a ${row.outcome}`
  if ((row.keyClass === "planned") !== (row.key === row.plannedKey)) return "keyClass disagrees with the keys"
  const explained = row.cause.kind === "inputs_changed" || row.cause.kind === "not_reused"
  if (explained !== (row.notReusedReason !== undefined)) return "a reason explains exactly the refused results"
  if (row.outcome === "hit" && row.publication !== "not_applicable") return "a hit publishes nothing"
  const unstored = row.publication === "not_stored" || row.publication === "fenced"
  if (unstored !== (row.notStoredReason !== undefined) || unstored !== (row.notStoredFingerprint !== undefined)) {
    return "a not_stored or fenced publication carries its reason and fingerprint"
  }
  return undefined
}

/**
 * One attempt at running a target, in the order the attempts ran. `attempt`
 * counts from 1, `exitCode` is the process exit the attempt ended with (`null`
 * when no process ran, such as a reuse, or its exit was not observed), and
 * `durationMs` the wall time of that attempt alone.
 *
 * @category schemas
 * @since 1.0.0
 */
export const TargetAttempt = Schema.Struct({
  attempt: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  status: EvidenceStatus,
  exitCode: Schema.NullOr(Schema.Int),
  durationMs: elapsed
})

/**
 * A decoded {@link TargetAttempt}.
 *
 * @category models
 * @since 1.0.0
 */
export type TargetAttempt = typeof TargetAttempt.Type

/**
 * Why a target's attempts contradict its settled status, or undefined when
 * they agree: attempts are numbered 1, 2, … in order, the last one settled the
 * target, a passing attempt exited 0 and a failed one did not.
 *
 * @category validation
 * @since 1.0.0
 * @throws {never}
 */
export const attemptsProblem = (
  status: EvidenceStatus,
  attempts: ReadonlyArray<TargetAttempt>
): string | undefined => {
  if (attempts.length === 0) return "a target with attempts has at least one"
  for (const [index, attempt] of attempts.entries()) {
    if (attempt.attempt !== index + 1) return `attempt ${index + 1} is numbered ${attempt.attempt}`
    if (attempt.status === "passed_fresh" && attempt.exitCode !== 0) return `attempt ${attempt.attempt} passed unclean`
    if (attempt.status === "failed" && attempt.exitCode === 0) return `attempt ${attempt.attempt} failed cleanly`
  }
  const last = attempts[attempts.length - 1]!
  if (last.status !== status) return `the last attempt is ${last.status}, not ${status}`
  return undefined
}

/**
 * The evidence of one settled target.
 *
 * `inputs` digests the effective inputs: the resolved key, the planned key,
 * the rule and the resolved keys of its dependencies. `outputs` is the digest
 * of the output stored or replayed, and `witness` the digest of the reads
 * recorded beside it, each `null` when the run stored or replayed none.
 * `attempts`, when recorded, lists every attempt in order; the last one is
 * the one the target settled with.
 *
 * @category schemas
 * @since 1.0.0
 */
export const TargetExecutionEvidence = Schema.Struct({
  label: Schema.NonEmptyString,
  rule: Schema.NonEmptyString,
  runStatus: TargetStatus,
  status: EvidenceStatus,
  fresh: Schema.Boolean,
  key: ResolvedKey,
  plannedKey: ResolvedKey,
  inputs: Digest,
  outputs: Schema.NullOr(Digest),
  witness: Schema.NullOr(Digest),
  dependencies: Schema.Array(Schema.NonEmptyString),
  durationMs: elapsed,
  attempts: Schema.optionalKey(Schema.Array(TargetAttempt))
}).check(Schema.makeFilter(
  (row) =>
    statusOf(row.runStatus) === row.status && row.fresh === (row.status === "passed_fresh") &&
    (row.status !== "reused" || row.outputs !== null) && (row.outputs !== null || row.witness === null) &&
    (row.attempts === undefined || attemptsProblem(row.status, row.attempts) === undefined),
  { expected: "target evidence whose status, freshness, outputs and attempts agree" }
))

/**
 * A decoded {@link TargetExecutionEvidence}.
 *
 * @category models
 * @since 1.0.0
 */
export type TargetExecutionEvidence = typeof TargetExecutionEvidence.Type

/**
 * The attested evidence of one execution.
 *
 * `session` names the probe session that ran it; concurrent sessions record
 * independently. `patterns` are the target patterns requested, `request`
 * digests the whole request, and `receipt` the portable receipt this sidecar
 * accompanies. `cold` is a run that read no cache. `cacheReads`, when the
 * engine counted them, is how many reads the run made of its result cache
 * through every tier; a cold execution must have made none.
 *
 * @category schemas
 * @since 1.0.0
 */
export const ExecutionEvidence = Schema.Struct({
  version: Schema.Literal(1),
  session: Schema.NonEmptyString,
  request: Digest,
  verb: Schema.NonEmptyString,
  patterns: Schema.Array(Schema.NonEmptyString),
  cold: Schema.Boolean,
  cacheReads: Schema.optionalKey(count),
  ok: Schema.Boolean,
  receipt: Digest,
  targets: Schema.Array(TargetExecutionEvidence),
  lookups: Schema.Array(CacheLookupEmission)
}).check(
  Schema.makeFilter((evidence) => evidenceProblem(evidence) === undefined, {
    expected: "execution evidence whose targets and lookups agree"
  })
)

/**
 * A decoded {@link ExecutionEvidence}.
 *
 * @category models
 * @since 1.0.0
 */
export type ExecutionEvidence = typeof ExecutionEvidence.Type

/**
 * Why execution evidence contradicts itself, or undefined when it does not.
 *
 * Each target appears once. Each lookup belongs to this session, follows the
 * previous one in sequence, names a target row and its keys, and is the only
 * lookup for that target. A reused target has a hit; a hit is reused. A cold
 * execution read no cache: every lookup is bypassed or fenced, nothing was
 * reused, and its counted cache reads are zero. Only a cold execution
 * bypasses for being cold. A stored publication has the output it stored.
 *
 * @category validation
 * @since 1.0.0
 * @throws {never}
 */
export const evidenceProblem = (evidence: {
  readonly session: string
  readonly cold: boolean
  readonly cacheReads?: number | undefined
  readonly targets: ReadonlyArray<TargetExecutionEvidence>
  readonly lookups: ReadonlyArray<CacheLookupEmission>
}): string | undefined => {
  if (evidence.cold && evidence.cacheReads !== undefined && evidence.cacheReads > 0) {
    return `a cold execution read the cache ${evidence.cacheReads} time${evidence.cacheReads === 1 ? "" : "s"}`
  }
  const rows = new Map<string, TargetExecutionEvidence>()
  for (const row of evidence.targets) {
    if (rows.has(row.label)) return `${row.label} has two evidence rows`
    rows.set(row.label, row)
  }
  const looked = new Set<string>()
  for (const [index, lookup] of evidence.lookups.entries()) {
    if (lookup.session !== evidence.session) return `lookup ${index} belongs to another session`
    if (lookup.sequence !== index) return `lookup ${index} is out of sequence`
    const row = rows.get(lookup.label)
    if (row === undefined) return `${lookup.label} was looked up but never settled`
    if (looked.has(lookup.label)) return `${lookup.label} has two lookups`
    looked.add(lookup.label)
    if (lookup.key !== row.key || lookup.plannedKey !== row.plannedKey || lookup.rule !== row.rule) {
      return `${lookup.label} was looked up under another key`
    }
    if ((lookup.outcome === "hit") !== (row.status === "reused")) return `${lookup.label} hit is not its reuse`
    if (evidence.cold && (lookup.outcome === "hit" || lookup.outcome === "miss")) {
      return `${lookup.label} read the cache in a cold execution`
    }
    if (!evidence.cold && lookup.cause.kind === "cold_bypass") {
      return `${lookup.label} bypassed the cache for a cold execution that is not cold`
    }
    if (lookup.publication === "stored" && row.outputs === null) {
      return `${lookup.label} was stored without the output it stored`
    }
  }
  for (const row of rows.values()) {
    if (row.status === "reused" && !looked.has(row.label)) return `${row.label} was reused without a lookup`
  }
  return undefined
}
