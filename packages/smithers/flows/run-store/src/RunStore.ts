/**
 * Fenced run persistence and ownership compare-and-swap operations.
 *
 * Operations that accept or verify `LivenessEvidence` (`claim`,
 * `claimAndOwn`, `steal`, `heartbeat`, `requestCancel`, and `recoverClaim`)
 * take the caller's `nowMs` and judge it literally, including the lease cutoff
 * and exact `evidence.checkedAtMs === nowMs` rule. The lease operations
 * (`claim`, `claimAndOwn`, `steal`, `heartbeat`, and `recoverClaim`) also
 * refuse a `nowMs` that runs ahead of the injected Effect `Clock` by more than
 * `heartbeatSkewAllowance`: no composition produces one honestly, because the
 * caller and the store share a process, and such a reading is the one lever
 * that steals a fresh owner or pins a lease past the cutoff. A reading behind
 * the clock is admitted, since it only makes staleness judgments more
 * conservative and the monotonic heartbeat absorbs it. `requestCancel` keeps
 * the literal reading because its timestamp is request data, never a lease
 * predicate. Lifecycle stamps use the Effect `Clock`: `create` writes
 * `created_at_ms`, `activate` writes `started_at_ms` and `heartbeat_at_ms`,
 * and `transitionOwned` writes `finished_at_ms`. A row can therefore carry
 * readings from two clocks. Within the allowance the store trusts the caller's
 * clock, which is right for an in-process library over local SQLite and must
 * not cross a trust boundary.
 *
 * Claim and lease arbitration, including owned transitions and heartbeats,
 * delegates to `@smthrs/journal`'s injected `Consensus` strategy.
 * The run row mirrors the strategy's answer in the same
 * write transaction, and every ownership transition the strategy grants is
 * appended to the run's `run-store` companion journal stream in that
 * transaction (see {@link OwnershipTransition}); heartbeats renew the lease
 * and never enter the journal. Cancellation acknowledgements check the running
 * run-row owner directly without consulting the strategy.
 *
 * @since 0.1.0
 */

import * as Dialect from "@smthrs/database/Dialect"
import { afterCommit, DatabaseError, DurableWriter, fromSqlError } from "@smthrs/database/DurableWriter"
import {
  type ClaimOutcome as LeaseClaimOutcome,
  Consensus,
  type ConsensusError,
  type LivenessEvidence,
  makeNoop as makeConsensusNoop,
  matchesEvidence,
  provesDeath,
  type RejectionReason,
  sameOwner,
  type Service as ConsensusService
} from "@smthrs/journal/Consensus"
import type { JournalError } from "@smthrs/journal/Journal"
import { isCompanionRunId } from "@smthrs/journal/JournalEvent"
import { OwnerId } from "@smthrs/journal/OwnerId"
import * as SqlConsensus from "@smthrs/journal/SqlConsensus"
import * as ObservabilityMetric from "@smthrs/observability/Metric"
import { Clock, Context, Duration, Effect, Layer, Metric, Schema } from "effect"
import * as SqlClient from "effect/sql/SqlClient"
import type * as SqlError from "effect/sql/SqlError"
import type { Fragment } from "effect/sql/Statement"
import { heartbeatSkewAllowance, heartbeatStaleAfter } from "./Heartbeat.ts"
import * as Boundary from "./internal/Boundary.ts"
import * as Companion from "./internal/Companion.ts"
import { observeExit, observeOutcome } from "./internal/SpanOutcome.ts"
import * as RunStoreMetrics from "./RunStoreMetrics.ts"

/** JSON text carrying an arbitrary decoded value. */
const UnknownFromJsonString = Schema.fromJsonString(Schema.Unknown)

/**
 * A UTF-16 surrogate without its partner. The journal uses the same ES2022
 * compatible check because `String.prototype.isWellFormed` needs ES2024.
 */
const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

/** A non-empty identifier whose UTF-16 encoding survives SQLite unchanged. */
const wellFormedIdentifier = (value: string): boolean => value.length > 0 && !loneSurrogate.test(value)

const NonNegativeSafeInt = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER)
)

const durableIdentifier = Schema.NonEmptyString.check(
  Schema.isMaxLength(Boundary.maximumIdentifierLength),
  Schema.makeFilter(
    (value: string) => wellFormedIdentifier(value) && Boundary.isDurableText(value),
    { title: "durableIdentifier" }
  )
)

/**
 * Maximum nesting admitted for executable run state.
 *
 * @since 1.0.0-rc.0
 * @category constants
 */
export const maximumRunJsonDepth = 128

/**
 * Maximum values and members admitted for executable run state.
 *
 * @since 1.0.0-rc.0
 * @category constants
 */
export const maximumRunJsonNodes = 100_000

const runJsonLimits: Boundary.JsonLimits = {
  maxDepth: maximumRunJsonDepth,
  maxMembers: maximumRunJsonNodes,
  maxNodes: maximumRunJsonNodes
}

/**
 * Stable run states understood by the durability layer.
 *
 * @since 0.1.0
 * @category models
 */
export const RunStatus = Schema.Literals([
  "pending",
  "running",
  "suspended",
  "completed",
  "failed",
  "cancelled"
])

/**
 * A stable run state.
 *
 * @since 0.1.0
 * @category models
 */
export type RunStatus = typeof RunStatus.Type

/**
 * The run states a run never leaves.
 *
 * Named because two rules are written against exactly this set: a settled run
 * refuses new cancellation intent ({@link RequestCancelOutcome}), and a
 * settled row is never claimed, activated, or swept.
 *
 * @since 0.1.0
 * @category models
 */
export const TerminalRunStatus = Schema.Literals(["completed", "failed", "cancelled"])

/**
 * The type of {@link TerminalRunStatus}.
 *
 * @since 0.1.0
 * @category models
 */
export type TerminalRunStatus = typeof TerminalRunStatus.Type

/**
 * Whether a status is one a run never leaves.
 *
 * @since 0.1.0
 * @category models
 */
export const isTerminalRunStatus = (status: RunStatus): status is TerminalRunStatus =>
  status === "completed" || status === "failed" || status === "cancelled"

/**
 * Stable failure codes surfaced by `RunStore`.
 *
 * @since 0.1.0
 * @category errors
 */
export const RunStoreErrorCode = Schema.Literals([
  "invalid_run",
  "not_found_row",
  "constraint",
  "decode_failed",
  "persistence_failed"
])

/**
 * A stable `RunStore` failure code.
 *
 * @since 0.1.0
 * @category errors
 */
export type RunStoreErrorCode = typeof RunStoreErrorCode.Type

/**
 * A normalized run persistence failure.
 *
 * Compare-and-swap competition is represented by successful outcome values,
 * never by this error channel.
 *
 * The identity string equals the defining module path, which is how every
 * tagged identity in this package is named.
 *
 * @since 0.1.0
 * @category errors
 */
export class RunStoreError extends Schema.TaggedError<RunStoreError>()("@smthrs/run-store/RunStoreError", {
  code: RunStoreErrorCode,
  method: Schema.String,
  message: Schema.String,
  cause: Schema.Unknown
}) {}

/**
 * The exact persisted fields guarded by a claim and its later activation.
 *
 * @since 0.1.0
 * @category models
 */
export interface RunSnapshot {
  readonly status: RunStatus
  readonly owner: OwnerId | null
  readonly heartbeatAtMs: number | null
}

/**
 * Run lifecycle metadata, without executable state.
 *
 * @since 1.0.0
 * @category models
 */
export interface RunMetadata extends RunSnapshot {
  readonly runId: string
  readonly createdAtMs: number
  readonly startedAtMs: number | null
  readonly finishedAtMs: number | null
  readonly claim: OwnerId | null
  readonly claimedAtMs: number | null
  readonly parentRunId: string | null
  readonly cancelRequestedAtMs: number | null
  /**
   * The trampoline lineage this run is a round of, and which round it is.
   * `null` on every run that is not part of a lineage, which reads as round 0
   * of a lineage of one.
   *
   * Optional on the interface so a caller that builds a `RunRow` by hand —
   * a time-travel fixture, a recovery double — keeps compiling: the pair was
   * added by an append-only migration, and every reader must already tolerate
   * a row written before it.
   */
  readonly lineageId?: string | null | undefined
  readonly roundOrdinal?: number | null | undefined
}

/**
 * A decoded run row including its executable state.
 *
 * @since 0.1.0
 * @category models
 */
export interface RunRow extends RunMetadata {
  readonly stateJson: string
}

/**
 * Metadata recorded when a run row is created.
 *
 * `parentRunId` is the ancestry edge a fork, rewind, child, or later
 * trampoline round carries. It is a column rather than a `state_json` field
 * because ancestry is walked in SQL.
 *
 * `lineageId` and `roundOrdinal` are the trampoline pair: which lineage a run
 * is a round of, and which round. Both absent — the ordinary case — means the
 * run is a lineage of one, and is read back as round 0 of itself. Joining an
 * existing lineage requires its root row, a parent in that lineage, and an
 * ordinal greater than every member's (including the implicit round 0).
 *
 * @since 0.1.0
 * @category models
 */
export interface CreateOptions {
  readonly parentRunId?: string | undefined
  readonly lineageId?: string | undefined
  readonly roundOrdinal?: number | undefined
}

/**
 * An extra compare-and-swap predicate over first-class run metadata.
 *
 * A guard is the seam for lifecycle rules a harness must enforce atomically —
 * `{ cancelRequested: "absent" }` is the "do not finalize a run someone asked
 * to cancel" rule, expressed as SQL rather than as a read-then-write race.
 *
 * @since 0.1.0
 * @category models
 */
export const TransitionGuard = Schema.Struct({
  cancelRequested: Schema.optional(Schema.Literals(["absent", "present"] as const)),
  /**
   * Restore a temporarily activated pending run. Requires a supplied stateJson
   * equal to the persisted state; a changed state returns GuardFailed.
   */
  restorePending: Schema.optional(Schema.Literal(true))
})

/**
 * An extra compare-and-swap predicate over first-class run metadata.
 *
 * @since 0.1.0
 * @category models
 */
export type TransitionGuard = typeof TransitionGuard.Type

/**
 * Result of recording a cancellation request.
 *
 * The request is deliberately unfenced: any observer may ask, and the owner
 * decides. `requestedAtMs` is the winning request, so a repeat request reports
 * the original time rather than overwriting it.
 *
 * @since 0.1.0
 * @category models
 */
export type RequestCancelOutcome =
  | { readonly _tag: "CancelRequested"; readonly requestedAtMs: number }
  | { readonly _tag: "AlreadyRequested"; readonly requestedAtMs: number }
  | { readonly _tag: "NotFound" }
  /**
   * The run had already settled, so nothing was recorded. A terminal run has
   * no owner and no drive to observe a request, so writing one would leave
   * intent nothing ever acts on — and a reader that takes the column as live
   * intent (`RunDriver.inheritParentCancellation`) would cancel children a
   * `completed` parent had finished with. The status says which ending the
   * request lost to.
   */
  | { readonly _tag: "Terminal"; readonly status: TerminalRunStatus }

/**
 * Result of acquiring claim columns for a later activation.
 *
 * @since 0.1.0
 * @category models
 */
export type ClaimOutcome =
  | { readonly _tag: "Claimed"; readonly claimedAtMs: number }
  | { readonly _tag: "NotFound" }
  | { readonly _tag: "AlreadyClaimed" }
  | { readonly _tag: "HeartbeatFresh" }
  | { readonly _tag: "SnapshotChanged" }

/**
 * Result of stealing an exact run snapshot after liveness evidence is checked.
 *
 * `LivenessUnconfirmed` means the supplied evidence did not match the
 * snapshot's owner, the host relation its `kind` requires, or `nowMs`, so the
 * steal was refused before any compare-and-swap ran. The other tags have the
 * same meaning as {@link ClaimOutcome} after the comparison runs.
 *
 * @since 1.0.0-rc.0
 * @category models
 */
export type StealOutcome = ClaimOutcome | { readonly _tag: "LivenessUnconfirmed" }

/**
 * Result of claiming and activating ownership in one compare-and-swap.
 *
 * @since 0.1.0
 * @category models
 */
