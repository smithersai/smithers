import * as TestDatabase from "@smthrs/database/test/TestDatabase"
import { Effect, Layer, Result } from "effect"
import { performance } from "node:perf_hooks"
import { describe, expect, it } from "vitest"
import * as Checks from "../src/Checks.ts"
import * as Rubric from "../src/Rubric.ts"
import * as ScoreGate from "../src/ScoreGate.ts"
import * as Scorer from "../src/Scorer.ts"
import * as Scorers from "../src/Scorers.ts"
import * as ScoreStore from "../src/ScoreStore.ts"
import * as Scoring from "../src/Scoring.ts"
import * as SqlScoreStore from "../src/SqlScoreStore.ts"

// Absolute generous hang budgets avoid noisy machine-to-machine ratio assertions.
// JSON timings are evidence for this machine only, never a throughput claim.
const measure = async (name: string, size: number, body: () => unknown | Promise<unknown>) => {
  const start = performance.now()
  await body()
  const ms = performance.now() - start
  console.info(JSON.stringify({ family: "scorers-history", name, size, ms }))
  // A PostgreSQL batch executes thousands of round trips on a shared runner.
  const sqlServer = name === "durable-duplicate-batch" && process.env.SMITHERS_TEST_PG_URL
  expect(ms, `${name} size=${size}`).toBeLessThan(sqlServer ? 15000 : 4000)
}

describe("historical adversarial performance with correctness controls", () => {
  it("bounds malformed link, punctuation and unmatched brace scans at increasing sizes", async () => {
    const criteria = [{ id: "q", question: "quality", low: "bad", high: "good" }]
    for (const n of [1000, 4000, 16000]) {
      await measure("malformed-links", n, () => {
        const output = "[".repeat(n) + "<".repeat(n) + " https://example.test/path?a=1."
        expect(Checks.links(output)).toEqual([{ url: "https://example.test/path?a=1" }])
      })
      await measure("path-punctuation", n, () => {
        expect(Checks.barePaths(`dir/private.ts${"!".repeat(n)}`).pass).toBe(false)
        expect(Checks.barePaths(`https://example.test/path.ts${"!".repeat(n)}`).pass).toBe(true)
      })
      await measure("rubric-unmatched", n, () => {
        expect(Result.isFailure(Rubric.parse("{\"scores\": broken ".repeat(n) + "{\"scores\":{\"q\":5}}", criteria)))
          .toBe(true)
        expect(Result.isSuccess(Rubric.parse("{\"scores\":{\"q\":5}}", criteria))).toBe(true)
      })
    }
  })
  it("handles wide declarations and large gates without quadratic key checks or argument spreading", async () => {
    for (const n of [1000, 5000, 20000]) {
      await measure("wide-canonical-identity", n, () => {
        const config = Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, i]))
        const make = (value: unknown) =>
          Scorer.make({ id: "history/wide", version: "1", config: value, score: () => Effect.succeed({ score: 1 }) })
        expect(make(config).scorerKey).toBe(make(Object.fromEntries(Object.entries(config).reverse())).scorerKey)
        Object.defineProperty(config, "hidden", { value: 1 })
        expect(() => make(config)).toThrow()
      })
    }
    await measure("large-min-per-case", 150000, async () => {
      const samples: ScoreGate.ScoreSample[] = Array.from({ length: 150000 }, (_, i) => ({
        kind: "score",
        value: i === 149999 ? 0.2 : 0.9,
        case: `case${i % 1000}`,
        stepKey: "s",
        scorer: "r"
      }))
      expect((await Effect.runPromise(ScoreGate.expectScores(samples).min(0.3)))._tag).toBe("Failed")
      const thresholds = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`case${i}`, 0.3]))
      const output = await Effect.runPromise(ScoreGate.expectScores(samples).perCase(thresholds))
      expect(output._tag).toBe("Failed")
      expect(JSON.stringify(output)).toContain("case999")
    })
  })
  it("bounds ec7740 fence scans with many misleading closing candidates", async () => {
    for (const n of [1000, 4000, 16000]) {
      await measure("fence-close-candidates", n, () => {
        const body = "```invalid-close\ncut...\n".repeat(n)
        expect(Checks.truncated("````ts\n" + body + "````\nComplete.").pass).toBe(true)
        expect(Checks.truncated("````ts\n" + body).pass).toBe(false)
      })
    }
  })
  it("bounds SQL replay batches while preserving aggregates and redacted payloads", async () => {
    for (const n of [32, 128, 512]) {
      await measure("durable-duplicate-batch", n, async () => {
        const layer = SqlScoreStore.layer.pipe(Layer.provideMerge(TestDatabase.layer))
        await Effect.runPromise(
          Effect.gen(function*() {
            const store = yield* ScoreStore.ScoreStore
            const requests: Scoring.Job[] = Array.from({ length: n }, (_, i) => ({
              identity: Scoring.jobIdentity(["history-perf", String(i)]),
              at: i,
              observation: { targetStepKey: "target", scorerKey: "scorer" },
              score: Effect.succeed({
                score: i % 2,
                reason: "Bearer performanceSecretToken",
                meta: { safe: "é".repeat(512) }
              })
            }))
            const first = yield* Scoring.runBatchCorrelated(requests, { concurrency: 8 })
            const replay = yield* Scoring.runBatchCorrelated(requests.slice().reverse(), { concurrency: 8 })
            expect(first.filter((row) => row.recorded === "persisted")).toHaveLength(n)
            expect(replay.filter((row) => row.recorded === "duplicate")).toHaveLength(n)
            const rows = yield* store.observations("target")
            expect(rows).toEqual(first.map(({ observation }) => observation))
            expect(JSON.stringify({ rows, replay })).not.toContain("performanceSecretToken")
            expect(yield* store.aggregate("target")).toMatchObject({ count: n, mean: 0.5, min: 0, inconclusive: 0 })
          }).pipe(Effect.provide(layer))
        )
      })
    }
  })
  it("counts a large repeated diff without inflating touched paths", async () => {
    const output = "--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new\n".repeat(10000)
    await measure("repeated-diff", output.length, async () => {
      expect(await Effect.runPromise(Scorers.diffSize({ max: 19999 }).score({ input: null, output })))
        .toMatchObject({ score: 0, meta: { added: 10000, removed: 10000, files: 1 } })
    })
  })
})
