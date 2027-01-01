/**
 * The Layer 1 journal port: durable line state, committed by compare-and-set
 * on the digest of the state it replaces, and the outbox of requested demands.
 *
 * Layer 1 tables (`l1_*`) only; a host never joins a policy table here.
 *
 * @since 1.0.0
 */

import * as Context from "effect/Context"
import * as Data from "effect/Data"
import type * as Effect from "effect/Effect"
import type { Decision, Requested, State, Verdict } from "../chain/Model.ts"

/**
 * Why a journal operation failed.
 *
 * @category errors
 * @since 1.0.0
 */
export class JournalError extends Data.TaggedError("JournalError")<{
  readonly reason: "conflict" | "corrupt" | "unavailable"
  readonly lineage: string
}> {}

/**
 * One committed step: the state it replaced, the state it produced and what it requested.
 *
 * @category models
 * @since 1.0.0
 */
export interface Committed {
  readonly before: string
  readonly state: State
  readonly verdict: Verdict | null
  readonly decision: Decision | null
  readonly requests: ReadonlyArray<Requested>
  readonly facts: ReadonlyArray<string>
}

/**
 * The journal port.
 *
 * @category services
 * @since 1.0.0
 */
export interface JournalShape {
  /** The latest committed state of a line, or `null` for a line that accepted nothing. */
  readonly load: (lineage: string) => Effect.Effect<State | null, JournalError>
  /** Commit a step when `before` is still the digest of the latest state; `conflict` otherwise. */
  readonly commit: (step: Committed) => Effect.Effect<void, JournalError>
  /** Requested demands not yet acknowledged by their interpreter, in request order. */
  readonly outbox: (lineage: string) => Effect.Effect<ReadonlyArray<Requested>, JournalError>
  /** Acknowledge one requested demand by join key; acknowledging twice is a no-op. */
  readonly acknowledge: (lineage: string, key: string) => Effect.Effect<void, JournalError>
}

/**
 * The Layer 1 journal.
 *
 * @category services
 * @since 1.0.0
 */
export class Journal extends Context.Service<Journal, JournalShape>()("smithers-ci/ports/Journal") {}