export type ClaimAndOwnOutcome =
  | { readonly _tag: "Activated" }
  | { readonly _tag: "NotFound" }
  | { readonly _tag: "AlreadyClaimed" }
  | { readonly _tag: "HeartbeatFresh" }
  | { readonly _tag: "SnapshotChanged" }
  /**
   * The caller's exact snapshot is still current, its different owner has a
   * stale heartbeat, and no matching `LivenessEvidence` was supplied, so no
   * compare-and-swap ran. Re-reading and retrying cannot make progress; supply
   * evidence, or use `steal`. A current fresh heartbeat instead reports
   * `HeartbeatFresh`, because evidence cannot satisfy the stale-lease predicate.
   */
  | { readonly _tag: "EvidenceRequired" }

type ClaimLossOutcome = Exclude<ClaimOutcome, { readonly _tag: "Claimed" }>

/**
 * Result of activating a held claim.
 *
 * @since 0.1.0
 * @category models
 */
export type ActivateOutcome =
  | { readonly _tag: "Activated" }
  | { readonly _tag: "ClaimLost" }
  | { readonly _tag: "SnapshotChanged" }

/**
 * Result of clearing a held claim.
 *
 * @since 0.1.0
 * @category models
 */
export type AbandonClaimOutcome =
  | { readonly _tag: "Abandoned" }
  | { readonly _tag: "ClaimLost" }

/**
 * Result of clearing an exact stale claim after its claimant was proven dead.
 *
 * @since 0.1.0
 * @category models
 */
export type RecoverClaimOutcome =
  | { readonly _tag: "Recovered" }
  | { readonly _tag: "NotFound" }
  | { readonly _tag: "ClaimFresh" }
  | { readonly _tag: "ClaimChanged" }
  | { readonly _tag: "LivenessUnconfirmed" }

/**
 * Result of a fenced ownership heartbeat.
 *
 * @since 0.1.0
 * @category models
 */
export type HeartbeatOutcome =
  | { readonly _tag: "Updated" }
  | { readonly _tag: "FenceLost" }
  | { readonly _tag: "NotFound" }

/**
 * How a heartbeat may be answered.
 *
 * @since 1.0.0
 * @category models
 */
export interface HeartbeatOptions {
  /**
   * How old the persisted heartbeat may be, in milliseconds, for a held lease
   * to count as renewed without a write. Omit it to always write. Keep it well
   * under `heartbeatStaleAfter`: a peer may judge the lease stale that much
   * sooner than after a write.
   */
  readonly freshForMs?: number | undefined
}

/**
 * Result of a fenced owned transition.
 *
 * @since 0.1.0
 * @category models
 */
export type TransitionOutcome =
  | { readonly _tag: "Transitioned" }
  | { readonly _tag: "FenceLost" }
  | { readonly _tag: "NotFound" }
  | { readonly _tag: "GuardFailed" }

/**
 * An ownership transition the consensus strategy granted on a run.
 *
 * `claimed` and `stolen` reserve the run for a claimant, `activated` promotes
 * a claim to ownership, `released` gives a claim or ownership back, and
 * `expired` clears a dead claimant's stale claim. Each is appended as a
 * `flows.consensus.<transition>` fact, with payload `{ runId, owner,
 * grantedAtMs }`, to the run's companion stream
 * `JournalEvent.companionRunId("run-store", runId)` in the transaction that
 * made it; a rolled-back transition leaves no fact. Heartbeats are not
 * transitions and never enter the journal.
 *
 * The facts live beside the run's own stream rather than in it, so a consumer
 * that reads the run's stream by position never sees one, and a rewind or
 * compaction of that stream never truncates one. They are recorded when the
 * caller runs with a `Journal` in its context.
 *
 * @since 1.0.0
 * @category models
 */
export const OwnershipTransition = Schema.Literals(["claimed", "activated", "released", "stolen", "expired"])

/**
 * The type of {@link OwnershipTransition}.
 *
 * @since 1.0.0
 * @category models
 */
export type OwnershipTransition = typeof OwnershipTransition.Type

/**
 * The name of the run store's journal companion stream: every fact the store
 * records about a run goes to `JournalEvent.companionRunId(companionStream,
 * runId)`.
 *
 * @since 1.0.0
 * @category constants
 */
export const companionStream: string = Companion.stream

/**
 * The journal event type an ownership transition is appended under.
 *
 * @since 1.0.0
 * @category constants
 */
export const ownershipEventType = (transition: OwnershipTransition): string => `flows.consensus.${transition}`

/**
 * Fenced persistence operations for durable runs.
 *
 * @since 0.1.0
 * @category models
 */
export interface Service {
  /** Named engine resource exclusion using this store’s consensus strategy. */
  readonly withPermit: ConsensusService["withPermit"]

  readonly create: (
    runId: string,
    stateJson: string,
    options?: CreateOptions | undefined
  ) => Effect.Effect<void, RunStoreError>
  readonly get: (runId: string) => Effect.Effect<RunRow, RunStoreError>
  /**
   * Reads every persisted round of this run's trampoline lineage, in ordinal
   * order, from any member execution ID. An older root with null lineage
   * columns is included as round zero. Missing IDs return an empty array.
   * Fork ancestry alone does not join lineages. This is a snapshot read;
   * callers making lifecycle decisions must hold their shared write transaction.
   */
  readonly lineage: {
    (runId: string): Effect.Effect<ReadonlyArray<RunRow>, RunStoreError>
    /** Omits state from SQL and decoding; lifecycle callers need only metadata. */
    (runId: string, options: { readonly includeState: false }): Effect.Effect<ReadonlyArray<RunMetadata>, RunStoreError>
  }
  /** Reads only the highest persisted round; fails with not_found_row for an unknown ID. */
  readonly latestRound: (runId: string) => Effect.Effect<RunRow, RunStoreError>
  /** Records an unfenced cancellation request that later guarded transitions observe. */
  readonly requestCancel: (runId: string, nowMs: number) => Effect.Effect<RequestCancelOutcome, RunStoreError>
  /**
   * Records the first owner observation of durable intent. Returns false if
   * intent is absent or the running owner fence no longer matches.
   */
  readonly acknowledgeCancel: (runId: string, owner: OwnerId, nowMs: number) => Effect.Effect<boolean, RunStoreError>
  /**
   * Resolves and requests every non-terminal round in one write transaction.
   * Terminal is returned only when the entire logical run has settled; its
   * status is the last round's status. Child-DAG cascading belongs to the
   * engine. Ordinary requestCancel remains the explicitly round-scoped port.
   */
  readonly requestCancelLineage: (runId: string, nowMs: number) => Effect.Effect<RequestCancelOutcome, RunStoreError>
  /**
   * Claims an exact pending or suspended snapshot for a later `activate`.
   * `nowMs` becomes `claimed_at_ms`, so it must not run ahead of the Effect
   * `Clock` by more than `heartbeatSkewAllowance`; a reading that does fails
   * with `invalid_run`.
   */
  readonly claim: (
    runId: string,
    expected: RunSnapshot,
    claimant: OwnerId,
    nowMs: number
  ) => Effect.Effect<ClaimOutcome, RunStoreError>
  /**
   * Claims and activates an exact snapshot atomically under the supplied owner.
   * Replacing a different running owner also requires matching liveness evidence,
   * and a stale heartbeat unless that evidence is a same-host probe proving a
   * different pid gone (`Consensus.provesDeath`).
   * A composition builds that `LivenessEvidence` with a `LivenessProbe`.
   * `evidence.checkedAtMs` must equal `nowMs` exactly, so evidence probed at T
   * is refused when this operation is called at T+1. `nowMs` is the lease
   * cutoff and the new heartbeat, so it must not run ahead of the Effect
   * `Clock` by more than `heartbeatSkewAllowance`; a reading that does fails
   * with `invalid_run`.
   */
  readonly claimAndOwn: (
    runId: string,
    expected: RunSnapshot,
    owner: OwnerId,
    nowMs: number,
    evidence?: LivenessEvidence | undefined
  ) => Effect.Effect<ClaimAndOwnOutcome, RunStoreError>
  readonly activate: (
    runId: string,
    claimant: OwnerId,
    claimedAtMs: number,
    expected: RunSnapshot
  ) => Effect.Effect<ActivateOutcome, RunStoreError>
  readonly abandonClaim: (
    runId: string,
    claimant: OwnerId,
    claimedAtMs: number
  ) => Effect.Effect<AbandonClaimOutcome, RunStoreError>
  /**
   * Recovers an exact stale claim after matching its claimant and liveness
   * evidence. A composition builds `LivenessEvidence` with a `LivenessProbe`.
   * `evidence.checkedAtMs` must equal `nowMs` exactly, so evidence probed at T
   * is refused when this operation is called at T+1. `nowMs` is the staleness
   * cutoff, so it must not run ahead of the Effect `Clock` by more than
   * `heartbeatSkewAllowance`; a reading that does fails with `invalid_run`.
   * `claimedAtMs` is the fence token compared against the row and carries no
   * such bound.
   */
  readonly recoverClaim: (
    runId: string,
    staleClaimant: OwnerId,
    claimedAtMs: number,
    observer: OwnerId,
    nowMs: number,
    evidence: LivenessEvidence
  ) => Effect.Effect<RecoverClaimOutcome, RunStoreError>
  /**
   * Renews the owner's lease. The write is monotonic, so a reading behind the
   * persisted heartbeat still reports `Updated` without moving it back. `nowMs`
   * must not run ahead of the Effect `Clock` by more than
   * `heartbeatSkewAllowance`; a reading that does fails with `invalid_run`
   * instead of pinning the lease past the cutoff.
   *
   * With `freshForMs`, a lease `owner` still holds whose persisted heartbeat is
   * at most that old at `nowMs` reports `Updated` from reads alone.
   */
  readonly heartbeat: (
    runId: string,
    owner: OwnerId,
    nowMs: number,
    options?: HeartbeatOptions | undefined
  ) => Effect.Effect<HeartbeatOutcome, RunStoreError>
  /**
   * Reconfirms an exclusively owned lease after a missed heartbeat budget.
   * Uses the same validation and transactional mirror as `heartbeat`, but
   * refuses a pending takeover claim even before the claimant activates.
   */
  readonly reconfirm: (
    runId: string,
    owner: OwnerId,
    nowMs: number
  ) => Effect.Effect<HeartbeatOutcome, RunStoreError>
  readonly transitionOwned: (
    runId: string,
    owner: OwnerId,
    toStatus: RunStatus,
    stateJson?: string | undefined,
    guard?: TransitionGuard | undefined
  ) => Effect.Effect<TransitionOutcome, RunStoreError>
  /**
   * Steals an exact run snapshot after matching liveness evidence for its
   * recorded owner. The heartbeat must be stale unless the evidence is a
   * same-host probe proving a different pid gone (`Consensus.provesDeath`),
   * which is admitted at once. A composition builds `LivenessEvidence` with a
   * `LivenessProbe`. `evidence.checkedAtMs` must equal `nowMs` exactly, so
   * evidence probed at T is refused when this operation is called at T+1.
   * `LivenessUnconfirmed` means the evidence did not match and no
   * compare-and-swap ran. `nowMs` is the staleness cutoff, so it must not run
   * ahead of the Effect `Clock` by more than `heartbeatSkewAllowance`; a
   * reading that does fails with `invalid_run` before any comparison.
   */
  readonly steal: (
    runId: string,
    expected: RunSnapshot,
    claimant: OwnerId,
    nowMs: number,
    evidence: LivenessEvidence
  ) => Effect.Effect<StealOutcome, RunStoreError>
}

/**
 * Service tag for fenced run persistence.
 *
 * The identity string equals the defining module path, which is how every
 * service in this package is named.
 *
 * @since 0.1.0
 * @category services
 */
export class RunStore extends Context.Service<RunStore, Service>()("@smthrs/run-store/RunStore") {}

