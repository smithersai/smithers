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
const probe = { job: "test", matrix: {}, target: "//:test" }
const control = "//:independent"
const path = hash("src/helper.ts")
const generation = hash("cache " + revision)
const planted = hash("helper assertion")
const trial = (commit: string, failure: string | null) => {
  const result = { ...job, failure, output: hash("tests " + commit) }
  const baseline = { ...run, jobs: [result], revision: commit, firstFailureMs: failure ? 60 : null }
  const lane = (warm: boolean) => {
    const hit = warm && revision === commit
    const check = {
      schema: 1,
      kind: "check",
      ok: !failure,
      stale: false,
      dirty: false,
      cacheEnabled: true,
      revision: commit,
      results: [
        {
          label: probe.target,
          status: failure ? "failed" : hit ? "hit" : "ran",
          verdict: failure ? "fail" : "pass",
          key: hash("action " + commit)
        },
        { label: control, status: warm ? "hit" : "ran", verdict: "pass", key: hash("control") }
      ]
    }
    return { ...baseline, jobs: [{ ...result, status: hit ? "reused" : "ran", check }] }
  }
  return {
    revision: commit,
    event,
    expectedFailure: failure,
    baseline,
    cold: { ...lane(false), generation: hash("cache " + commit) },
    warm: { ...lane(true), source: generation }
  }
}
const paired = { ...trial(revision, null), probe }
const broken = { ...trial("b".repeat(40), planted), path, input: hash("broken") }
const recovered = { ...trial("c".repeat(40), null), path, input: hash("fixed") }
const change = { path, before: hash("original"), control, broken, recovered }

const blocked = (workflow: string, data: unknown, reason: string) => {
  const report = compareEvidence(workflow, data)
  expect(report.matched).toBe(false)
  expect(report.problems.join("\n")).toContain(reason)
  expect(report).not.toHaveProperty("coldDeltaMs")
  expect(report).not.toHaveProperty("warmDeltaMs")
}

it("keeps parity but withholds reuse and timing claims when all warm jobs ran fresh", () => {
  const report = compareEvidence(source, evidence)
  expect(report.matched).toBe(true)
  expect(report).not.toHaveProperty("warmDeltaMs")
  expect(report).not.toHaveProperty("coldDeltaMs")
  expect(report).toMatchObject({ accepted: true, reuse: { status: "none" } })
})

it("reports signed differences, including a warm slowdown, without touching the run records", () => {
  const cold = { ...paired.cold, wallMs: 90 }
  const warm = { ...paired.warm, wallMs: 130 }
  const report = compareEvidence(source, { ...paired, cold, warm })
  expect(report).toMatchObject({
    matched: true,
    accepted: true,
    reuse: { status: "verified", target: probe.target, generation, key: hash("action " + revision) },
    change: { status: "unknown" },
    coldDeltaMs: -10,
    warmDeltaMs: 30,
    runs: [{ lane: "baseline" }, { lane: "cold" }, {
      lane: "warm",
      setupMs: 20,
      jobs: [{ result: { status: "reused", output: hash("tests " + revision) } }]
    }]
  })
})

it("keeps self-reported reuse separate from verified hits", () => {
  const warm = { ...run, jobs: [{ ...job, status: "reused" }] }
  const report = compareEvidence(source, { ...evidence, warm })
  expect(report).toMatchObject({ matched: true, accepted: true, reuse: { status: "unknown" } })
  expect(report).not.toHaveProperty("warmDeltaMs")
  expect(compareEvidence(source, { ...evidence, warm }, "reuse").accepted).toBe(false)
  expect(compareEvidence(source, paired, "change")).toMatchObject({ accepted: false, reuse: { status: "verified" } })
})

it("links a fresh planted failure and recovery to one original cache generation", () => {
  const report = compareEvidence(source, { ...paired, change }, "change")
  expect(report).toMatchObject({
    matched: true,
    accepted: true,
    reuse: { status: "verified" },
    change: {
      status: "verified",
      path,
      control,
      trials: [
        { phase: "broken", status: "failed", expectedFailure: planted, revision: broken.revision },
        { phase: "recovered", status: "ran", expectedFailure: null, revision: recovered.revision }
      ]
    }
  })
})

