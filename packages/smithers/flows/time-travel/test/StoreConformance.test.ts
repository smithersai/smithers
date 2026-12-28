import { describe, expect, it } from "@effect/vitest"
import * as Dialect from "@smthrs/database/Dialect"
import * as TestDatabase from "@smthrs/database/test/TestDatabase"
import * as EngineMigrations from "@smthrs/engine-store/Migrations"
import type { OwnerId } from "@smthrs/run-store/Ownership"
import * as RunStore from "@smthrs/run-store/RunStore"
import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Schema from "effect/Schema"
import * as SqlClient from "effect/sql/SqlClient"
import { TestClock } from "effect/testing"
import { forkCreatedEventType, type LineageEdge } from "../src/Frame.ts"
import * as MemoryTimeTravelStore from "../src/MemoryTimeTravelStore.ts"
import * as SqlTimeTravelStore from "../src/SqlTimeTravelStore.ts"
import { TimeTravelError } from "../src/TimeTravelError.ts"
import type * as TimeTravelStore from "../src/TimeTravelStore.ts"

const owner = { hostId: "owner-host", pid: 10, nonce: "owner-nonce" } as const
const stranger = { hostId: "stranger-host", pid: 11, nonce: "stranger-nonce" } as const
const frame = { lineageId: "run/root", seq: 1 } as const

const memorySeed = (
  extraEdges: ReadonlyArray<LineageEdge> = [],
  runOwners: ReadonlyMap<string, OwnerId> = new Map([["run", owner]])
) =>
  MemoryTimeTravelStore.make({
    records: [
      {
        runId: "run",
        seq: 0,
        eventId: "run-0",
        payload: { state: { version: 1, flowName: "Demo", payload: { at: 0 } } },
        eventType: "flows.engine.run-decision"
      },
      {
        runId: "run",
        seq: 1,
        eventId: "run-1",
        lineageId: "run/root",
        payload: { stepKeyDigest: "step", attempt: 1 },
        eventType: "flows.engine.attempt-started"
      },
      {
        runId: "run",
        seq: 2,
        eventId: "run-2",
        lineageId: "run/root",
        payload: {
          decision: "handed-off",
          nextExecutionId: "detached",
          state: { version: 1, flowName: "Demo", payload: { at: 2 } }
        },
        eventType: "flows.engine.run-decision"
      },
      { runId: "attached", seq: 0, eventId: "attached-0", payload: {} }
    ],
    edges: [
      { parentRunId: "run", parentSeq: 2, childRunId: "attached", kind: "child", attached: true },
      { parentRunId: "run", parentSeq: 2, childRunId: "detached", kind: "fork", attached: false },
      { parentRunId: "run", parentSeq: 2, childRunId: "detached", kind: "continuation", attached: false },
      ...extraEdges
    ],
    snapshots: [{ runId: "run", frame: { lineageId: "run/root", seq: 0 }, changeId: "change-0" }],
    runOwners
  })

const seedSql = (sql: SqlClient.SqlClient) =>
  Effect.gen(function*() {
    yield* sql`
      INSERT INTO flows_runs
        (run_id, status, created_at_ms, state_json, owner_host_id, owner_pid, owner_nonce, heartbeat_at_ms)
      VALUES (
        'run', 'running', 0,
        ${JSON.stringify({ version: 1, flowName: "Demo", payload: { at: 2 } })},
        ${owner.hostId}, ${owner.pid}, ${owner.nonce}, 0
      )
    `
    yield* sql`
      INSERT INTO flows_runs (run_id, status, created_at_ms, state_json)
      VALUES
        ('attached', 'completed', 0, ${JSON.stringify({ version: 1, flowName: "Demo", payload: {} })}),
        ('detached', 'suspended', 0, ${JSON.stringify({ version: 1, flowName: "Demo", payload: {} })})
    `
    const events = [
      {
        seq: 0,
        type: "flows.engine.run-decision",
        payload: { state: { version: 1, flowName: "Demo", payload: { at: 0 } } },
        meta: {}
      },
      {
        seq: 1,
        type: "flows.engine.attempt-started",
        payload: { stepKeyDigest: "step", attempt: 1 },
        meta: { lineageId: "run/root" }
      },
      {
        seq: 2,
        type: "flows.engine.run-decision",
        payload: {
          decision: "handed-off",
          nextExecutionId: "detached",
          state: { version: 1, flowName: "Demo", payload: { at: 2 } }
        },
        meta: { lineageId: "run/root" }
      }
    ] as const
    for (const event of events) {
      yield* sql`
        INSERT INTO flows_journal_events
          (run_id, seq, event_id, source_id, source_seq, emitted_at_ms,
           event_type, payload_json, meta_json)
        VALUES (
          'run', ${event.seq}, ${`run-${event.seq}`}, 'source', ${event.seq}, 0,
          ${event.type}, ${JSON.stringify(event.payload)}, ${JSON.stringify(event.meta)}
        )
      `
    }
    yield* sql`
      INSERT INTO flows_journal_events
        (run_id, seq, event_id, source_id, source_seq, emitted_at_ms,
         event_type, payload_json, meta_json)
      VALUES ('attached', 0, 'attached-0', 'source', 0, 0, 'test', '{}', '{}')
    `
    yield* sql`
      INSERT INTO flows_time_travel_edges
        (parent_run_id, parent_seq, child_run_id, kind, attached)
      VALUES
        ('run', 2, 'attached', 'child', 1),
        ('run', 2, 'detached', 'fork', 0)
    `
    yield* sql`
      INSERT INTO flows_time_travel_snapshots
        (run_id, lineage_id, seq, change_id, plan_digest)
      VALUES ('run', 'run/root', 0, 'change-0', NULL)
    `
  })

const normalizeEdges = (edges: ReadonlyArray<LineageEdge>) =>
  edges.map((edge) => ({ ...edge })).sort((left, right) => left.childRunId.localeCompare(right.childRunId))

const observe = (store: TimeTravelStore.Service) =>
  Effect.gen(function*() {
    const snapshot = yield* store.snapshotAt("run", frame)
    const state = yield* store.stateAt("run", frame)
    const attempts = yield* store.attemptsAt("run", frame)
    const descendants = yield* store.descendants("run", frame)
    const archivedBefore = yield* store.archivedAt("run", 2, 0)
    const refusal = yield* Effect.flip(store.archiveAndTruncate("run", frame, [], stranger))
    const archivedAfterRefusal = yield* store.archivedAt("run", 2, 0)
    yield* store.archiveAndTruncate("run", frame, [], owner)
    const archivedAfter = yield* store.archivedAt("run", 2, 0)
    return {
      snapshot,
      state,
      attempts,
      descendants: {
        attached: normalizeEdges(descendants.attached),
        detached: normalizeEdges(descendants.detached)
      },
      archivedBefore,
      refusal: { code: refusal.code, message: refusal.message },
      archivedAfterRefusal,
      archivedAfter
    }
  })

const withSql = <A>(
  body: (store: TimeTravelStore.Service, sql: SqlClient.SqlClient) => Effect.Effect<A, unknown>
) =>
  Effect.gen(function*() {
    yield* EngineMigrations.run
    const sql = yield* Effect.service(SqlClient.SqlClient)
    const store = yield* SqlTimeTravelStore.make
    return yield* body(store, sql)
  }).pipe(Effect.provide(TestDatabase.layer))

