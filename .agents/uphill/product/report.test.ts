import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { FeedEnvelopeSchema } from "../../../packages/rpc/src/Uphill.ts"
import baseline from "../../../.smithers/flows/bench/gate/baseline.json"
import agentBaseline from "../../../packages/smithers/agent/regression/baseline.json"
import replay from "../../../packages/ci/benchmarks/results/2026-12-25-history-portability/report.json"
import { buildReport, busyHost, gatePath, points, type Gate } from "./report.ts"

const observations = agentBaseline.records.map(record => ({ ...record, kind: "score" }))
// Exercise the arithmetic with the real roster and known distributions.
// An end-to-end run uses the actual scheduler, SQLite, predictor and agent.
function inputs(): Gate {
  return {
    status: "passed", mode: "scheduled-measurement", node: "v26", platform: "linux", arch: "x64",
    baselineSha256: createHash("sha256").update(readFileSync(gatePath + "/baseline.json")).digest("hex"),
    samples: [10, 1, 40].map((ms, repetition) => ({
      repetition,
      results: baseline.cases.map(row => ({
        ...row, counts: { ...row.counts }, validated: true, elapsedMs: row.size * ms,
        latency: { rawMs: Array.from({ length: row.counts.pages ?? row.size }, (_, i) => i + 1).reverse() }
      }))
    }))
  }
}

test("directions, saturation and a miss that would round to 100", () => {
  expect(points(10, 5, "lower")).toBe(50)
  expect(points(0, 5, "lower")).toBe(100)
  expect(points(0, 100, "higher")).toBe(0)
  expect(points(99.9, 100, "higher")).toBe(99)
  expect(points(100, 100, "higher")).toBe(100)
  for (const x of [-1, NaN, Infinity]) expect(() => points(x, 5, "lower")).toThrow()
  expect(() => points(1, 0, "higher")).toThrow()
})

test("medians do not pool runs, p95 uses nearest rank, and the Smithers feed decodes the report", () => {
  const report = buildReport(inputs(), replay, observations)
  expect(report.categories[0].metrics[0].variable).toBe(true)
  expect(report.categories[1].metrics[0].variable).toBe(false)
  const decoded = FeedEnvelopeSchema.parse({ report }).report
  const [flow, journal, ci, agent] = decoded.categories
  expect(flow.metrics[0].value).toBe(10e6)
  expect(flow.metrics[0].unit).toBe("ns")
  expect(flow.metrics[0].score).toBe(50)
  expect(journal.metrics[0].value).toBe(973e6)
  expect(journal.metrics[2].value).toBe(33e6)
  expect(ci.metrics[0].value).toBe(205e9)
  expect(ci.metrics[0].target).toBe(110.5e9)
  expect(ci.score).toBe(85)
  expect(agent.score).toBe(100)
  const gains = decoded.opportunities.map(o => o.gain)
  expect(gains).toEqual([...gains].sort((a, b) => b - a))
  expect(gains).toContain(50 / 3)
  expect(decoded.opportunities.some(o => o.category === "agent")).toBe(false)
})

test("failed agent cases count against their group and point to a reproducible case", () => {
  const failed = observations.map(o => o.case === "structured-output-decode" ? { ...o, score: 0 } : o)
  const group = buildReport(inputs(), replay, failed).categories[3].metrics[0]
  expect(group.value).toBe(75)
  expect(group.description).toContain("structured-output-decode")
})

test("missing, duplicated, invalid or mismatched evidence cannot improve scores", () => {
  const gate = inputs()
  const build = () => buildReport(gate, replay, observations)
  const row = gate.samples[0].results[0]
  for (const mutation of [{ validated: false }, { elapsedMs: 0 }, { size: 1 }, { outputDigest: "" }, { counts: {} }]) {
    const original = { ...row }
    Object.assign(row, mutation)
    expect(build).toThrow()
    Object.assign(row, original)
  }
  gate.samples[0].results.find(r => r.id === "journal-append-1024")!.latency!.rawMs.pop()
  expect(build).toThrow()
  expect(() => buildReport({ ...inputs(), mode: "baseline-candidate" }, replay, observations)).toThrow()
  expect(() => buildReport({ ...inputs(), samples: [] }, replay, observations)).toThrow()
  expect(() => buildReport(inputs(), { ...replay, changes: 564 }, observations)).toThrow()
  expect(() => buildReport(inputs(), { ...replay, corpusSha256: "" }, observations)).toThrow()
  expect(() => buildReport(inputs(), replay, observations.slice(1))).toThrow()
  expect(() => buildReport(inputs(), replay, observations.map(() => observations[0]))).toThrow()
})

test("host load flags sustained contention and accepts older observations without load readings", () => {
  const gate = inputs()
  expect(busyHost(gate)).toBe(false)
  gate.samples[0].resources = { load1: 12, cpuSlots: 8 }
  gate.samples[1].resources = { load1: 8, cpuSlots: 8 }
  expect(busyHost(gate)).toBe(false)
  gate.samples[2].resources = { load1: 9, cpuSlots: 8 }
  expect(busyHost(gate)).toBe(true)
})