const withheld = (data: unknown, reason: string, status = "unknown", workflow = source) => {
  const report = compareEvidence(workflow, data)
  expect(report).toMatchObject({ matched: true, accepted: false, reuse: { status } })
  expect(report.problems.join("\n")).toContain(reason)
  expect(report).not.toHaveProperty("coldDeltaMs")
  expect(report).not.toHaveProperty("warmDeltaMs")
}

it("requires a clean check tied to the original cold producer and selected typed job", () => {
  for (const invalid of [null, {}, { job: "test" }, { ...probe, target: 1 }, { ...probe, target: "" }]) {
    withheld({ ...paired, probe: invalid }, "missing job")
  }
  withheld({ ...broken, probe }, "passing original")
  withheld({ ...paired, probe: { ...probe, matrix: { node: "22" } } }, "matrix variant")
  withheld({ ...paired, probe: { ...probe, target: "//:missing" } }, "roster")
  withheld({ ...paired, cold: { ...paired.cold, generation: null } }, "generation")
  withheld({ ...paired, warm: { ...paired.warm, source: hash("other") } }, "source")
  const warm = paired.warm.jobs[0]!
  const proof = (check: unknown) => ({ ...paired, warm: { ...paired.warm, jobs: [{ ...warm, check }] } })
  withheld(proof(null), "receipt")
  for (
    const invalid of [
      { schema: 0 },
      { kind: "reproduce" },
      { dirty: true },
      { stale: true },
      { revision: broken.revision },
      { cacheEnabled: false },
      { results: "hit" }
    ]
  ) {
    withheld(proof({ ...warm.check, ...invalid }), "receipt")
  }
  withheld(proof({ ...warm.check, ok: false }), "outcome")
  const results = (rows: ReadonlyArray<unknown>) => proof({ ...warm.check, results: rows })
  const hit = warm.check.results[0]!
  const sibling = warm.check.results[1]!
  for (const invalid of [null, {}, { label: "" }, hit]) withheld(results([hit, invalid]), "duplicate target")
  for (const status of ["skipped", "cancelled"]) {
    withheld(results([hit, { ...sibling, status }]), "skipped", "skipped")
  }
  withheld(results([{ ...hit, status: "ran" }, sibling]), "ran fresh", "none")
  withheld(results([hit, { ...sibling, status: "ran" }]), "full reuse")
  withheld(results([hit]), "roster")
  withheld(results([hit, { ...sibling, label: "//:wrong" }]), "roster")
  withheld(results([{ ...hit, key: "" }, sibling]), "action key")
  withheld(results([{ ...hit, key: hash("wrong") }, sibling]), "keys differ")
  withheld(results([{ ...hit, status: "unknown" }, sibling]), "invalid status")
  withheld(results([{ ...hit, verdict: "flaky" }, sibling]), "mixed attempts")
  withheld(results([{ ...hit, status: "failed" }, sibling]), "target verdict")
  withheld(
    { ...paired, cold: { ...paired.cold, jobs: [{ ...job, output: warm.output, check: warm.check }] } },
    "cold hit"
  )
})