describe("TimeTravelStore conformance", () => {
  it.effect("preserves original event identities in copied and nested fork prefixes", () =>
    Effect.gen(function*() {
      const exercise = (store: TimeTravelStore.Service) =>
        Effect.gen(function*() {
          yield* store.createFork("run", frame, "fork-child")
          yield* store.createFork("fork-child", frame, "fork-grandchild")
        })
      const memory = memorySeed([], new Map())
      yield* exercise(memory)
      const memoryEvents = memory.state().records
        .filter((record) => record.runId === "fork-child" || record.runId === "fork-grandchild")
        .sort((a, b) => a.runId.localeCompare(b.runId) || a.seq - b.seq)
        .map((record) => ({ runId: record.runId, seq: record.seq, eventId: record.eventId }))
      const sqlEvents = yield* withSql((store, sql) =>
        Effect.gen(function*() {
          yield* seedSql(sql)
          yield* sql`UPDATE flows_runs SET status = 'suspended', owner_host_id = NULL,
          owner_pid = NULL, owner_nonce = NULL, heartbeat_at_ms = NULL WHERE run_id = 'run'`
          yield* exercise(store)
          return yield* sql<{ readonly runId: string; readonly seq: number; readonly eventId: string }>`
          SELECT run_id AS "runId", seq, event_id AS "eventId" FROM flows_journal_events
          WHERE run_id IN ('fork-child', 'fork-grandchild') ORDER BY run_id, seq
        `
        })
      )
      expect(memoryEvents).toEqual(sqlEvents)
      expect(memoryEvents).toEqual([
        { runId: "fork-child", seq: 0, eventId: "fork:fork-child:run-0" },
        { runId: "fork-child", seq: 1, eventId: "fork:fork-child:run-1" },
        { runId: "fork-child", seq: 2, eventId: "fork:fork-child:created" },
        { runId: "fork-grandchild", seq: 0, eventId: "fork:fork-grandchild:fork:fork-child:run-0" },
        { runId: "fork-grandchild", seq: 1, eventId: "fork:fork-grandchild:fork:fork-child:run-1" },
        { runId: "fork-grandchild", seq: 2, eventId: "fork:fork-grandchild:created" }
      ])
    }))

  for (const liveRunId of ["run", "ancestor"]) {
    it.effect(`returns the same live-parent refusal for ${liveRunId}`, () =>
      Effect.gen(function*() {
        const edge: LineageEdge = {
          parentRunId: "ancestor",
          parentSeq: 0,
          childRunId: "run",
          kind: "fork",
          attached: false
        }
        const memory = MemoryTimeTravelStore.make({ edges: [edge], liveRuns: new Set([liveRunId]) })
        const observeRefusal = (store: TimeTravelStore.Service) =>
          Effect.gen(function*() {
            const failure = yield* Effect.flip(store.createFork("run", frame, "refused-child"))
            return { code: failure.code, message: failure.message }
          })
        const memoryRefusal = yield* observeRefusal(memory)
        const sqlRefusal = yield* withSql((store, sql) =>
          Effect.gen(function*() {
            yield* seedSql(sql)
            yield* sql`INSERT INTO flows_runs (run_id, status, created_at_ms, state_json)
            VALUES ('ancestor', 'suspended', 0, '{}')`
            yield* sql`UPDATE flows_runs SET status = 'suspended', owner_host_id = NULL,
            owner_pid = NULL, owner_nonce = NULL, heartbeat_at_ms = NULL WHERE run_id = 'run'`
            yield* sql`UPDATE flows_runs SET status = 'running', owner_host_id = ${owner.hostId},
            owner_pid = ${owner.pid}, owner_nonce = ${owner.nonce}, heartbeat_at_ms = 0
            WHERE run_id = ${liveRunId}`
            yield* sql`INSERT INTO flows_time_travel_edges (parent_run_id, parent_seq, child_run_id, kind, attached)
            VALUES ('ancestor', 0, 'run', 'fork', 0)`
            return yield* observeRefusal(store)
          })
        )
        expect(memoryRefusal).toEqual(sqlRefusal)
        expect(memoryRefusal).toEqual({
          code: "live_parent",
          message: liveRunId === "run" ? "parent run is live" : "ancestor run ancestor is live"
        })
      }))
  }

  for (const backend of ["memory", "sqlite"] as const) {
    it.effect(`${backend} preserves the rewind prefix when an attached cycle points back to the run`, () =>
      Effect.gen(function*() {
        const backEdge: LineageEdge = {
          parentRunId: "attached",
          parentSeq: 0,
          childRunId: "run",
          kind: "continuation",
          attached: true
        }
        const exercise = (store: TimeTravelStore.Service) =>
          Effect.gen(function*() {
            const result = yield* store.archiveAndTruncate("run", frame, [], owner)
            return {
              archived: result.archived,
              orphaned: result.orphaned.map((edge) => edge.childRunId),
              prefixArchived: [yield* store.archivedAt("run", 0, 0), yield* store.archivedAt("run", 1, 0)],
              suffixArchived: yield* store.archivedAt("run", 2, 0),
              childArchived: yield* store.archivedAt("attached", 0, 0),
              snapshot: yield* store.snapshotAt("run", frame),
              attempts: yield* store.attemptsAt("run", frame)
            }
          })
        const memory = memorySeed([backEdge])
        const actual = backend === "memory"
          ? {
            result: yield* exercise(memory),
            survivors: memory.state().records.map((record) => record.eventId)
          }
          : yield* withSql((store, sql) =>
            Effect.gen(function*() {
              yield* seedSql(sql)
              yield* sql`
                INSERT INTO flows_time_travel_edges (parent_run_id, parent_seq, child_run_id, kind, attached)
                VALUES ('attached', 0, 'run', 'continuation', 1)
              `
              const result = yield* exercise(store)
              const rows = yield* sql<{ readonly event_id: string }>`
                SELECT event_id FROM flows_journal_events ORDER BY run_id, seq
              `
              return { result, survivors: rows.map((row) => row.event_id) }
            })
          )
        expect(actual).toEqual({
          result: {
            archived: 2,
            orphaned: ["detached"],
            prefixArchived: [false, false],
            suffixArchived: true,
            childArchived: true,
            snapshot: { runId: "run", frame: { lineageId: "run/root", seq: 0 }, changeId: "change-0" },
            attempts: [{ stepKeyDigest: "step", attempt: 1 }]
          },
          survivors: ["run-0", "run-1"]
        })
      }))
  }

  it.effect("answers frame reads, descendants, archive evidence, and owner fences identically", () =>
    Effect.gen(function*() {
      const memory = yield* observe(memorySeed())
      const sqlite = yield* withSql((store, sql) => seedSql(sql).pipe(Effect.andThen(observe(store))))

      expect(memory).toEqual(sqlite)
      expect(memory).toMatchObject({
        snapshot: { changeId: "change-0" },
        state: JSON.stringify({ version: 1, flowName: "Demo", payload: { at: 0 } }),
        attempts: [{ stepKeyDigest: "step", attempt: 1 }],
        descendants: {
          attached: [{ childRunId: "attached" }],
          detached: [{ childRunId: "detached" }]
        },
        archivedBefore: false,
        refusal: {
          code: "fence_lost",
          message: "run run is no longer owned by stranger-host:11:stranger-nonce"
        },
        archivedAfterRefusal: false,
        archivedAfter: true
      })
    }))

  it.effect("refuses a negative archive frame identically without changing history", () =>
    Effect.gen(function*() {
      const refuse = (store: TimeTravelStore.Service) =>
        Effect.gen(function*() {
          const before = yield* store.stateAt("run", { ...frame, seq: 2 })
          const exit = yield* Effect.exit(store.archiveAndTruncate("run", { ...frame, seq: -1 }, [], owner))
          return {
            failure: Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined,
            before,
            after: yield* store.stateAt("run", { ...frame, seq: 2 }),
            archived: [yield* store.archivedAt("run", 0, 0), yield* store.archivedAt("run", 2, 0)]
          }
        })
      const memory = memorySeed()
      const before = memory.state()
      const memoryResult = yield* refuse(memory)
      const sqlResult = yield* withSql((store, sql) => seedSql(sql).pipe(Effect.andThen(refuse(store))))
      for (const result of [memoryResult, sqlResult]) {
        expect(result.failure).toMatchObject({ code: "invalid", message: "invalid archive frame" })
        expect(result.after).toEqual(result.before)
        expect(result.archived).toEqual([false, false])
      }
      expect(memory.state()).toEqual(before)
    }))

  it.effect("refuses a run with no recorded owner identically without changing history", () =>
    Effect.gen(function*() {
      const refuse = (store: TimeTravelStore.Service) =>
        Effect.gen(function*() {
          const failure = yield* Effect.flip(store.archiveAndTruncate("run", frame, [], owner))
          return {
            failure: { code: failure.code, message: failure.message },
            archived: yield* store.archivedAt("run", 2, 0)
          }
        })
      const unowned = memorySeed([], new Map())
      const before = unowned.state()
      const memory = yield* refuse(unowned)
      const sqlite = yield* withSql((store, sql) =>
        Effect.gen(function*() {
          yield* seedSql(sql)
          yield* sql`
            UPDATE flows_runs
            SET status = 'suspended', owner_host_id = NULL, owner_pid = NULL, owner_nonce = NULL,
              heartbeat_at_ms = NULL
            WHERE run_id = 'run'
          `
          return yield* refuse(store)
        })
      )

      expect(memory).toEqual(sqlite)
      expect(memory).toEqual({
        failure: {
          code: "fence_lost",
          message: "run run is no longer owned by owner-host:10:owner-nonce"
        },
        archived: false
      })
      expect(unowned.state()).toEqual(before)
    }))

  // `stranger` differs from `owner` in all three fields, so it cannot tell
  // which comparisons the fence actually makes. Each of these differs in
  // exactly one, which is what pins hostId, pid, and nonce individually.
  for (
    const { field, rival } of [
      { field: "hostId", rival: { ...owner, hostId: "rival-host" } },
      { field: "pid", rival: { ...owner, pid: owner.pid + 1 } },
      { field: "nonce", rival: { ...owner, nonce: "rival-nonce" } }
    ]
  ) {
    it.effect(`refuses a parent fence differing only in ${field}`, () =>
      Effect.gen(function*() {
        const refuse = (store: TimeTravelStore.Service) =>
          Effect.gen(function*() {
            const failure = yield* Effect.flip(store.archiveAndTruncate("run", frame, [], rival))
            return {
              failure: { code: failure.code, message: failure.message },
              archived: yield* store.archivedAt("run", 2, 0)
            }
          })
        const memory = yield* refuse(memorySeed())
        const sqlite = yield* withSql((store, sql) => seedSql(sql).pipe(Effect.andThen(refuse(store))))

        expect(memory).toEqual(sqlite)
        expect(memory).toEqual({
          failure: {
            code: "fence_lost",
            message: `run run is no longer owned by ${rival.hostId}:${rival.pid}:${rival.nonce}`
          },
          archived: false
        })
      }))
  }

  it.effect("retains both generations after truncating, re-appending, and truncating", () =>
    Effect.gen(function*() {
      const zero = { ...frame, seq: 0 }
      const exercise = (store: TimeTravelStore.Service, append: (parent: string) => Effect.Effect<unknown, unknown>) =>
        Effect.gen(function*() {
          yield* append("original")
          const first = yield* store.archiveAndTruncate("run", zero, [], owner)
          yield* append("replacement")
          const second = yield* store.archiveAndTruncate("run", zero, [], owner)
          return [first.archived, second.archived]
        })
      const memory = MemoryTimeTravelStore.make({
        records: [{ runId: "run", seq: 0, eventId: "baseline", payload: {} }],
        runOwners: new Map([["run", owner]])
      })
      // Each generation re-appends a fork marker at the reused seq 1.
      const memoryCounts = yield* exercise(memory, (parent) =>
        Effect.sync(() =>
          memory.append({
            runId: "run",
            seq: 1,
            eventId: parent,
            eventType: forkCreatedEventType,
            payload: { parentRunId: parent }
          })
        ))
      const memoryArchive = memory.state().archived.map((record) => ({
        generation: record.generation,
        seq: record.seq,
        parent: (record.payload as { parentRunId: string }).parentRunId
      }))
      const sqlite = yield* withSql((store, sql) =>
        Effect.gen(function*() {
          yield* seedSql(sql)
          yield* sql`DELETE FROM flows_time_travel_edges`
          yield* sql`DELETE FROM flows_journal_events WHERE run_id = 'run' AND seq > 0`
          const counts = yield* exercise(store, (parent) =>
            sql`
            INSERT INTO flows_journal_events
              (run_id, seq, event_id, source_id, source_seq, emitted_at_ms, event_type, payload_json, meta_json)
            VALUES ('run', 1, ${parent}, 'source', 1, 0, ${forkCreatedEventType},
                    ${JSON.stringify({ parentRunId: parent })}, '{}')
          `)
          const archived = yield* sql<{ readonly generation: number; readonly seq: number; readonly parent: string }>`
            SELECT generation, seq, ${Dialect.jsonText(sql, sql`payload_json`, "$.parentRunId")} AS parent
            FROM flows_time_travel_archive WHERE run_id = 'run' ORDER BY generation, seq
          `
          return { counts, archived }
        })
      )
      expect(memoryCounts).toEqual([1, 1])
      expect(memoryArchive).toEqual([
        { generation: 0, seq: 1, parent: "original" },
        { generation: 1, seq: 1, parent: "replacement" }
      ])
      expect(sqlite).toEqual({ counts: memoryCounts, archived: memoryArchive })
    }))

  for (const backend of ["memory", "sqlite"] as const) {
    it.effect(`${backend} clears discarded snapshot anchors while retaining prefix and detached anchors`, () =>
      Effect.gen(function*() {
        const exercise = (store: TimeTravelStore.Service) =>
          Effect.gen(function*() {
            for (
              const snapshot of [
                { runId: "run", frame, changeId: "at-frame" },
                { runId: "run", frame: { ...frame, seq: 2 }, changeId: "discarded-future" },
                { runId: "run", frame: { lineageId: "other", seq: 2 }, changeId: "other-future" },
                { runId: "attached", frame: { ...frame, seq: 0 }, changeId: "child-future" },
                { runId: "detached", frame: { ...frame, seq: 0 }, changeId: "detached" }
              ]
            ) yield* store.recordSnapshot(snapshot)
            yield* store.archiveAndTruncate("run", frame, [], owner)
            // Replacement history anchors at 3, skipping the old anchor at 2.
            yield* store.recordSnapshot({ runId: "run", frame: { ...frame, seq: 3 }, changeId: "replacement" })
            return {
              parent: yield* store.snapshotAt("run", { ...frame, seq: 2 }),
              other: yield* store.snapshotAt("run", { lineageId: "other", seq: 2 }),
              child: yield* store.snapshotAt("attached", { ...frame, seq: 2 }),
              detached: yield* store.snapshotAt("detached", frame),
              replacement: yield* store.snapshotAt("run", { ...frame, seq: 3 })
            }
          })
        const expected = {
          parent: { runId: "run", frame, changeId: "at-frame" },
          other: undefined,
          child: undefined,
          detached: { runId: "detached", frame: { ...frame, seq: 0 }, changeId: "detached" },
          replacement: { runId: "run", frame: { ...frame, seq: 3 }, changeId: "replacement" }
        }
        const actual = backend === "memory"
          ? yield* exercise(memorySeed())
          : yield* withSql((store, sql) => seedSql(sql).pipe(Effect.andThen(exercise(store))))
        expect(actual).toEqual(expected)
      }))
  }

  for (const backend of ["memory", "sqlite"] as const) {
    it.effect(`${backend} records a batch in one write and reports the last anchor per lineage`, () =>
      Effect.gen(function*() {
        const exercise = (store: TimeTravelStore.Service) =>
          Effect.gen(function*() {
            const empty = yield* store.latestSnapshots("nobody")
            yield* store.recordSnapshots([])
            yield* store.recordSnapshots([
              { runId: "run", frame: { ...frame, seq: 0 }, changeId: "first" },
              {
                runId: "run",
                frame: { ...frame, seq: 4 },
                changeId: "root-4",
                operationId: "operation-4",
                planDigest: "plan-4"
              },
              { runId: "run", frame: { lineageId: "other", seq: 2 }, changeId: "other-2" },
              { runId: "run", frame: { lineageId: "other", seq: 3 }, changeId: "other-3" },
              { runId: "peer", frame: { ...frame, seq: 9 }, changeId: "peer" },
              // A later batch member at the same frame replaces the earlier one.
              { runId: "run", frame: { ...frame, seq: 0 }, changeId: "replaced" }
            ])
            return {
              empty,
              latest: yield* store.latestSnapshots("run"),
              replaced: yield* store.snapshotAt("run", { ...frame, seq: 0 }),
              withOperation: yield* store.snapshotAt("run", { ...frame, seq: 5 })
            }
          })
        const expected = {
          empty: [],
          latest: [
            { runId: "run", frame: { lineageId: "other", seq: 3 }, changeId: "other-3" },
            {
              runId: "run",
              frame: { ...frame, seq: 4 },
              changeId: "root-4",
              operationId: "operation-4",
              planDigest: "plan-4"
            }
          ],
          replaced: { runId: "run", frame: { ...frame, seq: 0 }, changeId: "replaced" },
          withOperation: {
            runId: "run",
            frame: { ...frame, seq: 4 },
            changeId: "root-4",
            operationId: "operation-4",
            planDigest: "plan-4"
          }
        }
        const actual = backend === "memory"
          ? yield* exercise(MemoryTimeTravelStore.make())
          : yield* withSql((store) => exercise(store))
        expect(actual).toEqual(expected)
      }))
  }

  for (const backend of ["memory", "sqlite"] as const) {
    it.effect(`${backend} carries each copied anchor's jj operation into a fork`, () =>
      Effect.gen(function*() {
        // A whole-repository rewind refuses an anchor with no operation, so a
        // fork that drops it loses the restoration history it inherited.
        const exercise = (store: TimeTravelStore.Service) =>
          Effect.gen(function*() {
            yield* store.recordSnapshots([
              { runId: "run", frame: { ...frame, seq: 0 }, changeId: "change-0", operationId: "operation-0" },
              {
                runId: "run",
                frame,
                changeId: "change-1",
                operationId: "operation-1",
                planDigest: "plan-1"
              },
              { runId: "run", frame: { ...frame, seq: 2 }, changeId: "change-2", operationId: "operation-2" }
            ])
            const child = yield* store.createFork("run", frame, "operation-child")
            return {
              latest: yield* store.latestSnapshots(child.runId),
              atZero: yield* store.snapshotAt(child.runId, { ...frame, seq: 0 }),
              beyond: yield* store.snapshotAt(child.runId, { ...frame, seq: 2 })
            }
          })
        const expected = {
          latest: [{
            runId: "operation-child",
            frame,
            changeId: "change-1",
            operationId: "operation-1",
            planDigest: "plan-1"
          }],
          atZero: {
            runId: "operation-child",
            frame: { ...frame, seq: 0 },
            changeId: "change-0",
            operationId: "operation-0"
          },
          beyond: {
            runId: "operation-child",
            frame,
            changeId: "change-1",
            operationId: "operation-1",
            planDigest: "plan-1"
          }
        }
        const actual = backend === "memory"
          ? yield* exercise(
            MemoryTimeTravelStore.make({
              records: [
                { runId: "run", seq: 0, eventId: "run-0", lineageId: "run/root", payload: {} },
                { runId: "run", seq: 1, eventId: "run-1", lineageId: "run/root", payload: {} },
                { runId: "run", seq: 2, eventId: "run-2", lineageId: "run/root", payload: {} }
              ]
            })
          )
          : yield* withSql((store, sql) =>
            Effect.gen(function*() {
              yield* sql`
                INSERT INTO flows_runs (run_id, status, created_at_ms, state_json)
                VALUES ('run', 'suspended', 0, ${JSON.stringify({ version: 1, flowName: "Demo", payload: {} })})
              `
              for (const seq of [0, 1, 2]) {
                yield* sql`
                  INSERT INTO flows_journal_events
                    (run_id, seq, event_id, source_id, source_seq, emitted_at_ms,
                     event_type, payload_json, meta_json)
                  VALUES ('run', ${seq}, ${`run-${seq}`}, 'source', ${seq}, 0, 'test', '{}',
                          ${JSON.stringify({ lineageId: "run/root" })})
                `
              }
              return yield* exercise(store)
            })
          )
        expect(actual).toEqual(expected)
      }))
  }

  it.effect("refuses a foreign-owned attached child without changing either journal", () =>
    Effect.gen(function*() {
      const childOwner = { ...owner, nonce: "rewind-child" }
      const childFrame = { lineageId: "parent/root", seq: 0 } as const
      const childEdge: LineageEdge = {
        parentRunId: "parent",
        parentSeq: 1,
        childRunId: "child",
        kind: "child",
        attached: true
      }
      const memoryStore = MemoryTimeTravelStore.make({
        records: [
          { runId: "parent", seq: 0, eventId: "parent-0", payload: {} },
          { runId: "parent", seq: 1, eventId: "parent-1", payload: {} },
          { runId: "child", seq: 0, eventId: "child-0", payload: {} }
        ],
        edges: [childEdge],
        runOwners: new Map<string, OwnerId>([["parent", owner], ["child", stranger]]),
        runStatuses: new Map([["child", "running"]])
      })
      const memoryFailure = yield* Effect.flip(
        memoryStore.archiveAndTruncate(
          "parent",
          childFrame,
          [],
          owner,
          new Map([["child", childOwner]])
        )
      )

      const sqlResult = yield* withSql((store, sql) =>
        Effect.gen(function*() {
          for (const [runId, runOwner] of [["parent", owner], ["child", stranger]] as const) {
            yield* sql`
              INSERT INTO flows_runs
                (run_id, status, created_at_ms, state_json,
                 owner_host_id, owner_pid, owner_nonce, heartbeat_at_ms)
              VALUES (${runId}, 'running', 0, '{}',
                      ${runOwner.hostId}, ${runOwner.pid}, ${runOwner.nonce}, 0)
            `
          }
          for (const [runId, seq] of [["parent", 0], ["parent", 1], ["child", 0]] as const) {
            yield* sql`
              INSERT INTO flows_journal_events
                (run_id, seq, event_id, source_id, source_seq, emitted_at_ms,
                 event_type, payload_json, meta_json)
              VALUES (${runId}, ${seq}, ${`${runId}-${seq}`}, 'source', ${seq}, 0, 'test', '{}', '{}')
            `
          }
          yield* sql`
            INSERT INTO flows_time_travel_edges
              (parent_run_id, parent_seq, child_run_id, kind, attached)
            VALUES ('parent', 1, 'child', 'child', 1)
          `
          const failure = yield* Effect.flip(
            store.archiveAndTruncate(
              "parent",
              childFrame,
              [],
              owner,
              new Map([["child", childOwner]])
            )
          )
          const live = yield* sql<{ readonly run_id: string; readonly seq: number }>`
            SELECT run_id, seq FROM flows_journal_events ORDER BY run_id, seq
          `
          const archived = yield* sql<{ readonly run_id: string }>`
            SELECT run_id FROM flows_time_travel_archive
          `
          return { failure, live, archived }
        })
      )

      expect(memoryFailure).toMatchObject({
        code: "fence_lost",
        message: "attached child child is not owned by this rewind"
      })
      expect(memoryStore.state().records.map(({ runId, seq }) => ({ runId, seq }))).toEqual([
        { runId: "parent", seq: 0 },
        { runId: "parent", seq: 1 },
        { runId: "child", seq: 0 }
      ])
      expect(memoryStore.state().archived).toEqual([])
      for (
        const mismatchedOwner of [
          { ...childOwner, hostId: "different-child-host" },
          { ...childOwner, pid: childOwner.pid + 1 },
          { ...childOwner, nonce: "different-child-nonce" }
        ]
      ) {
        const mismatchStore = MemoryTimeTravelStore.make({
          records: [
            { runId: "parent", seq: 0, eventId: "parent-0", payload: {} },
            { runId: "parent", seq: 1, eventId: "parent-1", payload: {} },
            { runId: "child", seq: 0, eventId: "child-0", payload: {} }
          ],
          edges: [childEdge],
          runOwners: new Map<string, OwnerId>([["parent", owner], ["child", mismatchedOwner]]),
          runStatuses: new Map([["child", "running"]])
        })
        const mismatch = yield* Effect.flip(
          mismatchStore.archiveAndTruncate(
            "parent",
            childFrame,
            [],
            owner,
            new Map([["child", childOwner]])
          )
        )
        expect(mismatch).toMatchObject({ code: "fence_lost" })
      }
      expect(sqlResult.failure).toMatchObject({
        code: "fence_lost",
        message: "attached child child is not owned by this rewind"
      })
      expect(sqlResult.live).toEqual([
        { run_id: "child", seq: 0 },
        { run_id: "parent", seq: 0 },
        { run_id: "parent", seq: 1 }
      ])
      expect(sqlResult.archived).toEqual([])
    }))

  it.effect("applies allowed audit patches and rejects identity keys identically", () =>
    Effect.gen(function*() {
      const exercise = (store: TimeTravelStore.Service) =>
        Effect.gen(function*() {
          const detail = { nested: { value: "before" } }
          yield* store.writeAudit({
            id: "audit",
            runId: "run",
            frame,
            status: "in_progress",
            detail
          })
          detail.nested.value = "mutated-after-write"
          const first = yield* store.pendingAudits()
          // Snapshot before mutating: the point of the next line is that
          // mutating what a read handed back changes nothing durable, so the
          // value being compared has to be the one the read produced.
          const firstDetail = structuredClone(first[0]!.detail)
          ;(first[0]!.detail as { nested: { value: string } }).nested.value = "mutated-after-read"
          const second = yield* store.pendingAudits()
          yield* store.updateAudit("audit", { detail: { allowed: true }, rateLimit: { remaining: 2 } })
          const invalid = yield* Effect.flip(
            store.updateAudit("audit", { id: "moved" } as never)
          )
          const marker = "SECRET-HANDLER-RECEIPT-DATA"
          const invalidStatus = yield* Effect.flip(
            store.updateAudit("audit", {
              status: "bogus",
              detail: { compensation: { handlerReceipts: [{ id: "receipt", data: { token: marker } }] } }
            } as never)
          )
          expect(invalidStatus.message).not.toContain(marker)
          expect(JSON.stringify(Schema.encodeSync(TimeTravelError)(invalidStatus))).not.toContain(marker)
          expect(invalidStatus.cause).toBeDefined()
          const updated = yield* store.pendingAudits()
          return {
            first: firstDetail,
            second: second[0]!.detail,
            invalid: { code: invalid.code, message: invalid.message },
            invalidStatus: { code: invalidStatus.code, message: invalidStatus.message },
            updated: {
              id: updated[0]!.id,
              runId: updated[0]!.runId,
              frame: updated[0]!.frame,
              status: updated[0]!.status,
              rateLimit: updated[0]!.rateLimit,
              detail: updated[0]!.detail
            }
          }
        })

      const memory = yield* exercise(memorySeed())
      const sqlite = yield* withSql((store) => exercise(store))

      expect(memory).toEqual(sqlite)
      expect(memory.first).toEqual({ nested: { value: "before" } })
      expect(memory.second).toEqual({ nested: { value: "before" } })
      expect(memory.invalid).toEqual({ code: "invalid", message: "audit patch contains unknown key id" })
      expect(memory.invalidStatus).toMatchObject({
        code: "invalid",
        message: "invalid audit patch: status \"bogus\" is not one of in_progress|completed|failed"
      })
      expect(memory.updated).toMatchObject({
        id: "audit",
        runId: "run",
        frame,
        status: "in_progress",
        rateLimit: { remaining: 2 },
        detail: { allowed: true }
      })
    }))

  it.effect("deep-copies memory receipts and reports non-cloneable writes as typed failures", () =>
    Effect.gen(function*() {
      const store = MemoryTimeTravelStore.make()
      const payload = { nested: { value: "before" } }
      yield* store.recordReceipt({ id: "receipt", auditId: "audit", effectId: "effect", receipt: payload })
      payload.nested.value = "mutated-after-write"
      const first = store.state()
      ;(first.receipts[0]!.receipt as { nested: { value: string } }).nested.value = "mutated-after-read"

      expect(store.state().receipts[0]!.receipt).toEqual({ nested: { value: "before" } })
      const failure = yield* Effect.flip(store.writeAudit({
        id: "not-cloneable",
        runId: "run",
        frame,
        status: "in_progress",
        detail: () => "not cloneable"
      }))
      expect(failure).toMatchObject({ code: "invalid", message: "could not clone audit" })
    }))

  for (
    const scenario of [
      { name: "beyond the tail", frame: { lineageId: "run/root", seq: 2 } },
      { name: "on the wrong lineage", frame: { lineageId: "run/other", seq: 1 } }
    ] as const
  ) {
    it.effect(`refuses a fork ${scenario.name} without writing any child evidence`, () =>
      Effect.gen(function*() {
        const memory = MemoryTimeTravelStore.make({
          records: [{ runId: "run", seq: 1, eventId: "run-1", lineageId: "run/root", payload: {} }]
        })
        const memoryBefore = memory.state()
        const memoryFailure = yield* Effect.flip(
          memory.createFork("run", scenario.frame, "refused-child")
        )
        expect(memoryFailure).toMatchObject({ code: "not_found" })
        expect(memory.state()).toEqual(memoryBefore)
        expect(memory.state().records.some((record) => record.eventType === forkCreatedEventType)).toBe(false)

        const sqlite = yield* withSql((store, sql) =>
          Effect.gen(function*() {
            yield* sql`
              INSERT INTO flows_runs (run_id, status, created_at_ms, state_json)
              VALUES ('run', 'suspended', 0,
                      ${JSON.stringify({ version: 1, flowName: "Demo", payload: {} })})
            `
            yield* sql`
              INSERT INTO flows_journal_events
                (run_id, seq, event_id, source_id, source_seq, emitted_at_ms,
                 event_type, payload_json, meta_json)
              VALUES ('run', 1, 'run-1', 'source', 1, 0, 'test', '{}',
                      ${JSON.stringify({ lineageId: "run/root" })})
            `
            const failure = yield* Effect.flip(
              store.createFork("run", scenario.frame, "refused-child")
            )
            const childRuns = yield* sql<{ readonly count: number }>`
              SELECT COUNT(*) AS count FROM flows_runs WHERE run_id = 'refused-child'
            `
            const copied = yield* sql<{ readonly count: number }>`
              SELECT COUNT(*) AS count FROM flows_journal_events WHERE run_id = 'refused-child'
            `
            const edges = yield* sql<{ readonly count: number }>`
              SELECT COUNT(*) AS count FROM flows_time_travel_edges WHERE child_run_id = 'refused-child'
            `
            const markers = yield* sql<{ readonly count: number }>`
              SELECT COUNT(*) AS count FROM flows_journal_events
              WHERE run_id = 'refused-child' AND event_type = ${forkCreatedEventType}
            `
            return {
              failure: { code: failure.code, message: failure.message },
              childRuns: Number(childRuns[0]!.count),
              copied: Number(copied[0]!.count),
              edges: Number(edges[0]!.count),
              markers: Number(markers[0]!.count)
            }
          })
        )

        expect(sqlite).toEqual({
          failure: { code: memoryFailure.code, message: memoryFailure.message },
          childRuns: 0,
          copied: 0,
          edges: 0,
          markers: 0
        })
      }))
  }
})