const claimed = (claimedAtMs: number): ClaimOutcome => ({ _tag: "Claimed", claimedAtMs })
const notFound = { _tag: "NotFound" } as const
const alreadyClaimed = { _tag: "AlreadyClaimed" } as const
const heartbeatFresh = { _tag: "HeartbeatFresh" } as const
const snapshotChanged = { _tag: "SnapshotChanged" } as const
const evidenceRequired = { _tag: "EvidenceRequired" } as const
const activated = { _tag: "Activated" } as const
const claimLost = { _tag: "ClaimLost" } as const
const abandoned = { _tag: "Abandoned" } as const
const recovered = { _tag: "Recovered" } as const
const claimFresh = { _tag: "ClaimFresh" } as const
const claimChanged = { _tag: "ClaimChanged" } as const
const livenessUnconfirmed = { _tag: "LivenessUnconfirmed" } as const
const updated = { _tag: "Updated" } as const
const fenceLost = { _tag: "FenceLost" } as const
const transitioned = { _tag: "Transitioned" } as const
const guardFailed = { _tag: "GuardFailed" } as const

/**
 * The staleness cutoff in milliseconds, derived from the one definition rather
 * than restated. `Ownership` imports `RunStore`, so the shared constants live
 * in the `Heartbeat` leaf both can reach.
 */
const heartbeatStaleAfterMs = Duration.toMillis(heartbeatStaleAfter)
const heartbeatSkewAllowanceMs = Duration.toMillis(heartbeatSkewAllowance)
const terminalStatuses: ReadonlySet<RunStatus> = new Set(["completed", "failed", "cancelled"])

const DatabaseRunMetadata = Schema.Struct({
  runId: durableIdentifier,
  status: RunStatus,
  createdAtMs: NonNegativeSafeInt,
  startedAtMs: Schema.NullOr(NonNegativeSafeInt),
  finishedAtMs: Schema.NullOr(NonNegativeSafeInt),
  ownerHostId: Schema.NullOr(durableIdentifier),
  ownerPid: Schema.NullOr(NonNegativeSafeInt),
  ownerNonce: Schema.NullOr(durableIdentifier),
  heartbeatAtMs: Schema.NullOr(NonNegativeSafeInt),
  claimHostId: Schema.NullOr(durableIdentifier),
  claimPid: Schema.NullOr(NonNegativeSafeInt),
  claimNonce: Schema.NullOr(durableIdentifier),
  claimedAtMs: Schema.NullOr(NonNegativeSafeInt),
  parentRunId: Schema.NullOr(durableIdentifier),
  cancelRequestedAtMs: Schema.NullOr(NonNegativeSafeInt),
  lineageId: Schema.NullOr(durableIdentifier),
  roundOrdinal: Schema.NullOr(NonNegativeSafeInt)
})

const DatabaseRunRow = Schema.Struct({
  ...DatabaseRunMetadata.fields,
  stateJson: Schema.String
})

type DatabaseRunRow = typeof DatabaseRunRow.Type

const runStoreError = (
  method: string,
  code: RunStoreErrorCode,
  message: string,
  cause: unknown
): RunStoreError =>
  new RunStoreError({
    code,
    method,
    message: `${code}: RunStore.${method}: ${message}`,
    cause
  })

/**
 * The normalized database failure behind a strategy or journal failure, found
 * by following `cause` chains the way the durable writer's retry
 * classification does. A wrapper that carries no database failure at all —
 * a closed journal, say — has no category to report.
 */
const databaseFailure = (cause: unknown): DatabaseError | undefined => {
  let current: unknown = cause
  for (let depth = 0; depth < 8 && typeof current === "object" && current !== null; depth++) {
    if (current instanceof DatabaseError) return current
    current = (current as { readonly cause?: unknown }).cause
  }
  return undefined
}

const persistenceError = (
  method: string,
  cause: RunStoreError | DatabaseError | ConsensusError | JournalError
): RunStoreError => {
  if (Schema.is(RunStoreError)(cause)) return cause
  const database = cause instanceof DatabaseError ? cause : databaseFailure(cause.cause)
  const code = database?.code === "constraint"
    ? "constraint"
    : "persistence_failed"
  return runStoreError(method, code, "database operation failed", {
    category: code,
    // Keep the classification for outer transaction retries, never driver
    // causes that may contain executable state or bound SQL values.
    cause: new DatabaseError({ code: database?.code ?? "unknown" })
  })
}

const invalidRunError = (
  method: string,
  causeOrField: unknown,
  detail = "violates the durable contract"
): RunStoreError =>
  runStoreError(
    method,
    "invalid_run",
    "run input is invalid",
    typeof causeOrField === "string" ? { field: causeOrField, detail } : causeOrField
  )

/** UTF-16 units of admitted run state remembered across every store in the process. */
const maximumRememberedStateCharacters = 4 * 1024 * 1024

// A run's state is read far more often than it changes: every poll, claim and
// lifecycle check decodes the row. Whether a state text passes depends on the
// text and `runJsonLimits` alone, so each distinct text is parsed and walked
// once, when it is written or first read, and recognised after that.
const stateAdmission = Boundary.rememberAdmittedText(
  (value) => Boundary.admitJsonText(value, runJsonLimits),
  maximumRememberedStateCharacters
)

const isJsonString = (value: unknown): value is string =>
  Schema.decodeUnknownResult(UnknownFromJsonString)(value)._tag === "Success"

const validOwner = (value: unknown): value is OwnerId =>
  Schema.is(OwnerId)(value) &&
  Boundary.isDurableText(value.hostId) &&
  Boundary.isDurableText(value.nonce) &&
  Number.isSafeInteger(value.pid) &&
  value.pid >= 0

/** Caller timestamps are SQLite-safe, non-negative integer millisecond readings. */
const validTimestamp = (value: number): boolean => Number.isSafeInteger(value) && value >= 0

const inertRecord = (input: unknown, allowed?: ReadonlySet<string>): Record<string, unknown> | undefined => {
  if (typeof input !== "object" || input === null) return undefined
  try {
    const prototype = Object.getPrototypeOf(input)
    if (prototype !== Object.prototype && prototype !== null) return undefined
    const fields: Record<string, unknown> = Object.create(null)
    for (const key of Reflect.ownKeys(input)) {
      const descriptor = Object.getOwnPropertyDescriptor(input, key)
      if (descriptor === undefined || !descriptor.enumerable) continue
      if (!("value" in descriptor) || (allowed !== undefined && (typeof key !== "string" || !allowed.has(key)))) {
        return undefined
      }
      if (typeof key === "string") fields[key] = descriptor.value
    }
    return fields
  } catch {
    return undefined
  }
}

const snapshotOwner = (method: string, field: string, input: unknown): Effect.Effect<OwnerId, RunStoreError> =>
  Effect.suspend(() => {
    const fields = inertRecord(input, new Set(["hostId", "pid", "nonce"]))
    if (fields === undefined) {
      return Effect.fail(invalidRunError(method, field, "must be an inert owner record"))
    }
    const owner = Object.freeze({
      hostId: fields.hostId,
      pid: fields.pid,
      nonce: fields.nonce
    })
    return validOwner(owner)
      ? Effect.succeed(owner)
      : Effect.fail(invalidRunError(method, field, "must be a valid owner identity"))
  })

const snapshotRunId = (method: string, input: unknown): Effect.Effect<string, RunStoreError> =>
  typeof input === "string" && wellFormedIdentifier(input) && Boundary.isDurableText(input)
    ? Effect.succeed(input)
    : Effect.fail(invalidRunError(method, "runId", "must be well-formed durable text"))

const snapshotTimestamp = (
  method: string,
  field: string,
  input: unknown
): Effect.Effect<number, RunStoreError> =>
  typeof input === "number" && validTimestamp(input)
    ? Effect.succeed(input)
    : Effect.fail(
      invalidRunError(method, field, "must be a non-negative safe integer")
    )

/**
 * Admits a caller's lease reading. Once admitted the reading is authoritative:
 * it is the cutoff the lease predicate compares against and the stamp the row
 * keeps. The store refuses only a reading that runs ahead of its own `Clock`
 * by more than `heartbeatSkewAllowance`, because no composition produces one
 * honestly (the caller and the store share a process) and it is the one lever
 * that steals a fresh owner or pins a lease past the cutoff. A reading behind
 * the clock is admitted: it makes every staleness judgment more conservative,
 * and `heartbeat`'s monotonic write absorbs it.
 */
const snapshotLeaseReading = (
  method: string,
  field: string,
  input: unknown,
  cause: { readonly runId: string; readonly claimedAtMs?: number }
): Effect.Effect<number, RunStoreError> =>
  Effect.gen(function*() {
    const nowMs = yield* snapshotTimestamp(method, field, input)
    const clockMs = yield* Clock.currentTimeMillis.pipe(Effect.map(Math.floor))
    if (nowMs > clockMs + heartbeatSkewAllowanceMs) {
      return yield* Effect.fail(
        invalidRunError(method, {
          ...cause,
          field,
          nowMs,
          clockMs,
          detail: "runs ahead of the store clock by more than the heartbeat skew allowance"
        })
      )
    }
    return nowMs
  })

/**
 * Admits state a caller wants stored. `cause` names the run for the refusal
 * and is published to logs, spans, and telemetry; executable state may carry
 * credentials, so the refusal adds the state's shape and never its text. The
 * shape costs a second parse, so it is read only when the state is refused.
 */
const snapshotState = (
  method: string,
  input: unknown,
  cause: Readonly<Record<string, unknown>>
): Effect.Effect<string, RunStoreError> => {
  const admitted = stateAdmission(input)
  return admitted.ok
    ? Effect.succeed(admitted.value)
    : Effect.fail(
      invalidRunError(
        method,
        {
          ...cause,
          stateJsonLength: typeof input === "string" ? input.length : null,
          stateJsonValid: isJsonString(input)
        },
        admitted.complaint
      )
    )
}

const snapshotLineageOptions = (input: unknown): Effect.Effect<boolean, RunStoreError> =>
  Effect.suspend(() => {
    if (input === undefined) return Effect.succeed(true)
    const fields = inertRecord(input, new Set(["includeState"]))
    if (fields === undefined || fields.includeState !== false) {
      return Effect.fail(invalidRunError("lineage", "options", "must be an inert data record with includeState false"))
    }
    return Effect.succeed(false)
  })

const snapshotCreateOptions = (
  input: unknown
): Effect.Effect<
  Readonly<{ parentRunId: string | null; lineageId: string | null; roundOrdinal: number | null }>,
  RunStoreError
> =>
  Effect.suspend(() => {
    const value = input ?? {}
    const fields = inertRecord(value, new Set(["parentRunId", "lineageId", "roundOrdinal"]))
    if (fields === undefined) {
      return Effect.fail(invalidRunError("create", "options", "must be an inert data record"))
    }
    const rawParent = fields.parentRunId
    const rawLineage = fields.lineageId
    const rawRound = fields.roundOrdinal
    const parentRunId = rawParent === undefined ? null : rawParent
    const lineageId = rawLineage === undefined ? null : rawLineage
    const roundOrdinal = rawRound === undefined ? null : rawRound
    if (
      (parentRunId !== null &&
        (typeof parentRunId !== "string" ||
          !wellFormedIdentifier(parentRunId) ||
          !Boundary.isDurableText(parentRunId))) ||
      (lineageId !== null &&
        (typeof lineageId !== "string" ||
          !wellFormedIdentifier(lineageId) ||
          !Boundary.isDurableText(lineageId))) ||
      (roundOrdinal !== null && (typeof roundOrdinal !== "number" || !validTimestamp(roundOrdinal))) ||
      (lineageId === null) !== (roundOrdinal === null)
    ) return Effect.fail(invalidRunError("create", "options", "contains invalid ancestry or lineage"))
    return Effect.succeed(Object.freeze({ parentRunId, lineageId, roundOrdinal }))
  })

/**
 * Structural admission for a value typed as a required-field record. `RunRow`
 * extends `RunSnapshot`, so a row from `get` must pass wherever an expected
 * snapshot is typed: extra own data fields are ignored, while a non-plain
 * prototype, any enumerable accessor, or a missing or inherited required field
 * is still refused. The required fields come from one guarded own-descriptor snapshot.
 */
