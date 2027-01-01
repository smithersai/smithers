/**
 * Strict Layer 1 protocol records: demands, frames, the three `derive`
 * results, answers, transitions, core events and the reply payloads an answer
 * may carry.
 *
 * An answer carries its payload beside `value`, and the reducer accepts it only
 * when `value` is the canonical digest of that payload, so the reducer checks
 * content addressing without reading a store.
 *
 * @since 1.0.0
 */

import * as Schema from "effect/Schema"
import { CacheLookupRecord, FixValidation } from "./ModelCache.ts"
import {
  Assumption,
  Commit,
  Condition,
  Count,
  Decision,
  Digest,
  Generation,
  Id,
  Lock,
  Oid,
  Origin,
  Unit,
  Verdict
} from "./ModelCore.ts"
import { ResultStatus, Try } from "./ModelProof.ts"
import { ProbeOutcome, State, Trigger } from "./ModelState.ts"

/**
 * A probe tree that is not a spine commit: `base` with `apply` cherry-picked in order and `revert` reverted.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Counterfactual = Schema.Struct({ base: Oid, apply: Schema.Array(Oid), revert: Schema.Array(Oid) })

/**
 * The decoded `Counterfactual`.
 *
 * @category models
 * @since 1.0.0
 */
export type Counterfactual = typeof Counterfactual.Type

/**
 * A request for work outside the pure core.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Demand = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("inspect"), tree: Oid, rules: Digest }),
  Schema.Struct({ kind: Schema.Literal("proposeTools"), inventory: Digest, allowed: Digest }),
  Schema.Struct({ kind: Schema.Literal("analyze"), graph: Digest, tools: Digest }),
  Schema.Struct({ kind: Schema.Literal("measure"), subject: Digest, units: Schema.Array(Id), fresh: Schema.Boolean }),
  Schema.Struct({
    kind: Schema.Literal("probe"),
    bracket: Digest,
    oid: Oid,
    predicate: Digest,
    /** The counterfactual tree to run instead of `oid` as-is: `base` with `apply` cherry-picked and `revert` undone. */
    counterfactual: Schema.optionalKey(Counterfactual)
  }),
  Schema.Struct({ kind: Schema.Literal("quarantineCache"), keys: Schema.Array(Digest), trustScope: Digest }),
  Schema.Struct({ kind: Schema.Literal("proposeCacheFix"), caseId: Id, signal: Digest, scopeDigest: Digest }),
  Schema.Struct({
    kind: Schema.Literal("judgeBenignRecurrence"),
    fingerprint: Digest,
    commits: Schema.Array(Oid),
    scopeDigest: Digest
  }),
  Schema.Struct({ kind: Schema.Literals(["acquire", "replace", "release"]), intent: Digest })
])

