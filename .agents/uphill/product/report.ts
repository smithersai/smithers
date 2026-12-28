import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import baseline from "../../../.smithers/flows/bench/gate/baseline.json"
import agentBaseline from "../../../packages/smithers/agent/regression/baseline.json"
import reference from "../../../packages/ci/benchmarks/results/2026-12-25-history-portability/report.json"

export const replayPath = "packages/ci/benchmarks/results/2026-12-25-history-portability"
export const gatePath = ".smithers/flows/bench/gate"
const baselineHash = createHash("sha256").update(readFileSync(gatePath + "/baseline.json")).digest("hex")

type Fixture = {
  id: string
  validated: boolean
  size: number
  outputDigest: string
  counts: Record<string, number | undefined>
  elapsedMs: number
  latency?: { rawMs: number[] }
}
export interface Gate {
  provenance?: import("../../../.smithers/flows/bench/gate/receipt.ts").Receipt
  gcExposed?: boolean
  status: string
  mode: string
  baselineSha256: string
  node: string
  platform: string
  arch: string
  samples: { repetition: number, results: Fixture[], resources?: { load1: number, cpuSlots: number } }[]
}
export type Observation = { case: string, scorer: string, kind: string, score?: number }
export type Replay = typeof reference

// One-minute load is a warning about contention, not a CPU utilization percentage.
export function busyHost(gate: Gate) {
  return gate.samples.filter(({ resources }) =>
    resources && resources.cpuSlots > 0 && resources.load1 > resources.cpuSlots
  ).length >= 2
}

export function points(value: number, target: number, better: "lower" | "higher") {
  assert(Number.isFinite(value) && value >= 0 && Number.isFinite(target) && target > 0, "Invalid measurement")
  const ratio = better === "higher" ? value / target : target / value
  return ratio >= 1 ? 100 : Math.min(99, Math.round(100 * ratio))
}

function metric(name: string, title: string, unit: string, value: number, target: number,
  description: string, note: string, samples: number[] = []) {
  const better = unit === "%" ? "higher" : "lower"
  // Uphill time values are in nanoseconds, including opportunity targets.
  const factor = unit === "ms" ? 1e6 : unit === "s" ? 1e9 : 1
  const convert = (n: number) => factor === 1 ? Number(n.toFixed(6)) : Math.round(n * factor)
  return {
    name, title, kind: factor === 1 ? "count" : "time", unit: factor === 1 ? unit : "ns",
    better, score: points(value, target, better), value: convert(value), target: convert(target),
    description, note, samples: samples.map(convert),
    variable: samples.length > 1 && Math.max(...samples) > 1.5 * Math.min(...samples),
    items: [{ name: "Measured", value: convert(value), note: description + " " + note }]
  }
}
type Metric = ReturnType<typeof metric>

function category(name: string, title: string, subject: string, source: string, metrics: Metric[]) {
  const mean = metrics.reduce((sum, m) => sum + m.score, 0) / metrics.length
  const score = mean === 100 ? 100 : Math.min(99, Math.round(mean))
  return { name, title, subject, source, metrics, score }
}

function positive(n: number) {
  assert(Number.isFinite(n) && n > 0, "Expected a positive observation")
  return n
}