const inertFields = (input: unknown, required: ReadonlyArray<string>): Record<string, unknown> | undefined => {
  const fields = inertRecord(input)
  return fields !== undefined && required.every((key) => Object.hasOwn(fields, key)) ? fields : undefined
}

// Admission ties ownership to status; internal consumers never see the
// impossible combinations permitted by the public input record.
type RunningSnapshot = {
  readonly status: "running"
  readonly owner: OwnerId
  readonly heartbeatAtMs: number
}

type AdmittedSnapshot = RunningSnapshot | {
  readonly status: Exclude<RunStatus, "running">
  readonly owner: null
  readonly heartbeatAtMs: null
}

const snapshotExpected = (
  method: string,
  input: unknown
): Effect.Effect<AdmittedSnapshot, RunStoreError> =>
  Effect.gen(function*() {
    const fields = inertFields(input, ["status", "owner", "heartbeatAtMs"])
    if (fields === undefined) {
      return yield* Effect.fail(invalidRunError(method, "expected", "must be an inert snapshot record"))
    }
    const status = fields.status
    const rawOwner = fields.owner
    const heartbeatAtMs = fields.heartbeatAtMs
    if (
      !Schema.is(RunStatus)(status) ||
      (heartbeatAtMs !== null && (typeof heartbeatAtMs !== "number" || !validTimestamp(heartbeatAtMs)))
    ) {
      return yield* Effect.fail(invalidRunError(method, "expected", "contains an invalid status or heartbeat"))
    }
    const owner = rawOwner === null ? null : yield* snapshotOwner(method, "expected.owner", rawOwner)
    if (status === "running") {
      if (owner === null || heartbeatAtMs === null) {
        return yield* Effect.fail(invalidRunError(method, "expected", "violates ownership invariants"))
      }
      return Object.freeze({ status, owner, heartbeatAtMs })
    } else {
      if (owner !== null || heartbeatAtMs !== null) {
        return yield* Effect.fail(invalidRunError(method, "expected", "violates ownership invariants"))
      }
      return Object.freeze({ status, owner, heartbeatAtMs })
    }
  })

const snapshotEvidence = (
  method: string,
  input: unknown
): Effect.Effect<LivenessEvidence, RunStoreError> =>
  Effect.gen(function*() {
    const fields = inertRecord(input, new Set(["expectedOwner", "checkedAtMs", "kind"]))
    if (fields === undefined) {
      return yield* Effect.fail(invalidRunError(method, "evidence", "must be an inert evidence record"))
    }
    const expectedOwner = yield* snapshotOwner(method, "evidence.expectedOwner", fields.expectedOwner)
    const checkedAtMs = yield* snapshotTimestamp(method, "evidence.checkedAtMs", fields.checkedAtMs)
    const kind = fields.kind
    if (
      kind !== "same-host-pid-dead" &&
      kind !== "cross-host-unreachable-stale" &&
      kind !== "lease-expired"
    ) return yield* Effect.fail(invalidRunError(method, "evidence.kind"))
    return Object.freeze({ expectedOwner, checkedAtMs, kind })
  })

const snapshotGuard = (
  input: unknown
): Effect.Effect<TransitionGuard | undefined, RunStoreError> =>
  Effect.suspend(() => {
    if (input === undefined) return Effect.succeed(undefined)
    const fields = inertRecord(input, new Set(["cancelRequested", "restorePending"]))
    if (fields === undefined) {
      return Effect.fail(invalidRunError("transitionOwned", "guard", "must be an inert exact guard"))
    }
    const cancelRequested = fields.cancelRequested
    if (cancelRequested !== undefined && cancelRequested !== "absent" && cancelRequested !== "present") {
      return Effect.fail(invalidRunError("transitionOwned", "guard.cancelRequested"))
    }
    const restorePending = fields.restorePending
    if (restorePending !== undefined && restorePending !== true) {
      return Effect.fail(invalidRunError("transitionOwned", "guard.restorePending"))
    }
    return Effect.succeed(Object.freeze({
      ...(cancelRequested === undefined ? {} : { cancelRequested }),
      ...(restorePending === undefined ? {} : { restorePending })
    }))
  })

const ownerFromColumns = (
  hostId: string | null,
  pid: number | null,
  nonce: string | null
): OwnerId | null | undefined => {
  if (hostId === null && pid === null && nonce === null) return null
  if (hostId !== null && pid !== null && nonce !== null) {
    // DatabaseRunRow already admitted all three columns through the stricter
    // durable identifier and safe-integer schemas.
    return Object.freeze({ hostId, pid, nonce })
  }
  return undefined
}

const rowMatchesClaim = (row: DatabaseRunRow, claimant: OwnerId, claimedAtMs: number): boolean =>
  row.claimHostId === claimant.hostId &&
  row.claimPid === claimant.pid &&
  row.claimNonce === claimant.nonce &&
  row.claimedAtMs === claimedAtMs

/**
 * The exact predicate the ownership compare-and-swap used to compile into its
 * UPDATE, evaluated in the serialized write transaction instead: the row must
 * still match the caller's expected snapshot.
 */
const rowMatchesSnapshot = (row: DatabaseRunRow, expected: AdmittedSnapshot): boolean =>
  row.status === expected.status &&
  row.ownerHostId === (expected.owner?.hostId ?? null) &&
  row.ownerPid === (expected.owner?.pid ?? null) &&
  row.ownerNonce === (expected.owner?.nonce ?? null) &&
  row.heartbeatAtMs === expected.heartbeatAtMs

const rowOwnedBy = (row: DatabaseRunRow, owner: OwnerId): boolean =>
  row.status === "running" &&
  row.ownerHostId === owner.hostId &&
  row.ownerPid === owner.pid &&
  row.ownerNonce === owner.nonce

const claimColumnsFree = (row: DatabaseRunRow): boolean =>
  row.claimHostId === null && row.claimPid === null && row.claimNonce === null && row.claimedAtMs === null

function decodeRunRow(method: string, runId: string, input: unknown): Effect.Effect<RunRow, RunStoreError>
function decodeRunRow(
  method: string,
  runId: string,
  input: unknown,
  includeState: false
): Effect.Effect<RunMetadata, RunStoreError>
function decodeRunRow(
  method: string,
  runId: string,
  input: unknown,
  includeState = true
): Effect.Effect<RunMetadata, RunStoreError> {
  const decoded = includeState
    ? Schema.decodeUnknownEffect(DatabaseRunRow)(input)
    : Schema.decodeUnknownEffect(DatabaseRunMetadata)(input)
  return decoded.pipe(
    Effect.mapError(() =>
      runStoreError(method, "decode_failed", "could not decode flows_runs row", { runId, stage: "row-schema" })
    ),
    Effect.flatMap((row) => {
      const owner = ownerFromColumns(row.ownerHostId, row.ownerPid, row.ownerNonce)
      const claim = ownerFromColumns(row.claimHostId, row.claimPid, row.claimNonce)
      const state = "stateJson" in row ? row as DatabaseRunRow : undefined
      const stateValid = state === undefined || stateAdmission(state.stateJson).ok
      const invalidOwner = owner === undefined ||
        (owner === null && row.heartbeatAtMs !== null) ||
        (owner !== null && row.heartbeatAtMs === null) ||
        (row.status === "running" ? owner === null : owner !== null)
      const invalidClaim = claim === undefined ||
        (claim === null && row.claimedAtMs !== null) ||
        (claim !== null && row.claimedAtMs === null)
      if (invalidOwner || invalidClaim || !stateValid) {
        // The cause is published to logs, spans, and telemetry. Executable
        // state may carry credentials, so report only the invariants read here.
        return Effect.fail(
          runStoreError(method, "decode_failed", "flows_runs row violates durable invariants", {
            runId,
            status: row.status,
            heartbeatAtMs: row.heartbeatAtMs,
            claimedAtMs: row.claimedAtMs,
            hasClaimColumns: row.claimHostId !== null || row.claimPid !== null || row.claimNonce !== null,
            hasOwnerColumns: row.ownerHostId !== null || row.ownerPid !== null || row.ownerNonce !== null,
            ...(state === undefined ? {} : { stateJsonValid: isJsonString(state.stateJson) })
          })
        )
      }
      return Effect.succeed(Object.freeze({
        runId: row.runId,
        status: row.status,
        createdAtMs: row.createdAtMs,
        startedAtMs: row.startedAtMs,
        finishedAtMs: row.finishedAtMs,
        owner,
        heartbeatAtMs: row.heartbeatAtMs,
        claim,
        claimedAtMs: row.claimedAtMs,
        parentRunId: row.parentRunId,
        cancelRequestedAtMs: row.cancelRequestedAtMs,
        lineageId: row.lineageId,
        roundOrdinal: row.roundOrdinal,
        ...(state === undefined ? {} : { stateJson: state.stateJson })
      }))
    })
  )
}

/**
 * Rows that belong to the logical run containing `runId`: every round that
 * names the resolved lineage, plus the root itself when its own lineage
 * columns are null or name that lineage. A same-named run in an independent
 * lineage is excluded. Shared by every lineage read and write so membership
 * cannot drift between them.
 */
const lineageMembership = (sql: SqlClient.SqlClient, runId: string) =>
  sql`(
    lineage_id = (SELECT COALESCE(lineage_id, run_id) FROM flows_runs WHERE run_id = ${runId})
    OR (
      run_id = (SELECT COALESCE(lineage_id, run_id) FROM flows_runs WHERE run_id = ${runId})
      AND (
        lineage_id IS NULL
        OR lineage_id = (SELECT COALESCE(lineage_id, run_id) FROM flows_runs WHERE run_id = ${runId})
      )
    )
  )`

/** The status and request columns a cancellation miss is classified from. */
interface CancellationRow {
  readonly requestedAtMs: number | null
  readonly status: string
}

/**
 * Names the outcome of a guarded cancellation UPDATE that matched nothing.
 *
 * `rows` are the lineage members in round order; an absent set is `NotFound`.
 * Status is read before the request column, so a settled run reports how it
 * ended even when its own closing request is still on the row. A live
 * unrequested row cannot survive the UPDATE inside one serialized writer
 * transaction, so it is a persistence invariant failure rather than a retry.
 */
const classifyCancellationMiss = (
  method: string,
  runId: string,
  rows: ReadonlyArray<CancellationRow>
): Effect.Effect<RequestCancelOutcome, RunStoreError> =>
  Effect.gen(function*() {
    let outcome: RequestCancelOutcome = notFound
    for (const row of rows) {
      const status = yield* Schema.decodeUnknownEffect(RunStatus)(row.status).pipe(
        Effect.mapError((cause) => runStoreError(method, "decode_failed", "could not decode flows_runs status", cause))
      )
      if (isTerminalRunStatus(status)) {
        // A terminal predecessor never hides a live round's request.
        if (outcome._tag !== "AlreadyRequested") outcome = { _tag: "Terminal", status }
        continue
      }
      if (row.requestedAtMs === null) {
        return yield* Effect.fail(
          runStoreError(method, "persistence_failed", "guarded cancellation update missed a live unrequested row", {
            runId,
            stage: "write-invariant"
          })
        )
      }
      outcome = { _tag: "AlreadyRequested", requestedAtMs: Number(row.requestedAtMs) }
    }
    return outcome
  })

const selectRun = (
  sql: SqlClient.SqlClient,
  runId: string,
  mode: "single" | "lineage" | "latest" = "single",
  includeState = true
) =>
  sql<DatabaseRunRow>`
    SELECT
      run_id AS "runId",
      status AS "status",
      created_at_ms AS "createdAtMs",
      started_at_ms AS "startedAtMs",
      finished_at_ms AS "finishedAtMs",
      owner_host_id AS "ownerHostId",
      owner_pid AS "ownerPid",
      owner_nonce AS "ownerNonce",
      heartbeat_at_ms AS "heartbeatAtMs",
      claim_host_id AS "claimHostId",
      claim_pid AS "claimPid",
      claim_nonce AS "claimNonce",
      claimed_at_ms AS "claimedAtMs",
      parent_run_id AS "parentRunId",
      cancel_requested_at_ms AS "cancelRequestedAtMs",
      lineage_id AS "lineageId",
      round_ordinal AS "roundOrdinal"
      ${includeState ? sql`, state_json AS "stateJson"` : sql``}
    FROM flows_runs
    WHERE ${
    mode === "latest"
      ? sql`run_id = COALESCE(
        (SELECT run_id FROM flows_runs
         WHERE lineage_id = (SELECT COALESCE(lineage_id, run_id) FROM flows_runs WHERE run_id = ${runId})
         ORDER BY round_ordinal DESC LIMIT 1),
        (SELECT run_id FROM flows_runs WHERE run_id = ${runId})
      )`
      : mode === "lineage"
      ? lineageMembership(sql, runId)
      : sql`run_id = ${runId}`
  }
    ORDER BY COALESCE(round_ordinal, 0), run_id
  `

