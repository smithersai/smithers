/**
 * Strict Layer 1 records for commits, enrichment, obligations, the graph IR,
 * optimistic assumptions, scorer generations, decisions, anchors and locks.
 *
 * Every record is an Effect `Schema.Struct` decoded with
 * `{ onExcessProperty: "error" }`, so an undeclared key (a third enrichment
 * channel, an outside setting copied into a generation) is rejected instead of
 * silently carried. No record here holds a wall-clock time or any policy
 * field: order is the accepted line order.
 *
 * @since 1.0.0
 */

import * as Exit from "effect/Exit"
import * as Schema from "effect/Schema"

/**
 * A nonempty identifier.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Id = Schema.NonEmptyString

/**
 * A Git object id.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Oid = Schema.NonEmptyString

/**
 * A content digest.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Digest = Schema.NonEmptyString

/**
 * A nonnegative integer (line order, sequence, fence, count).
 *
 * @category schemas
 * @since 1.0.0
 */
export const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

/**
 * A probability in parts per million.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Ppm = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1_000_000 }))

/**
 * One opt-in user hint, available from accepted line order `asOfOrder` on.
 *
 * @category schemas
 * @since 1.0.0
 */
export const UserHint = Schema.Struct({
  id: Schema.NonEmptyString,
  text: Schema.NonEmptyString,
  asOfOrder: Schema.Int,
  criticalFileGlobs: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  criticalTargetPatterns: Schema.optionalKey(Schema.Array(Schema.NonEmptyString))
})

/**
 * Opt-in external context (pull request reviews and the like), available from `asOfOrder` on.
 *
 * @category schemas
 * @since 1.0.0
 */
export const ExternalContext = Schema.Struct({
  asOfOrder: Schema.Int,
  sourceId: Schema.NonEmptyString,
  dataDigest: Schema.NonEmptyString
})

/**
 * The only two optional enrichment channels; any other key fails strict decoding.
 *
 * @category schemas
 * @since 1.0.0
 */
export const EnrichmentInput = Schema.Struct({
  userHints: Schema.optionalKey(Schema.Array(UserHint)),
  externalContext: Schema.optionalKey(ExternalContext)
})

/**
 * An accepted integrated commit. `order` is the accepted line order, never an author time; a `null` diff is unknown.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Commit = Schema.Struct({
  oid: Oid,
  tree: Oid,
  parents: Schema.Array(Oid),
  order: Count,
  diff: Schema.NullOr(Digest),
  enrichment: Schema.optionalKey(EnrichmentInput)
})

/**
 * Where an obligation comes from: the raw workflow job, event, typed matrix cell, step and machine.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Origin = Schema.Struct({
  source: Schema.NonEmptyString,
  job: Schema.NonEmptyString,
  event: Schema.NonEmptyString,
  matrixTyped: Digest,
  step: Schema.NonEmptyString,
  machine: Schema.NonEmptyString,
  requiredBy: Schema.Array(Id)
})

/**
 * The three-valued applicability of an obligation.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Condition = Schema.Literals(["yes", "no", "unknown"])

/**
 * One frozen member of `Q(C)`.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Obligation = Schema.Struct({
  id: Id,
  origin: Origin,
  condition: Condition,
  conditionProof: Schema.NullOr(Digest),
  units: Schema.Array(Id),
  equivalence: Schema.NullOr(Digest),
  blocker: Schema.NullOr(Schema.NonEmptyString)
})

/**
 * One executable unit of the content-addressed graph.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Unit = Schema.Struct({
  id: Id,
  rule: Schema.NonEmptyString,
  attrs: Digest,
  deps: Schema.Array(Id),
  inputs: Digest,
  outputs: Digest,
  boundary: Schema.Literals(["hard", "expected"]),
  capabilities: Digest
})

/**
 * The content-addressed graph IR.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Graph = Schema.Struct({
  inventory: Digest,
  rulesVersion: Digest,
  units: Schema.Array(Unit),
  required: Schema.Array(Obligation),
  labels: Digest,
  declarations: Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
  deterministicEdges: Digest
})

/**
 * Lifecycle of an optimistic pruning assumption.
 *
 * @category schemas
 * @since 1.0.0
 */
export const AssumptionStatus = Schema.Literals(["proposed", "armed", "violated_static", "violated_runtime", "retired"])