function gateCategories(gate: Gate) {
  assert.equal(gate.status, "passed")
  assert.equal(gate.mode, "scheduled-measurement")
  assert.equal(gate.baselineSha256, baselineHash, "Unrecognized counter baseline")
  assert.deepEqual(gate.samples.map(s => s.repetition), [0, 1, 2], "Expected three warm repetitions")
  for (const { results } of gate.samples) {
    assert.equal(results.length, baseline.cases.length)
    for (const expected of baseline.cases) {
      const row = results.find(r => r.id === expected.id)
      assert(row?.validated === true && row.size === expected.size && row.outputDigest === expected.outputDigest,
        "Missing or invalid fixture " + expected.id)
      positive(row.elapsedMs)
      for (const [key, value] of Object.entries(expected.counts)) {
        const n: number = row.counts[key]!
        assert(Number.isSafeInteger(n) && n >= 0 && n <= Math.ceil(value * (1 + baseline.maxIncrease)),
          "Failed cost guard for " + row.id + "/" + key)
      }
      if (expected.counts.dispatches) assert.equal(row.counts.dispatches, expected.size)
    }
  }
  function measured(id: string, read: (r: Fixture) => number, name: string, title: string, unit: string,
    target: number, description: string, note: string) {
    const values = gate.samples.map(s => positive(read(s.results.find(r => r.id === id)!)))
    const median = [...values].sort((a, b) => a - b)[1]!
    // The shared feed retains item notes even when it drops extra export fields.
    const result = metric(name, title, unit, median, target, description, note, values)
    const warning = unit === "ms" && busyHost(gate) ? " High host load." : ""
    result.items[0].note += warning + (result.variable ? " High spread." : "") +
      " Warm runs in " + unit + " " + values.map(n => Number(n.toFixed(4))).join(", ") + "."
    return result
  }
  function tail(count: number) {
    return (r: Fixture) => {
      const samples = r.latency?.rawMs
      assert(samples?.length === count, "Incomplete latency distribution")
      return samples.map(positive).sort((a, b) => a - b)[Math.ceil(count * 0.95) - 1]!
    }
  }
  const step = (r: Fixture) => r.elapsedMs / r.size
  return [
    category("execution", "Flow execution", "64 steps × 3 runs", gatePath + "/corpus.mjs", [
      measured("scheduler-chain-64", step, "serial", "Serial step time", "ms", 5,
        "Elapsed time per completed step in a 64-step dependency chain with arithmetic actions.",
        "Profile the time between a completed step and dispatch of its dependent."),
      measured("scheduler-wide-64", step, "parallel", "Parallel batch time per step", "ms", 5,
        "Wall time divided by 64 independent steps with four execution slots. This measures throughput.",
        "Trace time waiting for a SQLite write slot as concurrency rises."),
      measured("scheduler-chain-64", r => r.counts.queries! / r.size, "queries", "SQL statements per step", "SQL/step", 75,
        "SQLite statement executions divided by completed steps in the serial chain.",
        "Look for repeated reads within one transaction. Keep ownership and durable writes intact."),
      measured("scheduler-chain-64", r => r.counts.writeTransactions! / r.size, "transactions",
        "Write transactions per step", "transactions/step", 5,
        "SQLite write transactions divided by completed steps in the serial chain. Each one waits for a synced commit.",
        "Find consecutive transactions that must both commit before the next side effect and join them.")
    ]),
    category("journal", "Journal", "1,024 events × 3 runs", gatePath + "/corpus.mjs", [
      measured("journal-append-1024", tail(1024), "append", "Durable append p95", "ms", 0.5,
        "95th percentile of 1,024 sequential journal writes through the unfenced append API.",
        "Measure how much of the slowest writes comes from transaction commit and WAL checkpoints."),
      measured("journal-replay-1024", r => r.elapsedMs, "replay", "History replay", "ms", 10,
        "Time to read and verify all 1,024 events from a reopened SQLite database in one page.",
        "Profile payload decoding separately from the SQL read. Verify every sequence and payload."),
      measured("journal-paging-1024", tail(34), "page", "Page read p95", "ms", 0.5,
        "95th percentile of 34 page reads, with a limit of 31 entries each.",
        "Check the cursor query plan and allocation cost on late pages.")
    ])
  ]
}