const classifyClaimLoss = (
  row: DatabaseRunRow | undefined,
  nowMs: number
): ClaimLossOutcome => {
  if (row === undefined) return notFound
  if (row.claimHostId !== null) return alreadyClaimed
  if (
    row.status === "running" &&
    row.heartbeatAtMs !== null &&
    row.heartbeatAtMs >= nowMs - heartbeatStaleAfterMs
  ) {
    return heartbeatFresh
  }
  return snapshotChanged
}

/**
 * The loss for a grant the strategy refused although the row admitted it.
 * The reason names lease state the unchanged row cannot show: a held claim or
 * a held, live lease is not a changed snapshot, and reporting one would send a
 * caller that re-reads and retries into the same refusal forever.
 */
const classifyRefusedGrant = (
  reason: RejectionReason,
  row: DatabaseRunRow,
  nowMs: number
): ClaimLossOutcome => {
  if (reason === "already_claimed") return alreadyClaimed
  if (reason === "owner_held" || reason === "owner_live") return heartbeatFresh
  return classifyClaimLoss(row, nowMs)
}

const evidenceMatches = (
  expected: RunSnapshot,
  claimant: OwnerId,
  checkedAtMs: number,
  evidence: LivenessEvidence
): boolean =>
  expected.status === "running" &&
  expected.owner !== null &&
  matchesEvidence(expected.owner, claimant, checkedAtMs, evidence)

/**
 * The ownership fence of one running attempt: the attempt row and the engine
 * incarnation that holds its run.
 *
 * `@smthrs/flow`'s `Action.CurrentFence` has this shape, so the fence a
 * durable engine supplies to an action implementation passes to {@link owned}
 * unchanged.
 *
 * @since 1.0.0
 * @category models
 */
export interface Fence {
  readonly runId: string
  readonly stepKeyDigest: string
  readonly attempt: number
  readonly owner: OwnerId
}

/**
 * Options for {@link owned}.
 *
 * @since 1.0.0
 * @category models
 */
export interface OwnedOptions {
  /**
   * The schema holding the engine's `flows_runs` and `flows_attempts` tables.
   * Name it when the statement runs on a client whose search path is not the
   * engine's, such as an application database client over the same server.
   * Absent, the table names are unqualified.
   */
  readonly schema?: string | undefined
  /**
   * The attempt states that still admit writes. Must match the policy passed
   * to `AttemptStore.layerWith`; defaults to `["running"]`. An empty list
   * admits no attempt.
   */
  readonly inProgressStates?: ReadonlyArray<string> | undefined
}

/**
 * A boolean SQL condition that holds only while `fence` is current: its run is
 * `running` under exactly the fenced owner, and its attempt row is in one of
 * `options.inProgressStates` (default `["running"]`).
 *
 * An action implementation adds it to its own `UPDATE` or `DELETE`, so a write
 * from an owner that lost the run to a takeover, or from an attempt that has
 * since settled, changes nothing. Read the affected row count to tell the two
 * apart from success:
 *
 * ```ts
 * const fence = yield* Action.CurrentFence
 * yield* sql`UPDATE messages SET text = ${text}
 *   WHERE id = ${id} AND ${RunStore.owned(sql, fence, { schema: "smithers_flows" })}`
 * ```
 *
 * On PostgreSQL the condition reads both rows `FOR SHARE`, so a concurrent
 * takeover or attempt settlement waits for the statement's transaction to end
 * and the statement waits for theirs; a write therefore lands before the
 * takeover or not at all. SQLite serializes every write transaction, which
 * gives the same order without a row lock.
 *
 * @since 1.0.0
 * @category fencing
 */
export const owned = (sql: SqlClient.SqlClient, fence: Fence, options: OwnedOptions = {}): Fragment => {
  const table = (name: string): Fragment =>
    options.schema === undefined ? sql.literal(name) : sql`${sql(options.schema)}.${sql.literal(name)}`
  return sql`EXISTS (
    SELECT 1
    FROM ${table("flows_runs")} AS fence_run
    JOIN ${table("flows_attempts")} AS fence_attempt ON fence_attempt.run_id = fence_run.run_id
    WHERE fence_run.run_id = ${fence.runId}
      AND fence_run.status = 'running'
      AND fence_run.owner_host_id = ${fence.owner.hostId}
      AND fence_run.owner_pid = ${fence.owner.pid}
      AND fence_run.owner_nonce = ${fence.owner.nonce}
      AND fence_attempt.step_key_digest = ${fence.stepKeyDigest}
      AND fence_attempt.attempt = ${fence.attempt}
      AND ${sql.in("fence_attempt.state", [...(options.inProgressStates ?? ["running"])])}
    ${Dialect.isPostgres(sql) ? sql.literal("FOR SHARE") : sql.literal("")}
  )`
}

/**
 * Constructs the production `RunStore` implementation.
 *
 * `state_json` is executable state: it is decoded and re-entered on every
 * resume, so it is persisted and returned byte-for-byte. Nothing rewrites it
 * on the way through — a redactor here would silently change what the flow
 * re-reads (issue #72). `Schema.Redacted` hides inspection but allows schema
 * JSON encoding by default. Use `Schema.Redacted(Schema.String, {
 * disallowJsonEncode: true })` to refuse JSON encoding, or exclude credentials
 * from the persistence schema and store a secret reference resolved from a
 * secret provider on resume. Publication hygiene belongs on journal-event
 * and export surfaces.
 *
 * `state_json` and `flows_attempts.outcome_json` therefore hold unredacted
 * run inputs and results, so the run's SQLite file (`.flows/*.db`) must be
 * handled as a secret store.
 *
 * @since 0.1.0
 * @category constructors
 */