/**
 * A fork id is a durable reservation on both stores: consumed by the fork
 * that commits it, handed back until forgotten when abandoned, never reused.
 */
describe("TimeTravelStore fork intents", () => {
  for (const state of ["reserved", "reclaiming", "forgotten", "unknown"] as const) {
    it.effect(`renews a ${state} reservation identically without changing reclaimed intents`, () =>
      Effect.gen(function*() {
        const exercise = (store: TimeTravelStore.Service) =>
          Effect.gen(function*() {
            const childRunId = state === "unknown" ? "unknown" : yield* store.nextForkId("run", frame)
            if (state === "reclaiming" || state === "forgotten") {
              const [claimed] = yield* store.abandonForkIntents(Number.MAX_SAFE_INTEGER)
              if (state === "forgotten") yield* store.forgetForkIntent(childRunId, claimed!.reclaimedAtMs!)
            }
            yield* TestClock.adjust(100)
            const result = yield* Effect.result(store.renewForkIntent(childRunId))
            if (state === "reclaiming" || state === "forgotten") {
              expect(result).toMatchObject({
                _tag: "Failure",
                failure: {
                  code: "fence_lost",
                  message: `fork reservation ${childRunId} was reclaimed before its lane was provisioned`
                }
              })
            } else {
              expect(result).toMatchObject({ _tag: "Success", success: undefined })
            }
            return childRunId
          })
        const memory = MemoryTimeTravelStore.make()
        const childRunId = yield* exercise(memory)
        if (state === "reserved") {
          expect(memory.state().forkIntents).toEqual([{
            childRunId,
            parentRunId: "run",
            parentSeq: frame.seq,
            reservedAtMs: 100
          }])
          expect(yield* memory.abandonForkIntents(100)).toEqual([])
          expect(yield* memory.abandonForkIntents(101)).toHaveLength(1)
        } else {
          expect(memory.state().forkIntents).toEqual([])
          // Renewal must not advance the claim: the original acknowledgment
          // must still complete a reclaiming intent.
          if (state === "reclaiming") yield* memory.forgetForkIntent(childRunId, 0)
          expect(yield* memory.abandonForkIntents(0)).toEqual([])
        }
        yield* TestClock.setTime(0)
        yield* withSql((store, sql) =>
          Effect.gen(function*() {
            const id = yield* exercise(store)
            const rows = yield* sql`
              SELECT child_run_id, reserved_at_ms, reclaimed_at_ms, forgotten_at_ms
              FROM flows_time_travel_fork_intents
            `
            expect(rows).toEqual(
              state === "unknown" ? [] : [{
                child_run_id: id,
                reserved_at_ms: state === "reserved" ? 100 : 0,
                reclaimed_at_ms: state === "reserved" ? null : 0,
                forgotten_at_ms: state === "forgotten" ? 0 : null
              }]
            )
            if (state === "reserved") {
              expect(yield* store.abandonForkIntents(100)).toEqual([])
              expect(yield* store.abandonForkIntents(101)).toHaveLength(1)
            } else {
              expect(yield* store.abandonForkIntents(0)).toHaveLength(state === "reclaiming" ? 1 : 0)
            }
          })
        )
      }))
  }

  it.effect("renews only the named reservation and leaves unknown ids inert", () =>
    Effect.gen(function*() {
      const exercise = (store: TimeTravelStore.Service) =>
        Effect.gen(function*() {
          const childRunId = yield* store.nextForkId("run", frame)
          const peer = yield* store.nextForkId("peer", frame)
          yield* TestClock.adjust(100)
          yield* store.renewForkIntent(childRunId)
          yield* store.renewForkIntent("unknown")
          const [stale] = yield* store.abandonForkIntents(100)
          expect(stale).toMatchObject({ childRunId: peer, reservedAtMs: 0 })
          yield* store.forgetForkIntent(peer, stale!.reclaimedAtMs!)
          const pending = yield* store.abandonForkIntents(101)
          expect(pending).toHaveLength(1)
          expect(pending[0]).toMatchObject({ childRunId, reservedAtMs: 100 })
        })
      yield* exercise(MemoryTimeTravelStore.make())
      yield* TestClock.setTime(0)
      yield* withSql((store) => exercise(store))
    }))

  it.effect("returns every pending lane in reservation order, breaking ties by child id", () =>
    Effect.gen(function*() {
      const exercise = (store: TimeTravelStore.Service) =>
        Effect.gen(function*() {
          const laterId = yield* store.nextForkId("z", frame)
          const earlierId = yield* store.nextForkId("a", frame)
          yield* TestClock.adjust(1)
          const latest = yield* store.nextForkId("0", frame)
          const pending = yield* store.abandonForkIntents(Number.MAX_SAFE_INTEGER)
          expect(pending.map((intent) => intent.childRunId)).toEqual([earlierId, laterId, latest])
          expect(yield* store.abandonForkIntents(0)).toEqual(pending.map((intent) => ({
            ...intent,
            reclaimedAtMs: intent.reclaimedAtMs! + 1
          })))
        })
      yield* exercise(MemoryTimeTravelStore.make())
      yield* withSql((store) => exercise(store))
    }))

  for (const forgotten of [false, true]) {
    it.effect(`refuses a reclaimed reservation with forgotten=${forgotten} without writing fork records`, () =>
      Effect.gen(function*() {
        const exercise = (store: TimeTravelStore.Service) =>
          Effect.gen(function*() {
            const childRunId = yield* store.nextForkId("run", frame)
            const peer = yield* store.nextForkId("other", frame)
            const claimed = yield* store.abandonForkIntents(1)
            const stamp = (id: string) => claimed.find((intent) => intent.childRunId === id)!.reclaimedAtMs!
            if (forgotten) yield* store.forgetForkIntent(childRunId, stamp(childRunId))
            yield* store.forgetForkIntent(peer, stamp(peer))
            const refusal = yield* Effect.flip(store.createFork("run", frame, childRunId))
            expect(refusal).toMatchObject({
              code: "fence_lost",
              message: `fork reservation ${childRunId} was reclaimed before the fork committed`
            })
            // Only the refused fork returns to reclaiming; another forgotten
            // reservation must stay forgotten.
            expect((yield* store.abandonForkIntents(0)).map((intent) => intent.childRunId)).toEqual([childRunId])
            expect(yield* store.nextForkId("run", frame)).toBe("run:fork:1:2")
          })
        const memory = memorySeed()
        const before = memory.state()
        yield* exercise(memory)
        const after = memory.state()
        expect({ ...after, forkIntents: [] }).toEqual(before)
        yield* withSql((store, sql) =>
          Effect.gen(function*() {
            yield* seedSql(sql)
            yield* sql`UPDATE flows_runs SET status = 'suspended', owner_host_id = NULL,
            owner_pid = NULL, owner_nonce = NULL, heartbeat_at_ms = NULL WHERE run_id = 'run'`
            yield* exercise(store)
            for (
              const table of ["flows_runs", "flows_journal_events", "flows_attempts", "flows_time_travel_snapshots"]
            ) {
              expect(yield* sql`SELECT * FROM ${sql(table)} WHERE run_id = 'run:fork:1:1'`).toEqual([])
            }
            expect(yield* sql`SELECT * FROM flows_time_travel_edges WHERE child_run_id = 'run:fork:1:1'`).toEqual([])
          })
        )
      }))
  }

  it.effect("reserves, consumes, and reclaims fork intents identically", () =>
    Effect.gen(function*() {
      const at = { lineageId: "run/root", seq: 0 } as const
      const exercise = (store: TimeTravelStore.Service) =>
        Effect.gen(function*() {
          const abandoned = yield* store.nextForkId("run", at)
          const fresh = yield* store.abandonForkIntents(0)
          const stale = yield* store.abandonForkIntents(1)
          const again = yield* store.abandonForkIntents(0)
          yield* store.forgetForkIntent("unknown", 0)
          const reserved = yield* store.nextForkId("run", at)
          yield* store.forgetForkIntent(reserved, 0)
          yield* store.forgetForkIntent(abandoned, again[0]!.reclaimedAtMs!)
          yield* store.forgetForkIntent(abandoned, again[0]!.reclaimedAtMs!)
          const forgotten = yield* store.abandonForkIntents(0)
          const minted = yield* store.nextForkId("run", at)
          const fork = yield* store.createFork("run", at, minted)
          const consumed = yield* store.abandonForkIntents(Number.MAX_SAFE_INTEGER)
          expect(consumed.map((intent) => intent.childRunId)).toEqual([reserved])
          return {
            ids: [abandoned, minted],
            distinct: abandoned !== minted,
            fresh,
            stale: stale.map((intent) => ({
              reclaimsAbandoned: intent.childRunId === abandoned,
              parentRunId: intent.parentRunId,
              parentSeq: intent.parentSeq,
              reservedAtMs: intent.reservedAtMs
            })),
            again: again.map((intent) => intent.childRunId),
            forgotten,
            committed: fork.runId === minted,
            consumed: consumed.map((intent) => intent.childRunId)
          }
        })

      const memory = yield* exercise(
        MemoryTimeTravelStore.make({
          records: [{ runId: "run", seq: 0, eventId: "run-0", lineageId: "run/root", payload: {} }]
        })
      )
      const sqlite = yield* withSql((store, sql) =>
        Effect.gen(function*() {
          yield* sql`
            INSERT INTO flows_runs (run_id, status, created_at_ms, state_json)
            VALUES ('run', 'suspended', 0, ${JSON.stringify({ version: 1, flowName: "Demo", payload: {} })})
          `
          yield* sql`
            INSERT INTO flows_journal_events
              (run_id, seq, event_id, source_id, source_seq, emitted_at_ms,
               event_type, payload_json, meta_json)
            VALUES ('run', 0, 'run-0', 'source', 0, 0, 'test', '{}', ${JSON.stringify({ lineageId: "run/root" })})
          `
          return yield* exercise(store)
        })
      )

      expect(memory).toEqual(sqlite)
      expect(memory).toEqual({
        ids: ["run:fork:0:1", "run:fork:0:3"],
        distinct: true,
        fresh: [],
        stale: [{ reclaimsAbandoned: true, parentRunId: "run", parentSeq: 0, reservedAtMs: 0 }],
        again: ["run:fork:0:1"],
        forgotten: [],
        committed: true,
        consumed: ["run:fork:0:2"]
      })
    }))
})

