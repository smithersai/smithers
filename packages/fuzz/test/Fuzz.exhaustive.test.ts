import { assert, it } from "@effect/vitest"
import { Arbitrary, Effect } from "effect"
import { Fuzz } from "../src/index.ts"

const signatures = ["ReturnedFalse", "PropertyError:Rejected"] as const
type Signature = typeof signatures[number]
type Outcome = "Passed" | Signature
type Trial = readonly ["Passed"] | readonly [Signature, Outcome]

// One exploratory evaluation and, for a new failure, its possible confirmation.
const trials: ReadonlyArray<Trial> = [
  ["Passed"],
  ...signatures.flatMap((signature) =>
    (["Passed", ...signatures] as const).map((recheck) => [signature, recheck] as const)
  )
]

// Specify the report by first occurrences in a complete history, independently of the
// engine's mutable state. Only the first matching pair for each signature consumes a slot.
const specification = (history: ReadonlyArray<Trial>, maxFindings: number) => {
  const firstConfirmed = (signature: Outcome) =>
    history.findIndex(([initial, recheck]) => initial === signature && recheck === signature)
  const confirmed = signatures.map(firstConfirmed).filter((index) => index >= 0).sort((a, b) => a - b)
  const last = confirmed[maxFindings - 1]
  const prefix = history.slice(0, last === undefined ? history.length : last + 1)
  const needsCheck = (signature: Outcome, index: number) =>
    signature !== "Passed" && (firstConfirmed(signature) < 0 || index <= firstConfirmed(signature))
  const flaky = prefix.flatMap(([signature, recheck], index) => {
    if (!needsCheck(signature, index) || signature === recheck) return []
    if (prefix.findIndex(([initial]) => initial === signature) !== index) return []
    return [[signature, index + 1, recheck === "PropertyError:Rejected" ? "PropertyError" : recheck, "None"]]
  })
  const findings = confirmed.slice(0, maxFindings).map((index) => [history[index]![0], index + 1, "Tape"])
  return {
    calls: prefix.flatMap((trial, index) => needsCheck(trial[0], index) ? trial : [trial[0]]),
    expected: {
      tag: findings.length > 0 ? "Falsified" : flaky.length > 0 ? "Flaky" : "Passed",
      executions: prefix.length,
      stoppedBy: last === undefined ? "Executions" : "Findings",
      findings,
      flaky,
      savedFailures: findings.length
    }
  }
}

it.effect("only confirmed signatures consume the finding budget and become regression fixtures", () =>
  Effect.gen(function*() {
    const arbitrary = Arbitrary.Constant(0)
    const options = { id: "confirmation", revision: "1" }
    let checked = 0
    for (const first of trials) {
      for (const second of trials) {
        for (const third of trials) {
          const history = [first, second, third]
          for (const maxFindings of [1, 2]) {
            const { calls, expected } = specification(history, maxFindings)
            const context = JSON.stringify({ history, maxFindings })
            const store = Fuzz.memoryCorpus()
            let cursor = 0
            // Deliberately vary the property result to exercise flaky confirmations.
            const target = Fuzz.target(arbitrary, () => {
              const outcome = calls[cursor++]
              return outcome === "PropertyError:Rejected" ? Effect.fail({ _tag: "Rejected" }) : outcome === "Passed"
            }, options)
            const report = yield* Fuzz.runTarget(target, {
              seed: 1,
              maxFindings,
              executions: history.length,
              maxShrinks: 0
            }).pipe(Effect.provideService(Fuzz.Corpus, store))
            assert.strictEqual(cursor, calls.length, context)
            const findings = report._tag === "Falsified" ? report.findings : []
            const flaky = report._tag === "Falsified" || report._tag === "Flaky" ? report.flaky : []
            const entries = yield* store.load(options.id)
            assert.deepStrictEqual({
              tag: report._tag,
              executions: report.stats.executions,
              stoppedBy: report.stats.stoppedBy,
              findings: findings.map((f) => [f.signature, f.execution, f.saved]),
              flaky: flaky.map((f) => [f.signature, f.execution, f.recheck._tag, f.saved]),
              savedFailures: entries.filter((entry) => entry.kind === "Failure").length
            }, expected, context)
            checked++
          }
        }
      }
    }
    assert.strictEqual(checked, 7 ** 3 * 2)
  }))

it.effect("a discard-only search stops at the first eligible budget, even when limits coincide", () =>
  Effect.gen(function*() {
    const discard = Arbitrary.filter(Arbitrary.Constant(0), () => false)
    const bounds = [0, 1, 2, 3, 4]
    for (const executions of bounds) {
      for (const minExecutions of bounds) {
        for (const plateau of [1, 2, 3, 4]) {
          for (const duration of [undefined, "0 millis"] as const) {
            // No evaluation can make progress. A zero deadline binds at the floor,
            // plateau binds at or after the floor, and executions is always a hard cap.
            const plateauAt = Math.max(plateau, minExecutions)
            const deadlineAt = duration === undefined ? Infinity : minExecutions
            const count = Math.min(executions, plateauAt, deadlineAt)
            const stop = count === executions ? "Executions" : count === plateauAt ? "Plateau" : "Duration"
            const options = { seed: 1, executions, minExecutions, plateau, duration }
            const report = yield* Fuzz.run(discard, () => false, options)
            assert.deepStrictEqual(report, {
              _tag: count === 0 ? "Passed" : "Exhausted",
              stats: {
                seed: 1,
                executions: count,
                discards: count,
                corpus: 0,
                features: {},
                regressions: 0,
                stale: 0,
                stoppedBy: stop
              }
            }, JSON.stringify(options))
          }
        }
      }
    }
  }))
