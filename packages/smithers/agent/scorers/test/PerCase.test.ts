import * as ScoreGate from "@smthrs/scorers/ScoreGate"
import * as Effect from "effect/Effect"
import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"

// For each case, three numeric scores in half points and one judge fault.
const values = [0, 0.5, 1]
const alphabet: ReadonlyArray<ScoreGate.ScoreSample> = ["A", "B"].flatMap((name) => {
  const id = { case: name, stepKey: name, scorer: "quality" }
  return [
    ...values.map((value) => ({ ...id, kind: "score" as const, value })),
    { ...id, kind: "inconclusive" as const, reason: `offline ${name}` }
  ]
})

function* words(prefix: number[] = []): Generator<number[]> {
  yield prefix
  if (prefix.length < 3) {
    for (const symbol of alphabet.keys()) yield* words([...prefix, symbol])
  }
}

// Look for a witness at each possible score, in ascending order. This also
// identifies the worst breach without using the production grouping algorithm.
const model = (samples: ReadonlyArray<ScoreGate.ScoreSample>, thresholds: Record<string, number>) => {
  const scores = samples.filter((s) => s.kind === "score")
  const missing: string[] = []
  const findings: string[] = []
  for (const [name, threshold] of Object.entries(thresholds)) {
    const lowest = values.find((value) => scores.some((s) => s.case === name && s.value === value))
    if (lowest === undefined) missing.push(`No score samples for case ${name}`)
    else if (lowest < threshold) {
      findings.push(`case_below_threshold: case '${name}', threshold ${threshold}, actual ${lowest}`)
    }
  }
  const faults = samples.filter((s) => s.kind === "inconclusive").map((s) => s.reason)
  const unresolved = [...new Set([...faults, ...missing])]
  const verdict = (undecidable: boolean): ScoreGate.Verdict => {
    if (findings.length > 0) return { _tag: "Failed", reasons: findings, inconclusive: unresolved }
    if (undecidable) return { _tag: "Inconclusive", reasons: unresolved }
    return { _tag: "Passed", inconclusive: unresolved }
  }
  return {
    grouped: verdict(missing.length === Object.keys(thresholds).length),
    separate: verdict(missing.length > 0),
    exitCode: findings.length > 0 ? 1 : unresolved.length > 0 ? 5 : 0
  }
}

describe("partitioning per-case thresholds", () => {
  it("preserves CI status across all 585 sample sequences and nine threshold pairs", () => {
    // Ordinary Vitest runs use the witness model. To also compare every row
    // with Lean, point this variable at the output of lean --run test/formal/PerCase.lean.
    const path = process.env.SMITHERS_PER_CASE_VECTORS
    const rows = path === undefined ? undefined : readFileSync(path, "utf8").trim().split("\n")
    let count = 0
    for (const word of words()) {
      const samples = word.map((symbol) => alphabet[symbol]!)
      const gate = ScoreGate.expectScores(samples)
      for (const a of [0, 1, 2]) {
        for (const b of [0, 1, 2]) {
          const thresholds = { A: a / 2, B: b / 2 }
          const expected = model(samples, thresholds)
          const grouped = Effect.runSync(gate.perCase(thresholds))
          const separate = ScoreGate.combine([
            Effect.runSync(gate.perCase({ A: thresholds.A })),
            Effect.runSync(gate.perCase({ B: thresholds.B }))
          ])
          const context = JSON.stringify({ samples, thresholds })
          const code = ScoreGate.grade(grouped).exitCode
          expect(grouped, context).toEqual(expected.grouped)
          expect(separate, context).toEqual(expected.separate)
          expect(code, context).toBe(expected.exitCode)
          expect(ScoreGate.grade(separate).exitCode, context).toBe(expected.exitCode)
          if (rows) {
            expect([word, a, b, grouped._tag, separate._tag, code], context).toEqual(JSON.parse(rows[count]!))
          }
          count++
        }
      }
    }
    expect(count).toBe(5265)
    if (rows) expect(rows).toHaveLength(count)
  })

  it("keeps the same findings when a mixed suite is split into two multi-case gates", () => {
    const gate = ScoreGate.expectScores([
      { case: "A", stepKey: "a", scorer: "quality", kind: "score", value: 0 },
      { case: "A", stepKey: "a", scorer: "style", kind: "score", value: 0.5 },
      // The largest representable score below 0.5. Per-case gates have no mean tolerance.
      { case: "C", stepKey: "c", scorer: "quality", kind: "score", value: 0.49999999999999994 },
      { case: "other", stepKey: "x", scorer: "quality", kind: "inconclusive", reason: "offline" },
      { case: "other", stepKey: "y", scorer: "quality", kind: "score", value: 0 }
    ])
    const left = { A: 0.5, B: 0 }
    const right = { C: 0.5, D: 1 }
    const grouped = Effect.runSync(gate.perCase({ ...left, ...right }))
    const separate = ScoreGate.combine([Effect.runSync(gate.perCase(left)), Effect.runSync(gate.perCase(right))])
    expect(grouped).toEqual({
      _tag: "Failed",
      reasons: [
        "case_below_threshold: case 'A', threshold 0.5, actual 0",
        "case_below_threshold: case 'C', threshold 0.5, actual 0.49999999999999994"
      ],
      inconclusive: ["offline", "No score samples for case B", "No score samples for case D"]
    })
    expect(separate).toEqual(grouped)

    // Move B into a wholly unmeasured gate. Its reason now follows the
    // faults on the decided gate, even though B was declared before D.
    const isolated = ScoreGate.combine([
      Effect.runSync(gate.perCase({ B: 0 })),
      Effect.runSync(gate.perCase({ A: 0.5, ...right }))
    ])
    expect(isolated).toEqual({
      ...grouped,
      inconclusive: ["offline", "No score samples for case D", "No score samples for case B"]
    })
    expect(ScoreGate.grade(isolated).exitCode).toBe(1)
  })
})