/**
 * A caller-supplied child id names a NEW run. One that names the parent or a
 * run that already exists must be refused before any row is written, or the
 * copied prefix lands inside a run that already has its own history.
 */
describe("TimeTravelStore fork child id", () => {
  for (const childRunId of ["run", "other"] as const) {
    it.effect(`refuses a fork into existing run ${childRunId} identically without writing`, () =>
      Effect.gen(function*() {
        const at = { lineageId: "run/root", seq: 0 } as const
        const memory = MemoryTimeTravelStore.make({
          records: [
            { runId: "run", seq: 0, eventId: "run-0", lineageId: "run/root", payload: {} },
            { runId: "other", seq: 0, eventId: "other-0", payload: {} }
          ]
        })
        const memoryBefore = memory.state()
        const memoryFailure = yield* Effect.flip(memory.createFork("run", at, childRunId))
        expect(memory.state()).toEqual(memoryBefore)

        const sqlite = yield* withSql((store, sql) =>
          Effect.gen(function*() {
            yield* sql`
              INSERT INTO flows_runs (run_id, status, created_at_ms, state_json)
              VALUES
                ('run', 'suspended', 0, ${JSON.stringify({ version: 1, flowName: "Demo", payload: {} })}),
                ('other', 'completed', 0, ${JSON.stringify({ version: 1, flowName: "Demo", payload: {} })})
            `
            yield* sql`
              INSERT INTO flows_journal_events
                (run_id, seq, event_id, source_id, source_seq, emitted_at_ms,
                 event_type, payload_json, meta_json)
              VALUES
                ('run', 0, 'run-0', 'source', 0, 0, 'test', '{}', ${JSON.stringify({ lineageId: "run/root" })}),
                ('other', 0, 'other-0', 'source', 0, 0, 'test', '{}', '{}')
            `
            const failure = yield* Effect.flip(store.createFork("run", at, childRunId))
            const events = yield* sql<{ readonly count: number }>`
              SELECT COUNT(*) AS count FROM flows_journal_events
            `
            const edges = yield* sql<{ readonly count: number }>`
              SELECT COUNT(*) AS count FROM flows_time_travel_edges
            `
            return {
              failure: { code: failure.code, message: failure.message },
              events: Number(events[0]!.count),
              edges: Number(edges[0]!.count)
            }
          })
        )

        expect(sqlite).toEqual({
          failure: { code: memoryFailure.code, message: memoryFailure.message },
          events: 2,
          edges: 0
        })
        expect(memoryFailure).toMatchObject({
          code: "invalid",
          message: `fork child run ${childRunId} already exists`
        })
      }))
  }
})

