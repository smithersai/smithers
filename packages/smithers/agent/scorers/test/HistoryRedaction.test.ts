import * as TestDatabase from "@smthrs/database/test/TestDatabase"
import { Effect, Layer } from "effect"
import { expect, it } from "vitest"
import * as ScoreStore from "../src/ScoreStore.ts"
import * as Scoring from "../src/Scoring.ts"
import * as SqlScoreStore from "../src/SqlScoreStore.ts"

const layer = SqlScoreStore.layer.pipe(Layer.provideMerge(TestDatabase.layer))
const bytes = (text: string) => new TextEncoder().encode(text).length

it("fuzzes UTF-8 redaction boundaries across returned, persisted and duplicate outcomes", async () => {
  const prefixes = ["", "é", "🔒", "a中é🔒"]
  const requests: Scoring.Job[] = []
  const secrets: string[] = []
  for (let seed = 0; seed < 256; seed++) {
    const token = `historyToken${seed}SecretXYZ`
    const password = `password${seed}SecretXYZ`
    secrets.push(token, password)
    const prefix = prefixes[seed % prefixes.length]!
    const repeat = Math.floor((ScoreStore.maxReasonBytes + seed % 17) / Math.max(bytes(prefix), 1))
    const credential = `https://reader:${password}@example.test/path Bearer ${token}`
    // Exercise redaction before/after truncation and growth of short placeholders.
    const reason = seed % 2 === 0
      ? `safe-${seed} ${credential} ${prefix.repeat(repeat)}`
      : `safe-${seed} ${prefix.repeat(Math.max(0, repeat - 24))} ${credential}`
    requests.push({
      identity: `redact-${seed}`,
      observation: { targetStepKey: "target", scorerKey: `s${seed % 4}` },
      at: seed,
      score: seed % 3 === 0 ? Effect.fail(new Error(reason)) : Effect.succeed({
        score: (seed % 11) / 10,
        reason,
        meta: { safe: `control-${seed}`, nested: { authorization: `Bearer ${token}`, endpoint: credential } }
      })
    })
  }
  await Effect.runPromise(
    Effect.gen(function*() {
      const store = yield* ScoreStore.ScoreStore
      const first = yield* Scoring.runBatchCorrelated(requests, { concurrency: 8 })
      const replay = yield* Scoring.runBatchCorrelated(requests.slice().reverse(), { concurrency: 3 })
      expect(first.every((outcome) => outcome.recorded === "persisted")).toBe(true)
      expect(replay.every((outcome) => outcome.recorded === "duplicate")).toBe(true)
      const stored = yield* store.observations("target")
      expect(stored).toEqual(first.map(({ observation }) => observation))
      expect(replay.map(({ observation }) => observation)).toEqual(stored.slice().reverse())
      for (const [seed, row] of stored.entries()) {
        expect(row.reason).toContain(`safe-${seed}`)
        expect(bytes(row.reason!)).toBeLessThanOrEqual(ScoreStore.maxReasonBytes)
        expect(row.reason).not.toContain("�")
        if (row.kind === "score") {
          expect(row.meta).toMatchObject({ safe: `control-${seed}`, nested: { authorization: "[REDACTED]" } })
        }
      }
      const encoded = JSON.stringify({ first, replay, stored })
      for (const secret of secrets) {
        expect(encoded).not.toContain(secret)
      }
      expect(yield* store.aggregate("target")).toMatchObject({ count: 170, inconclusive: 86 })
    }).pipe(Effect.provide(layer))
  )
})

it("rejects invalid direct writes without consuming identity, while batch validation persists inconclusive", async () => {
  await Effect.runPromise(
    Effect.gen(function*() {
      const store = yield* ScoreStore.ScoreStore
      for (const [index, meta] of [undefined, 1n, new Map(), { omitted: undefined }].entries()) {
        const identity = `invalid-${index}`
        const invalid: ScoreStore.Observation = {
          kind: "score",
          targetStepKey: "direct",
          scorerKey: "s",
          score: 1,
          ...(index === 0 ? { reason: "x".repeat(ScoreStore.maxReasonBytes + 1) } : { meta }),
          at: index
        }
        expect((yield* Effect.flip(store.recordOnce(identity, invalid))).code).toBe("invalid_observation")
        expect(
          yield* store.recordOnce(identity, {
            kind: "score",
            targetStepKey: "direct",
            scorerKey: "s",
            score: 0.5,
            at: index
          })
        ).toBe(true)
      }
      const batch = yield* Scoring.runBatchCorrelated([{
        identity: "batch-invalid",
        observation: { targetStepKey: "batch", scorerKey: "s" },
        at: 1,
        score: Effect.succeed({ score: 1, meta: { omitted: undefined } })
      }])
      expect(batch[0]).toMatchObject({
        recorded: "persisted",
        observation: { kind: "inconclusive", code: "invalid_observation" }
      })
      expect(
        yield* store.recordOnce("batch-invalid", {
          kind: "score",
          targetStepKey: "batch",
          scorerKey: "s",
          score: 1,
          at: 2
        })
      ).toBe(false)
      expect(yield* store.observations("batch")).toEqual(batch.map(({ observation }) => observation))
      expect(yield* store.aggregate("direct")).toMatchObject({ count: 4, mean: 0.5, inconclusive: 0 })
    }).pipe(Effect.provide(layer))
  )
})
