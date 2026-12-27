import { Effect, Result, Schema } from "effect"
import { describe, expect, it } from "vitest"
import { redactReason } from "../src/internal/observation.ts"
import * as Text from "../src/internal/text.ts"
import * as Sampling from "../src/Sampling.ts"
import * as ScoreGate from "../src/ScoreGate.ts"
import * as Scorer from "../src/Scorer.ts"
import * as ScoreStore from "../src/ScoreStore.ts"
import * as Scoring from "../src/Scoring.ts"

const sample = (value: number, name = "case"): ScoreGate.ScoreSample => ({
  case: name,
  stepKey: "step",
  scorer: "scorer",
  kind: "score",
  value
})
const decodeIdentity = (encoded: string): string[] => {
  expect(encoded.slice(0, 2)).toBe("v1")
  const parts: string[] = []
  let offset = 2
  while (offset < encoded.length) {
    expect(encoded[offset]).toBe(":")
    const delimiter = encoded.indexOf(":", offset + 1)
    expect(delimiter).toBeGreaterThan(offset)
    const size = Number(encoded.slice(offset + 1, delimiter))
    parts.push(encoded.slice(delimiter + 1, delimiter + 1 + size))
    offset = delimiter + 1 + size
  }
  expect(offset).toBe(encoded.length)
  return parts
}

describe("historical score and declaration contracts", () => {
  it("checks the runtime and public schema against an independent interval oracle", async () => {
    const values = [NaN, Infinity, -Infinity, -Number.MIN_VALUE, -1, 0, Number.MIN_VALUE, 0.5, 1, 1 + Number.EPSILON, 2]
    for (const score of values) {
      const accepted = Number.isFinite(score) && score >= 0 && score <= 1
      expect(Schema.is(Scorer.Result)({ score })).toBe(accepted)
      expect(Result.isSuccess(await Effect.runPromise(Effect.result(Scorer.validate({ score }))))).toBe(accepted)
    }
    for (const value of [null, [], true, 1, "1", {}, { score: "1" }]) {
      expect(Result.isFailure(await Effect.runPromise(Effect.result(Scorer.validate(value))))).toBe(true)
    }
  })
  it("canonicalizes configuration order and refuses identities that would lose information", () => {
    const make = (config: unknown) =>
      Scorer.make({ id: "history/scorer", version: "1", config, score: () => Effect.succeed({ score: 1 }) })
    expect(make({ a: 1, b: ["x", "y"] }).scorerKey).toBe(make({ b: ["x", "y"], a: 1 }).scorerKey)
    expect(make({ a: 1 }).scorerKey).not.toBe(make({ a: 2 }).scorerKey)
    for (
      const config of [
        { a: undefined },
        { a: NaN },
        { a: () => 1 },
        { a: Symbol("x") },
        new Date(0),
        Object.defineProperty({}, "hidden", { value: 1 })
      ]
    ) {
      expect(() => make(config)).toThrow()
    }
  })
  it("roundtrips length-framed identities containing delimiters, empty parts and UTF-16 pairs", () => {
    const atoms = ["", ":", "a:b", "\0", "é", "😀", "v1:0:", "12:x"]
    const seen = new Set<string>()
    for (const a of atoms) {
      for (const b of atoms) {
        for (const c of atoms) {
          const parts = [a, b, c]
          const encoded = Scoring.jobIdentity(parts)
          expect(decodeIdentity(encoded)).toEqual(parts)
          expect(seen.has(encoded)).toBe(false)
          seen.add(encoded)
        }
      }
    }
    expect(Scoring.jobIdentity(["a:b", "c"])).not.toBe(Scoring.jobIdentity(["a", "b:c"]))
    expect(Scoring.jobIdentity([])).not.toBe(Scoring.jobIdentity([""]))
  })
  it("has replay-stable, monotone ratio sampling with distribution and invalid endpoint controls", async () => {
    let accepted = 0
    for (let i = 0; i < 256; i++) {
      const target = `target:${i}:😀`
      const decide = (ratio: number) =>
        Effect.runPromise(Sampling.decide({ ratio, seed: "history/v1" }, target, "scorer"))
      const lo = await decide(0.2), mid = await decide(0.5), hi = await decide(0.8)
      expect(await decide(0.5)).toBe(mid)
      expect(!lo || mid).toBe(true)
      expect(!mid || hi).toBe(true)
      accepted += Number(mid)
    }
    expect(accepted).toBeGreaterThan(60)
    expect(accepted).toBeLessThan(196)
    for (const ratio of [0, 1, -1, NaN, Infinity]) {
      expect(await Effect.runPromise(Effect.flip(Sampling.decide({ ratio, seed: "x" }, "t", "s"))))
        .toMatchObject({ code: "invalid_sampling" })
    }
    expect(await Effect.runPromise(Sampling.decide("all", "", ""))).toBe(true)
    expect(await Effect.runPromise(Sampling.decide("none", "", ""))).toBe(false)
  })
})