describe("MemoryTimeTravelStore run store fence", () => {
  const runRow = (recorded: OwnerId | null): RunStore.RunRow => ({
    runId: "run",
    status: recorded === null ? "suspended" : "running",
    createdAtMs: 0,
    startedAtMs: 0,
    finishedAtMs: null,
    owner: recorded,
    heartbeatAtMs: recorded === null ? null : 0,
    claim: null,
    claimedAtMs: null,
    parentRunId: null,
    cancelRequestedAtMs: null,
    stateJson: "{}"
  })
  const storeOver = (get: RunStore.Service["get"]) =>
    MemoryTimeTravelStore.make({
      records: [
        { runId: "run", seq: 0, eventId: "run-0", payload: {} },
        { runId: "run", seq: 1, eventId: "run-1", payload: {} }
      ],
      // The run store wins over a stale map entry for the rewound run.
      runOwners: new Map([["run", stranger]]),
      runs: RunStore.makeNoop({ get })
    })
  const runStoreError = (code: RunStore.RunStoreError["code"]) =>
    new RunStore.RunStoreError({ code, method: "get", message: "get failed", cause: "get" })

  it.effect("truncates under the owner the run store records", () =>
    Effect.gen(function*() {
      const store = storeOver(() => Effect.succeed(runRow(owner)))
      const result = yield* store.archiveAndTruncate("run", { lineageId: "run/root", seq: 0 }, [], owner)

      expect(result.archived).toBe(1)
      expect(store.state().records.map((record) => record.eventId)).toEqual(["run-0"])
    }))

  for (
    const { name, get } of [
      { name: "a different owner", get: () => Effect.succeed(runRow(stranger)) },
      { name: "no owner", get: () => Effect.succeed(runRow(null)) },
      { name: "no row", get: () => Effect.fail(runStoreError("not_found_row")) }
    ]
  ) {
    it.effect(`refuses fence_lost when the run store records ${name}`, () =>
      Effect.gen(function*() {
        const store = storeOver(get)
        const before = store.state()
        const failure = yield* Effect.flip(
          store.archiveAndTruncate("run", { lineageId: "run/root", seq: 0 }, [], owner)
        )

        expect(failure).toMatchObject({
          code: "fence_lost",
          message: "run run is no longer owned by owner-host:10:owner-nonce"
        })
        expect(store.state()).toEqual(before)
      }))
  }

  it.effect("reports an unreadable run row as unknown without changing history", () =>
    Effect.gen(function*() {
      const store = storeOver(() => Effect.fail(runStoreError("persistence_failed")))
      const before = store.state()
      const failure = yield* Effect.flip(
        store.archiveAndTruncate("run", { lineageId: "run/root", seq: 0 }, [], owner)
      )

      expect(failure).toMatchObject({ code: "unknown", message: "could not read run run" })
      expect(store.state()).toEqual(before)
    }))
})

