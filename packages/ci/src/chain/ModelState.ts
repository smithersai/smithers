/**
 * Strict Layer 1 line state `S_t`: the accepted spine, both heads, the fenced
 * lock, the graph, the scorer, cache triage, proofs and the open incident.
 *
 * Content a pure reducer must read (obligations, weights, the spine) is held
 * inline; every other reference is a digest. Nothing here is a clock or a
 * policy setting.
 *
 * @since 1.0.0
 */

import * as Schema from "effect/Schema"
import { canonicalDigest } from "./Math.ts"
import { CacheState } from "./ModelCache.ts"
import {
  Anchor,
  Assumption,
  Commit,
  Count,
  Digest,
  ExternalContext,
  Generation,
  Graph,
  Id,
  Lock,
  Obligation,
  Oid,
  Ppm,
  UserHint
} from "./ModelCore.ts"
import { LineSigning, Subject } from "./ModelProof.ts"

/**
 * Every demand kind a Layer 1 reducer can emit.
 *
 * @category schemas
 * @since 1.0.0
 */
export const DemandKind = Schema.Literals([
  "inspect",
  "proposeTools",
  "analyze",
  "measure",
  "probe",
  "quarantineCache",
  "proposeCacheFix",
  "judgeBenignRecurrence",
  "acquire",
  "replace",
  "release"
])

/**
 * A capability an issuer holds: answering one demand kind, or issuing proofs.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Capability = Schema.Union([DemandKind, Schema.Literal("proof")])

/**
 * An authenticated issuer of replies and proofs.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Issuer = Schema.Struct({ id: Id, capabilities: Schema.Array(Capability) })

/**
 * Expected execution facts of one planned unit.
 *
 * @category schemas
 * @since 1.0.0
 */
export const PlannedUnit = Schema.Struct({ id: Id, inputs: Digest, outputs: Digest })

/**
 * One accepted step of the line with the authority its proofs are checked against.
 *
 * @category schemas
 * @since 1.0.0
 */
export const SpineEntry = Schema.Struct({
  oid: Oid,
  tree: Oid,
  parents: Schema.Array(Oid),
  order: Count,
  seq: Count,
  subject: Subject,
  obligations: Schema.Array(Obligation),
  units: Schema.Array(PlannedUnit),
  decision: Digest
})

/**
 * One training vector awaiting its fresh attributable outcome.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Pending = Schema.Struct({
  decisionId: Id,
  oid: Oid,
  unit: Id,
  values: Schema.Array(Schema.NullOr(Schema.Finite))
})

/**
 * One surviving training label.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Label = Schema.Struct({
  decisionId: Id,
  oid: Oid,
  unit: Id,
  failed: Schema.Boolean,
  values: Schema.Array(Schema.NullOr(Schema.Finite))
})

/**
 * Linear weights of the scorer.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Weights = Schema.Struct({
  weights: Schema.Array(Schema.Finite),
  missingWeights: Schema.Array(Schema.Finite),
  bias: Schema.Finite
})

/**
 * Scorer state: the active generation, its base and online weights, support and drift window.
 *
 * @category schemas
 * @since 1.0.0
 */
export const ClassifierState = Schema.Struct({
  generation: Generation,
  base: Weights,
  online: Weights,
  external: Schema.Boolean,
  trainedAtOrder: Count,
  positives: Count,
  negatives: Count,
  baseline: Schema.Array(Schema.Finite),
  recent: Schema.Array(Ppm),
  pending: Schema.Array(Pending),
  labels: Schema.Array(Label)
})

/**
 * What started a reconciliation.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Trigger = Schema.Literals(["guard", "failure", "audit", "cache_catastrophic", "sync", "queue"])

/**
 * The role of one reconciliation probe.
 *
 * @category schemas
 * @since 1.0.0
 */
export const ProbeRole = Schema.Literals([
  "midpoint",
  "audit",
  "reproduce",
  "control",
  "minus_suspect",
  "suspect_only",
  "cold",
  "flake"
])

/**
 * A probe outcome.
 *
 * @category schemas
 * @since 1.0.0
 */
export const ProbeOutcome = Schema.Literals(["pass", "fail", "flaky", "infra"])

/**
 * One observed probe.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Probe = Schema.Struct({
  index: Count,
  oid: Oid,
  role: ProbeRole,
  outcome: ProbeOutcome,
  fingerprint: Schema.NullOr(Digest)
})

/**
 * The one probe an incident is waiting on.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Awaiting = Schema.Struct({ key: Digest, index: Count, oid: Oid, role: ProbeRole, predicate: Digest })

/**
 * Phase of an incident.
 *
 * @category schemas
 * @since 1.0.0
 */
