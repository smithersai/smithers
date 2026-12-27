import assert from "node:assert/strict"
import { performance } from "node:perf_hooks"
import { test } from "node:test"
import { remainingChainDurations, selectOrdinaryIndex } from "../../src/internal/ScheduleOrder.ts"
import { planExecutionBatches, unitWeight, verifyVitestBatchReport } from "../../src/internal/TestUnitSchedule.ts"

const unit = (i) => ({
  label: `//test:u${String(i).padStart(6, "0")}`,
  file: `test/u${i}.test.ts`,
  key: `${i}`,
  reached: [{ path: "src/a.ts" }]
})
// Independent O(n*b) reference: scans every available bin instead of maintaining a heap.
const scanPlan = (selected, jobs, cap, durations, targetOrder) => {
  if (!selected.length) return []
  const cmp = (a, b) => a < b ? -1 : a > b ? 1 : 0
  const weight = (u) =>
    Number.isFinite(durations.get(u.label)) && durations.get(u.label) > 0
      ? durations.get(u.label)
      : Math.max(1, u.reached.length)
  const sorted = [...selected].sort((a, b) => weight(b) - weight(a) || cmp(a.label, b.label))
  if (cap === 1 || selected.length === 1) return sorted.map((u) => [u])
  const bins = Array.from(
    { length: Math.max(Math.min(jobs, selected.length), Math.ceil(selected.length / cap)) },
    () => ({ items: [], weight: 0 })
  )
  for (const u of sorted) {
    let chosen
    for (const bin of bins) {
      if (bin.items.length < cap && (chosen === undefined || bin.weight < chosen.weight)) chosen = bin
    }
    chosen.items.push(u)
    chosen.weight += weight(u)
  }
  for (const bin of bins) {
    bin.items.sort((a, b) => targetOrder.get(a.label) - targetOrder.get(b.label) || cmp(a.label, b.label))
  }
  bins.sort((a, b) => b.weight - a.weight || cmp(a.items[0].label, b.items[0].label))
  return bins.map((b) => b.items)
}

test("heap batching matches independent scan across 1200 seeded workloads", () => {
  let state = 0xdec25
  const next = (n) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state % n
  }
  for (let trial = 0; trial < 1200; trial++) {
    const selected = Array.from({ length: next(90) }, (_, i) => unit(i))
    const jobs = next(12) + 1, cap = next(20) + 1
    const durations = new Map(selected.map((u) => [u.label, [NaN, Infinity, -2, 0, 1, 1, 20, 500][next(8)]]))
    const order = new Map(selected.map((u, i) => [u.label, selected.length - i]))
    // Shuffle selected to catch accidental input-order dependency.
    for (let i = selected.length - 1; i > 0; i--) {
      const j = next(i + 1)
      ;[selected[i], selected[j]] = [selected[j], selected[i]]
    }
    const actual = planExecutionBatches(selected, { jobs, maxBatchSize: cap, durations, targetOrder: order })
    assert.deepEqual(actual, scanPlan(selected, jobs, cap, durations, order), `seed=0xdec25 trial=${trial}`)
    assert.equal(new Set(actual.flat()).size, selected.length)
    assert.ok(actual.every((b) => b.length <= cap && b.length > 0))
    assert.equal(
      actual.length,
      selected.length === 0 ? 0 : Math.max(Math.min(jobs, selected.length), Math.ceil(selected.length / cap))
    )
  }
})

test("invalid weight and batch bounds remain finite and never lose units", () => {
  const selected = Array.from({ length: 7 }, (_, i) => unit(i))
  for (const invalid of [NaN, Infinity, -Infinity, -1, 0, 0.5]) {
    const batches = planExecutionBatches(selected, { jobs: invalid, maxBatchSize: invalid })
    assert.equal(batches.length, 7)
    assert.ok(batches.every((b) => b.length === 1))
    assert.equal(
      unitWeight(selected[0], new Map([[selected[0].label, invalid]])),
      Number.isFinite(invalid) && invalid > 0 ? invalid : 1
    )
  }
})

const expected = [unit(0), unit(1)].map((u) => ({ unit: u, aliases: [u.file, `/real/${u.file}`] }))
const suite = (i, extra = {}) => ({
  name: `test/u${i}.test.ts`,
  status: "passed",
  startTime: 100,
  endTime: 120,
  assertionResults: [{ status: "passed" }],
  ...extra
})
const verify = (report, exitPassed = true) =>
  verifyVitestBatchReport(JSON.stringify(report), expected, { cwd: "/work", exitPassed, fallbackError: "fallback" })
const good = () => ({ success: true, numFailedTests: 0, numFailedTestSuites: 0, testResults: [suite(0), suite(1)] })