describe("MemoryTimeTravelStore append", () => {
  it("writes a record and refuses a second record at the same coordinate", () => {
    const memory = MemoryTimeTravelStore.make({
      records: [{ runId: "run", seq: 0, eventId: "run-0", payload: {} }]
    })
    memory.append({ runId: "run", seq: 1, eventId: "run-1", payload: { at: 1 } })
    expect(memory.state().records.map((record) => record.eventId)).toEqual(["run-0", "run-1"])
    expect(() => memory.append({ runId: "run", seq: 1, eventId: "again", payload: {} })).toThrow(
      "run run already has a record at seq 1"
    )
    expect(memory.state().records).toHaveLength(2)
  })
})

/**
 * `nextForkId` promises an id no earlier mint at that frame returned. A
 * truncation deletes the attached child edges above its frame, so an ordinal
 * that counted them went backwards and handed out a reserved id again.
 */
describe("TimeTravelStore fork id after truncation", () => {
  it.effect("never re-mints an id once an attached child edge at the frame is truncated", () =>
    Effect.gen(function*() {
      const at = { ...frame, seq: 2 }
      const exercise = (store: TimeTravelStore.Service) =>
        Effect.gen(function*() {
          const first = yield* store.nextForkId("run", at)
          yield* store.archiveAndTruncate("run", frame, [], owner)
          const second = yield* Effect.exit(store.nextForkId("run", at))
          return { first, second: Exit.isSuccess(second) ? second.value : Cause.squash(second.cause) }
        })
      const memory = yield* exercise(memorySeed())
      const sqlite = yield* withSql((store, sql) => seedSql(sql).pipe(Effect.andThen(exercise(store))))

      expect(memory.second).not.toEqual(memory.first)
      expect(sqlite).toEqual(memory)
    }))
})
