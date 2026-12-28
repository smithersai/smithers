/**
 * SQLite-backed trigger store.
 *
 * @see packages/smithers/agent/triggers/docs/api.md
 *
 * @since 0.1.0
 */

import * as Dialect from "@smthrs/database/Dialect"
import { affectedRows, DurableWriter } from "@smthrs/database/DurableWriter"
import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import * as SqlClient from "effect/sql/SqlClient"
import * as ClaimDecision from "./ClaimDecision.ts"
import * as AttemptId from "./internal/AttemptId.ts"
import * as Migrations from "./migrations/index.ts"
import * as Overlap from "./Overlap.ts"
import * as Schedule from "./Schedule.ts"
import * as Trigger from "./Trigger.ts"
import { fromSchemaError, TriggerError } from "./TriggerError.ts"
import {
  type ClaimFire,
  type FireRecord,
  type Heartbeat,
  historyLimit,
  historyPage,
  isReservation,
  type Listed,
  type Outcome,
  pruneCutoff,
  type Registered,
  reservationId,
  reservationOccurrence,
  reservationPrefix,
  resultRefusal,
  type Service,
  TriggerStore
} from "./TriggerStore.ts"

interface Row {
  readonly trigger_id: string
  readonly flow_id: string
  readonly input_json: string
  readonly cron: string
  readonly timezone: string | null
  readonly overlap: string
  readonly catch_up: string
  readonly max_catch_up: number
  readonly enabled: number
  readonly revision: number
  readonly last_fired_at_ms: number | null
  readonly registered_at_ms: number | null
  readonly resumed_at_ms: number | null
  readonly active_run_id: string | null
  readonly pending_at_ms: number | null
}

interface FireRow {
  readonly trigger_id: string
  readonly occurrence_at_ms: number
  readonly outcome: Outcome | null
  readonly run_id: string | null
  readonly error: string | null
}

const fireRecord = (row: FireRow): FireRecord => ({
  triggerId: row.trigger_id,
  occurrence: row.occurrence_at_ms,
  outcome: row.outcome,
  ...(row.run_id === null ? {} : { runId: row.run_id }),
  ...(row.error === null ? {} : { error: row.error })
})

interface ClaimRow {
  readonly enabled: number
  readonly revision: number
  readonly overlap: Registered["overlap"]
  readonly active_run_id: string | null
  readonly active_claimed_at_ms: number | null
  readonly pending_at_ms: number | null
}

const storeError = (message: string, cause?: unknown) =>
  new TriggerError({
    code: "store",
    message,
    ...(cause === undefined ? {} : { cause })
  })

const unknownTrigger = (triggerId: string) =>
  new TriggerError({ code: "unknown_trigger", message: `unknown trigger ${triggerId}` })

// A stored row is decoded through the same schema `register` accepts, plus the
// store-owned fields, rather than cast. The table's CHECKs cover the policy
// literals but not the catch-up bound or the non-empty strings, and a row
// anyone rewrote must not reach the scheduler as a declaration `register`
// would have refused.
const StoredDeclaration = Schema.Struct({
  ...Trigger.Trigger.fields,
  revision: Schema.Int,
  lastFiredAt: Schema.optional(Schema.Number),
  registeredAt: Schema.optional(Schema.Number),
  resumedAt: Schema.optional(Schema.Number)
})
const decodeDeclaration = Schema.decodeUnknownSync(StoredDeclaration)

const declaration = (row: Row): Registered =>
  decodeDeclaration({
    id: row.trigger_id,
    flowId: row.flow_id,
    input: JSON.parse(row.input_json),
    cron: row.cron,
    ...(row.timezone === null ? {} : { timezone: row.timezone }),
    overlap: row.overlap,
    catchUp: row.catch_up,
    maxCatchUp: row.max_catch_up,
    enabled: row.enabled === 1,
    revision: row.revision,
    ...(row.last_fired_at_ms === null ? {} : { lastFiredAt: row.last_fired_at_ms }),
    ...(row.registered_at_ms === null ? {} : { registeredAt: row.registered_at_ms }),
    ...(row.resumed_at_ms === null ? {} : { resumedAt: row.resumed_at_ms })
  })