export const make: Effect.Effect<Service, never, Consensus | DurableWriter | SqlClient.SqlClient> = Effect.gen(
  function*() {
    const sql = yield* Effect.service(SqlClient.SqlClient)
    const writer = yield* DurableWriter
    const consensus = yield* Consensus

    const write = <A, R>(
      method: string,
      effect: Effect.Effect<A, SqlError.SqlError | RunStoreError | ConsensusError | JournalError, R>,
      partition?: string | undefined
    ): Effect.Effect<A, RunStoreError, R> =>
      writer.write(effect, { partition }).pipe(Effect.mapError((cause) => persistenceError(method, cause)))

    // A write that reads and changes one run's row, lease and companion facts
    // only writes that run's partition, so it waits only for that run's
    // other writers (`packages/smithers/flows/database/docs/decisions/0001-run-writer-locks.md`).
    // The run row's triggers also bump the one `flows_run_source` revision
    // every run shares: an atomic increment, which its row lock keeps
    // correct. A lineage-wide write names none.
    const writeRun = <A, R>(
      method: string,
      runId: string,
      effect: Effect.Effect<A, SqlError.SqlError | RunStoreError | ConsensusError | JournalError, R>
    ): Effect.Effect<A, RunStoreError, R> => write(method, effect, runId)

    /** Appends an ownership transition to the run's companion stream (see {@link OwnershipTransition}). */
    const recordTransition = (
      runId: string,
      transition: OwnershipTransition,
      owner: OwnerId,
      grantedAtMs: number | null
    ): Effect.Effect<void, JournalError> =>
      Companion.append(runId, ownershipEventType(transition), {
        owner: { hostId: owner.hostId, pid: owner.pid, nonce: owner.nonce },
        grantedAtMs
      })

    // A bare SELECT needs no write transaction and no replay; only the error
    // vocabulary stays shared with `write`.
    const read = <A, R>(
      method: string,
      effect: Effect.Effect<A, SqlError.SqlError, R>
    ): Effect.Effect<A, RunStoreError, R> =>
      effect.pipe(Effect.mapError((cause) => persistenceError(method, fromSqlError(cause))))

    const create = Effect.fn("RunStore.create")(
      (
        runIdInput: string,
        stateInput: string,
        optionsInput?: CreateOptions | undefined
      ): Effect.Effect<void, RunStoreError> =>
        Effect.gen(function*() {
          const runId = yield* snapshotRunId("create", runIdInput)
          if (isCompanionRunId(runId)) {
            return yield* Effect.fail(invalidRunError("create", "runId", "names a reserved journal companion stream"))
          }
          const { lineageId, parentRunId, roundOrdinal } = yield* snapshotCreateOptions(optionsInput)
          const stateJson = yield* snapshotState("create", stateInput, {
            runId,
            parentRunId,
            lineageId,
            roundOrdinal
          })
          yield* Effect.annotateCurrentSpan({ runId })
          const createdAtMs = yield* Clock.currentTimeMillis.pipe(Effect.map(Math.floor))
          yield* write(
            "create",
            Effect.gen(function*() {
              if (lineageId !== null && lineageId !== runId) {
                // Recreating a recorded round must still reach the INSERT's
                // duplicate-id constraint, which engine admission handles.
                const admitted = yield* sql`
                  SELECT run_id FROM flows_runs
                  WHERE run_id = ${runId} OR (
                    run_id = ${lineageId}
                    AND (lineage_id IS NULL OR lineage_id = ${lineageId})
                    AND EXISTS (
                      SELECT 1 FROM flows_runs
                      WHERE run_id = ${parentRunId} AND ${lineageMembership(sql, lineageId)}
                    )
                    AND ${roundOrdinal} > (
                      SELECT MAX(COALESCE(round_ordinal, 0)) FROM flows_runs
                      WHERE ${lineageMembership(sql, lineageId)}
                    )
                  )
                  LIMIT 1
                `
                if (admitted.length !== 1) {
                  return yield* Effect.fail(invalidRunError(
                    "create",
                    "lineageId",
                    "requires an existing root, a member parent, and an increasing round"
                  ))
                }
              }
              yield* sql`
            INSERT INTO flows_runs (
              run_id,
              status,
              created_at_ms,
              started_at_ms,
              finished_at_ms,
              owner_host_id,
              owner_pid,
              owner_nonce,
              heartbeat_at_ms,
              claim_host_id,
              claim_pid,
              claim_nonce,
              claimed_at_ms,
              parent_run_id,
              lineage_id,
              round_ordinal,
              state_json
            ) VALUES (
              ${runId},
              'pending',
              ${createdAtMs},
              NULL,
              NULL,
              NULL,
              NULL,
              NULL,
              NULL,
              NULL,
              NULL,
              NULL,
              NULL,
              ${parentRunId},
              ${lineageId},
              ${roundOrdinal},
              ${stateJson}
            )
          `
            }),
            // Serialize every round creation of a lineage on the lineage root's
            // partition so concurrent rounds cannot pass the same maximum while
            // unrelated runs never block each other.
            lineageId ?? runId
          )
        }).pipe(
          Effect.as({ _tag: "Success" } as const),
          observeOutcome(
            () => Metric.withAttributes(RunStoreMetrics.creations, { outcome: "success" }),
            RunStoreMetrics.creations
          ),
          Effect.asVoid
        )
    )

    const get = Effect.fn("RunStore.get")((runIdInput: string): Effect.Effect<RunRow, RunStoreError> =>
      Effect.gen(function*() {
        const runId = yield* snapshotRunId("get", runIdInput)
        yield* Effect.annotateCurrentSpan({ runId })
        const rows = yield* read("get", selectRun(sql, runId))
        return rows[0] === undefined
          ? yield* Effect.fail(
            runStoreError("get", "not_found_row", `run ${runId} was not found`, { runId })
          )
          : yield* decodeRunRow("get", runId, rows[0])
      }).pipe(observeExit)
    )

    const readLineage = Effect.fn("RunStore.lineage")((
      runIdInput: string,
      optionsInput?: { readonly includeState: false }
    ) =>
      Effect.gen(function*() {
        const runId = yield* snapshotRunId("lineage", runIdInput)
        const includeState = yield* snapshotLineageOptions(optionsInput)
        yield* Effect.annotateCurrentSpan({ runId, includeState })
        const rows = yield* read("lineage", selectRun(sql, runId, "lineage", includeState))
        yield* Effect.annotateCurrentSpan({ rows: rows.length })
        return yield* Effect.forEach(
          rows,
          (row) =>
            includeState ? decodeRunRow("lineage", row.runId, row) : decodeRunRow("lineage", row.runId, row, false)
        )
      }).pipe(observeExit)
    )

    function lineage(runId: string): Effect.Effect<ReadonlyArray<RunRow>, RunStoreError>
    function lineage(
      runId: string,
      options: { readonly includeState: false }
    ): Effect.Effect<ReadonlyArray<RunMetadata>, RunStoreError>
    function lineage(
      runId: string,
      options?: { readonly includeState: false }
    ): Effect.Effect<ReadonlyArray<RunMetadata>, RunStoreError> {
      return readLineage(runId, options)
    }

    const latestRound = Effect.fn("RunStore.latestRound")((runIdInput: string) =>
      Effect.gen(function*() {
        const runId = yield* snapshotRunId("latestRound", runIdInput)
        yield* Effect.annotateCurrentSpan({ runId })
        const rows = yield* read("latestRound", selectRun(sql, runId, "latest"))
        return rows[0] === undefined
          ? yield* Effect.fail(runStoreError("latestRound", "not_found_row", `run ${runId} was not found`, { runId }))
          : yield* decodeRunRow("latestRound", rows[0].runId, rows[0])
      }).pipe(observeExit)
    )

    const requestCancel = Effect.fn("RunStore.requestCancel")((
      runIdInput: string,
      nowMsInput: number
    ): Effect.Effect<RequestCancelOutcome, RunStoreError> =>
      Effect.gen(function*() {
        const runId = yield* snapshotRunId("requestCancel", runIdInput)
        const nowMs = yield* snapshotTimestamp("requestCancel", "nowMs", nowMsInput)
        yield* Effect.annotateCurrentSpan({ runId })
        return yield* writeRun(
          "requestCancel",
          runId,
          Effect.gen(function*() {
            // The status predicate is part of the compare-and-swap rather than
            // a read-then-write check: a run that settles between a caller's
            // read and this UPDATE must lose the write, not race it. The writer
            // serializes the whole transaction, so a miss is classified by one
            // read of the same columns and never retried.
            const rows = yield* sql<{ readonly requestedAtMs: number }>`
          UPDATE flows_runs
          SET cancel_requested_at_ms = ${nowMs}
          WHERE run_id = ${runId}
            AND cancel_requested_at_ms IS NULL
            AND status NOT IN ('completed', 'failed', 'cancelled')
          RETURNING cancel_requested_at_ms AS "requestedAtMs"
        `
            if (rows[0] !== undefined) {
              return { _tag: "CancelRequested", requestedAtMs: Number(rows[0].requestedAtMs) } as const
            }
            const current = yield* sql<CancellationRow>`
          SELECT cancel_requested_at_ms AS "requestedAtMs", status AS "status"
          FROM flows_runs WHERE run_id = ${runId}
        `
            return yield* classifyCancellationMiss("requestCancel", runId, current)
          })
        )
      }).pipe(observeOutcome(
        (outcome) => RunStoreMetrics.requestCancel[outcome._tag],
        Metric.withAttributes(RunStoreMetrics.cancellations, { op: "request_cancel" })
      ))
    )

    const requestCancelLineage = Effect.fn("RunStore.requestCancelLineage")((runIdInput: string, nowMsInput: number) =>
      Effect.gen(function*() {
        const runId = yield* snapshotRunId("requestCancelLineage", runIdInput)
        const nowMs = yield* snapshotTimestamp("requestCancelLineage", "nowMs", nowMsInput)
        yield* Effect.annotateCurrentSpan({ runId })
        return yield* write(
          "requestCancelLineage",
          Effect.gen(function*() {
            // One set-based guarded UPDATE over the lineage: cost follows the
            // members' metadata, never their state payloads, and a settled
            // history of any length adds no statements.
            const rows = yield* sql<{ readonly requestedAtMs: number }>`
          UPDATE flows_runs
          SET cancel_requested_at_ms = ${nowMs}
          WHERE ${lineageMembership(sql, runId)}
            AND cancel_requested_at_ms IS NULL
            AND status NOT IN ('completed', 'failed', 'cancelled')
          RETURNING cancel_requested_at_ms AS "requestedAtMs"
        `
            if (rows[0] !== undefined) {
              return { _tag: "CancelRequested", requestedAtMs: Number(rows[0].requestedAtMs) } as const
            }
            // A previous request on any live round dominates a terminal
            // predecessor; otherwise the latest round's ending is reported.
            const members = yield* sql<CancellationRow>`
          SELECT cancel_requested_at_ms AS "requestedAtMs", status AS "status"
          FROM flows_runs
          WHERE ${lineageMembership(sql, runId)}
          ORDER BY COALESCE(round_ordinal, 0), run_id
        `
            return yield* classifyCancellationMiss("requestCancelLineage", runId, members)
          })
        )
      }).pipe(observeOutcome(
        (outcome) => RunStoreMetrics.requestCancelLineage[outcome._tag],
        Metric.withAttributes(RunStoreMetrics.cancellations, { op: "request_cancel_lineage" })
      ))
    )

    const claim = Effect.fn("RunStore.claim")((
      runIdInput: string,
      expectedInput: RunSnapshot,
      claimantInput: OwnerId,
      nowMsInput: number
    ): Effect.Effect<ClaimOutcome, RunStoreError> =>
      Effect.gen(function*() {
        const runId = yield* snapshotRunId("claim", runIdInput)
        const expected = yield* snapshotExpected("claim", expectedInput)
        const claimant = yield* snapshotOwner("claim", "claimant", claimantInput)
        const nowMs = yield* snapshotLeaseReading(
          "claim",
          "nowMs",
          nowMsInput,
          { runId }
        )
        yield* Effect.annotateCurrentSpan({ runId, claimantHostId: claimant.hostId })
        return yield* writeRun(
          "claim",
          runId,
          Effect.gen(function*() {
            // `claim` never admits a running run, so it needs no staleness
            // test: `pending` and `suspended` exclude it. `claimAndOwn` is the
            // method that genuinely needs one, because it does admit `running`.
            // The snapshot predicate is evaluated inside the serialized write
            // transaction, so it is exactly the compare-and-swap it replaces.
            const row = (yield* selectRun(sql, runId))[0]
            const admissible = row !== undefined &&
              (row.status === "pending" || row.status === "suspended") &&
              rowMatchesSnapshot(row, expected) &&
              claimColumnsFree(row)
            if (!admissible) return classifyClaimLoss(row, nowMs)
            const grant = yield* consensus.claim(runId, claimant, nowMs)
            // The strategy is authoritative: the row admitted what the lease
            // refused, so the lease's reason classifies the loss.
            if (grant._tag === "Rejected") return classifyRefusedGrant(grant.reason, row, nowMs)
            yield* sql`
          UPDATE flows_runs
          SET
            claim_host_id = ${claimant.hostId},
            claim_pid = ${claimant.pid},
            claim_nonce = ${claimant.nonce},
            claimed_at_ms = ${grant.grantedAtMs}
          WHERE run_id = ${runId}
        `
            yield* recordTransition(runId, "claimed", claimant, grant.grantedAtMs)
            return claimed(grant.grantedAtMs)
          })
        )
      }).pipe(observeOutcome(
        (outcome) => RunStoreMetrics.claim[outcome._tag],
        Metric.withAttributes(RunStoreMetrics.claims, { op: "claim" })
      ))
    )

    const claimAndOwn = Effect.fn("RunStore.claimAndOwn")((
      runIdInput: string,
      expectedInput: RunSnapshot,
      ownerInput: OwnerId,
      nowMsInput: number,
      evidenceInput?: LivenessEvidence | undefined
    ): Effect.Effect<ClaimAndOwnOutcome, RunStoreError> =>
      Effect.gen(function*() {
        const runId = yield* snapshotRunId("claimAndOwn", runIdInput)
        const expected = yield* snapshotExpected("claimAndOwn", expectedInput)
        const owner = yield* snapshotOwner("claimAndOwn", "owner", ownerInput)
        const nowMs = yield* snapshotLeaseReading(
          "claimAndOwn",
          "nowMs",
          nowMsInput,
          { runId }
        )
        const evidence = evidenceInput === undefined
          ? undefined
          : yield* snapshotEvidence("claimAndOwn", evidenceInput)
        yield* Effect.annotateCurrentSpan({ runId, ownerHostId: owner.hostId })
        return yield* Effect.suspend((): Effect.Effect<ClaimAndOwnOutcome, RunStoreError> => {
          if (
            expected.status === "running" &&
            !sameOwner(expected.owner, owner) &&
            !(evidence !== undefined && evidenceMatches(expected, owner, nowMs, evidence))
          ) {
            return read("claimAndOwn", selectRun(sql, runId)).pipe(
              Effect.map((current) => {
                const row = current[0]
                // Classify the lease before upgrading an unchanged stale
                // snapshot. Evidence short of a same-host pid death cannot
                // displace a fresh heartbeat, so naming evidence first would
                // advise a retry the SQL must refuse.
                const loss = classifyClaimLoss(row, nowMs)
                return loss === snapshotChanged && row !== undefined && rowMatchesSnapshot(row, expected)
                  ? evidenceRequired
                  : loss
              })
            )
          }

          return writeRun(
            "claimAndOwn",
            runId,
            Effect.gen(function*() {
              const row = (yield* selectRun(sql, runId))[0]
              const admissible = row !== undefined &&
                (row.status === "pending" || row.status === "suspended" || row.status === "running") &&
                rowMatchesSnapshot(row, expected) &&
                claimColumnsFree(row) &&
                (row.status !== "running" ||
                  row.heartbeatAtMs === null ||
                  row.heartbeatAtMs < nowMs - heartbeatStaleAfterMs ||
                  (evidence !== undefined && provesDeath(evidence, owner)))
              if (!admissible) return classifyClaimLoss(row, nowMs)
              const expectedOwner = expected.owner
              let grant: LeaseClaimOutcome
              let transition: OwnershipTransition = "claimed"
              if (expectedOwner === null) {
                grant = yield* consensus.claim(runId, owner, nowMs)
              } else if (sameOwner(expectedOwner, owner)) {
                // Re-owning one's own stale run: the stale lease is released
                // and re-granted under a fresh generation (R4).
                yield* consensus.release(runId, owner)
                yield* recordTransition(runId, "released", owner, null)
                grant = yield* consensus.claim(runId, owner, nowMs)
              } else {
                // Admission above proved the evidence matches, so the steal is
                // the strategy's evidence-gated claim.
                grant = yield* consensus.steal(runId, owner, nowMs, evidence!)
                transition = "stolen"
              }
              if (grant._tag === "Rejected") return classifyRefusedGrant(grant.reason, row, nowMs)
              const activation = yield* consensus.activate(runId, owner, grant.grantedAtMs, nowMs)
              if (activation._tag === "Lost") {
                // The strategy revoked the grant it just made — its lease moved
                // on under the transaction — so the fresh grant is released and
                // the loss classified from the row.
                yield* consensus.release(runId, owner)
                return classifyClaimLoss(row, nowMs)
              }
              yield* recordTransition(runId, transition, owner, grant.grantedAtMs)
              yield* recordTransition(runId, "activated", owner, grant.grantedAtMs)
              yield* sql`
          UPDATE flows_runs
          SET
            status = 'running',
            started_at_ms = COALESCE(started_at_ms, ${nowMs}),
            finished_at_ms = NULL,
            owner_host_id = ${owner.hostId},
            owner_pid = ${owner.pid},
            owner_nonce = ${owner.nonce},
            heartbeat_at_ms = ${nowMs}
          WHERE run_id = ${runId}
        `
              return activated
            })
          )
        })
      }).pipe(observeOutcome(
        (outcome) => RunStoreMetrics.claimAndOwn[outcome._tag],
        Metric.withAttributes(RunStoreMetrics.claims, { op: "claim_and_own" })
      ))
    )

    const activate = Effect.fn("RunStore.activate")((
      runIdInput: string,
      claimantInput: OwnerId,
      claimedAtMsInput: number,
      expectedInput: RunSnapshot
    ): Effect.Effect<ActivateOutcome, RunStoreError> =>
      Effect.gen(function*() {
        const runId = yield* snapshotRunId("activate", runIdInput)
        const claimant = yield* snapshotOwner("activate", "claimant", claimantInput)
        const claimedAtMs = yield* snapshotTimestamp(
          "activate",
          "claimedAtMs",
          claimedAtMsInput
        )
        const expected = yield* snapshotExpected("activate", expectedInput)
        yield* Effect.annotateCurrentSpan({ runId, claimantHostId: claimant.hostId })
        const activatedAtMs = yield* Clock.currentTimeMillis.pipe(Effect.map(Math.floor))
        return yield* writeRun(
          "activate",
          runId,
          Effect.gen(function*() {
            const row = (yield* selectRun(sql, runId))[0]
            if (row === undefined || !rowMatchesClaim(row, claimant, claimedAtMs)) return claimLost

            const clearClaim = sql`
              UPDATE flows_runs
              SET
                claim_host_id = NULL,
                claim_pid = NULL,
                claim_nonce = NULL,
                claimed_at_ms = NULL
              WHERE run_id = ${runId}
                AND claim_host_id = ${claimant.hostId}
                AND claim_pid = ${claimant.pid}
                AND claim_nonce = ${claimant.nonce}
                AND claimed_at_ms = ${claimedAtMs}
            `
            if (!rowMatchesSnapshot(row, expected)) {
              // The claim is intact but the guarded snapshot moved on: clear
              // the claim, exactly as the compare-and-swap always did, and
              // release the strategy's matching claim so the two stay aligned.
              // Only the claim: a claimant re-claiming its own stale run is
              // still the owner.
              yield* consensus.release(runId, claimant, claimedAtMs)
              yield* recordTransition(runId, "released", claimant, claimedAtMs)
              yield* clearClaim
              return snapshotChanged
            }
            const activation = yield* consensus.activate(runId, claimant, claimedAtMs, activatedAtMs)
            if (activation._tag === "Lost") {
              // The strategy no longer holds this claim though the row still
              // shows it; the strategy is authoritative, so the stale claim
              // columns are cleared and the claim reported lost.
              yield* clearClaim
              return claimLost
            }
            yield* sql`
              UPDATE flows_runs
              SET
                status = 'running',
                started_at_ms = COALESCE(started_at_ms, ${activatedAtMs}),
                finished_at_ms = NULL,
                owner_host_id = ${claimant.hostId},
                owner_pid = ${claimant.pid},
                owner_nonce = ${claimant.nonce},
                heartbeat_at_ms = ${activatedAtMs},
                claim_host_id = NULL,
                claim_pid = NULL,
                claim_nonce = NULL,
                claimed_at_ms = NULL
              WHERE run_id = ${runId}
            `
            yield* recordTransition(runId, "activated", claimant, claimedAtMs)
            return activated
          })
        )
      }).pipe(observeOutcome(
        (outcome) => RunStoreMetrics.activate[outcome._tag],
        Metric.withAttributes(RunStoreMetrics.claims, { op: "activate" })
      ))
    )

    const abandonClaim = Effect.fn("RunStore.abandonClaim")((
      runIdInput: string,
      claimantInput: OwnerId,
      claimedAtMsInput: number
    ): Effect.Effect<AbandonClaimOutcome, RunStoreError> =>
      Effect.gen(function*() {
        const runId = yield* snapshotRunId("abandonClaim", runIdInput)
        const claimant = yield* snapshotOwner("abandonClaim", "claimant", claimantInput)
        const claimedAtMs = yield* snapshotTimestamp("abandonClaim", "claimedAtMs", claimedAtMsInput)
        yield* Effect.annotateCurrentSpan({ runId, claimantHostId: claimant.hostId })
        return yield* writeRun(
          "abandonClaim",
          runId,
          Effect.gen(function*() {
            const rows = yield* sql<{ readonly runId: string }>`
          UPDATE flows_runs
          SET
            claim_host_id = NULL,
            claim_pid = NULL,
            claim_nonce = NULL,
            claimed_at_ms = NULL
          WHERE run_id = ${runId}
            AND claim_host_id = ${claimant.hostId}
            AND claim_pid = ${claimant.pid}
            AND claim_nonce = ${claimant.nonce}
            AND claimed_at_ms = ${claimedAtMs}
          RETURNING run_id AS "runId"
        `
            if (rows.length === 0) return claimLost
            // Only the claim: a claimant that stole its own stale run keeps
            // the ownership it never gave up.
            yield* consensus.release(runId, claimant, claimedAtMs)
            yield* recordTransition(runId, "released", claimant, claimedAtMs)
            return abandoned
          })
        )
      }).pipe(observeOutcome(
        (outcome) => RunStoreMetrics.abandonClaim[outcome._tag],
        Metric.withAttributes(RunStoreMetrics.claims, { op: "abandon_claim" })
      ))
    )

    const recoverClaim = Effect.fn("RunStore.recoverClaim")((
      runIdInput: string,
      staleClaimantInput: OwnerId,
      claimedAtMsInput: number,
      observerInput: OwnerId,
      nowMsInput: number,
      evidenceInput: LivenessEvidence
    ): Effect.Effect<RecoverClaimOutcome, RunStoreError> =>
      Effect.gen(function*() {
        const runId = yield* snapshotRunId("recoverClaim", runIdInput)
        const staleClaimant = yield* snapshotOwner("recoverClaim", "staleClaimant", staleClaimantInput)
        const claimedAtMs = yield* snapshotTimestamp(
          "recoverClaim",
          "claimedAtMs",
          claimedAtMsInput
        )
        const observer = yield* snapshotOwner("recoverClaim", "observer", observerInput)
        const nowMs = yield* snapshotLeaseReading("recoverClaim", "nowMs", nowMsInput, { runId, claimedAtMs })
        const evidence = yield* snapshotEvidence("recoverClaim", evidenceInput)
        yield* Effect.annotateCurrentSpan({ runId, observerHostId: observer.hostId })
        return yield* Effect.suspend((): Effect.Effect<RecoverClaimOutcome, RunStoreError> => {
          if (!matchesEvidence(staleClaimant, observer, nowMs, evidence)) {
            return Effect.succeed(livenessUnconfirmed)
          }
          return writeRun(
            "recoverClaim",
            runId,
            Effect.gen(function*() {
              const row = (yield* selectRun(sql, runId))[0]
              if (row === undefined) return notFound
              if (!rowMatchesClaim(row, staleClaimant, claimedAtMs)) return claimChanged
              if (!provesDeath(evidence, observer) && claimedAtMs >= nowMs - heartbeatStaleAfterMs) return claimFresh
              const outcome = yield* consensus.recover(runId, staleClaimant, claimedAtMs, observer, nowMs, evidence)
              if (outcome._tag === "Rejected") {
                // The strategy refused what the row admitted: as the strategy
                // knows it, the claim has moved on.
                return claimChanged
              }
              yield* sql`
          UPDATE flows_runs
          SET
            claim_host_id = NULL,
            claim_pid = NULL,
            claim_nonce = NULL,
            claimed_at_ms = NULL
          WHERE run_id = ${runId}
        `
              yield* recordTransition(runId, "expired", staleClaimant, claimedAtMs)
              return recovered
            })
          )
        })
      }).pipe(observeOutcome(
        (outcome) => RunStoreMetrics.recoverClaim[outcome._tag],
        Metric.withAttributes(RunStoreMetrics.claims, { op: "recover_claim" })
      ))
    )

    // Whether the strategy and the row both record `owner` with a heartbeat no
    // older than `sinceMs`. Any doubt, a failed read included, answers false:
    // the write that follows then reports the lease as it is.
    const heldAndFresh = (runId: string, owner: OwnerId, sinceMs: number) =>
      sql<{ readonly held: number }>`
        SELECT 1 AS "held" FROM flows_runs
        WHERE run_id = ${runId}
          AND status = 'running'
          AND owner_host_id = ${owner.hostId}
          AND owner_pid = ${owner.pid}
          AND owner_nonce = ${owner.nonce}
          AND heartbeat_at_ms >= ${sinceMs}
      `.pipe(
        Effect.flatMap((rows) =>
          rows.length === 0 ? Effect.succeed(false) : Effect.as(consensus.guard(runId, owner), true)
        ),
        Effect.orElseSucceed(() => false)
      )

    const renewLease = (method: "heartbeat" | "reconfirm") =>
      Effect.fn(`RunStore.${method}`)((
        runIdInput: string,
        ownerInput: OwnerId,
        nowMsInput: number,
        options?: HeartbeatOptions | undefined
      ): Effect.Effect<HeartbeatOutcome, RunStoreError> =>
        Effect.gen(function*() {
          const runId = yield* snapshotRunId(method, runIdInput)
          const owner = yield* snapshotOwner(method, "owner", ownerInput)
          const nowMs = yield* snapshotLeaseReading(
            method,
            "nowMs",
            nowMsInput,
            { runId }
          )
          yield* Effect.annotateCurrentSpan({ runId, ownerHostId: owner.hostId })
          if (options?.freshForMs !== undefined) {
            const freshForMs = yield* snapshotTimestamp(method, "freshForMs", options.freshForMs)
            if (yield* heldAndFresh(runId, owner, nowMs - freshForMs)) return updated
          }
          return yield* writeRun(
            method,
            runId,
            Effect.gen(function*() {
              // The pulse drives the strategy's lease renewal; the row mirrors
              // the stamp the strategy recorded. The lease timestamp is
              // monotonic: a heartbeat that arrives late — delayed past a newer
              // one from the same owner — never moves it backwards and never
              // makes a live run look stale to `claimAndOwn`/`steal`'s cutoff. A
              // late clock reading still reports `Updated`: the fence held, and
              // the write proves liveness regardless of which caller clock
              // reading it carried. Prior art: Temporal's shard `rangeID` only
              // ever advances (`reference/temporal/service/history/shard/context_impl.go`,
              // `renewRangeLocked`). Heartbeats never enter the journal.
              const outcome = yield* consensus[method](runId, owner, nowMs)
              if (outcome._tag === "Lost") {
                const current = yield* selectRun(sql, runId)
                return current.length === 0 ? notFound : fenceLost
              }
              // The mirror write is verified: a renewed lease over a row this
              // owner no longer holds is a lease/row disagreement, and a success
              // that wrote nothing would hide it. RETURNING keeps the old row
              // answer — `FenceLost` when the row moved on, `NotFound` when it
              // is gone.
              const rows = yield* sql<{ readonly runId: string }>`
          UPDATE flows_runs
          SET heartbeat_at_ms = ${Dialect.greatest(sql)}(heartbeat_at_ms, ${outcome.heartbeatAtMs})
          WHERE run_id = ${runId}
            AND status = 'running'
            AND owner_host_id = ${owner.hostId}
            AND owner_pid = ${owner.pid}
            AND owner_nonce = ${owner.nonce}
          RETURNING run_id AS "runId"
        `
              if (rows.length > 0) return updated
              const current = yield* selectRun(sql, runId)
              return current.length === 0 ? notFound : fenceLost
            })
          )
        }).pipe(observeOutcome((outcome) => RunStoreMetrics.heartbeat[outcome._tag], RunStoreMetrics.heartbeats))
      )

    const heartbeat = renewLease("heartbeat")
    const reconfirm = renewLease("reconfirm")

    const transitionOwned = Effect.fn("RunStore.transitionOwned")((
      runIdInput: string,
      ownerInput: OwnerId,
      toStatusInput: RunStatus,
      stateInput?: string | undefined,
      guardInput?: TransitionGuard | undefined
    ): Effect.Effect<TransitionOutcome, RunStoreError> =>
      Effect.gen(function*() {
        const runId = yield* snapshotRunId("transitionOwned", runIdInput)
        const owner = yield* snapshotOwner("transitionOwned", "owner", ownerInput)
        if (!Schema.is(RunStatus)(toStatusInput)) {
          return yield* Effect.fail(invalidRunError("transitionOwned", "toStatus"))
        }
        const toStatus = toStatusInput
        const state = stateInput === undefined
          ? null
          : yield* snapshotState("transitionOwned", stateInput, { runId })
        const guard = yield* snapshotGuard(guardInput)
        if (toStatus === "pending" && (guard?.restorePending !== true || state === null)) {
          return yield* Effect.fail(invalidRunError("transitionOwned", "toStatus"))
        }
        yield* Effect.annotateCurrentSpan({ runId, ownerHostId: owner.hostId, to: toStatus })
        const transitionedAtMs = yield* Clock.currentTimeMillis.pipe(Effect.map(Math.floor))
        const outcome = yield* writeRun(
          "transitionOwned",
          runId,
          Effect.gen(function*() {
            // The fence check is the strategy's guard (R3); the row check keeps
            // the mirror honest. Both run in the serialized write transaction,
            // so a concurrent cancellation request or reclaim can never slip
            // between check and write.
            const held = yield* consensus.guard(runId, owner).pipe(
              Effect.as(true),
              Effect.catch((cause) => cause.code === "fence_lost" ? Effect.succeed(false) : Effect.fail(cause))
            )
            const row = (yield* selectRun(sql, runId))[0]
            if (row === undefined) return notFound
            if (!held || !rowOwnedBy(row, owner)) return fenceLost
            const guardBlocked = (guard?.cancelRequested === "absent" && row.cancelRequestedAtMs !== null) ||
              (guard?.cancelRequested === "present" && row.cancelRequestedAtMs === null)
            if (guardBlocked || (toStatus === "pending" && row.stateJson !== state)) return guardFailed
            if (toStatus === "running") {
              yield* sql`
                UPDATE flows_runs
                SET
                  status = 'running',
                  finished_at_ms = NULL,
                  state_json = COALESCE(${state}, state_json)
                WHERE run_id = ${runId}
              `
              return transitioned
            }
            yield* sql`
                UPDATE flows_runs
                SET
                  status = ${toStatus},
                  finished_at_ms = ${terminalStatuses.has(toStatus) ? transitionedAtMs : null},
                  owner_host_id = NULL,
                  owner_pid = NULL,
                  owner_nonce = NULL,
                  heartbeat_at_ms = NULL,
                  claim_host_id = NULL,
                  claim_pid = NULL,
                  claim_nonce = NULL,
                  claimed_at_ms = NULL,
                  state_json = COALESCE(${state}, state_json)
                WHERE run_id = ${runId}
              `
            yield* consensus.release(runId, owner)
            yield* recordTransition(runId, "released", owner, null)
            // A steal claim pending against this still-fenced owner was just
            // cleared from the row. Release it from the strategy too, or its
            // lease keeps a claim no row shows and refuses every later claim.
            const claimant = ownerFromColumns(row.claimHostId, row.claimPid, row.claimNonce)
            if (claimant) {
              yield* consensus.release(runId, claimant)
              yield* recordTransition(runId, "released", claimant, row.claimedAtMs)
            }
            if (terminalStatuses.has(toStatus)) {
              yield* afterCommit(Metric.update(ObservabilityMetric.runThroughput, 1), sql)
            }
            return transitioned
          })
        )
        return outcome
      }).pipe(
        observeOutcome((outcome) =>
          Metric.withAttributes(RunStoreMetrics.transition[outcome._tag], {
            to: toStatusInput
          }), Metric.withAttributes(RunStoreMetrics.transitions, { to: toStatusInput }))
      )
    )

    const steal = Effect.fn("RunStore.steal")((
      runIdInput: string,
      expectedInput: RunSnapshot,
      claimantInput: OwnerId,
      nowMsInput: number,
      evidenceInput: LivenessEvidence
    ): Effect.Effect<StealOutcome, RunStoreError> =>
      Effect.gen(function*() {
        const runId = yield* snapshotRunId("steal", runIdInput)
        const expected = yield* snapshotExpected("steal", expectedInput)
        const claimant = yield* snapshotOwner("steal", "claimant", claimantInput)
        const nowMs = yield* snapshotLeaseReading(
          "steal",
          "nowMs",
          nowMsInput,
          { runId }
        )
        const evidence = yield* snapshotEvidence("steal", evidenceInput)
        yield* Effect.annotateCurrentSpan({ runId, claimantHostId: claimant.hostId })
        return yield* Effect.suspend((): Effect.Effect<StealOutcome, RunStoreError> => {
          if (!evidenceMatches(expected, claimant, nowMs, evidence)) {
            return Effect.succeed(livenessUnconfirmed)
          }
          return writeRun(
            "steal",
            runId,
            Effect.gen(function*() {
              const row = (yield* selectRun(sql, runId))[0]
              const admissible = row !== undefined &&
                rowMatchesSnapshot(row, expected) &&
                claimColumnsFree(row) &&
                row.heartbeatAtMs !== null &&
                // A same-host probe that found the owner's pid gone needs no
                // stale lease: the strategy applies the same rule.
                (row.heartbeatAtMs < nowMs - heartbeatStaleAfterMs || provesDeath(evidence, claimant))
              if (!admissible) return classifyClaimLoss(row, nowMs)
              const grant = yield* consensus.steal(runId, claimant, nowMs, evidence)
              if (grant._tag === "Rejected") {
                // The strategy refused what the row admitted — for example its
                // lease still records a fresh heartbeat — and is authoritative.
                return classifyRefusedGrant(grant.reason, row, nowMs)
              }
              yield* sql`
          UPDATE flows_runs
          SET
            claim_host_id = ${claimant.hostId},
            claim_pid = ${claimant.pid},
            claim_nonce = ${claimant.nonce},
            claimed_at_ms = ${grant.grantedAtMs}
          WHERE run_id = ${runId}
        `
              yield* recordTransition(runId, "stolen", claimant, grant.grantedAtMs)
              return claimed(grant.grantedAtMs)
            })
          )
        })
      }).pipe(observeOutcome(
        (outcome) => RunStoreMetrics.steal[outcome._tag],
        Metric.withAttributes(RunStoreMetrics.claims, { op: "steal" })
      ))
    )

    const acknowledgeCancel: Service["acknowledgeCancel"] = Effect.fn("RunStore.acknowledgeCancel")((
      id,
      ownerInput,
      time
    ) =>
      Effect.gen(function*() {
        const runId = yield* snapshotRunId("acknowledgeCancel", id)
        const owner = yield* snapshotOwner("acknowledgeCancel", "owner", ownerInput)
        const observedAtMs = yield* snapshotTimestamp("acknowledgeCancel", "nowMs", time)
        yield* Effect.annotateCurrentSpan({ runId, ownerHostId: owner.hostId })
        const acknowledgement = JSON.stringify({ observedAtMs, owner })
        return yield* writeRun(
          "acknowledgeCancel",
          runId,
          sql`
        UPDATE flows_runs
        SET cancel_acknowledgement_json = COALESCE(cancel_acknowledgement_json, ${acknowledgement})
        WHERE run_id = ${runId} AND status = 'running' AND cancel_requested_at_ms IS NOT NULL
          AND owner_host_id = ${owner.hostId} AND owner_pid = ${owner.pid} AND owner_nonce = ${owner.nonce}
        RETURNING run_id
      `.pipe(Effect.map((rows) => rows.length > 0))
        )
      }).pipe(
        Effect.tap((acknowledged) => Effect.annotateCurrentSpan({ acknowledged })),
        Effect.map((acknowledged) => ({ _tag: acknowledged ? "Acknowledged" : "NotAcknowledged" } as const)),
        observeOutcome(
          (outcome) => RunStoreMetrics.acknowledgeCancel[outcome._tag],
          Metric.withAttributes(RunStoreMetrics.cancellations, { op: "acknowledge_cancel" })
        ),
        Effect.map((outcome) => outcome._tag === "Acknowledged")
      )
    )

    return RunStore.of({
      withPermit: consensus.withPermit,
      create,
      get,
      lineage,
      latestRound,
      requestCancel,
      acknowledgeCancel,
      requestCancelLineage,
      claim,
      claimAndOwn,
      activate,
      abandonClaim,
      recoverClaim,
      heartbeat,
      reconfirm,
      transitionOwned,
      steal
    })
  }
)

