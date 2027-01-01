/**
 * The managed-ref port: an exclusive, fenced, transactional authority over the
 * internal managed head (never the user's checkout or the remote default
 * branch). Every write validates `(expected oid, fence, generation, incident,
 * epoch)`; a replacement is one atomic ref transaction pinning the old tip
 * under a recovery ref, and an intent is applied at most once.
 *
 * @since 1.0.0
 */

import * as Context from "effect/Context"
import * as Data from "effect/Data"
import type * as Effect from "effect/Effect"
import type { Commit, Lock } from "../chain/Model.ts"

/**
 * Why the ref authority refused.
 *
 * @category errors
 * @since 1.0.0
 */
export class ManagedRefsError extends Data.TaggedError("ManagedRefsError")<{
  readonly reason: "stale_fence" | "expected_mismatch" | "lease_expired" | "conflict" | "unavailable"
  readonly intent: string
}> {}

/**
 * What an acquisition must match.
 *
 * @category models
 * @since 1.0.0
 */
export interface LockIntent {
  readonly intent: string
  readonly expected: string
  readonly fence: number
  readonly generation: number
  readonly incident: string
  readonly epoch: number
}

/**
 * The result of one replacement.
 *
 * @category models
 * @since 1.0.0
 */
export interface Replacement {
  readonly receipt: string
  readonly survivors: ReadonlyArray<Commit>
  readonly dropped: ReadonlyArray<string>
  readonly recoveryRef: string
  /**
   * The complete replay map: every commit above the base that survived, its source oid, the oid it was replayed as,
   * and whether its change became empty on the new base. Survivors follow it one to one.
   */
  readonly replay: ReadonlyArray<{ readonly source: string; readonly target: string; readonly empty: boolean }>
}

/**
 * The managed-ref port.
 *
 * @category services
 * @since 1.0.0
 */
export interface ManagedRefsShape {
  /** Acquire the exclusive lease for an intent. */
  readonly acquire: (intent: LockIntent) => Effect.Effect<Lock, ManagedRefsError>
  /** Replay survivors without the dropped commits and move the managed head in one transaction. */
  readonly replace: (
    lock: Lock,
    intent: string,
    dropped: ReadonlyArray<string>
  ) => Effect.Effect<Replacement, ManagedRefsError>
  /** Release the lease held under `lock`'s fence. */
  readonly release: (lock: Lock) => Effect.Effect<void, ManagedRefsError>
}

/**
 * The Layer 1 managed-ref port.
 *
 * @category services
 * @since 1.0.0
 */
export class ManagedRefs extends Context.Service<ManagedRefs, ManagedRefsShape>()("smithers-ci/ports/ManagedRefs") {}
