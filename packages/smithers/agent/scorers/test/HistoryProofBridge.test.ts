import * as TestDatabase from "@smthrs/database/test/TestDatabase"
import { Effect, Layer } from "effect"
import { describe, expect, it } from "vitest"
import * as Checks from "../src/Checks.ts"
import * as ScoreGate from "../src/ScoreGate.ts"
import * as Scorers from "../src/Scorers.ts"
import * as ScoreStore from "../src/ScoreStore.ts"
import * as Scoring from "../src/Scoring.ts"
import * as SqlScoreStore from "../src/SqlScoreStore.ts"

// Regular Vitest requires no Lean executable. verify-history.mjs separately
// kernel-checks the quantified lemmas, then supplies the emitted vectors here.
const specification = {
  severity: Array.from({ length: 27 }, (_, i) => {
    const a = Math.floor(i / 9), b = Math.floor(i / 3) % 3, c = i % 3
    return [a, b, c, Math.max(a, b, c)]
  }),
  hunks: Array.from({ length: 36 }, (_, i) => {
    const removed = Math.floor(i / 6), added = i % 6
    return [removed, added, removed + added]
  }),
  framing: Array.from({ length: 64 }, (_, i) => {
    const alphabet = [[], [58], [0], [55357, 56832]]
    return [Math.floor(i / 16), Math.floor(i / 4) % 4, i % 4].map((index) => {
      const codes = alphabet[index]!
      return [codes.length, ...codes]
    })
  }),
  fences: Array.from({ length: 100 }, (_, i) => {
    const opened = Math.floor(i / 20) + 3, run = Math.floor(i / 2) % 10, clean = i % 2
    return [opened, run, clean, clean === 1 && run >= opened ? 0 : opened]
  }),
  replay: Array.from({ length: 20 }, (_, i) => {
    const at = Math.floor(i / 5), cutoff = i % 5
    return [at, cutoff, at < cutoff ? 1 : 0]
  })
}
const vectors: typeof specification = process.env.SMITHERS_HISTORY_PROOF_VECTORS === undefined
  ? specification
  : JSON.parse(process.env.SMITHERS_HISTORY_PROOF_VECTORS)

describe("finite specification bridges (Lean checked by explicit proof command)", () => {
  it("matches the complete severity domain to production", () => {
    expect(vectors).toEqual(specification)
    const verdicts: ScoreGate.Verdict[] = [
      { _tag: "Passed", inconclusive: [] },
      { _tag: "Inconclusive", reasons: [] },
      { _tag: "Failed", reasons: [], inconclusive: [] }
    ]
    const tags = ["Passed", "Inconclusive", "Failed"]
    for (const [a, b, c, result] of vectors.severity) {
      expect(ScoreGate.combine([verdicts[a!]!, verdicts[b!]!, verdicts[c!]!])._tag).toBe(tags[result!]!)
    }
  })
  it("matches all bounded fence-close transitions to the production Markdown scanner", () => {
    expect(vectors).toEqual(specification)
    for (const [opened, run, clean, remaining] of vectors.fences) {
      const text = "`".repeat(opened!) + "ts\ncode\n" + "`".repeat(run!) + (clean === 1 ? "  \t" : "invalid-info")
      expect(Checks.truncated(text).pass, JSON.stringify({ opened, run, clean })).toBe(remaining === 0)
    }
  })
  it("bridges Lean hunk counts and inclusive budgets to complete/truncated production diffs", async () => {
    expect(vectors).toEqual(specification)
    for (const [removed, added, total] of vectors.hunks) {
      const body = Array.from({ length: removed! }, (_, i) => `-old${i}\n`).join("")
        + Array.from({ length: added! }, (_, i) => `+new${i}\n`).join("")
      const header = `--- a/x\n+++ b/x\n@@ -1,${removed} +1,${added} @@\n`
      expect(await Effect.runPromise(Scorers.diffSize({ max: total! }).score({ input: null, output: header + body })))
        .toMatchObject({ score: 1, meta: { removed, added, count: total } })
      if (total! > 0) {
        expect(
          await Effect.runPromise(Scorers.diffSize({ max: total! - 1 }).score({ input: null, output: header + body }))
        )
          .toMatchObject({ score: 0 })
        const damaged = (header + body).trimEnd().split("\n").slice(0, -1).join("\n") + "\n"
        expect(
          await Effect.runPromise(Effect.flip(Scorers.diffSize({ max: 100 }).score({ input: null, output: damaged })))
        )
          .toMatchObject({ code: "inconclusive" })
      }
    }
  })
  it("bridges Lean structured framing lengths to actual UTF-16 durable identities", () => {
    expect(vectors).toEqual(specification)
    const identities = new Set<string>()
    for (const members of vectors.framing) {
      const parts = members.map((member) => String.fromCharCode(...member.slice(1)))
      const expected = "v1" + members.map((member, index) => `:${member[0]}:${parts[index]}`).join("")
      const identity = Scoring.jobIdentity(parts)
      expect(identity).toBe(expected)
      identities.add(identity)
    }
    expect(identities.size).toBe(64)
  })
  it("matches first-commit retention and strict prune/replay boundaries in real SQL", async () => {
    // Isolated targets/identities, fresh database per vector: prune is global.
    for (const [at, cutoff, removed] of vectors.replay) {
      const layer = SqlScoreStore.layer.pipe(Layer.provideMerge(TestDatabase.layer))
      await Effect.runPromise(
        Effect.gen(function*() {
          const store = yield* ScoreStore.ScoreStore
          const first: ScoreStore.Observation = {
            kind: "score",
            targetStepKey: "target",
            scorerKey: "original",
            score: 0.25,
            at: at!
          }
          const retry: ScoreStore.Observation = {
            kind: "score",
            targetStepKey: "other",
            scorerKey: "changed",
            score: 0.75,
            at: 10
          }
          expect(yield* store.recordOnce("identity", first)).toBe(true)
          expect(yield* store.recordOnce("identity", retry)).toBe(false)
          expect(yield* store.observations("target")).toEqual([first])
          expect(yield* store.observations("other")).toEqual([])
          expect(yield* store.prune({ olderThan: cutoff! })).toEqual({ observations: removed, jobs: removed })
          expect(yield* store.recordOnce("identity", retry)).toBe(removed === 1)
          expect(yield* store.observations("target")).toEqual(removed === 1 ? [] : [first])
          expect(yield* store.observations("other")).toEqual(removed === 1 ? [retry] : [])
        }).pipe(Effect.provide(layer))
      )
    }
  })
})
