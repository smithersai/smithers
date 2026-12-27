import { createHash } from "node:crypto"
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it, vi } from "vitest"
import { compare } from "../../src/live/Compare.vibe"
import { compareEvidence } from "../../src/live/Evidence.ts"

const source = "on: push\njobs:\n  test:\n    steps: [{run: npm test}]"
const hash = (text: string) => createHash("sha256").update(text).digest("hex")
const revision = "a".repeat(40)
const event = "push"
const job = { job: "test", matrix: {}, status: "ran", output: hash("tests"), artifacts: hash("[]"), failure: null }
const run = {
  revision,
  event,
  workflow: hash(source),
  wallMs: 100,
  setupMs: 20,
  firstFailureMs: null,
  persistedCredentials: false,
  excludedSteps: [],
  jobs: [job]
}
const evidence = { revision, event, expectedFailure: null, baseline: run, cold: run, warm: run }

const blocked = (workflow: string, data: unknown, reason: string) => {
  const report = compareEvidence(workflow, data)
  expect(report.matched).toBe(false)
  expect(report.problems.join("\n")).toContain(reason)
  expect(report).not.toHaveProperty("coldDeltaMs")
  expect(report).not.toHaveProperty("warmDeltaMs")
}

it("reports signed differences, including a warm slowdown, without touching the run records", () => {
  const cold = { ...run, wallMs: 90 }
  const warm = { ...run, wallMs: 130, jobs: [{ ...job, status: "reused" }] }
  const report = compareEvidence(source, { ...evidence, cold, warm })
  expect(report).toMatchObject({
    matched: true,
    coldDeltaMs: -10,
    warmDeltaMs: 30,
    runs: [{ lane: "baseline" }, { lane: "cold" }, {
      lane: "warm",
      setupMs: 20,
      jobs: [{ result: { status: "reused", output: job.output } }]
    }]
  })
})

it("derives every required job and typed leg from the workflow, not a supplied count or the baseline", () => {
  const workflow = `on: [push, pull_request]
jobs:
  test:
    steps: [{run: npm test}]
    strategy:
      matrix:
        node: [22, 24, 26]
        exclude: [{node: 22}]
        include: [{node: 20, os: linux}]
  build:
    steps: [{run: npm run build}]`
  const test = (node: number | string) => ({ ...job, matrix: { node } })
  const build = { ...job, job: "build" }
  const included = { ...job, matrix: { os: "linux", node: 20 } }
  const baseline = { ...run, workflow: hash(workflow), jobs: [build, test(24), included, test(26)] }
  const data = { ...evidence, baseline, cold: baseline, warm: { ...baseline, jobs: [...baseline.jobs].reverse() } }
  expect(compareEvidence(workflow, data).matched).toBe(true)
  const gap = { ...baseline, jobs: [build, test(24), test(26)] }
  blocked(workflow, { ...data, baseline: gap, cold: gap, warm: gap }, "missing")
  const duplicate = { ...gap, jobs: [...gap.jobs, test(26)] }
  blocked(workflow, { ...data, warm: duplicate }, "unexpected or duplicate")
  const changed = { ...gap, jobs: [...gap.jobs, test("20")] }
  blocked(workflow, { ...data, cold: changed }, "unexpected or duplicate")
})

it("blocks invalid evidence and event or revision ambiguity", () => {
  blocked(source, null, "invalid evidence")
  blocked(source, { ...evidence, revision: "abc" }, "revision")
  blocked(source, { ...evidence, expectedFailure: "failed" }, "expectation")
  blocked(source, { ...evidence, event: "pull_request_target" }, "unsupported event")
  blocked(source, { ...evidence, event: "pull_request" }, "absent or filtered")
  blocked("on: {push: {branches: [main]}}", evidence, "filtered")
  for (const invalid of ["foo: [", "null"]) blocked(invalid, evidence, "invalid workflow")
  for (const invalid of ["on: {push: null}", "on: {push: {}}\njobs: {}"]) blocked(invalid, evidence, "missing jobs")
  for (const invalid of ["null", "{if: false}", "{uses: x}", "{}", "{steps: []}"]) {
    blocked("on: push\njobs: {test: " + invalid + "}", evidence, "conditional, reusable or empty")
  }
  const strategy = (value: string) => source + "\n    strategy: " + value
  blocked(strategy("null"), evidence, "invalid strategy")
  blocked(strategy("{matrix: dynamic}"), evidence, "unresolved matrix")
  blocked(strategy("{matrix: {node: [22, 22]}}"), evidence, "ambiguous matrix")
  for (
    const cold of [null, { ...run, revision: "b".repeat(40) }, { ...run, event: "pull_request" }, {
      ...run,
      workflow: hash("other")
    }]
  ) {
    blocked(source, { ...evidence, cold }, "missing run or different")
  }
})

