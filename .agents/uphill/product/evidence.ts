import assert from "node:assert/strict"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { Runner } from "../../../packages/smithers/agent/evals/src/index.ts"
import reference from "../../../packages/ci/benchmarks/results/2026-12-25-history-portability/report.json"
import type { Replay } from "./report.ts"

// The scripted scorer includes full expected and actual payloads in its reason.
// Keep only names of mismatched fields. Never publish a model response or stack.
function differences(reason: string | undefined) {
  const fields = ["kind", "value", "failure", "modelCalls", "flowCalls"]
  const match = reason?.match(/^expected (.+), observed (.+)$/)
  if (match) {
    try {
      const [expected, actual] = [JSON.parse(match[1]), JSON.parse(match[2])]
      const changed = fields.filter(key => JSON.stringify(expected[key]) !== JSON.stringify(actual[key]))
      if (changed.length) return "Mismatch in " + changed.join(", ")
    } catch { /* The scorer may truncate long reasons. */ }
  }
  return "Observation differs from the scripted expectation"
}

export function agentEvidence(run: Pick<Runner.RunResult, "cases" | "observations">) {
  const observations = run.observations.map(o => ({
    case: o.case, scorer: o.scorer, kind: o.kind, ...(o.kind === "score" ? { score: o.score } : {})
  }))
  const issues = [
    ...run.cases.flatMap(c => {
      if (c.error) return [{ case: c.case, reason: c.error.code +
        (/timed out/i.test(c.error.message) ? " timed out" : " failed") }]
      return c.ungraded ? [{ case: c.case, reason: c.ungraded }] : []
    }),
    ...run.observations.filter(o => o.kind !== "score" || o.score !== 1).map(o => ({
      case: o.case, reason: o.kind === "score" ? differences(o.reason) : "Inconclusive scorer result"
    }))
  ]
  return { observations, issues, incomplete: run.cases.some(c => c.error || c.ungraded) }
}

type Change = {
  runId: string
  checks: number
  newlyFailing: number
  sameOrderAsWarm: Record<string, boolean>
  firstFailureMs?: Record<string, number>
}

// Only the fixed public replay's counts, run IDs, timings and order comparisons
// leave scratch. The full predictor stores and training data stay temporary.
function cleanChange(row: Change, repo: string) {
  const { runId, checks, newlyFailing } = row
  assert(typeof runId === "string" && /^\d{1,20}$/.test(runId))
  assert(Number.isSafeInteger(checks) && Number.isSafeInteger(newlyFailing) &&
    checks > 0 && newlyFailing >= 0 && newlyFailing <= checks)
  const arms = ["usual", "fresh", "warm", "restored"]
  const sameOrderAsWarm = Object.fromEntries(arms.map(name => {
    const same = row.sameOrderAsWarm[name]
    assert(typeof same === "boolean")
    return [name, same]
  }))
  const firstFailureMs = newlyFailing ? Object.fromEntries(arms.map(name => {
    const ms = row.firstFailureMs?.[name]
    assert(ms !== undefined && Number.isFinite(ms) && ms >= 0)
    return [name, ms]
  })) : undefined
  return { repo, runId, checks, newlyFailing, sameOrderAsWarm, firstFailureMs }
}

export function collectReplay(directory: string, evidenceFile: string, run: () => void): Replay {
  let report: Replay | undefined
  const missing: string[] = []
  try {
    run()
    report = JSON.parse(readFileSync(join(directory, "report.json"), "utf8"))
  } finally {
    const completed = reference.repositories.flatMap(({ repo, changes: count }) => {
      const path = join(directory, repo.replace("/", "__"))
      const rows: ReturnType<typeof cleanChange>[] = []
      try {
        // A killed child may leave a torn last line. Keep the verified prefix.
        const lines = readFileSync(join(path, "changes.jsonl"), "utf8").split("\n")
        const tail = lines.pop()
        const seen = new Set<string>()
        for (const line of lines) {
          const row = cleanChange(JSON.parse(line), repo)
          assert(rows.length < count && !seen.has(row.runId))
          rows.push(row)
          seen.add(row.runId)
        }
        assert(!tail && rows.length === count && existsSync(join(path, "result.json")))
      } catch { missing.push(repo) }
      return rows
    })
    writeFileSync(evidenceFile, JSON.stringify({
      status: report && !missing.length ? "complete" : "incomplete", missing, changes: completed
    }) + "\n")
  }
  assert(report && !missing.length, "Incomplete replay evidence for " + missing.join(", "))
  return report
}
