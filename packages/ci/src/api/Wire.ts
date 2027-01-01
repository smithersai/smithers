/**
 * TypeScript shapes of the wire definitions in `Schema.ts`. `SemanticDecode.ts` is what proves a value has one of
 * these shapes; these types only name what a decoded value holds.
 *
 * @since 1.0.0
 */

import type { ERROR_CODES, Method, Scope } from "./Schema.ts"
import type { CacheSignal, CacheSilence, CacheSource, Page, Repair, Revision } from "./WireRecords.ts"

export type * from "./WireRecords.ts"

/**
 * A problem, with what to do about it.
 *
 * @category models
 * @since 1.0.0
 */
export interface Issue {
  readonly code: string
  readonly message: string
  readonly remedy: string
}

/**
 * Saved preferences, without private hints.
 *
 * @category models
 * @since 1.0.0
 */
export interface Settings {
  readonly confidenceBps: number
  readonly budgetMinutes: number | null
  readonly throughput: "individual" | "balanced" | "throughput"
  readonly ultra: "auto" | "off"
  readonly coldHours: number
  readonly settlement: "safe" | "paused"
  readonly context: boolean
  readonly hasHint: boolean
  readonly rev: number
}

/**
 * A partial preference change.
 *
 * @category models
 * @since 1.0.0
 */
export type Patch = Partial<Omit<Settings, "hasHint" | "rev">>

/**
 * Check counts on one revision.
 *
 * @category models
 * @since 1.0.0
 */
export interface Counts {
  readonly required: number
  readonly passedFresh: number
  readonly reused: number
  readonly failed: number
  readonly incomplete: number
}

/**
 * A deterministic proof that a revision passed every required check.
 *
 * @category models
 * @since 1.0.0
 */
export interface Proof {
  readonly id: string
  readonly oid: string
  readonly epoch: number
  readonly plan: string
  readonly verifiedAt: string
  readonly cold: boolean
  readonly counts: Counts
}

/**
 * Observed state of the external protected ref.
 *
 * @category models
 * @since 1.0.0
 */
export interface Provider {
  readonly state: "local" | "observing" | "waiting" | "sending" | "settled" | "paused" | "unknown" | "contested"
  readonly actual: string | null
  readonly target: string | null
  readonly observedAt: string | null
  readonly reason: string | null
}

/**
 * Ultra-Fast Mode, budget and confidence as the line runs now.
 *
 * @category models
 * @since 1.0.0
 */
export interface Pace {
  readonly state: "off" | "idle" | "active" | "ineligible" | "unavailable"
  readonly reason: string
  readonly usedMs: number
  readonly reservedMs: number
  readonly budgetMinutes: number | null
  readonly ready: number
  readonly confidenceBps: number
  readonly effectiveBps: number
  readonly support: number
  readonly supportRequired: number
  readonly model: string | null
  readonly nextAudit: string | null
}

/**
 * The cache health summary.
 *
 * @category models
 * @since 1.0.0
 */
export interface CacheHealth {
  readonly bazelHitRateBps: number | null
  readonly catastrophic24h: number
  readonly agentFixes24h: number
  readonly activeSilences: number
  readonly pendingInvestigations: number
}

/**
 * The three positions of a line, its pace, cache health and blockers.
 *
 * @category models
 * @since 1.0.0
 */
export interface Status {
  readonly version: 1
  readonly repo: string
  readonly line: string
  readonly rev: number
  readonly seq: number
  readonly epoch: number
  readonly scopes: ReadonlyArray<Scope>
  readonly phase: "empty" | "syncing" | "live" | "offline" | "repairing" | "blocked" | "detached"
  readonly sync: {
    readonly done: number
    readonly total: number | null
    readonly boundary: string | null
    readonly gap: number
  }
  readonly unsafeHead: string | null
  readonly safeHead: Proof | null
  readonly github: Provider
  readonly lock: { readonly repair: string; readonly held: number; readonly since: string } | null
  readonly pace: Pace
  readonly cacheHealth: CacheHealth
  readonly blockers: ReadonlyArray<Issue>
  readonly updatedAt: string
}

/**
 * An Ultra-Fast Mode group the veto-only review allowed.
 *
 * @category models
 * @since 1.0.0
 */
export interface ApprovedGroup {
  readonly id: string
  readonly tip: string
  readonly at: string
  readonly width: number
  readonly depth: number
  readonly upperRiskPpm: number
  readonly review: "allow"
  readonly reason: string
  readonly estimatedMs: number
  readonly model: string
}

interface DecisionBase {
  readonly id: string
  readonly stepId: string
  readonly epoch: number
  readonly at: string
  readonly why: string
}

/**
 * The original scheduling decision of one revision.
 *
 * @category models
 * @since 1.0.0
 */
export type Decision =
  | DecisionBase & { readonly kind: "unrun_ultra"; readonly group: ApprovedGroup; readonly model: string }
  | DecisionBase & {
    readonly kind: "early_dispatched"
    readonly selected: number
    readonly total: number
    readonly model: string
  }
  | DecisionBase & {
    readonly kind: "full_only"
    readonly reason:
      | "ordinary"
      | "protected"
      | "calibration_learning"
      | "drift_fail_open"
      | "unavailable"
      | "history"
      | "held"
    readonly model: string | null
  }
  | DecisionBase & {
    readonly kind: "abstained"
    readonly reason: "missing_diff" | "missing_signals" | "corrupt_model" | "blocked"
    readonly model: string | null
  }

