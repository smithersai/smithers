import { expect, it } from "vitest"
import * as CheckSuite from "../src/CheckSuite.vibe"

const ids = ["test", "__proto__", "lint", "constructor"]
const outcomes = ["pass", "reject", "fault", "missing"] as const
type Outcome = typeof outcomes[number]

function* suites(prefix: ReadonlyArray<Outcome> = []): Generator<ReadonlyArray<Outcome>> {
  yield prefix
  if (prefix.length < ids.length) {
    for (const outcome of outcomes) yield* suites([...prefix, outcome])
  }
}

it("matches the quorum model for every tolerant suite of up to four checks", () => {
  for (const suite of suites()) {
    const declared = ids.slice(0, suite.length)
    const values: Record<string, unknown> = Object.create(null)
    // Supply results in reverse order to distinguish arrival from declaration order.
    for (const [index, member] of [...declared.entries()].reverse()) {
      const outcome = suite[index]
      if (outcome === "missing") continue
      values[member] = outcome === "fault"
        ? { _tag: "Quarantined", member, error: false }
        : { _tag: "Succeeded", member, value: { ok: outcome === "pass" } }
    }

    const rows = CheckSuite.rows(values, declared, true)
    const passed = declared.filter((_, index) => suite[index] === "pass")
    const failed = declared.filter((_, index) => suite[index] !== "pass")
    const faults = declared.filter((_, index) => suite[index] === "fault")
    const errors = Object.fromEntries(faults.map((id) => [id, false]))
    // PatternsSpec.CheckSuite.quorum gives the minimum number of passing checks.
    const quorum = {
      "all-pass": Math.max(1, suite.length),
      "majority": Math.floor(suite.length / 2) + 1,
      "any-pass": 1
    }
    for (const strategy of ["any-pass", "majority", "all-pass"] as const) {
      expect(CheckSuite.verdict(rows, strategy), `${strategy}: ${suite.join(",")}`).toStrictEqual({
        passed,
        failed,
        errors,
        strategy,
        verdict: passed.length >= quorum[strategy]
      })
    }
  }
})
