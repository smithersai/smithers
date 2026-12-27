import * as TestDatabase from "@smthrs/database/test/TestDatabase"
import { Effect, Layer } from "effect"
import { describe, expect, it } from "vitest"
import * as Checks from "../src/Checks.ts"
import * as ScoreGate from "../src/ScoreGate.ts"
import * as Scorers from "../src/Scorers.ts"
import * as ScoreStore from "../src/ScoreStore.ts"
import * as Scoring from "../src/Scoring.ts"
import * as SqlScoreStore from "../src/SqlScoreStore.ts"

const layer = SqlScoreStore.layer.pipe(Layer.provideMerge(TestDatabase.layer))
const run = <A, E>(body: Effect.Effect<A, E, ScoreStore.ScoreStore>) =>
  Effect.runPromise(body.pipe(Effect.provide(layer)))

// Stable LCG arithmetic is independent of production hashing and requires no dependency.
const random = (seed: number) => () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  return seed
}

describe("historical public scoring pipeline with real SQL", () => {
  it("executes checks, deduplicates replay, preserves failure attribution, pages tied timestamps and grades persisted data", async () => {
    const scorer = Checks.scorer({
      id: "history/checks",
      version: "1",
      checks: ({ output }) => [
        Checks.includes(String(output), ["complete"]),
        Checks.leakage([{ sink: "public", text: String(output) }], ["PRIVATE"])
      ]
    })
    await run(Effect.gen(function*() {
      const store = yield* ScoreStore.ScoreStore
      const jobs: Scoring.Job[] = ["complete", "PRIVATE incomplete", "complete"].map((output, i) => ({
        identity: Scoring.jobIdentity(["run", String(i)]),
        observation: { targetStepKey: "target", scorerKey: scorer.scorerKey },
        at: 10,
        score: scorer.score({ input: null, output })
      }))
      jobs.push({
        identity: "failure",
        observation: { targetStepKey: "target", scorerKey: "offline" },
        at: 10,
        score: Effect.fail(new Error("judge offline Bearer secret-token-12345"))
      })
      const first = yield* Scoring.runBatchCorrelated(jobs, { concurrency: 3 })
      const replay = yield* Scoring.runBatchCorrelated(jobs, { concurrency: 2 })
      expect(first.map(({ recorded }) => recorded)).toEqual(["persisted", "persisted", "persisted", "persisted"])
      expect(replay.map(({ recorded }) => recorded)).toEqual(["duplicate", "duplicate", "duplicate", "duplicate"])
      const rows = yield* store.observations("target")
      expect(rows).toHaveLength(4)
      const paged: ScoreStore.Observation[] = []
      for (let offset = 0; offset < 4; offset++) {
        paged.push(...yield* store.observations("target", undefined, { offset, limit: 1 }))
      }
      expect(paged).toEqual(rows)
      expect(yield* store.observations("target", undefined, { before: 10 })).toEqual([])
      expect(rows.filter((row) => row.kind === "score").map((row) => row.score).sort()).toEqual([0, 1, 1])
      expect(rows.find((row) => row.kind === "inconclusive")).toMatchObject({
        code: "inconclusive",
        scorerKey: "offline"
      })
      expect(JSON.stringify(rows)).not.toContain("secret-token-12345")
      expect(JSON.stringify(rows)).not.toContain("PRIVATE")
      expect(yield* store.aggregate("target")).toMatchObject({ count: 3, inconclusive: 1, min: 0, mean: 2 / 3 })
      const samples: ScoreGate.ScoreSample[] = rows.map((row) => ({
        case: "case",
        stepKey: row.targetStepKey,
        scorer: row.scorerKey,
        ...(row.kind === "score" ? { kind: "score", value: row.score } : { kind: "inconclusive", reason: row.reason })
      }))
      expect(ScoreGate.grade(yield* ScoreGate.expectScores(samples).mean(0.9)).exitCode).toBe(1)
      expect(ScoreGate.grade(yield* ScoreGate.expectScores(samples).mean(0.5)).exitCode).toBe(5)
    }))
  })

  it("grades ec7740 public scorers through SQL and gates with failing sibling controls", async () => {
    const prose = Checks.scorer({
      id: "history/ec7740-prose",
      version: "1",
      checks: ({ output }) => [
        Checks.includes(String(output), [/“ready”/u]),
        Checks.truncated(String(output)),
        { id: "question-count", pass: Checks.questions(String(output)) === 1, detail: "one question required" }
      ]
    })
    const diff = Scorers.touchedFiles({ max: 1 })
    const text = "“ready” “Continue?”\n````ts\ncut...\n```\n````\nComplete."
    const output = "--- \"a/caf\\303\\251\"\tdate\n+++ \"b/caf\\303\\251\"\tdate\n@@ -1 +1 @@\n-a\n+b\n"
      + "--- a/café\n+++ b/café\n@@ -1 +1 @@\n-a\n+b\n"
    await run(Effect.gen(function*() {
      const store = yield* ScoreStore.ScoreStore
      const outcomes = yield* Scoring.runBatchCorrelated([
        {
          identity: "prose",
          observation: { targetStepKey: "accepted", scorerKey: prose.scorerKey },
          at: 1,
          score: prose.score({ input: null, output: text })
        },
        {
          identity: "diff",
          observation: { targetStepKey: "accepted", scorerKey: diff.scorerKey },
          at: 1,
          score: diff.score({ input: null, output })
        },
        {
          identity: "broken-prose",
          observation: { targetStepKey: "rejected", scorerKey: prose.scorerKey },
          at: 1,
          score: prose.score({ input: null, output: text.replace("\n````\n", "\n") })
        },
        {
          identity: "broken-diff",
          observation: { targetStepKey: "rejected", scorerKey: diff.scorerKey },
          at: 1,
          score: diff.score({ input: null, output: output + "--- a/extra\n+++ b/extra\n@@ -1 +1 @@\n-a\n+b\n" })
        }
      ], { concurrency: 4 })
      expect(outcomes.map(({ recorded }) => recorded)).toEqual(Array(4).fill("persisted"))
      for (const [target, expected] of [["accepted", 0], ["rejected", 1]] as const) {
        const rows = yield* store.observations(target)
        expect(rows).toHaveLength(2)
        const samples: ScoreGate.ScoreSample[] = rows.map((row) => ({
          case: target,
          stepKey: target,
          scorer: row.scorerKey,
          ...(row.kind === "score" ? { kind: "score", value: row.score } : { kind: "inconclusive", reason: row.reason })
        }))
        expect(ScoreGate.grade(yield* ScoreGate.expectScores(samples).min(1)).exitCode).toBe(expected)
      }
    }))
  })

  it("fuzzes recordOnce/prune/replay/filter/aggregate against an independent state model", async () => {
    for (const seed of [1, 0x5c0ae, 0xdeadbeef]) {
      await run(Effect.gen(function*() {
        const rng = random(seed), store = yield* ScoreStore.ScoreStore
        let rows: Array<{ identity: string; target: string; scorer: string; value: number; at: number }> = []
        const claims = new Map<string, number>()
        for (let step = 0; step < 100; step++) {
          if (rng() % 7 === 0) {
            const cutoff = rng() % 12
            const removed = yield* store.prune({ olderThan: cutoff })
            expect(removed.observations).toBe(rows.filter((row) => row.at < cutoff).length)
            expect(removed.jobs).toBe([...claims.values()].filter((at) => at < cutoff).length)
            rows = rows.filter((row) => row.at >= cutoff)
            for (const [identity, at] of claims) if (at < cutoff) claims.delete(identity)
          } else {
            const identity = `job:${rng() % 23}`, target = `t${rng() % 3}`, scorer = `s${rng() % 5}`
            const value = (rng() % 11) / 10, at = rng() % 12
            const accepted = yield* store.recordOnce(identity, {
              kind: "score",
              targetStepKey: target,
              scorerKey: scorer,
              score: value,
              at
            })
            expect(accepted, `seed=${seed}, step=${step}`).toBe(!claims.has(identity))
            if (accepted) {
              rows.push({ identity, target, scorer, value, at })
              claims.set(identity, at)
            }
          }
          for (const target of ["t0", "t1", "t2"]) {
            const expected = rows.filter((row) => row.target === target).sort((a, b) => a.at - b.at)
            expect(
              (yield* store.observations(target)).map((row) =>
                row.kind === "score" ? [row.scorerKey, row.score, row.at] : null
              )
            )
              .toEqual(expected.map((row) => [row.scorer, row.value, row.at]))
            const aggregate = yield* store.aggregate(target)
            if (expected.length === 0) {
              expect(aggregate).toBeUndefined()
            } else {
              expect(aggregate?.count).toBe(expected.length)
              expect(aggregate?.mean).toBeCloseTo(
                expected.reduce((sum, row) => sum + row.value, 0) / expected.length,
                12
              )
              expect(aggregate?.min).toBe(Math.min(...expected.map((row) => row.value)))
            }
            const filtered = yield* store.observations(target, "s1", { before: 8, limit: 3, offset: 1 })
            expect(filtered.map((row) => row.at)).toEqual(
              expected.filter((row) => row.scorer === "s1" && row.at < 8).slice(1, 4).map((row) => row.at)
            )
          }
        }
      }))
    }
  })
})