/**
 * An optimistic overlay that omits the strict dependency edges `site -> omits[i]`, bound to its guard.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Assumption = Schema.Struct({
  id: Id,
  scope: Digest,
  site: Id,
  omits: Schema.Array(Id),
  guard: Digest,
  coverage: Digest,
  status: AssumptionStatus
})

/**
 * Identity of one scorer generation.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Generation = Schema.Struct({
  features: Digest,
  weights: Digest,
  trainingCut: Digest,
  labels: Digest,
  calibration: Digest,
  pluginSet: Digest,
  version: Count
})

/**
 * One unit's score inside a decision.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Score = Schema.Struct({
  unit: Id,
  riskPpm: Ppm,
  upperRiskPpm: Ppm,
  durationMs: Count,
  signals: Digest,
  rank: Count
})

/**
 * A top signal contribution explaining a unit's score.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Reason = Schema.Struct({ unit: Id, signal: Schema.NonEmptyString, contribution: Schema.Finite })

/**
 * The one decision per accepted integrated step.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Decision = Schema.Struct({
  id: Id,
  stepId: Id,
  oid: Oid,
  epoch: Count,
  graph: Digest,
  generation: Digest,
  features: Digest,
  scores: Schema.Array(Score),
  abstain: Schema.NullOr(Schema.NonEmptyString),
  assumptions: Schema.Array(Id),
  missing: Schema.Array(Schema.NonEmptyString),
  reasons: Schema.Array(Reason)
})

/**
 * A promoted safe head.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Anchor = Schema.Struct({ oid: Oid, tree: Oid, proof: Digest, epoch: Count, seq: Count })

/**
 * An exclusive fenced lock on the internal managed head.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Lock = Schema.Struct({
  id: Id,
  owner: Id,
  fence: Count,
  expected: Oid,
  epoch: Count,
  baseProof: Schema.NullOr(Digest),
  generation: Count,
  lease: Id,
  incident: Id
})

/**
 * A content reference.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Ref = Schema.Struct({ digest: Digest, codec: Schema.NonEmptyString, bytes: Count })

/**
 * Readiness of a derived step: `ranked` (the scorer ranked every unit), `conservative` (it abstained, so the full
 * prioritized order runs) or `blocked` (a required obligation is blocked or undecided).
 *
 * @category schemas
 * @since 1.0.0
 */
export const Readiness = Schema.Literals(["ranked", "conservative", "blocked"])

/**
 * The verdict of one derived step.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Verdict = Schema.Struct({
  stepId: Id,
  oid: Oid,
  decision: Ref,
  readiness: Readiness,
  needs: Schema.Array(Id)
})

/**
 * The decoded `UserHint`.
 *
 * @category models
 * @since 1.0.0
 */
export type UserHint = typeof UserHint.Type
/**
 * The decoded `ExternalContext`.
 *
 * @category models
 * @since 1.0.0
 */
export type ExternalContext = typeof ExternalContext.Type
/**
 * The decoded `EnrichmentInput`.
 *
 * @category models
 * @since 1.0.0
 */
export type EnrichmentInput = typeof EnrichmentInput.Type
/**
 * The decoded `Commit`.
 *
 * @category models
 * @since 1.0.0
 */
export type Commit = typeof Commit.Type
/**
 * The decoded `Origin`.
 *
 * @category models
 * @since 1.0.0
 */
export type Origin = typeof Origin.Type
/**
 * The decoded `Obligation`.
 *
 * @category models
 * @since 1.0.0
 */
export type Obligation = typeof Obligation.Type
/**
 * The decoded `Unit`.
 *
 * @category models
 * @since 1.0.0
 */
export type Unit = typeof Unit.Type
/**
 * The decoded `Graph`.
 *
 * @category models
 * @since 1.0.0
 */
export type Graph = typeof Graph.Type
/**
 * The decoded `Assumption`.
 *
 * @category models
 * @since 1.0.0
 */
export type Assumption = typeof Assumption.Type
/**
 * The decoded `Generation`.
 *
 * @category models
 * @since 1.0.0
 */
export type Generation = typeof Generation.Type
/**
 * The decoded `Score`.
 *
 * @category models
 * @since 1.0.0
 */
export type Score = typeof Score.Type
/**
 * The decoded `Reason`.
 *
 * @category models
 * @since 1.0.0
 */
export type Reason = typeof Reason.Type
/**
 * The decoded `Decision`.
 *
 * @category models
 * @since 1.0.0
 */
export type Decision = typeof Decision.Type
/**
 * The decoded `Anchor`.
 *
 * @category models
 * @since 1.0.0
 */
export type Anchor = typeof Anchor.Type
/**
 * The decoded `Lock`.
 *
 * @category models
 * @since 1.0.0
 */
export type Lock = typeof Lock.Type
/**
 * The decoded `Ref`.
 *
 * @category models
 * @since 1.0.0
 */
export type Ref = typeof Ref.Type
/**
 * The decoded `Verdict`.
 *
 * @category models
 * @since 1.0.0
 */
export type Verdict = typeof Verdict.Type

/**
 * Decode `input` strictly (excess properties are errors) without throwing.
 *
 * @category decoding
 * @since 1.0.0
 * @throws {never}
 */
export const decodeStrict = <S extends Schema.Decoder<unknown>>(schema: S) => {
  const decode = Schema.decodeUnknownExit(schema, { onExcessProperty: "error" })
  return (input: unknown): { readonly ok: true; readonly value: S["Type"] } | { readonly ok: false } => {
    const exit = decode(input)
    return Exit.isSuccess(exit) ? { ok: true, value: exit.value } : { ok: false }
  }
}

/**
 * Whether `input` decodes strictly as `schema`.
 *
 * @category decoding
 * @since 1.0.0
 * @throws {never}
 */
export const isStrict = <S extends Schema.Decoder<unknown>>(schema: S, input: unknown): boolean =>
  decodeStrict(schema)(input).ok
