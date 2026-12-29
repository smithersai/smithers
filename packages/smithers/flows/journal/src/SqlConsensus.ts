/**
 * The default database-backed consensus strategy.
 *
 * This is the run store's former `flows_runs` ownership compare-and-swap
 * relocated: the owner tuple, the two-phase claim columns, claim recovery, and
 * the grant timestamp are the private schema of one strategy — the
 * `flows_consensus_leases` table — instead of a public contract on the run
 * row. The run row still mirrors the outcome, but the lease is what
 * arbitrates.
 *
 * Commit-time admission (R3) is exact: `guard` is a plain SELECT that joins
 * the caller's open write transaction — `DurableWriter` serializes write
 * transactions, and every operation here writes its key's partition, so no
 * reclaim can commit between the guard read and the statements beside it —
 * and every mutating operation runs through `DurableWriter.write`, joining an
 * enclosing transaction as a savepoint.
 * Prior art: Temporal's shard `rangeID` check
 * (`reference/temporal/service/history/shard/context_impl.go`,
 * `renewRangeLocked`).
 *
 * Governing design: `packages/smithers/flows/journal/docs/concepts/owner-fence.md`.
 *
 * @since 1.0.0
 */

import * as Dialect from "@smthrs/database/Dialect"
import { DurableWriter } from "@smthrs/database/DurableWriter"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as SqlClient from "effect/sql/SqlClient"
import {
  type AcquireLease,
  type ActivateOutcome,
  type Claimed,
  type ClaimOutcome,
  Consensus,
  ConsensusError,
  fenceLost,
  type HeartbeatOutcome,
  heartbeatStaleAfter,
  type LivenessEvidence,
  matchesEvidence,
  provesDeath,
  type RecoverOutcome,
  type Rejected,
  type RejectionReason,
  resourcePermit,
  type Service
} from "./Consensus.ts"
import type { OwnerId } from "./OwnerId.ts"

const staleAfterMs = Duration.toMillis(heartbeatStaleAfter)

const rejected = (reason: RejectionReason): Rejected => ({ _tag: "Rejected", reason })
const claimed = (grantedAtMs: number): Claimed => ({ _tag: "Claimed", grantedAtMs })
const lost = { _tag: "Lost" } as const
const activated = { _tag: "Activated" } as const
const recovered = { _tag: "Recovered" } as const

interface LeaseRow {
  readonly owner_host_id: string | null
  readonly owner_pid: number | null
  readonly owner_nonce: string | null
  readonly claim_host_id: string | null
  readonly claim_pid: number | null
  readonly claim_nonce: string | null
}

/**
 * Constructs the database-backed strategy over the context's SQL client and
 * durable writer.
 *
 * @since 1.0.0
 * @category constructors
 */