describe("historical gate precedence and threshold regressions", () => {
  it("preserves tags with empty reasons in every pair and triple", () => {
    const verdicts: ScoreGate.Verdict[] = [
      { _tag: "Passed", inconclusive: [] },
      { _tag: "Inconclusive", reasons: [] },
      { _tag: "Failed", reasons: [], inconclusive: [] }
    ]
    const tags = ["Passed", "Inconclusive", "Failed"]
    for (let a = 0; a < 3; a++) {
      for (let b = 0; b < 3; b++) {
        for (let c = 0; c < 3; c++) {
          const output = ScoreGate.combine([verdicts[a]!, verdicts[b]!, verdicts[c]!])
          expect(output._tag).toBe(tags[Math.max(a, b, c)])
          expect(ScoreGate.combine([ScoreGate.combine([verdicts[a]!, verdicts[b]!]), verdicts[c]!])._tag).toBe(
            output._tag
          )
          expect(ScoreGate.grade(output).exitCode).toBe([0, 5, 1][Math.max(a, b, c)])
        }
      }
    }
  })
  it("distinguishes equal means, strict minima, real breaches and missing named cases", async () => {
    for (const value of [0, 0.1, 0.2, 0.3, 0.7, 0.8, 0.9, 1]) {
      for (const size of [1, 3, 7, 31, 1000]) {
        const samples = Array.from({ length: size }, () => sample(value))
        expect((await Effect.runPromise(ScoreGate.expectScores(samples).mean(value)))._tag).toBe("Passed")
        expect((await Effect.runPromise(ScoreGate.expectScores(samples).min(value)))._tag).toBe("Passed")
        if (value < 1) {
          expect((await Effect.runPromise(ScoreGate.expectScores(samples).mean(value + 0.00001)))._tag).toBe("Failed")
        }
      }
    }
    const mixed: ScoreGate.ScoreSample[] = [sample(0.2, "bad"), sample(0.9, "good"), {
      case: "lost",
      stepKey: "s",
      scorer: "r",
      kind: "inconclusive",
      reason: "offline"
    }]
    const output = await Effect.runPromise(ScoreGate.expectScores(mixed).perCase({ bad: 0.3, good: 0.8, lost: 1 }))
    expect(output._tag).toBe("Failed")
    expect(ScoreGate.grade(output).exitCode).toBe(1)
    expect(JSON.stringify(output)).toContain("bad")
    expect(JSON.stringify(output)).toContain("lost")
    expect(ScoreGate.grade(await Effect.runPromise(ScoreGate.expectScores([]).mean(0))).exitCode).toBe(5)
  })
})

describe("durable diagnostic byte bounds", () => {
  it("matches UTF-8 prefix oracle at every budget and redacts before returning", () => {
    const original = "aé😀中".repeat(40)
    for (let budget = 0; budget < 256; budget++) {
      let expected = ""
      for (const point of original) {
        if (Buffer.byteLength(expected + point) > budget) break
        expected += point
      }
      expect(Text.truncate(original, budget)).toBe(expected)
    }
    const safe = redactReason(`https://user:private-pass@example.test Bearer secret-token-12345 ${original.repeat(8)}`)
    expect(Buffer.byteLength(safe)).toBeLessThanOrEqual(ScoreStore.maxReasonBytes)
    expect(safe).not.toContain("private-pass")
    expect(safe).not.toContain("secret-token-12345")
    expect(safe).not.toContain("�")
  })
})