it("withholds timings on absent, mismatched or confounded changed-input evidence", () => {
  const reject = (fields: Record<string, unknown>, reason: string) =>
    withheld({ ...paired, change: { ...change, ...fields } }, reason, "verified")
  reject({ path: undefined }, "input identity")
  reject({ before: "" }, "input identity")
  for (const invalid of [1, probe.target, "//:absent"]) reject({ control: invalid }, "control")
  const shared = structuredClone(paired)
  for (const lane of [shared.cold, shared.warm]) lane.jobs[0]!.check.results[1]!.key = hash("action " + revision)
  withheld({ ...shared, change }, "control", "verified")
  reject({ broken: null }, "invalid evidence")
  reject({ recovered: {} }, "revision")
  reject({ broken: { ...broken, warm: null } }, "missing run")
  reject({ recovered: broken }, "repeated revision")
  reject({ broken: recovered }, "failure expectation")
  reject({ recovered: { ...recovered, input: broken.input } }, "unchanged input")
  reject({ recovered: { ...recovered, path: hash("other") } }, "unchanged input")
  reject({ broken: { ...broken, input: null } }, "unchanged input")
  reject({ recovered: { ...recovered, cold: { ...recovered.cold, generation } } }, "shared cold")
  reject({ recovered: { ...recovered, warm: { ...recovered.warm, source: broken.cold.generation } } }, "source")
  const drift = structuredClone(recovered)
  drift.warm.jobs[0]!.artifacts = hash("drift")
  reject({ recovered: drift }, "artifacts differ")
  const wrong = structuredClone(broken)
  wrong.warm.jobs[0]!.check.results[0]!.status = "hit"
  reject({ broken: wrong }, "target verdict")
  const changed = structuredClone(recovered)
  const warm = changed.warm.jobs[0]!.check.results
  const cold = changed.cold.jobs[0]!.check.results
  warm[1]!.status = "ran"
  reject({ recovered: changed }, "independent control")
  warm[1]!.status = "hit"
  warm[0]!.status = "hit"
  reject({ recovered: changed }, "producer")
  warm[0]!.key = cold[0]!.key = paired.cold.jobs[0]!.check.results[0]!.key
  reject({ recovered: changed }, "distinct key")
  warm[0]!.status = "ran"
  reject({ recovered: changed }, "distinct key")
  warm[1]!.label = cold[1]!.label = "//:different"
  reject({ recovered: changed }, "roster")
  warm.pop()
  cold.pop()
  reject({ recovered: changed }, "roster")
})

it("rejects unanimous failure evidence from the wrong typed leg", () => {
  const workflow = source + "\n    strategy: {matrix: {node: [22, '22']}}"
  const legs = <T extends ReturnType<typeof trial>>(original: T, wrong: boolean) => {
    const sample = structuredClone(original)
    for (const lane of [sample.baseline, sample.cold, sample.warm]) {
      lane.workflow = hash(workflow)
      const first = lane.jobs[0]!
      Object.assign(first, { matrix: { node: 22 }, failure: wrong ? null : sample.expectedFailure })
      Object.assign(lane, { jobs: [first, { ...job, matrix: { node: "22" }, failure: wrong ? planted : null }] })
    }
    return sample
  }
  const data = {
    ...legs(paired, false),
    probe: { ...probe, matrix: { node: 22 } },
    change: { ...change, broken: legs(broken, true) }
  }
  withheld(data, "wrong job or matrix variant", "verified", workflow)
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
    expect(JSON.parse(output.mock.calls[1]![0])).toMatchObject({
      matched: false,
      accepted: false,
      reuse: { status: "unknown" },
      change: { status: "unknown" }
    })
    writeFileSync(file, JSON.stringify({ ...evidence, cold: null }))
    expect(await runCommand()).toBe(1)
    writeFileSync(file, JSON.stringify(evidence))
    expect(await runCommand()).toBe(0)
    expect(output.mock.calls.map(([line]) => JSON.parse(line).matched)).toEqual([false, false, false, true])
    expect(readFileSync(workflow, "utf8")).toBe(source)
    expect(readFileSync(file, "utf8")).toBe(JSON.stringify(evidence))
    expect(readdirSync(dir).sort()).toEqual(["ci.yml", "runs.json"])
    const strict = (flag: string) => compare(["--evidence", workflow, file, flag])
    expect(await strict("--require-reuse")).toBe(1)
    writeFileSync(file, JSON.stringify(paired))
    expect(await strict("--require-reuse")).toBe(0)
    expect(await strict("--require-change")).toBe(1)
    writeFileSync(file, JSON.stringify({ ...paired, change }))
    expect(await strict("--require-change")).toBe(0)
    expect(output.mock.calls.slice(-4).map(([line]) => JSON.parse(line).accepted)).toEqual([false, true, false, true])
  } finally {
    output.mockRestore()
    rmSync(dir, { recursive: true })
  }
})