// The offending id belongs in the message: a store failure that only says a
// row would not decode leaves an operator grepping a shared database for it.
const decodeFailure = (row: Row, cause: unknown) => storeError(`could not decode trigger row ${row.trigger_id}`, cause)

const decode = (row: Row): Effect.Effect<Registered, TriggerError> =>
  Effect.try({ try: () => declaration(row), catch: (cause) => decodeFailure(row, cause) })

// A listing decodes row by row. One corrupt `input_json` used to fail the
// whole read, and because a scheduler tick lists every trigger before it
// isolates them, that one row stopped every healthy schedule in the store.
const listedRow = (row: Row): Listed => ({
  triggerId: row.trigger_id,
  trigger: Result.try({ try: () => declaration(row), catch: (cause) => decodeFailure(row, cause) }),
  ...(row.active_run_id === null ? {} : { activeRunId: row.active_run_id }),
  ...(row.pending_at_ms === null ? {} : { pendingAt: row.pending_at_ms })
})

/**
 * Builds a {@link TriggerStore.Service} over the ambient SQL client, with
 * every write going through the durable writer.
 *
 * @category constructors
 * @since 0.1.0
 */
export const make: Effect.Effect<
  Service,
  TriggerError,
  DurableWriter | SqlClient.SqlClient
> = Effect.gen(function*() {
  const sql = yield* Effect.service(SqlClient.SqlClient)
  const writer = yield* DurableWriter
  const attemptId = yield* AttemptId.make
  // Effect 4.1 reports migration failures in the typed error channel.
  yield* Migrations.run.pipe(Effect.mapError((cause) => storeError("could not run trigger migrations", cause)))
  // A failure the store itself typed already says which refusal it is, so it
  // travels out unchanged. Re-wrapping it turned `unknown trigger x` into the
  // generic write failure and erased the one code a caller could branch on.
  const asTriggerError = (message: string) => (cause: unknown): TriggerError =>
    cause instanceof TriggerError ? cause : storeError(message, cause)
  const read = <A>(effect: Effect.Effect<A, unknown>): Effect.Effect<A, TriggerError> =>
    effect.pipe(Effect.mapError(asTriggerError("trigger store read failed")))
  const write = <A>(effect: Effect.Effect<A, unknown>): Effect.Effect<A, TriggerError> =>
    writer.write(effect).pipe(Effect.mapError(asTriggerError("trigger store write failed")))
  const requireTrigger = (triggerId: string) =>
    sql<{ readonly trigger_id: string }>`SELECT trigger_id FROM flows_triggers WHERE trigger_id = ${triggerId}`.pipe(
      Effect.flatMap((rows) => rows[0] === undefined ? Effect.fail(unknownTrigger(triggerId)) : Effect.void)
    )
  const get: Service["get"] = (triggerId) =>
    read(sql<Row>`SELECT * FROM flows_triggers WHERE trigger_id = ${triggerId}`).pipe(
      Effect.flatMap((rows) =>
        rows[0] === undefined ? Effect.succeed(Option.none()) : decode(rows[0]).pipe(Effect.map(Option.some))
      )
    )
  // A re-arm keeps the newer of two occurrences, and the one it drops will
  // never run. See `ClaimDecision.displaced`.
  const settleDisplaced = (triggerId: string, occurrence: number | undefined) =>
    occurrence === undefined ? Effect.void : sql`UPDATE flows_trigger_fires SET outcome = 'skipped'
      WHERE trigger_id = ${triggerId} AND occurrence_at_ms = ${occurrence}
        AND (outcome IS NULL OR outcome = 'buffered')`.pipe(Effect.asVoid)
  const fireSnapshot = (
    row: { readonly outcome: string | null; readonly run_id: string | null } | undefined
  ): ClaimDecision.Fire | undefined =>
    row === undefined ? undefined : {
      outcome: row.outcome as Outcome | null,
      ...(row.run_id === null ? {} : { runId: row.run_id })
    }
  // A supersede reservation remembers the prior run. It can finish before
  // the reservation is reclaimed, so read its live status in the same snapshot.
  const reservationFire = (triggerId: string, occurrence: number) =>
    sql<{ readonly outcome: string | null; readonly run_id: string | null }>`
      SELECT f.outcome, CASE WHEN EXISTS (
        SELECT 1 FROM flows_trigger_fires p
        WHERE p.trigger_id = f.trigger_id AND p.run_id = f.run_id AND p.outcome = 'launched'
      ) THEN f.run_id END AS run_id
      FROM flows_trigger_fires f
      WHERE f.trigger_id = ${triggerId} AND f.occurrence_at_ms = ${occurrence}
        AND (f.outcome IS NULL OR f.outcome = 'buffered')
    `
  const claimInTransaction = (
    fire: ClaimFire,
    claimedAt: number,
    suppliedRow?: ClaimRow
  ) =>
    Effect.gen(function*() {
      // The declaration is read first and inside the transaction, so the
      // policy applied is the stored one and a caller holding a snapshot from
      // before an edit is refused rather than obeyed.
      const row = suppliedRow ?? (yield* sql<ClaimRow>`
        SELECT enabled, revision, overlap, active_run_id, active_claimed_at_ms, pending_at_ms
        FROM flows_triggers WHERE trigger_id = ${fire.triggerId}
      `)[0]
      if (row === undefined) return yield* Effect.fail(unknownTrigger(fire.triggerId))
      const activeRunId = row.active_run_id ?? undefined
      // The fences run before the insert below, so a refused claim leaves no
      // ledger row behind.
      const refusal = ClaimDecision.refuse({ enabled: row.enabled === 1, revision: row.revision }, fire)
      if (refusal !== undefined) return yield* Effect.fail(refusal)
      const insertResult = yield* sql`
        INSERT INTO flows_trigger_fires (trigger_id, occurrence_at_ms)
        VALUES (${fire.triggerId}, ${fire.occurrence})
        ON CONFLICT (trigger_id, occurrence_at_ms) DO NOTHING
      `.raw
      const inserted = yield* affectedRows(insertResult)
      const existing = inserted === 0
        ? yield* sql<{ readonly outcome: string | null; readonly run_id: string | null }>`
          SELECT outcome, run_id FROM flows_trigger_fires
          WHERE trigger_id = ${fire.triggerId} AND occurrence_at_ms = ${fire.occurrence}
        `
        : []
      // Both the expired-reservation reclaim and the supersede predecessor
      // lookup read the row the reservation holds, so one read serves both.
      const activeOccurrence = activeRunId !== undefined && isReservation(activeRunId)
        ? reservationOccurrence(activeRunId)
        : undefined
      const active = activeOccurrence === undefined ? [] : yield* reservationFire(fire.triggerId, activeOccurrence)
      const existingFire = fireSnapshot(existing[0])
      const activeFire = fireSnapshot(active[0])
      const decision = ClaimDecision.decideFenced({
        fire,
        claimedAt,
        reservationId: reservationId(fire.triggerId, fire.occurrence, yield* attemptId),
        snapshot: {
          revision: row.revision,
          enabled: row.enabled === 1,
          overlap: row.overlap,
          ...(activeRunId === undefined ? {} : { activeRunId }),
          ...(row.active_claimed_at_ms === null ? {} : { activeClaimedAt: row.active_claimed_at_ms }),
          ...(row.pending_at_ms === null ? {} : { pending: row.pending_at_ms }),
          ...(existingFire === undefined ? {} : { existingFire }),
          ...(activeFire === undefined ? {} : { activeFire })
        }
      })
      for (const write of decision.writes) {
        switch (write._tag) {
          case "SetOutcome": {
            yield* write.whileOpen
              ? sql`UPDATE flows_trigger_fires SET outcome = ${write.outcome}
                WHERE trigger_id = ${fire.triggerId} AND occurrence_at_ms = ${write.occurrence}
                  AND (outcome IS NULL OR outcome = 'buffered')`
              : sql`UPDATE flows_trigger_fires SET outcome = ${write.outcome}
                WHERE trigger_id = ${fire.triggerId} AND occurrence_at_ms = ${write.occurrence}`
            break
          }
          case "SetRunId": {
            yield* sql`UPDATE flows_trigger_fires SET run_id = ${write.runId}
              WHERE trigger_id = ${fire.triggerId} AND occurrence_at_ms = ${write.occurrence}`
            break
          }
          case "ReleaseReservation": {
            yield* sql`UPDATE flows_triggers
              SET active_run_id = ${write.activeRunId ?? null}, active_claimed_at_ms = NULL,
                pending_at_ms = ${write.pending ?? null}
              WHERE trigger_id = ${fire.triggerId} AND active_run_id = ${write.expected}`
            break
          }
          case "AdvanceCursor": {
            yield* sql`UPDATE flows_triggers
              SET last_fired_at_ms = ${
              Dialect.greatest(sql)
            }(COALESCE(last_fired_at_ms, ${write.occurrence}), ${write.occurrence})
              WHERE trigger_id = ${fire.triggerId}`
            break
          }
          case "SetPending": {
            yield* sql`UPDATE flows_triggers SET pending_at_ms = ${write.occurrence}
              WHERE trigger_id = ${fire.triggerId}`
            break
          }
          case "Reserve": {
            yield* sql`UPDATE flows_triggers
              SET active_run_id = ${write.reservationId}, active_claimed_at_ms = ${write.claimedAt}
              WHERE trigger_id = ${fire.triggerId}`
            break
          }
        }
      }
      return decision.claim
    })

  return {
    register: (trigger) => {
      const decoded = Schema.decodeUnknownResult(Trigger.Trigger)(trigger)
      if (Result.isFailure(decoded)) {
        return Effect.fail(
          fromSchemaError("invalid_trigger", "Trigger declaration is invalid", decoded.failure)
        )
      }
      const snapshot = decoded.success
      let input: string | undefined
      try {
        input = JSON.stringify(snapshot.input)
      } catch (cause) {
        return Effect.fail(storeError("trigger input is not JSON-serializable", cause))
      }
      // Schema.Json checks enumerable properties, so a non-enumerable
      // `toJSON` method can still serialize an object as `undefined`.
      if (input === undefined) {
        return Effect.fail(
          new TriggerError({
            code: "invalid_trigger",
            message: "trigger input has no JSON representation",
            path: "input"
          })
        )
      }
      // Registration is the last point where an unsatisfiable expression can
      // still be refused. The decoded declaration and its input string were
      // already copied at the call boundary, before this lazy work begins.
      // The first registration instant is kept across re-registrations: it is
      // the durable baseline catch-up starts from until the trigger fires. A
      // row written before the column existed takes this registration's.
      return Effect.suspend(() =>
        Schedule.validate(snapshot).pipe(
          Effect.andThen(Clock.currentTimeMillis),
          Effect.flatMap((registeredAt) =>
            write(sql`
              INSERT INTO flows_triggers (trigger_id, flow_id, input_json, cron, timezone, overlap, catch_up, max_catch_up, enabled, revision, registered_at_ms)
              VALUES (${snapshot.id}, ${snapshot.flowId}, ${input}, ${snapshot.cron}, ${
              snapshot.timezone ?? null
            }, ${snapshot.overlap}, ${snapshot.catchUp}, ${snapshot.maxCatchUp}, ${
              snapshot.enabled ? 1 : 0
            }, 1, ${registeredAt})
              ON CONFLICT (trigger_id) DO UPDATE SET flow_id = excluded.flow_id, input_json = excluded.input_json, cron = excluded.cron,
                timezone = excluded.timezone, overlap = excluded.overlap, catch_up = excluded.catch_up, max_catch_up = excluded.max_catch_up,
                enabled = excluded.enabled, revision = flows_triggers.revision + 1,
                registered_at_ms = COALESCE(flows_triggers.registered_at_ms, excluded.registered_at_ms),
                resumed_at_ms = CASE WHEN flows_triggers.enabled = 0 AND excluded.enabled = 1
                  THEN excluded.registered_at_ms ELSE flows_triggers.resumed_at_ms END
            `.pipe(
              Effect.flatMap(() => get(snapshot.id)),
              Effect.flatMap((registered) =>
                Option.isSome(registered)
                  ? Effect.succeed(registered.value)
                  : Effect.fail(storeError("registered trigger disappeared"))
              )
            ))
          )
        )
      )
    },
    get,
    list: () =>
      read(sql<Row>`SELECT * FROM flows_triggers ORDER BY trigger_id`).pipe(
        Effect.map((rows) => rows.map(listedRow))
      ),
    listEnabled: () =>
      read(sql<Row>`SELECT * FROM flows_triggers WHERE enabled = 1 ORDER BY trigger_id`).pipe(
        Effect.flatMap((rows) => Effect.all(rows.map(decode)))
      ),
    claimFire: (fire) =>
      Effect.gen(function*() {
        const claimedAt = yield* Clock.currentTimeMillis
        return yield* write(claimInTransaction(fire, claimedAt))
      }),
    claimPending: (fire) =>
      Effect.gen(function*() {
        const claimedAt = yield* Clock.currentTimeMillis
        return yield* write(Effect.gen(function*() {
          const rows = yield* sql<ClaimRow>`
            SELECT enabled, revision, overlap, active_run_id, active_claimed_at_ms, pending_at_ms
            FROM flows_triggers WHERE trigger_id = ${fire.triggerId}
          `
          const row = rows[0]
          if (row === undefined) return yield* Effect.fail(unknownTrigger(fire.triggerId))
          if (row.pending_at_ms === null) return Option.none()
          const occurrence = row.pending_at_ms
          const claim = yield* claimInTransaction(
            {
              triggerId: fire.triggerId,
              occurrence,
              expectedRevision: fire.expectedRevision,
              resumeBuffered: true
            },
            claimedAt,
            row
          )
          if (claim.claimed && claim.action !== "buffer") {
            // Lease recovery may have re-armed a different occurrence.
            yield* sql`UPDATE flows_triggers SET pending_at_ms = NULL
              WHERE trigger_id = ${fire.triggerId} AND pending_at_ms = ${occurrence}`
          }
          return Option.some({ occurrence, claim })
        }))
      }),
    recordResult: (result) =>
      write(
        Effect.gen(function*() {
          yield* requireTrigger(result.triggerId)
          const rows = yield* sql<FireRow>`SELECT * FROM flows_trigger_fires
            WHERE trigger_id = ${result.triggerId} AND occurrence_at_ms = ${result.occurrence}`
          const held = yield* sql<{ readonly active_run_id: string | null }>`
            SELECT active_run_id FROM flows_triggers WHERE trigger_id = ${result.triggerId}`
          const existing = rows[0] === undefined ? undefined : fireRecord(rows[0])
          const active = held[0]!.active_run_id ?? undefined
          const refusal = resultRefusal(result, existing, active)
          if (refusal !== undefined) return yield* Effect.fail(refusal)
          if (result.outcome !== "launched" && existing?.outcome === result.outcome) return
          const resultOwner = (existing?.outcome === "launched"
            ? existing.runId
            : result.reservationId ?? result.runId ?? active) ?? null
          // Preserve a launched run on unqualified settlement, but never
          // expose a pre-launch ownership token as a runtime run identity.
          const runId = result.runId ?? (existing?.outcome === "launched" ? existing.runId : undefined)
          yield* sql`UPDATE flows_trigger_fires
            SET outcome = ${result.outcome},
                run_id = ${runId === undefined || isReservation(runId) ? null : runId},
                error = ${result.error ?? null}
            WHERE trigger_id = ${result.triggerId} AND occurrence_at_ms = ${result.occurrence}`
          // `last_fired_at_ms` is the cursor catch-up resumes from, so it only
          // ever moves forward. An older run settling after a newer occurrence
          // was skipped used to drag it backwards and replay settled work.
          if (result.outcome === "launched") {
            yield* sql`UPDATE flows_triggers
              SET last_fired_at_ms = ${
              Dialect.greatest(sql)
            }(COALESCE(last_fired_at_ms, ${result.occurrence}), ${result.occurrence}),
                active_run_id = ${result.runId},
                active_claimed_at_ms = NULL
              WHERE trigger_id = ${result.triggerId} AND active_run_id = ${result.reservationId}`
            return
          }
          yield* sql`UPDATE flows_triggers
            SET last_fired_at_ms = ${
            Dialect.greatest(sql)
          }(COALESCE(last_fired_at_ms, ${result.occurrence}), ${result.occurrence}),
              active_run_id = CASE
                WHEN active_run_id = ${resultOwner} THEN NULL
                ELSE active_run_id
              END,
              active_claimed_at_ms = CASE
                WHEN active_run_id = ${resultOwner} THEN NULL
                ELSE active_claimed_at_ms
              END
            WHERE trigger_id = ${result.triggerId}`
        })
      ).pipe(
        Effect.asVoid
      ),
    restorePending: (fire) =>
      write(Effect.gen(function*() {
        yield* requireTrigger(fire.triggerId)
        const rows = yield* sql<{ readonly pending_at_ms: number | null; readonly run_id: string | null }>`
        SELECT t.pending_at_ms, f.run_id FROM flows_triggers t JOIN flows_trigger_fires f
          ON f.trigger_id = t.trigger_id
        WHERE t.trigger_id = ${fire.triggerId} AND t.active_run_id = ${fire.reservationId}
          AND f.occurrence_at_ms = ${fire.occurrence} AND (f.outcome IS NULL OR f.outcome = 'buffered')`
        const row = rows[0]
        if (row === undefined || reservationOccurrence(fire.reservationId) !== fire.occurrence) {
          return yield* Effect.fail(
            new TriggerError({ code: "stale_owner", message: "pending restoration no longer owns reservation" })
          )
        }
        const pending = Overlap.pendingAfter({
          running: false,
          pending: row.pending_at_ms ?? undefined,
          due: fire.occurrence
        })
        yield* settleDisplaced(fire.triggerId, ClaimDecision.displaced(row.pending_at_ms ?? undefined, fire.occurrence))
        const predecessors = row.run_id === null || isReservation(row.run_id) ?
          [] :
          yield* sql<{ readonly run_id: string }>`
        SELECT run_id FROM flows_trigger_fires
        WHERE trigger_id = ${fire.triggerId} AND run_id = ${row.run_id} AND outcome = 'launched'`
        const predecessor = predecessors[0]?.run_id ?? null
        yield* sql`UPDATE flows_triggers
        SET pending_at_ms = ${pending}, active_run_id = ${predecessor}, active_claimed_at_ms = NULL
        WHERE trigger_id = ${fire.triggerId} AND active_run_id = ${fire.reservationId}`
      })).pipe(Effect.asVoid),
    setPending: (fire) =>
      write(Effect.gen(function*() {
        const rows = yield* sql<{ readonly pending_at_ms: number | null }>`
          SELECT pending_at_ms FROM flows_triggers WHERE trigger_id = ${fire.triggerId}
        `
        const row = rows[0]
        if (row === undefined) return yield* Effect.fail(unknownTrigger(fire.triggerId))
        const pending = Overlap.pendingAfter({
          running: true,
          pending: row.pending_at_ms ?? undefined,
          due: fire.occurrence
        })
        yield* settleDisplaced(fire.triggerId, ClaimDecision.displaced(row.pending_at_ms ?? undefined, fire.occurrence))
        yield* sql`UPDATE flows_triggers SET pending_at_ms = ${pending} WHERE trigger_id = ${fire.triggerId}`
      })).pipe(Effect.asVoid),
    activeRun: (triggerId) =>
      Effect.gen(function*() {
        const now = yield* Clock.currentTimeMillis
        return yield* write(Effect.gen(function*() {
          const rows = yield* sql<{
            readonly active_run_id: string | null
            readonly active_claimed_at_ms: number | null
            readonly pending_at_ms: number | null
          }>`SELECT active_run_id, active_claimed_at_ms, pending_at_ms
            FROM flows_triggers WHERE trigger_id = ${triggerId}`
          const row = rows[0]
          if (row === undefined) return yield* Effect.fail(unknownTrigger(triggerId))
          const activeRunId = row.active_run_id ?? undefined
          const occurrence = activeRunId !== undefined && isReservation(activeRunId)
            ? reservationOccurrence(activeRunId)
            : undefined
          const unfinished = occurrence === undefined ? [] : yield* reservationFire(triggerId, occurrence)
          const unfinishedFire = fireSnapshot(unfinished[0])
          const lease = ClaimDecision.lease({
            now,
            ...(activeRunId === undefined ? {} : { activeRunId }),
            ...(row.active_claimed_at_ms === null ? {} : { activeClaimedAt: row.active_claimed_at_ms }),
            ...(row.pending_at_ms === null ? {} : { pending: row.pending_at_ms }),
            ...(unfinishedFire === undefined ? {} : { unfinished: unfinishedFire })
          })
          if (lease._tag === "Idle") return Option.none()
          if (lease._tag === "Held") return Option.some(lease.runId)
          yield* lease.pending === undefined
            ? sql`UPDATE flows_triggers SET active_run_id = NULL, active_claimed_at_ms = NULL
              WHERE trigger_id = ${triggerId} AND active_run_id = ${lease.expected}`
            : sql`UPDATE flows_triggers
              SET active_run_id = ${lease.recovered ?? null}, active_claimed_at_ms = NULL,
                pending_at_ms = ${lease.pending}
              WHERE trigger_id = ${triggerId} AND active_run_id = ${lease.expected}`
          yield* settleDisplaced(triggerId, lease.displaced)
          return lease.recovered === undefined ? Option.none() : Option.some(lease.recovered)
        }))
      }),
    activeOccurrence: (triggerId, runId) =>
      read(Effect.gen(function*() {
        yield* requireTrigger(triggerId)
        const reserved = reservationOccurrence(runId)
        if (reserved !== undefined) return Option.some(reserved)
        if (isReservation(runId)) return Option.none()
        const rows = yield* sql<{ readonly occurrence_at_ms: number }>`
          SELECT occurrence_at_ms FROM flows_trigger_fires
          WHERE trigger_id = ${triggerId} AND run_id = ${runId} AND outcome = 'launched'
          ORDER BY occurrence_at_ms DESC LIMIT 1
        `
        return rows[0] === undefined ? Option.none() : Option.some(rows[0].occurrence_at_ms)
      })),
    clearActive: (triggerId, runId) =>
      write(sql`UPDATE flows_triggers SET active_run_id = NULL, active_claimed_at_ms = NULL
        WHERE trigger_id = ${triggerId} AND active_run_id = ${runId}`).pipe(
        Effect.asVoid
      ),
    history: (query = {}) =>
      historyLimit(query.limit).pipe(
        Effect.flatMap((limit) =>
          // One statement for every query shape: a null parameter disables
          // its predicate, and SQLite reads `LIMIT -1` as no limit. One row
          // past the limit is fetched so the page knows whether a next page
          // exists without a second count query.
          read(sql<FireRow>`
            SELECT trigger_id, occurrence_at_ms, outcome, run_id, error FROM flows_trigger_fires
            WHERE ${query.triggerId === undefined ? sql`1 = 1` : sql`trigger_id = ${query.triggerId}`}
              AND ${query.runId === undefined ? sql`1 = 1` : sql`run_id = ${query.runId}`}
              AND ${query.outcome === undefined ? sql`1 = 1` : sql`outcome = ${query.outcome}`}
              AND (${query.cursor === undefined ? 1 : 0} = 1
                OR occurrence_at_ms < ${query.cursor?.occurrence ?? null}
                OR (occurrence_at_ms = ${query.cursor?.occurrence ?? null} AND trigger_id < ${
            query.cursor?.triggerId ?? null
          }))
            ORDER BY occurrence_at_ms DESC, trigger_id DESC
            LIMIT ${limit === undefined ? (Dialect.isPostgres(sql) ? null : -1) : limit + 1}
          `).pipe(Effect.map((rows) => historyPage(rows.map(fireRecord), limit)))
        )
      ),
    pruneFires: ({ olderThan }) =>
      pruneCutoff(olderThan).pipe(
        Effect.flatMap((cutoff) =>
          // The trigger row names the state the scheduler still reads: the
          // buffered occurrence, the run on `active_run_id`, and the occurrence
          // a reservation there ends with. Every other row that is not a run
          // still launched is history, including a `buffered` or unsettled row
          // a newer occurrence replaced before such rows were settled.
          write(Effect.gen(function*() {
            const deleted = yield* sql`
              DELETE FROM flows_trigger_fires
              WHERE occurrence_at_ms < ${cutoff}
                AND (outcome IS NULL OR outcome <> 'launched')
                AND NOT EXISTS (
                  SELECT 1 FROM flows_triggers t
                  WHERE t.trigger_id = flows_trigger_fires.trigger_id
                    AND (t.pending_at_ms = flows_trigger_fires.occurrence_at_ms
                      OR t.active_run_id = flows_trigger_fires.run_id
                      OR (t.active_run_id LIKE ${`${reservationPrefix}%`}
                        AND t.active_run_id LIKE ${"%:"} || CAST(flows_trigger_fires.occurrence_at_ms AS TEXT)))
                )
            `.raw
            return yield* affectedRows(deleted)
          }))
        )
      ),
    inspect: (triggerId) =>
      read(sql<{ readonly active_run_id: string | null; readonly pending_at_ms: number | null }>`
        SELECT active_run_id, pending_at_ms FROM flows_triggers WHERE trigger_id = ${triggerId}
      `).pipe(
        Effect.flatMap((rows) => {
          const row = rows[0]
          if (row === undefined) return Effect.fail(unknownTrigger(triggerId))
          return Effect.succeed({
            ...(row.active_run_id === null ? {} : { activeRunId: row.active_run_id }),
            ...(row.pending_at_ms === null ? {} : { pendingAt: row.pending_at_ms })
          })
        })
      ),
    heartbeat: (host) =>
      Effect.flatMap(
        Clock.currentTimeMillis,
        (tickedAt) =>
          write(sql`INSERT INTO flows_scheduler_heartbeat (host, ticked_at_ms) VALUES (${host}, ${tickedAt})
          ON CONFLICT (host) DO UPDATE SET ticked_at_ms = excluded.ticked_at_ms`)
      ).pipe(Effect.asVoid),
    lastHeartbeat: () =>
      read(sql<{ readonly host: string; readonly ticked_at_ms: number }>`
        SELECT host, ticked_at_ms FROM flows_scheduler_heartbeat ORDER BY ticked_at_ms DESC, host ASC LIMIT 1
      `).pipe(
        Effect.map((rows) =>
          rows[0] === undefined
            ? Option.none<Heartbeat>()
            : Option.some({ host: rows[0].host, tickedAt: rows[0].ticked_at_ms })
        )
      )
  }
})

/**
 * Provides {@link TriggerStore.TriggerStore} backed by SQL.
 *
 * @category layers
 * @since 0.1.0
 */
export const layer: Layer.Layer<
  TriggerStore,
  TriggerError,
  DurableWriter | SqlClient.SqlClient
> = Layer.effect(TriggerStore)(make)
