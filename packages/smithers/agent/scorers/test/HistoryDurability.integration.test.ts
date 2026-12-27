import * as DurableWriter from "@smthrs/database/DurableWriter"
import * as NodeDatabase from "@smthrs/database/node/NodeDatabase"
import * as TestDatabase from "@smthrs/database/test/TestDatabase"
import { Deferred, Effect, Fiber, Layer } from "effect"
import * as SqlClient from "effect/sql/SqlClient"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it } from "vitest"
import * as ScoreStore from "../src/ScoreStore.ts"
import * as Scoring from "../src/Scoring.ts"
import * as SqlScoreStore from "../src/SqlScoreStore.ts"

const memory = SqlScoreStore.layer.pipe(Layer.provideMerge(TestDatabase.layer))
const job = (identity: string, score: Scoring.Job["score"], at = 1): Scoring.Job => ({
  identity,
  observation: { targetStepKey: "target", scorerKey: "scorer" },
  score,
  at
})

it("persists first-commit policy across disposal and reopening the actual SQLite file", async () => {
  const directory = mkdtempSync(join(tmpdir(), "scorer-history-reopen-"))
  const filename = join(directory, "scores.sqlite")
  const disk = () =>
    SqlScoreStore.layer.pipe(Layer.provide(
      DurableWriter.layer().pipe(Layer.provideMerge(NodeDatabase.layer({ filename })))
    ))
  let executions = 0
  const request = job("durable-identity", Effect.sync(() => ({ score: ++executions === 1 ? 0.25 : 0.75 })))
  try {
    const first = await Effect.runPromise(Scoring.runBatchCorrelated([request]).pipe(Effect.provide(disk())))
    const reopened = await Effect.runPromise(
      Effect.gen(function*() {
        const store = yield* ScoreStore.ScoreStore
        const replay = yield* Scoring.runBatchCorrelated([request])
        const rows = yield* store.observations("target")
        const aggregate = yield* store.aggregate("target")
        return { replay, rows, aggregate }
      }).pipe(Effect.provide(disk()))
    )
    expect(first[0]).toMatchObject({ recorded: "persisted", observation: { score: 0.25 } })
    // recordOnce deduplicates storage; scoring itself intentionally executes on retry.
    expect(executions).toBe(2)
    expect(reopened.replay[0]).toMatchObject({ recorded: "duplicate", observation: { score: 0.75 } })
    expect(reopened.rows).toEqual(first.map(({ observation }) => observation))
    expect(reopened.aggregate).toMatchObject({ count: 1, mean: 0.25 })
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

it("propagates interruption without claiming a job and permits its subsequent retry", async () => {
  await Effect.runPromise(
    Effect.gen(function*() {
      const store = yield* ScoreStore.ScoreStore
      const started = yield* Deferred.make<void>()
      const interrupted = yield* Effect.forkChild(Scoring.runBatchCorrelated([
        job("interrupted", Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)))
      ]))
      yield* Deferred.await(started)
      yield* Fiber.interrupt(interrupted)
      expect(yield* store.observations("target")).toEqual([])
      const retried = yield* Scoring.runBatchCorrelated([job("interrupted", Effect.succeed({ score: 1 }))])
      expect(retried[0]?.recorded).toBe("persisted")
      expect(yield* store.observations("target")).toEqual(retried.map(({ observation }) => observation))
    }).pipe(Effect.provide(memory))
  )
})

it("allows exactly one concurrent commit while preserving every computed replay outcome", async () => {
  await Effect.runPromise(
    Effect.gen(function*() {
      const store = yield* ScoreStore.ScoreStore
      const requests = Array.from({ length: 24 }, (_, i) => job("same-identity", Effect.succeed({ score: i / 23 }), i))
      const results = yield* Scoring.runBatchCorrelated(requests, { concurrency: 8 })
      expect(results.filter((row) => row.recorded === "persisted")).toHaveLength(1)
      expect(results.filter((row) => row.recorded === "duplicate")).toHaveLength(23)
      expect(results.map(({ observation }) => observation.kind === "score" ? observation.score : null))
        .toEqual(requests.map((_, i) => i / 23))
      expect(yield* store.observations("target"))
        .toEqual(results.filter((row) => row.recorded === "persisted").map(({ observation }) => observation))
      expect(yield* store.aggregate("target")).toMatchObject({ count: 1, inconclusive: 0 })
    }).pipe(Effect.provide(memory))
  )
})

it("rolls back a claimed identity when the actual observation INSERT fails, then retries", async () => {
  await Effect.runPromise(
    Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      const store = yield* ScoreStore.ScoreStore
      // Fail the observation insert after the claim, inside the same transaction.
      yield* sql.onDialectOrElse({
        pg: () => sql`ALTER TABLE flows_scores ADD CONSTRAINT history_reject_score CHECK (false) NOT VALID`,
        orElse: () =>
          sql`CREATE TRIGGER history_reject_score BEFORE INSERT ON flows_scores
          BEGIN SELECT RAISE(ABORT, 'history deliberately rejects insert'); END`
      })
      const request = job("rollback", Effect.succeed({ score: 0.5 }))
      const failed = yield* Scoring.runBatchCorrelated([request])
      expect(failed[0]?.recorded).toBe("failed")
      expect(yield* store.observations("target")).toEqual([])
      const claims = yield* sql<{ count: number }>`SELECT count(*) AS count FROM flows_score_jobs`
      expect(Number(claims[0]?.count)).toBe(0)
      yield* sql.onDialectOrElse({
        pg: () => sql`ALTER TABLE flows_scores DROP CONSTRAINT history_reject_score`,
        orElse: () => sql`DROP TRIGGER history_reject_score`
      })
      const retried = yield* Scoring.runBatchCorrelated([request])
      expect(retried[0]?.recorded).toBe("persisted")
      expect(yield* store.observations("target")).toEqual(retried.map(({ observation }) => observation))
    }).pipe(Effect.provide(memory))
  )
})

it("retains guarded failure attribution and redaction through replay without replacing the stored score", async () => {
  await Effect.runPromise(
    Effect.gen(function*() {
      const store = yield* ScoreStore.ScoreStore
      const first = yield* Scoring.runBatchCorrelated([job("kept", Effect.succeed({ score: 1 }))])
      const badCause = {
        [Symbol.toPrimitive]() {
          throw Error("uncoercible")
        }
      }
      const requests = [
        job("kept", Effect.fail(new Error("Bearer secret-replay-token"))),
        job("hostile", Effect.fail(badCause), 2),
        job("healthy", Effect.succeed({ score: 0.5 }), 3)
      ]
      const results = yield* Scoring.runBatchCorrelated(requests, { concurrency: 3 })
      expect(results.map(({ recorded }) => recorded)).toEqual(["duplicate", "persisted", "persisted"])
      expect(results[0]?.observation).toMatchObject({ kind: "inconclusive", code: "inconclusive" })
      expect(JSON.stringify(results)).not.toContain("secret-replay-token")
      expect(results[1]?.observation.reason).toContain("<uncoercible cause>")
      expect(yield* store.observations("target")).toEqual([
        first[0]!.observation,
        results[1]!.observation,
        results[2]!.observation
      ])
      expect(yield* store.aggregate("target")).toMatchObject({ count: 2, mean: 0.75, inconclusive: 1 })
    }).pipe(Effect.provide(memory))
  )
})