test("native report contract accepts exact aliases and preserves durations", () => {
  const report = good()
  report.testResults[1].name = "/real/test/u1.test.ts"
  const r = verify(report)
  assert.equal(r.reportValid, true)
  assert.equal(r.globalFailure, false)
  assert.deepEqual([...r.verdicts.values()], [{ status: "passed", durationMs: 20 }, {
    status: "passed",
    durationMs: 20
  }])
})

test("malformed assertion records fail closed, including null and unknown status", () => {
  for (const value of [null, 3, "passed", {}, [], { status: "pass" }, { status: null }, [null]]) {
    const report = good()
    report.testResults[0].assertionResults = [value]
    let r
    assert.doesNotThrow(() => {
      r = verify(report)
    }, `malformed ${JSON.stringify(value)} must fail closed without throwing`)
    assert.equal(r.reportValid, false, JSON.stringify(value))
    assert.equal(r.globalFailure, true)
    assert.ok([...r.verdicts.values()].every((v) => v.status === "unaccounted"))
  }
})

test("duplicate, missing, crashing and failed assertions cannot be promoted to success", () => {
  const duplicate = good()
  duplicate.testResults.push(suite(0))
  assert.equal(verify(duplicate).verdicts.get(expected[0].unit).status, "failed")
  const missing = good()
  missing.testResults.pop()
  assert.equal(verify(missing).verdicts.get(expected[1].unit).status, "unaccounted")
  assert.equal(verify(good(), false).globalFailure, true)
  for (const field of ["numFailedTests", "numFailedTestSuites"]) {
    const report = good()
    report[field] = 1
    assert.equal(verify(report).globalFailure, true)
  }
  const report = good()
  report.testResults[0].assertionResults = [{ status: "failed", failureMessages: ["real failure"] }]
  const r = verify(report)
  assert.deepEqual(r.verdicts.get(expected[0].unit), { status: "failed", durationMs: 20, error: "real failure" })
  const extra = good()
  extra.testResults.push(suite(9, { status: "failed" }))
  assert.equal(verify(extra).globalFailure, true)
})

test("seeded DAG critical paths match an independent recursive path oracle", () => {
  let state = 0xc0171ca1
  const next = (n) => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0
    return state % n
  }
  for (let trial = 0; trial < 400; trial++) {
    const order = Array.from({ length: next(18) + 1 }, (_, i) => `n${i}`)
    const edges = new Map(order.map((x, i) => [x, order.slice(i + 1).filter(() => next(4) === 0)]))
    const durations = new Map(order.map((x) => [x, [0, NaN, -1, Infinity, 1, 10, 100][next(7)]]))
    const valid = (x) => Number.isFinite(x) && x > 0 ? x : 0
    const oracle = (x) => valid(durations.get(x)) + Math.max(0, ...edges.get(x).map(oracle))
    const actual = remainingChainDurations(order, edges, durations)
    if (order.every((x) => valid(durations.get(x)) === 0)) assert.equal(actual, undefined)
    else for (const x of order) assert.equal(actual.get(x), oracle(x), `trial=${trial} label=${x}`)
    const exclusive = new Set(order.filter(() => next(3) === 0)),
      priority = new Map(order.map((x) => [x, [NaN, -2, 0, 1, Infinity][next(5)]]))
    const candidates = order.map((x, i) => ({ x, i })).filter(({ x }) => !exclusive.has(x))
    candidates.sort((a, b) =>
      (Number.isFinite(priority.get(b.x)) ? priority.get(b.x) : 0) -
        (Number.isFinite(priority.get(a.x)) ? priority.get(a.x) : 0) ||
      (actual?.get(b.x) ?? 0) - (actual?.get(a.x) ?? 0) || a.i - b.i
    )
    assert.equal(selectOrdinaryIndex(order, exclusive, priority, actual), candidates[0]?.i ?? -1)
  }
})

test("bounded scheduling cost: 30,000 units, cap eight, under ten seconds", (t) => {
  const selected = Array.from({ length: 30000 }, (_, i) => unit(i))
  const start = performance.now(), batches = planExecutionBatches(selected, { jobs: 8, maxBatchSize: 8 })
  const elapsed = performance.now() - start
  assert.equal(batches.length, 3750)
  assert.equal(new Set(batches.flat()).size, 30000)
  assert.ok(batches.every((b) => b.length === 8))
  assert.ok(elapsed < 10000, `elapsed=${elapsed}ms`)
  t.diagnostic(
    JSON.stringify({
      units: 30000,
      batches: batches.length,
      elapsedMs: elapsed,
      budgetMs: 10000,
      method: "single warm-process run; coarse runaway guard, not a speedup claim"
    })
  )
})