export const IncidentPhase = Schema.Literals([
  "probing",
  "auditing",
  "confirming",
  "awaiting_lock",
  "locked",
  "releasing",
  "conflict",
  "blocked"
])

/**
 * How an incident ended (or halted).
 *
 * @category schemas
 * @since 1.0.0
 */
export const IncidentOutcome = Schema.Literals([
  "dropped",
  "rebased",
  "conflict",
  "flake_cleared",
  "repaired_same_oid",
  "textual_conflict"
])

/**
 * One open reconciliation over the immutable captured spine `c_0 … c_n` (`c_0` is the untainted anchor).
 *
 * @category schemas
 * @since 1.0.0
 */
export const Incident = Schema.Struct({
  id: Id,
  trigger: Trigger,
  phase: IncidentPhase,
  spine: Schema.Array(Oid),
  lo: Count,
  hi: Count,
  fingerprint: Schema.NullOr(Digest),
  candidate: Schema.NullOr(Count),
  probes: Schema.Array(Probe),
  awaiting: Schema.NullOr(Awaiting),
  captured: Oid,
  holding: Schema.Boolean,
  blamed: Schema.Array(Oid),
  /** Commits a `queue` incident drops without blame (a withdrawn pull request). */
  withdrawn: Schema.Array(Oid),
  blocked: Schema.Array(Oid),
  outcome: Schema.NullOr(IncidentOutcome),
  intent: Schema.NullOr(Digest)
})

/**
 * A closed incident kept for the record.
 *
 * @category schemas
 * @since 1.0.0
 */
export const Closed = Schema.Struct({ id: Id, trigger: Trigger, outcome: IncidentOutcome, blamed: Schema.Array(Oid) })

/**
 * One unit a promoted proof answered under one key: what a later reused row must match.
 *
 * @category schemas
 * @since 1.0.0
 */
export const ProvedRow = Schema.Struct({ unit: Id, inputs: Digest, key: Digest, outputs: Digest })

/**
 * One recorded proof and the evidence it rests on.
 *
 * @category schemas
 * @since 1.0.0
 */
export const ProofRecord = Schema.Struct({
  id: Digest,
  oid: Oid,
  epoch: Count,
  trust: Digest,
  basis: Digest,
  sources: Schema.Array(Digest),
  keys: Schema.Array(Digest),
  proved: Schema.Array(ProvedRow)
})

/**
 * The line state `S_t`.
 *
 * @category schemas
 * @since 1.0.0
 */
export const State = Schema.Struct({
  v: Schema.Literal(1),
  tenant: Id,
  repo: Id,
  line: Id,
  lineage: Digest,
  trust: Digest,
  epoch: Count,
  seq: Count,
  generation: Count,
  order: Schema.NullOr(Count),
  cursor: Schema.NullOr(Oid),
  boundary: Schema.NullOr(Schema.Struct({ parents: Schema.Array(Oid), order: Count })),
  chain: Digest,
  spine: Schema.Array(SpineEntry),
  unsafeHead: Schema.NullOr(Oid),
  safeHead: Schema.NullOr(Anchor),
  anchors: Schema.Array(Anchor),
  disputed: Schema.NullOr(Oid),
  headLock: Schema.NullOr(Lock),
  lastFence: Count,
  graph: Schema.NullOr(Graph),
  toolset: Digest,
  rules: Digest,
  obligations: Schema.Array(Obligation),
  assumptions: Schema.Array(Assumption),
  issuers: Schema.Array(Issuer),
  classifier: ClassifierState,
  enrichment: Schema.Struct({ userHints: Schema.Array(UserHint), externalContext: Schema.Array(ExternalContext) }),
  verifying: Schema.NullOr(Schema.Struct({ oid: Oid, key: Digest, subject: Digest })),
  proofs: Schema.Array(ProofRecord),
  revoked: Schema.Array(Digest),
  taint: Schema.Array(Digest),
  openTraps: Schema.Array(Id),
  cache: CacheState,
  incident: Schema.NullOr(Incident),
  closed: Schema.Array(Closed),
  held: Schema.Array(Commit),
  replaced: Schema.Array(Digest),
  signing: Schema.optionalKey(LineSigning)
})

/**
 * The decoded `DemandKind`.
 *
 * @category models
 * @since 1.0.0
 */
export type DemandKind = typeof DemandKind.Type
/**
 * The decoded `Capability`.
 *
 * @category models
 * @since 1.0.0
 */
export type Capability = typeof Capability.Type
/**
 * The decoded `Issuer`.
 *
 * @category models
 * @since 1.0.0
 */
export type Issuer = typeof Issuer.Type
/**
 * The decoded `PlannedUnit`.
 *
 * @category models
 * @since 1.0.0
 */
export type PlannedUnit = typeof PlannedUnit.Type
/**
 * The decoded `SpineEntry`.
 *
 * @category models
 * @since 1.0.0
 */