/**
 * A reply to one demand, joined by `key`; `value` must be the canonical digest of `payload`.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Answer = Schema.Struct({
  key: Digest,
  subject: Digest,
  value: Digest,
  issuer: Id,
  payload: Schema.Unknown
})

/**
 * A resumable point inside `derive`.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Frame = Schema.Struct({
  before: Digest,
  commit: Commit,
  phase: Schema.Literals(["inspect", "analyze"]),
  replies: Schema.Array(Answer)
})

/**
 * `derive` needs a reply before it can continue.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Need = Schema.Struct({
  tag: Schema.Literal("need"),
  key: Digest,
  demand: Demand,
  resume: Frame
})

/**
 * `derive` finished the step; `decision` is `null` for an arrival held during an incident.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Done = Schema.Struct({
  tag: Schema.Literal("done"),
  state: State,
  verdict: Verdict,
  decision: Schema.NullOr(Decision)
})

/**
 * `derive` refused the input and left the state unchanged.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Refusal = Schema.Struct({ tag: Schema.Literal("refused"), reason: Id, unchanged: Digest })

/**
 * The result of `reduce`.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Transition = Schema.Struct({
  state: State,
  requests: Schema.Array(Schema.Struct({ key: Digest, demand: Demand })),
  facts: Schema.Array(Schema.NonEmptyString)
})

/**
 * The inspection reply: raw workflows and units of an isolated tree snapshot.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Inspection = Schema.Struct({
  inventory: Digest,
  labels: Digest,
  platform: Digest,
  env: Digest,
  declarations: Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
  units: Schema.Array(Unit),
  workflows: Schema.Array(Schema.Struct({
    origin: Origin,
    condition: Condition,
    conditionProof: Schema.NullOr(Digest),
    units: Schema.Array(Id),
    equivalence: Schema.NullOr(Digest),
    blocker: Schema.NullOr(Schema.NonEmptyString)
  })),
  removals: Schema.Array(Schema.Struct({ source: Schema.NonEmptyString, job: Schema.NonEmptyString, witness: Digest }))
})

/**
 * The analysis reply: per-unit host signal values (`null` is missing) and optimistic assumptions.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Analysis = Schema.Struct({
  diffKnown: Schema.Boolean,
  changedFiles: Schema.Array(Schema.NonEmptyString),
  units: Schema.Array(Schema.Struct({
    unit: Id,
    durationMs: Count,
    values: Schema.Array(Schema.NullOr(Schema.Finite))
  })),
  assumptions: Schema.Array(Assumption)
})

/**
 * The reply to a reconciliation probe.
 *
 * @category schemas
 * @since 1.0.0
 */
export const ProbeReply = Schema.Struct({ outcome: ProbeOutcome, fingerprint: Schema.NullOr(Digest) })

/**
 * The reply to `proposeCacheFix`.
 *
 * @category schemas
 * @since 1.0.0
 */
export const FixReply = Schema.Struct({
  verdict: Schema.Literals(["proposed", "no_fix", "unavailable"]),
  fix: Schema.NullOr(Digest),
  validation: Schema.NullOr(FixValidation)
})

/**
 * The reply to `judgeBenignRecurrence`.
 *
 * @category schemas
 * @since 1.0.0
 */
export const JudgeReply = Schema.Struct({
  judgment: Schema.Literals(["inherent", "actionable", "uncertain", "unavailable"]),
  rationale: Schema.NullOr(Schema.NonEmptyString),
  modelDigest: Schema.NullOr(Digest)
})

/**
 * The reply to `replace` when survivors do not replay cleanly.
 *
 * @category schemas
 * @since 1.0.0
 */
export const ReplaceConflict = Schema.Struct({ conflict: Schema.Array(Oid) })

/**
 * Late fresh truth for one decision.
 *
 * @category schemas
 * @since 1.0.0
 */
export const VerificationRecord = Schema.Struct({
  decisionId: Id,
  oid: Oid,
  outcomes: Schema.Array(Schema.Struct({ unit: Id, status: ResultStatus, tries: Schema.Array(Try) }))
})

/**
 * A generation trained outside the core (by a policy layer) and injected whole.
 *
 * @category schemas
 * @since 1.0.0
 */
export const TrainedGeneration = Schema.Struct({
  generation: Generation,
  weights: Schema.Array(Schema.Finite),
  missingWeights: Schema.Array(Schema.Finite),
  bias: Schema.Finite,
  baseline: Schema.Array(Schema.Finite),
  trainedAtOrder: Count,
  positives: Count,
  negatives: Count
})

/**
 * Evidence that invalidates an assumption, a proof or cache keys.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Evidence = Schema.Struct({
  kind: Schema.Literals(["trap", "static", "proof"]),
  oid: Oid,
  assumption: Schema.NullOr(Id),
  proof: Schema.NullOr(Digest),
  keys: Schema.Array(Digest)
})

/**
 * Every event `reduce` accepts.
 *
 * @category schemas
 * @since 1.0.0
 */
