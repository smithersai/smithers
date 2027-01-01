/**
 * TypeScript shapes of the revision, repair and cache records of the wire contract. `Wire.ts` re-exports them.
 *
 * @since 1.0.0
 */

import type { Counts, Decision, Issue, Proof, Verification } from "./Wire.ts"

/**
 * How a check's result was observed.
 *
 * @category models
 * @since 1.0.0
 */
export type EvidenceKind = "fresh" | "confined" | "observed" | "none"

/**
 * One attempt of one check.
 *
 * @category models
 * @since 1.0.0
 */
export interface Attempt {
  readonly id: string
  readonly at: string
  readonly cold: boolean
  readonly status: "pass" | "fail" | "infra" | "cancelled" | "trapped"
  readonly durationMs: number
  readonly evidence: EvidenceKind
  readonly output: string | null
  readonly failure: string | null
}

/**
 * One check on one revision.
 *
 * @category models
 * @since 1.0.0
 */
export interface Check {
  readonly id: string
  readonly job: string
  readonly matrix: Readonly<Record<string, string | number | boolean | null>>
  readonly unit: string
  readonly status:
    | "pending"
    | "running"
    | "passed_fresh"
    | "reused"
    | "failed"
    | "skipped"
    | "cancelled"
    | "blocked"
    | "flaky"
  readonly reason: string
  readonly durationMs: number | null
  readonly output: string | null
  readonly source: string | null
  readonly evidence: EvidenceKind
  readonly attempts: ReadonlyArray<Attempt>
}

/**
 * One page of a list.
 *
 * @category models
 * @since 1.0.0
 */
export interface Page<A> {
  readonly items: ReadonlyArray<A>
  readonly next: string | null
  readonly asOf: number
}

/**
 * Everything known about one exact revision.
 *
 * @category models
 * @since 1.0.0
 */
export interface Revision {
  readonly oid: string
  readonly epoch: number
  readonly stepId: string
  readonly parents: ReadonlyArray<string>
  readonly originalDecision: Decision
  readonly verification: Verification
  readonly proof: Proof | null
  readonly includedIn: string | null
  readonly counts: Counts
  readonly checks: Page<Check>
  readonly blockers: ReadonlyArray<Issue>
  readonly repair: string | null
  readonly replacement: string | null
  readonly reproduceCmd: string
}

/**
 * One bisection probe.
 *
 * @category models
 * @since 1.0.0
 */
export interface Probe {
  readonly oid: string
  readonly at: string
  readonly originallyUnrun: boolean
  readonly outcome: "good" | "bad" | "inconclusive" | "conflict"
  readonly failure: string | null
}

/**
 * One entry of a repair's rebase map.
 *
 * @category models
 * @since 1.0.0
 */
export interface Move {
  readonly old: string
  readonly new: string | null
  readonly action: "keep" | "drop" | "rebase" | "hold" | "duplicate"
}

/**
 * A runtime guard trap.
 *
 * @category models
 * @since 1.0.0
 */
export interface Trap {
  readonly assumption: string
  readonly oid: string
  readonly attempt: string
  readonly location: string
  readonly kind: string
  readonly invalidated: number
  readonly at: string
}

/**
 * Repair phases.
 *
 * @category models
 * @since 1.0.0
 */
export type RepairPhase = "probing" | "locking" | "locked" | "rewriting" | "checking" | "blocked" | "resolved"

/**
 * One reconciliation.
 *
 * @category models
 * @since 1.0.0
 */
export interface Repair {
  readonly id: string
  readonly epoch: number
  readonly trigger: "guard" | "failure" | "audit" | "cache_catastrophic" | "sync" | "queue"
  readonly phase: RepairPhase
  readonly base: string | null
  readonly oldTip: string
  readonly newTip: string | null
  readonly firstBad: string | null
  readonly retained: boolean
  readonly held: number
  readonly trap: Trap | null
  readonly reason: string
  readonly probes: Page<Probe>
  readonly moves: Page<Move>
}

/**
 * Which layer observed a cache signal.
 *
 * @category models
 * @since 1.0.0
 */
export type CacheSource = "classifier" | "strict_bazel"

/**
 * The non-catastrophic cache kinds.
 *
 * @category models
 * @since 1.0.0
 */
export type NonCatastrophicKind =
  | "unexpected_cache_miss"
  | "over_invalidation"
  | "classifier_over_execution"
  | "unnecessary_recompute"
  | "recurring_benign_hit"
  | "recurring_benign_miss"

interface SignalBase {
  readonly id: string
  readonly at: string
  readonly epoch: number
  readonly oid: string
  readonly decisionId: string
  readonly source: CacheSource
  readonly target: string
  readonly causeFingerprint: string
  readonly detail: string
}

/**
 * A cache signal from the classifier or the strict Bazel engine.
 *
 * @category models
 * @since 1.0.0
 */
export type CacheSignal =
  | SignalBase & {
    readonly severity: "catastrophic"
    readonly kind: "false_hit_soundness_break" | "false_omission_soundness_break" | "cas_integrity_mismatch"
    readonly repairId: string
    readonly quarantinedKeys: ReadonlyArray<string>
  }
  | SignalBase & {
    readonly severity: "non_catastrophic"
    readonly kind: NonCatastrophicKind
    readonly notReusedReason: string | null
    readonly disposition:
      | "pending_investigation"
      | "agent_fix_applied"
      | "agent_fix_rejected"
      | "silenced_by_model"
      | "open_blocker"
    readonly silenceId: string | null
    readonly fixSummary: string | null
  }

/**
 * A model-driven silence of one recurring benign cache pattern.
 *
 * @category models
 * @since 1.0.0
 */
export interface CacheSilence {
  readonly id: string
  readonly source: CacheSource
  readonly allowedSeverity: "non_catastrophic"
  readonly kind: NonCatastrophicKind
  readonly targetPattern: string
  readonly causeFingerprint: string
  readonly obligationScope: string
  readonly rationale: string
  readonly model: string
  readonly distinctCommitsAtSilence: number
  readonly suppressedInvestigations: number
  readonly silencedAtOid: string
  readonly silencedAt: string
  readonly lastSeenAt: string
  readonly scopeDigest: string
  readonly expiresAt: string | null
  readonly status: "active" | "invalidated_scope_change" | "expired" | "unsilenced_manual"
}