export type SpineEntry = typeof SpineEntry.Type
/**
 * The decoded `Label`.
 *
 * @category models
 * @since 1.0.0
 */
export type Label = typeof Label.Type
/**
 * The decoded `Weights`.
 *
 * @category models
 * @since 1.0.0
 */
export type Weights = typeof Weights.Type
/**
 * The decoded `ClassifierState`.
 *
 * @category models
 * @since 1.0.0
 */
export type ClassifierState = typeof ClassifierState.Type
/**
 * The decoded `Trigger`.
 *
 * @category models
 * @since 1.0.0
 */
export type Trigger = typeof Trigger.Type
/**
 * The decoded `ProbeRole`.
 *
 * @category models
 * @since 1.0.0
 */
export type ProbeRole = typeof ProbeRole.Type
/**
 * The decoded `ProbeOutcome`.
 *
 * @category models
 * @since 1.0.0
 */
export type ProbeOutcome = typeof ProbeOutcome.Type
/**
 * The decoded `Probe`.
 *
 * @category models
 * @since 1.0.0
 */
export type Probe = typeof Probe.Type
/**
 * The decoded `Incident`.
 *
 * @category models
 * @since 1.0.0
 */
export type Incident = typeof Incident.Type
/**
 * The decoded `IncidentOutcome`.
 *
 * @category models
 * @since 1.0.0
 */
export type IncidentOutcome = typeof IncidentOutcome.Type
/**
 * The decoded `ProvedRow`.
 *
 * @category models
 * @since 1.0.0
 */
export type ProvedRow = typeof ProvedRow.Type
/**
 * The decoded `ProofRecord`.
 *
 * @category models
 * @since 1.0.0
 */
export type ProofRecord = typeof ProofRecord.Type
/**
 * The decoded `State`.
 *
 * @category models
 * @since 1.0.0
 */
export type State = typeof State.Type

// Digests of immutable values, memoized by identity: each is a pure function of content, so a hit answers exactly
// what computing it again would.
const stateDigests = new WeakMap<State, string>()
const frameDigests = new WeakMap<State, string>()
const spineDigests = new WeakMap<ReadonlyArray<SpineEntry>, string>()
const entryDigests = new WeakMap<SpineEntry, string>()

const memo = <K extends object>(cache: WeakMap<K, string>, key: K, compute: (key: K) => string): string => {
  const known = cache.get(key)
  if (known !== undefined) return known
  const digest = compute(key)
  cache.set(key, digest)
  return digest
}

/**
 * Content digest of a state, as the journal stores it beside each step.
 *
 * @category state
 * @since 1.0.0
 * @throws {never}
 */
export const stateDigest = (state: State): string => memo(stateDigests, state, canonicalDigest)

const SPINE_ROOT = canonicalDigest(["spine"])

const entryDigest = (entry: SpineEntry): string => memo(entryDigests, entry, canonicalDigest)

/**
 * Rolling content digest of a spine: each entry's digest folded onto the digest of the entries before it. A spine
 * built with `appendSpine` carries its digest, so a commit costs one entry's digest whatever the line's length.
 *
 * @category state
 * @since 1.0.0
 * @throws {never}
 */
export const spineDigest = (spine: ReadonlyArray<SpineEntry>): string =>
  memo(
    spineDigests,
    spine,
    (all) => all.reduce((before, entry) => canonicalDigest([before, entryDigest(entry)]), SPINE_ROOT)
  )

/**
 * `spine` with `entry` appended, its rolling digest computed from the digest of `spine`.
 *
 * @category state
 * @since 1.0.0
 * @throws {never}
 */
export const appendSpine = (spine: ReadonlyArray<SpineEntry>, entry: SpineEntry): ReadonlyArray<SpineEntry> => {
  const next = [...spine, entry]
  spineDigests.set(next, canonicalDigest([spineDigest(spine), entryDigest(entry)]))
  return next
}

/**
 * Content digest of a state with its spine replaced by the spine's rolling digest; a frame resumes only against the
 * state it was cut from. Equal states answer equal digests, and any change to any field, spine entries included,
 * changes it, at a cost that does not grow with the line.
 *
 * @category state
 * @since 1.0.0
 * @throws {never}
 */
export const frameDigest = (state: State): string =>
  memo(frameDigests, state, (whole) => canonicalDigest(["frame", { ...whole, spine: spineDigest(whole.spine) }]))

/**
 * The digest of `(tenant, repo, line)` every join key and lookup is scoped by.
 *
 * @category state
 * @since 1.0.0
 * @throws {never}
 */
export const lineageOf = (tenant: string, repo: string, line: string): string =>
  canonicalDigest(["lineage", tenant, repo, line])