/**
 * Constructs a stub `RunStore` whose direct operations fail and whose
 * compare-and-swap operations report typed losses until overridden.
 *
 * @since 0.1.0
 * @category constructors
 */
export const makeNoop = (overrides: Partial<Service> = {}): Service => {
  const unavailable = (method: string) =>
    Effect.fail(runStoreError(method, "persistence_failed", "no run store in this environment", method))
  return RunStore.of({
    withPermit: makeConsensusNoop().withPermit,
    create: Effect.fn("RunStore.create")(() => unavailable("create")),
    get: Effect.fn("RunStore.get")(() => unavailable("get")),
    lineage: Effect.fn("RunStore.lineage")(() => unavailable("lineage")),
    latestRound: Effect.fn("RunStore.latestRound")(() => unavailable("latestRound")),
    requestCancel: Effect.fn("RunStore.requestCancel")(() => Effect.succeed(notFound)),
    acknowledgeCancel: Effect.fn("RunStore.acknowledgeCancel")(() => Effect.succeed(false)),
    requestCancelLineage: Effect.fn("RunStore.requestCancelLineage")(() => unavailable("requestCancelLineage")),
    claim: Effect.fn("RunStore.claim")(() => Effect.succeed(notFound)),
    claimAndOwn: Effect.fn("RunStore.claimAndOwn")(() => Effect.succeed(notFound)),
    activate: Effect.fn("RunStore.activate")(() => Effect.succeed(claimLost)),
    abandonClaim: Effect.fn("RunStore.abandonClaim")(() => Effect.succeed(claimLost)),
    recoverClaim: Effect.fn("RunStore.recoverClaim")(() => Effect.succeed(notFound)),
    heartbeat: Effect.fn("RunStore.heartbeat")(() => Effect.succeed(notFound)),
    reconfirm: Effect.fn("RunStore.reconfirm")(() => Effect.succeed(notFound)),
    transitionOwned: Effect.fn("RunStore.transitionOwned")(() => Effect.succeed(notFound)),
    steal: Effect.fn("RunStore.steal")(() => Effect.succeed(notFound)),
    ...overrides
  })
}