it("withholds timings for incomplete or contradictory job evidence", () => {
  const reject = (update: Record<string, unknown>, reason: string) =>
    blocked(source, { ...evidence, cold: { ...run, ...update } }, reason)
  for (const fields of [{ wallMs: -1 }, { setupMs: null }, { setupMs: 101 }, { jobs: null }]) {
    reject(fields, "invalid timing")
  }
  for (const invalid of [null, { job: 3 }, { job: "test" }]) reject({ jobs: [invalid] }, "invalid job")
  for (const fields of [{ status: "reused" }, { failure: "failed" }, { output: null }, { artifacts: null }]) {
    reject({ jobs: [{ ...job, ...fields }] }, "invalid")
  }
  for (const fields of [{ output: hash("other") }, { artifacts: hash("missing artifact") }]) {
    reject({ jobs: [{ ...job, ...fields }] }, "verdict, output or artifacts differ")
  }
  reject({ jobs: [{ ...job, status: "excluded" }] }, "excluded")
  reject({ persistedCredentials: true }, "credentials")
  reject({ excludedSteps: ["upload"] }, "excluded steps")
  reject({ excludedSteps: null }, "excluded steps")
  reject({ firstFailureMs: 22 }, "invalid first failure time")
  reject({ jobs: [{ ...job, failure: hash("unplanned") }] }, "unexpected failure")
  blocked(source, { ...evidence, baseline: { ...run, jobs: [] } }, "missing")
})

it("requires fresh evidence for the exact planted failure and distinguishes recovery", () => {
  const expectedFailure = hash("planted: helper")
  const bad = { ...job, failure: expectedFailure }
  const failed = { ...run, firstFailureMs: 60, jobs: [bad] }
  const data = { ...evidence, expectedFailure, baseline: failed, cold: failed, warm: failed }
  const report = compareEvidence(source, data)
  expect(report.matched).toBe(true)
  expect(report).not.toHaveProperty("warmDeltaMs")
  blocked(source, { ...data, warm: run }, "expected failure was not observed")
  blocked(source, { ...data, warm: { ...failed, jobs: [{ ...bad, status: "reused" }] } }, "invalid")
  for (const firstFailureMs of [null, 101]) {
    blocked(source, { ...data, warm: { ...failed, firstFailureMs } }, "invalid first failure time")
  }
  blocked(source, { ...evidence, warm: failed }, "unexpected failure")
  expect(compareEvidence(source, evidence).matched).toBe(true)
})

it("reads only the two named files and returns a failing exit for blocked comparisons", async () => {
  const dir = mkdtempSync(join(tmpdir(), "evidence-"))
  const workflow = join(dir, "ci.yml")
  const file = join(dir, "runs.json")
  const output = vi.spyOn(console, "log").mockImplementation(() => undefined)
  try {
    const runCommand = () => compare(["--evidence", workflow, file])
    expect(await runCommand()).toBe(1)
    writeFileSync(workflow, source)
    writeFileSync(file, "{")
    expect(await runCommand()).toBe(1)
    writeFileSync(file, JSON.stringify({ ...evidence, cold: null }))
    expect(await runCommand()).toBe(1)
    writeFileSync(file, JSON.stringify(evidence))
    expect(await runCommand()).toBe(0)
    expect(output.mock.calls.map(([line]) => JSON.parse(line).matched)).toEqual([false, false, false, true])
    expect(readFileSync(workflow, "utf8")).toBe(source)
    expect(readFileSync(file, "utf8")).toBe(JSON.stringify(evidence))
    expect(readdirSync(dir).sort()).toEqual(["ci.yml", "runs.json"])
  } finally {
    output.mockRestore()
    rmSync(dir, { recursive: true })
  }
})