export const make: Effect.Effect<Service, never, DurableWriter | SqlClient.SqlClient> = Effect.gen(function*() {
  const sql = yield* Effect.service(SqlClient.SqlClient)
  const writer = yield* DurableWriter

  const strategyError = (cause: unknown): ConsensusError =>
    new ConsensusError({
      code: "persistence_failed",
      message: "consensus lease operation failed",
      cause
    })

  const preserveConsensusError = (cause: unknown): ConsensusError =>
    cause instanceof ConsensusError ? cause : strategyError(cause)

  // The original cause is preserved through the wrapper so an enclosing
  // `DurableWriter.write`'s retry classification still sees a transient
  // conflict raised by a savepoint-nested lease statement. Every operation
  // reads and changes one key's lease row only, so it writes that key's
  // partition: a guard and the reclaim it must exclude serialize, and two
  // runs' leases do not.
  const write = <A>(
    key: string,
    body: Effect.Effect<A, unknown>
  ): Effect.Effect<A, ConsensusError> =>
    writer.write(body, { partition: key }).pipe(
      Effect.mapError(preserveConsensusError)
    )

  /**
   * Runs one read. Inside the caller's transaction it serializes as `write`
   * does, with no savepoint around it. By itself it has no statement to be
   * exact beside, so it reads the committed lease and takes no write lock.
   */
  const reading = <A>(
    key: string,
    body: Effect.Effect<A, unknown>
  ): Effect.Effect<A, ConsensusError> =>
    Effect.serviceOption(sql.transactionService).pipe(
      Effect.flatMap((enclosing) =>
        Option.isNone(enclosing) ? body : writer.write(body, { partition: key, readOnly: true })
      ),
      Effect.mapError(preserveConsensusError)
    )

  const leaseOf = (runId: string) =>
    sql<LeaseRow>`
      SELECT owner_host_id, owner_pid, owner_nonce, claim_host_id, claim_pid, claim_nonce
      FROM flows_consensus_leases
      WHERE run_id = ${runId}
    `

  const prune = (runId: string) =>
    sql`
      DELETE FROM flows_consensus_leases
      WHERE run_id = ${runId} AND owner_host_id IS NULL AND claim_host_id IS NULL
    `

  const claim: Service["claim"] = Effect.fn("Consensus.claim")((
    runId: string,
    claimant: OwnerId,
    nowMs: number
  ) =>
    write(
      runId,
      Effect.gen(function*() {
        const rows = yield* sql<{ readonly run_id: string }>`
        INSERT INTO flows_consensus_leases (run_id, claim_host_id, claim_pid, claim_nonce, claimed_at_ms)
        VALUES (${runId}, ${claimant.hostId}, ${claimant.pid}, ${claimant.nonce}, ${nowMs})
        ON CONFLICT (run_id) DO UPDATE SET
          claim_host_id = excluded.claim_host_id,
          claim_pid = excluded.claim_pid,
          claim_nonce = excluded.claim_nonce,
          claimed_at_ms = excluded.claimed_at_ms
        WHERE flows_consensus_leases.claim_host_id IS NULL
          AND flows_consensus_leases.owner_host_id IS NULL
        RETURNING run_id
      `
        if (rows.length > 0) return claimed(nowMs)
        // The upsert only misses on a conflicting row, so the lease exists and
        // holds a claim, an owner, or both.
        const lease = (yield* leaseOf(runId))[0]!
        return lease.claim_host_id !== null ? rejected("already_claimed") : rejected("owner_held")
      })
    )
  )

  const activate: Service["activate"] = Effect.fn("Consensus.activate")((
    runId: string,
    owner: OwnerId,
    grantedAtMs: number,
    nowMs: number
  ) =>
    write(
      runId,
      Effect.gen(function*() {
        const rows = yield* sql<{ readonly run_id: string }>`
        UPDATE flows_consensus_leases
        SET
          owner_host_id = ${owner.hostId},
          owner_pid = ${owner.pid},
          owner_nonce = ${owner.nonce},
          granted_at_ms = ${grantedAtMs},
          heartbeat_at_ms = ${nowMs},
          claim_host_id = NULL,
          claim_pid = NULL,
          claim_nonce = NULL,
          claimed_at_ms = NULL
        WHERE run_id = ${runId}
          AND claim_host_id = ${owner.hostId}
          AND claim_pid = ${owner.pid}
          AND claim_nonce = ${owner.nonce}
          AND claimed_at_ms = ${grantedAtMs}
        RETURNING run_id
      `
        return (rows.length > 0 ? activated : lost) satisfies ActivateOutcome
      })
    )
  )

  // `claim` and `activate` in one statement, for a resource lease: nothing has
  // to happen between them, unlike a run's, whose row the run store moves too.
  const acquire: AcquireLease = Effect.fn("Consensus.acquire")((
    key: string,
    owner: OwnerId,
    nowMs: number
  ) =>
    write(
      key,
      Effect.map(
        sql<{ readonly run_id: string }>`
        INSERT INTO flows_consensus_leases (
          run_id, owner_host_id, owner_pid, owner_nonce, granted_at_ms, heartbeat_at_ms
        )
        VALUES (${key}, ${owner.hostId}, ${owner.pid}, ${owner.nonce}, ${nowMs}, ${nowMs})
        ON CONFLICT (run_id) DO UPDATE SET
          owner_host_id = excluded.owner_host_id,
          owner_pid = excluded.owner_pid,
          owner_nonce = excluded.owner_nonce,
          granted_at_ms = excluded.granted_at_ms,
          heartbeat_at_ms = excluded.heartbeat_at_ms
        WHERE flows_consensus_leases.claim_host_id IS NULL
          AND flows_consensus_leases.owner_host_id IS NULL
        RETURNING run_id
      `,
        (rows) => rows.length > 0
      )
    )
  )

  const heartbeat: Service["heartbeat"] = Effect.fn("Consensus.heartbeat")((
    runId: string,
    owner: OwnerId,
    nowMs: number
  ) =>
    write(
      runId,
      Effect.gen(function*() {
        // Monotonic: a pulse delayed past a newer one from the same owner never
        // moves the lease backwards and never makes a live run look stale.
        const rows = yield* sql<{ readonly heartbeat_at_ms: number }>`
        UPDATE flows_consensus_leases
        SET heartbeat_at_ms = ${Dialect.greatest(sql)}(heartbeat_at_ms, ${nowMs})
        WHERE run_id = ${runId}
          AND owner_host_id = ${owner.hostId}
          AND owner_pid = ${owner.pid}
          AND owner_nonce = ${owner.nonce}
        RETURNING heartbeat_at_ms
      `
        const row = rows[0]
        return (row === undefined
          ? lost
          : { _tag: "Renewed", heartbeatAtMs: Number(row.heartbeat_at_ms) }) satisfies HeartbeatOutcome
      })
    )
  )

  const reconfirm: Service["reconfirm"] = Effect.fn("Consensus.reconfirm")((
    runId: string,
    owner: OwnerId,
    nowMs: number
  ) =>
    write(
      runId,
      Effect.gen(function*() {
        // A pending steal has already reserved the lease, even before activation.
        // Compare both owner and claim in the same update as the renewal.
        const rows = yield* sql<{ readonly heartbeat_at_ms: number }>`
        UPDATE flows_consensus_leases
        SET heartbeat_at_ms = ${Dialect.greatest(sql)}(heartbeat_at_ms, ${nowMs})
        WHERE run_id = ${runId}
          AND owner_host_id = ${owner.hostId}
          AND owner_pid = ${owner.pid}
          AND owner_nonce = ${owner.nonce}
          AND claim_host_id IS NULL
        RETURNING heartbeat_at_ms
      `
        const row = rows[0]
        return (row === undefined
          ? lost
          : { _tag: "Renewed", heartbeatAtMs: Number(row.heartbeat_at_ms) }) satisfies HeartbeatOutcome
      })
    )
  )

  const release: Service["release"] = Effect.fn("Consensus.release")((
    runId: string,
    owner: OwnerId,
    claimedAtMs?: number
  ) =>
    write(
      runId,
      Effect.gen(function*() {
        // An owner nobody is taking over from leaves no lease behind, so
        // clearing its fields and pruning the row is one delete.
        if (claimedAtMs === undefined) {
          const dropped = yield* sql<{ readonly run_id: string }>`
          DELETE FROM flows_consensus_leases
          WHERE run_id = ${runId}
            AND owner_host_id = ${owner.hostId}
            AND owner_pid = ${owner.pid}
            AND owner_nonce = ${owner.nonce}
            AND claim_host_id IS NULL
          RETURNING run_id
        `
          if (dropped.length > 0) return
        }
        yield* sql`
        UPDATE flows_consensus_leases
        SET claim_host_id = NULL, claim_pid = NULL, claim_nonce = NULL, claimed_at_ms = NULL
        WHERE run_id = ${runId}
          AND claim_host_id = ${owner.hostId}
          AND claim_pid = ${owner.pid}
          AND claim_nonce = ${owner.nonce}
          AND ${claimedAtMs === undefined ? sql`TRUE` : sql`claimed_at_ms = ${claimedAtMs}`}
      `
        // A supplied grant releases that claim alone: the caller may also be
        // the recorded owner, whose lease outlives the claim it dropped.
        if (claimedAtMs === undefined) {
          yield* sql`
          UPDATE flows_consensus_leases
          SET owner_host_id = NULL, owner_pid = NULL, owner_nonce = NULL,
            granted_at_ms = NULL, heartbeat_at_ms = NULL
          WHERE run_id = ${runId}
            AND owner_host_id = ${owner.hostId}
            AND owner_pid = ${owner.pid}
            AND owner_nonce = ${owner.nonce}
        `
        }
        yield* prune(runId)
      })
    )
  )

  const steal: Service["steal"] = Effect.fn("Consensus.steal")((
    runId: string,
    claimant: OwnerId,
    nowMs: number,
    evidence: LivenessEvidence
  ) =>
    Effect.suspend((): Effect.Effect<ClaimOutcome, ConsensusError> => {
      if (!matchesEvidence(evidence.expectedOwner, claimant, nowMs, evidence)) {
        return Effect.succeed(rejected("evidence_invalid"))
      }
      return write(
        runId,
        Effect.gen(function*() {
          const rows = yield* sql<{ readonly run_id: string }>`
          UPDATE flows_consensus_leases
          SET
            claim_host_id = ${claimant.hostId},
            claim_pid = ${claimant.pid},
            claim_nonce = ${claimant.nonce},
            claimed_at_ms = ${nowMs}
          WHERE run_id = ${runId}
            AND owner_host_id = ${evidence.expectedOwner.hostId}
            AND owner_pid = ${evidence.expectedOwner.pid}
            AND owner_nonce = ${evidence.expectedOwner.nonce}
            AND ${provesDeath(evidence, claimant) ? sql`TRUE` : sql`heartbeat_at_ms < ${nowMs - staleAfterMs}`}
            AND claim_host_id IS NULL
          RETURNING run_id
        `
          if (rows.length > 0) return claimed(nowMs)
          const lease = (yield* leaseOf(runId))[0]
          if (lease !== undefined && lease.claim_host_id !== null) return rejected("already_claimed")
          if (
            lease === undefined ||
            lease.owner_host_id !== evidence.expectedOwner.hostId ||
            Number(lease.owner_pid) !== evidence.expectedOwner.pid ||
            lease.owner_nonce !== evidence.expectedOwner.nonce
          ) {
            // A run nobody owns, or one owned by somebody else, has no owner
            // this evidence could disprove.
            return rejected("evidence_invalid")
          }
          return rejected("owner_live")
        })
      )
    })
  )

  const recover: Service["recover"] = Effect.fn("Consensus.recover")((
    runId: string,
    staleClaimant: OwnerId,
    grantedAtMs: number,
    observer: OwnerId,
    nowMs: number,
    evidence: LivenessEvidence
  ) =>
    Effect.suspend((): Effect.Effect<RecoverOutcome, ConsensusError> => {
      if (!matchesEvidence(staleClaimant, observer, nowMs, evidence)) {
        return Effect.succeed(rejected("evidence_invalid"))
      }
      return write(
        runId,
        Effect.gen(function*() {
          const rows = yield* sql<{ readonly run_id: string }>`
          UPDATE flows_consensus_leases
          SET claim_host_id = NULL, claim_pid = NULL, claim_nonce = NULL, claimed_at_ms = NULL
          WHERE run_id = ${runId}
            AND claim_host_id = ${staleClaimant.hostId}
            AND claim_pid = ${staleClaimant.pid}
            AND claim_nonce = ${staleClaimant.nonce}
            AND claimed_at_ms = ${grantedAtMs}
            AND ${provesDeath(evidence, observer) ? sql`TRUE` : sql`claimed_at_ms < ${nowMs - staleAfterMs}`}
          RETURNING run_id
        `
          if (rows.length > 0) {
            yield* prune(runId)
            return recovered
          }
          const matches = yield* sql<{ readonly run_id: string }>`
          SELECT run_id FROM flows_consensus_leases
          WHERE run_id = ${runId}
            AND claim_host_id = ${staleClaimant.hostId}
            AND claim_pid = ${staleClaimant.pid}
            AND claim_nonce = ${staleClaimant.nonce}
            AND claimed_at_ms = ${grantedAtMs}
        `
          // The exact claim survived the compare-and-swap only because it is
          // not yet stale; anything else means the claim moved on.
          return matches.length > 0 ? rejected("claim_fresh") : rejected("claim_changed")
        })
      )
    })
  )

  const guard: Service["guard"] = Effect.fn("Consensus.guard")((runId: string, owner: OwnerId) =>
    reading(
      runId,
      Effect.gen(function*() {
        const held = yield* sql<{ readonly ok: number }>`
        SELECT 1 AS ok FROM flows_consensus_leases
        WHERE run_id = ${runId}
          AND owner_host_id = ${owner.hostId}
          AND owner_pid = ${owner.pid}
          AND owner_nonce = ${owner.nonce}
      `
        if (held.length === 0) {
          return yield* Effect.fail(fenceLost(runId, owner))
        }
      })
    )
  )

  const strategy = { claim, activate, heartbeat, reconfirm, release, steal, recover, guard }
  return Consensus.of({
    ...strategy,
    withPermit: (key, owner, isAlive, effect) =>
      resourcePermit(
        { ...strategy, acquire },
        () =>
          sql<
            LeaseRow & {
              readonly granted_at_ms: number | null
              readonly heartbeat_at_ms: number | null
              readonly claimed_at_ms: number | null
            }
          >`
        SELECT * FROM flows_consensus_leases WHERE run_id = ${key}
      `.pipe(
            Effect.map((rows) => {
              const row = rows[0]
              if (row === undefined) return undefined
              return {
                owner: row.owner_host_id === null ? undefined : {
                  id: { hostId: row.owner_host_id, pid: Number(row.owner_pid), nonce: row.owner_nonce! },
                  grantedAtMs: Number(row.granted_at_ms),
                  heartbeatAtMs: Number(row.heartbeat_at_ms)
                },
                claim: row.claim_host_id === null ? undefined : {
                  id: { hostId: row.claim_host_id, pid: Number(row.claim_pid), nonce: row.claim_nonce! },
                  claimedAtMs: Number(row.claimed_at_ms)
                }
              }
            }),
            Effect.mapError(strategyError)
          ),
        key,
        owner,
        isAlive,
        effect
      )
  })
})

/**
 * Provides the database-backed strategy.
 *
 * @since 1.0.0
 * @category layers
 */
export const layer: Layer.Layer<Consensus, never, DurableWriter | SqlClient.SqlClient> = Layer.effect(Consensus, make)