/**
 * Provides a stub `RunStore`.
 *
 * @since 0.1.0
 * @category layers
 */
export const layerNoop = (overrides: Partial<Service> = {}): Layer.Layer<RunStore> =>
  Layer.succeed(RunStore)(makeNoop(overrides))

/**
 * Provides the database-backed `RunStore` over an explicitly injected
 * consensus strategy.
 *
 * Claims, activation, steals, heartbeats, and owned transitions delegate to
 * the `Consensus` service in context; the run row mirrors the outcome in the
 * same transaction. Cancellation acknowledgements use the run-row owner fence
 * without consulting the strategy. Provide the SAME strategy instance the
 * journal fences through (`SqlJournal.layerWith`), because
 * `Consensus.layerLocal` keeps its leases per layer build.
 *
 * @since 1.0.0
 * @category layers
 */
export const layerWith: Layer.Layer<RunStore, never, Consensus | DurableWriter | SqlClient.SqlClient> = Layer.effect(
  RunStore,
  make
)

/**
 * Provides the database-backed `RunStore` arbitrated by the database-backed
 * strategy, `SqlConsensus`, over the same client — the strategy
 * `SqlJournal.layer` fences through. Use {@link layerWith} to inject a
 * different strategy.
 *
 * @since 0.1.0
 * @category layers
 */
export const layer: Layer.Layer<RunStore, never, DurableWriter | SqlClient.SqlClient> = layerWith.pipe(
  Layer.provide(SqlConsensus.layer)
)