/**
 * A verification result.
 *
 * @category models
 * @since 1.0.0
 */
export type Verification =
  | "not_requested"
  | "pending"
  | "running"
  | "verified"
  | "failed"
  | "blocked"
  | "cancelled"
  | "superseded"

/**
 * One queued pull request.
 *
 * @category models
 * @since 1.0.0
 */
export interface Item {
  readonly pr: number
  readonly source: string
  readonly commits: ReadonlyArray<string>
  readonly tip: string | null
  readonly position: number
  readonly state: "ready" | "held" | "integrated" | "withdrawn" | "replaced" | "settled" | "conflict"
  readonly decision: Decision | null
  readonly verification: Verification
  readonly replacement: string | null
}

/**
 * A durable request.
 *
 * @category models
 * @since 1.0.0
 */
export interface Operation {
  readonly id: string
  readonly key: string
  readonly rev: number
  readonly seq: number
  readonly oid: string | null
  readonly state: "accepted" | "running" | "done" | "failed" | "blocked" | "unknown"
  readonly issue: Issue | null
  readonly proof: Proof | null
  readonly repair: string | null
}

/**
 * A domain error code.
 *
 * @category errors
 * @since 1.0.0
 */
export type ErrorCode = (typeof ERROR_CODES)[number]

/**
 * A domain error body.
 *
 * @category errors
 * @since 1.0.0
 */
export interface ErrorBody {
  readonly code: ErrorCode
  readonly message: string
  readonly remedy: string
  readonly retryable: boolean
  readonly request: string
  readonly currentRev: number | null
}

/**
 * One ordered line event.
 *
 * @category models
 * @since 1.0.0
 */
export interface Event {
  readonly v: 1
  readonly id: string
  readonly repo: string
  readonly line: string
  readonly seq: number
  readonly rev: number
  readonly epoch: number
  readonly at: string
  readonly type: string
  readonly data: { readonly [key: string]: unknown }
}

/**
 * One page of events.
 *
 * @category models
 * @since 1.0.0
 */
export interface EventPage {
  readonly items: ReadonlyArray<Event>
  readonly next: number
  readonly more: boolean
}

interface WriteInput {
  readonly key: string
  readonly rev: number
}

interface PageInput {
  readonly after?: string
  readonly limit?: number
}

/**
 * The input of each method.
 *
 * @category models
 * @since 1.0.0
 */
export interface Inputs {
  readonly status: Record<string, never>
  readonly inspect: PageInput & { readonly oid: string; readonly epoch?: number }
  readonly queue: PageInput
  readonly repairs: PageInput
  readonly repair: {
    readonly id: string
    readonly probesAfter?: string
    readonly movesAfter?: string
    readonly limit?: number
  }
  readonly cacheSignals: PageInput & {
    readonly source?: CacheSource
    readonly severity?: "catastrophic" | "non_catastrophic"
  }
  readonly cacheSilences: PageInput & { readonly activeOnly?: boolean }
  readonly settings: Record<string, never>
  readonly operation: { readonly id: string } | { readonly key: string }
  readonly events: { readonly after?: number; readonly limit?: number }
  readonly attach: WriteInput & { readonly history?: "all" | number }
  readonly sync: WriteInput
  readonly verify: WriteInput & { readonly oid: string; readonly cold?: boolean; readonly speculative?: boolean }
  readonly enqueue: WriteInput & { readonly pr: number; readonly source: string }
  readonly withdraw: WriteInput & { readonly pr: number; readonly source: string }
  readonly retryRepair: WriteInput & { readonly id: string }
  readonly configure: WriteInput & { readonly patch: Patch }
  readonly hint: WriteInput & { readonly text: string | null }
  readonly unsilenceCache: WriteInput & { readonly silenceId: string; readonly reason: string }
  readonly detach: WriteInput
}

/**
 * The output of each method.
 *
 * @category models
 * @since 1.0.0
 */
export interface Outputs {
  readonly status: Status
  readonly inspect: Revision
  readonly queue: Page<Item>
  readonly repairs: Page<Repair>
  readonly repair: Repair
  readonly cacheSignals: Page<CacheSignal>
  readonly cacheSilences: Page<CacheSilence>
  readonly settings: Settings
  readonly operation: Operation
  readonly events: EventPage
  readonly attach: Operation
  readonly sync: Operation
  readonly verify: Operation
  readonly enqueue: Operation
  readonly withdraw: Operation
  readonly retryRepair: Operation
  readonly configure: Operation
  readonly hint: Operation
  readonly unsilenceCache: Operation
  readonly detach: Operation
}

/**
 * Every method is covered by `Inputs` and `Outputs`.
 *
 * @category models
 * @since 1.0.0
 */
export type Covered = [Method] extends [keyof Inputs & keyof Outputs] ? true : never