function feedback(report: Replay) {
  for (const key of ["corpusSha256", "workers", "seed", "holdout", "changes", "changesWithNewFailure"] as const)
    assert.equal(report[key], reference[key], "CI replay changed " + key)
  const roster = (r: Replay) => r.repositories.map(x => [x.repo, x.changes, x.changesWithNewFailure])
  assert.deepEqual(roster(report), roster(reference), "Incomplete CI replay")
  assert.equal(report.repositoriesWithNewFailure, reference.repositoriesWithNewFailure)
  const { warm, fresh, usual, restored } = report.arms
  assert.equal(usual.medianFirstFailureMs, reference.arms.usual.medianFirstFailureMs)
  const seconds = (ms: number) => positive(ms) / 1000
  const goal = seconds(reference.arms.warm.medianFirstFailureMs)
  const { sooner, later } = restored.versusFresh
  const n = report.changesWithNewFailure
  assert([sooner, later, restored.sameOrderAsWarm].every(x => Number.isSafeInteger(x) && x >= 0))
  assert(sooner + later <= n && restored.sameOrderAsWarm <= report.changes)
  return category("ci", "CI feedback", n + " failing changes", replayPath + "/README.md", [
    metric("restoreTime", "First failure after restoring history", "s", seconds(restored.medianFirstFailureMs), goal,
      "Median time to a newly failing check after copying observations and model in a four-worker simulation. " +
        "An empty runner took " + seconds(fresh.medianFirstFailureMs) + " s. Restoration won on " +
        sooner + " of " + n + " changes and lost on " + later + ". Transfer and queue time are excluded.",
      "Measure transfer and prediction time in a live trial. Inspect slower runs in replay-changes.json."),
    metric("warm", "First failure on a warm runner", "s", seconds(warm.medianFirstFailureMs), goal,
      "Median with prior runs available. Recorded order took " + seconds(usual.medianFirstFailureMs) +
        " s on the same changes. Queue and prediction costs are excluded.",
      "Inspect changes where the first new failure ran later. Validate ordering on an unseen corpus."),
    metric("restored", "Restored check order", "%", 100 * restored.sameOrderAsWarm / report.changes, 100,
      "Copying history and model preserved the full check order on " + restored.sameOrderAsWarm + " of " +
        report.changes + " held-out changes. Median wait was " + seconds(restored.medianFirstFailureMs) + " s.",
      "Compare store contents and ordering on machines that disagree. Never omit checks to shorten waits.")
  ])
}

function behavior(observations: readonly Observation[]) {
  const expected = agentBaseline.records
  assert.equal(observations.length, expected.length, "Incomplete agent suite")
  const rows = expected.map(record => {
    const row = observations.find(o => o.case === record.case)
    assert(row?.kind === "score" && row.scorer === record.scorer && (row.score === 0 || row.score === 1),
      "Missing or inconclusive agent case " + record.case)
    return row
  })
  function fraction(name: string, title: string, group: Observation[], note: string) {
    const failures = group.filter(o => o.score === 0)
    return metric(name, title, "%", 100 * (group.length - failures.length) / group.length, 100,
      (group.length - failures.length) + " of " + group.length + " scripted scenarios passed." +
      (failures.length ? " Failed cases include " + failures.map(o => o.case).join(", ") + "." : ""), note)
  }
  const output = /^(structured-output|correction-)/
  const limits = /checkpoint|park|cap-|max-frames|seat-/
  return category("agent", "Agent behavior", rows.length + " scripted cases", "packages/smithers/agent/regression/README.md", [
    fraction("output", "Structured output", rows.filter(r => output.test(r.case)),
      "Check decoding and correction limits on malformed responses."),
    fraction("limits", "Stops and permissions", rows.filter(r => limits.test(r.case)),
      "Check that denied actions stop with the expected reason and cannot continue without approval."),
    fraction("loop", "Tool use and completion", rows.filter(r => !output.test(r.case) && !limits.test(r.case)),
      "Check the handoff between tool results and the next turn, including completion guards.")
  ])
}

export function buildReport(gate: Gate, replay: Replay, observations: readonly Observation[]) {
  const categories = [...gateCategories(gate), feedback(replay), behavior(observations)]
  const opportunities = categories.flatMap(c => c.metrics.filter(m => m.score < 100).map(m => ({
    category: c.name, metric: m.name, value: m.value, target: m.target,
    gain: (100 - m.score) / c.metrics.length
  }))).sort((a, b) => b.gain - a.gain)
  return { categories, opportunities }
}
export type Report = ReturnType<typeof buildReport>