export const CoreEvent = Schema.Union([
  Schema.Struct({ tag: Schema.Literal("Observed"), reply: Answer }),
  Schema.Struct({ tag: Schema.Literal("Verified"), record: VerificationRecord }),
  Schema.Struct({ tag: Schema.Literal("CacheLookupRecorded"), lookup: CacheLookupRecord }),
  Schema.Struct({ tag: Schema.Literal("CacheFixEvaluated"), caseId: Id, reply: Answer }),
  Schema.Struct({ tag: Schema.Literal("CacheRecurrenceJudged"), fingerprint: Digest, reply: Answer }),
  Schema.Struct({ tag: Schema.Literal("CacheSilenceRevoked"), silenceId: Id, reason: Id }),
  Schema.Struct({ tag: Schema.Literal("Invalidated"), evidence: Evidence }),
  Schema.Struct({
    tag: Schema.Literal("Diverged"),
    base: Oid,
    proposed: Oid,
    predicate: Digest,
    trigger: Trigger,
    /** For `queue`: the withdrawn commits of `(base, proposed]` the replacement drops without blame. */
    withdrawn: Schema.optionalKey(Schema.Array(Oid))
  }),
  Schema.Struct({ tag: Schema.Literal("Lease"), op: Schema.Literals(["acquired", "lost", "released"]), lock: Lock }),
  Schema.Struct({
    tag: Schema.Literal("Replaced"),
    fence: Count,
    intent: Digest,
    receipt: Digest,
    survivors: Schema.Array(Commit),
    dropped: Schema.Array(Oid)
  }),
  Schema.Struct({ tag: Schema.Literal("Generation"), trained: TrainedGeneration })
])

/**
 * The decoded `Demand`.
 *
 * @category models
 * @since 1.0.0
 */
export type Demand = typeof Demand.Type
/**
 * The decoded `Answer`.
 *
 * @category models
 * @since 1.0.0
 */
export type Answer = typeof Answer.Type
/**
 * The decoded `Frame`.
 *
 * @category models
 * @since 1.0.0
 */
export type Frame = typeof Frame.Type
/**
 * The decoded `Need`.
 *
 * @category models
 * @since 1.0.0
 */
export type Need = typeof Need.Type
/**
 * The decoded `Done`.
 *
 * @category models
 * @since 1.0.0
 */
export type Done = typeof Done.Type
/**
 * The decoded `Refusal`.
 *
 * @category models
 * @since 1.0.0
 */
export type Refusal = typeof Refusal.Type
/**
 * The decoded `Transition`.
 *
 * @category models
 * @since 1.0.0
 */
export type Transition = typeof Transition.Type
/**
 * The decoded `Inspection`.
 *
 * @category models
 * @since 1.0.0
 */
export type Inspection = typeof Inspection.Type
/**
 * The decoded `Analysis`.
 *
 * @category models
 * @since 1.0.0
 */
export type Analysis = typeof Analysis.Type
/**
 * The decoded `ProbeReply`.
 *
 * @category models
 * @since 1.0.0
 */
export type ProbeReply = typeof ProbeReply.Type
/**
 * The decoded `FixReply`.
 *
 * @category models
 * @since 1.0.0
 */
export type FixReply = typeof FixReply.Type
/**
 * The decoded `JudgeReply`.
 *
 * @category models
 * @since 1.0.0
 */
export type JudgeReply = typeof JudgeReply.Type
/**
 * The decoded `VerificationRecord`.
 *
 * @category models
 * @since 1.0.0
 */
export type VerificationRecord = typeof VerificationRecord.Type
/**
 * The decoded `TrainedGeneration`.
 *
 * @category models
 * @since 1.0.0
 */
export type TrainedGeneration = typeof TrainedGeneration.Type
/**
 * The decoded `Evidence`.
 *
 * @category models
 * @since 1.0.0
 */
export type Evidence = typeof Evidence.Type
/**
 * The decoded `CoreEvent`.
 *
 * @category models
 * @since 1.0.0
 */
export type CoreEvent = typeof CoreEvent.Type
/**
 * The decoded `Requested`.
 *
 * @category models
 * @since 1.0.0
 */
export type Requested = Transition["requests"][number]
