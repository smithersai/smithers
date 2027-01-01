import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { EvalError } from "../../../packages/smithers/agent/evals/src/EvalError.ts"
import { receipt } from "../../../.smithers/flows/bench/gate/receipt.ts"
import { fingerprint, verifyCheckout, verifyGate } from "./provenance.ts"
import { agentEvidence, collectReplay } from "./evidence.ts"
import { FeedEnvelopeSchema } from "../../../packages/rpc/src/Uphill.ts"
import baseline from "../../../.smithers/flows/bench/gate/baseline.json"
import agentBaseline from "../../../packages/smithers/agent/regression/baseline.json"
import replay from "../../../packages/ci/benchmarks/results/2026-12-25-history-portability/report.json"
import { buildReport, busyHost, gatePath, points, type Gate } from "./report.ts"
import { render } from "./view.tsx"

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

test("the report distinguishes close misses from an exact target", () => {
  for (const [ms, display] of [[5.004, "5.004 ms"], [5.0000004, "&gt;5 ms"]] as const) {
    const gate = inputs()
    for (const sample of gate.samples)
      sample.results.find(row => row.id === "scheduler-chain-64")!.elapsedMs = ms * 64
    const report = buildReport(gate, replay, observations)
    expect(report.categories[0].metrics[0].score).toBe(99)
    const html = render({ version: 2, commit: "a".repeat(40), run: "test", environment: "test",
      updatedAt: "2026-12-31T00:00:00Z", workload: "test", busy: false, report })
    expect(html).toContain("Measured </span>" + display + "<small")
  }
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
  expect(ci.metrics[0].value).toBe(110.5e9)
  expect(ci.metrics[0].target).toBe(110.5e9)
  expect(ci.score).toBe(100)
  expect(agent.score).toBe(100)
  const gains = decoded.opportunities.map(o => o.gain)
  expect(gains).toEqual([...gains].sort((a, b) => b - a))
  expect(gains).toContain(50 / 4)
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

test("restored time responds to the copied history and keeps the empty runner as a control", () => {
  const sample = structuredClone(replay)
  const ci = () => buildReport(inputs(), sample, observations).categories[2]
  sample.arms.fresh.medianFirstFailureMs = 300_000
  expect(ci().score).toBe(100)
  expect(ci().metrics[0].description).toContain("300 s")
  sample.arms.restored.medianFirstFailureMs = 205_000
  expect(ci().score).toBe(85)
  expect(ci().metrics[0].value).toBe(205e9)
})

test("the shared feed keeps timing warnings and warm samples in item notes", () => {
  const gate = inputs()
  for (const sample of gate.samples) sample.resources = { load1: 42, cpuSlots: 8 }
  const report = buildReport(gate, replay, observations)
  const flow = FeedEnvelopeSchema.parse({ report }).report.categories[0]
  expect(flow.metrics[0].items[0].note).toContain("High host load. High spread. Warm runs in ms 10, 1, 40.")
  expect(flow.metrics[2].items[0].note).not.toContain("High host load.")
})

test("only the same job, revision, fixture definition and originating host can supply measurements", () => {
  const env = { GITHUB_ACTIONS: "true", GITHUB_SHA: "a".repeat(40), GITHUB_RUN_ID: "123",
    GITHUB_RUN_ATTEMPT: "2", GITHUB_JOB: "benchmark-observations" }
  const expected = receipt(env)!
  const gate = { ...inputs(), provenance: expected, platform: process.platform, arch: process.arch, gcExposed: true }
  expect(verifyGate(gate, expected, env.GITHUB_SHA)).toEqual(expected)
  for (const provenance of [undefined, receipt({ ...env, GITHUB_RUN_ATTEMPT: "1" }),
    receipt({ ...env, GITHUB_RUN_ID: "124" }), receipt({ ...env, GITHUB_SHA: "b".repeat(40) }),
    { ...expected, definition: "changed" }, { ...expected, origin: "other" }]) {
    expect(() => verifyGate({ ...gate, provenance }, expected, env.GITHUB_SHA)).toThrow()
  }
  expect(() => verifyGate(gate, expected, "b".repeat(40))).toThrow()
  expect(() => verifyGate({ ...gate, gcExposed: false }, expected, env.GITHUB_SHA)).toThrow()
  expect(receipt({})).toBeUndefined()
  expect(() => receipt({ GITHUB_ACTIONS: "true" })).toThrow()
})

test("workload identity follows fixtures and expectations across production changes", () => {
  const source = receipt({ SMITHERS_BENCH_REVISION: "a".repeat(40), SMITHERS_BENCH_RUN: "local" })!
  const original = fingerprint(source, replay)
  const changed = (suffix: string) => fingerprint(source, replay, path =>
    readFileSync(path, "utf8") + (path.endsWith(suffix) ? "edit" : ""))
  for (const path of ["agent.eval.ts", "subject.ts", "run.mjs", "summarize.mjs", "report.ts", "agent.ts", "evidence.ts"]) {
    expect(changed(path)).not.toBe(original)
  }
  expect(fingerprint({ ...source, definition: "changed slots" }, replay)).not.toBe(original)
  expect(fingerprint({ ...source, revision: "b".repeat(40), run: "new" }, replay)).toBe(original)
  expect(changed("PlanScheduler.ts")).toBe(original)
})

test("agent crashes and mismatches keep case diagnostics without execution data", () => {
  const error = new EvalError({ code: "executor", message: "timed out with private content" })
  const evidence = agentEvidence({
    cases: [{ case: "crash", observations: [], error }],
    observations: [{ case: "mismatch", scorer: "test", stepKey: "test", at: "now", kind: "score", score: 0,
      reason: 'expected {"value":"private"}, observed {"value":"payload"}' }]
  })
  expect(evidence.incomplete).toBe(true)
  expect(evidence.issues).toEqual([{ case: "crash", reason: "executor timed out" },
    { case: "mismatch", reason: "Mismatch in value" }])
  expect(JSON.stringify(evidence)).not.toMatch(/private|payload/)
})

test("a failed replay saves validated completed changes without copying training stores", () => {
  const root = mkdtempSync(join(tmpdir(), "uphill-evidence-"))
  try {
    const first = replay.repositories[0]!
    const repo = join(root, first.repo.replace("/", "__"))
    mkdirSync(repo)
    const file = join(root, "evidence.json")
    const order = { usual: false, warm: true, fresh: false, restored: true }
    const changes = Array.from({ length: first.changes }, (_, i) =>
      ({ runId: String(i), checks: 4, newlyFailing: 0, sameOrderAsWarm: order, extra: "private" }))
    expect(() => verifyCheckout("a".repeat(40), root)).toThrow(/clean jj workspace/)
    writeFileSync(join(repo, "changes.jsonl"), changes.map(c => JSON.stringify(c) + "\n").join(""))
    writeFileSync(join(repo, "result.json"), JSON.stringify({ changes }))
    const second = replay.repositories[1]!
    const partial = join(root, second.repo.replace("/", "__"))
    mkdirSync(partial)
    writeFileSync(join(partial, "changes.jsonl"), JSON.stringify(changes[0]) + '\n{"runId":')
    expect(() => collectReplay(root, file, () => { throw new Error("child stopped") })).toThrow("child stopped")
    const result = JSON.parse(readFileSync(file, "utf8"))
    expect(result.status).toBe("incomplete")
    expect(result.changes).toHaveLength(first.changes + 1)
    expect(result.changes.at(-1).repo).toBe(second.repo)
    expect(result.missing).toContain(second.repo)
    expect(result.missing).toHaveLength(replay.repositories.length - 1)
    expect(JSON.stringify(result)).not.toContain("private")
    writeFileSync(join(root, "report.json"), JSON.stringify(replay))
    expect(() => collectReplay(root, file, () => {})).toThrow(/Incomplete replay/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
