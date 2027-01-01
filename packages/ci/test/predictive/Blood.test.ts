import * as NodeServices from "@effect/platform-node/NodeServices"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it, vi } from "vitest"
import { analyzeBlood, BloodEvidence, bloodProfile, bloodTraceTargets } from "../../src/predictive/Blood.ts"
import { collectBlood } from "../../src/predictive/BloodCommand.vibe"
import { predict } from "../../src/predictive/Cli.vibe"
import { parsePredictArgs } from "../../src/predictive/CliArgs.ts"
import { PendingChange } from "../../src/predictive/Contract.ts"
import { HistoryIndex } from "../../src/predictive/Features.ts"
import { planChange } from "../../src/predictive/Policy.ts"
import { FI } from "../../src/predictive/Signals.ts"
import fixture from "../fixtures/blood-0.0.30.json" with { type: "json" }
import { commit, repository } from "../native/repo.ts"

// Blood 0.0.30, stripped of unused fields. The test calls bump twice. Both
// calls reach clamp, with different branches. Its sibling never calls either.
const clamped = "src/tests.blood#clamped"
const unrelated = "src/tests.blood#unrelated"
const report = fixture.traces[0]!
const test = report.choices[0]!
const observation = test.observation
const current = analyzeBlood(fixture)
const nativeProfile = {
  schema: "blood.profile.v1",
  ok: true,
  exit_code: 0,
  target: {
    entry: "main",
    head: fixture.listing.head.slice(0, 8),
    triple: fixture.listing.target,
    emit_hash: fixture.listing.compiler_hash.slice(0, 8),
    cpu: "arm64",
    build_mode: "hybrid",
    objdump: "private"
  },
  summary: {
    runs: 1,
    wall_ns: 100,
    rss_bytes: 1024,
    binary_bytes: 2000,
    heap_allocs: 1,
    heap_bytes: 8,
    buffer_copies: 0,
    load_elevated: false,
    run_results: ["private"]
  },
  static_census: null,
  hot: [{ fn_name: "clamp", size_bytes: 12, frame_bytes: 4, spills: 0, traps: 2, file: "private" }]
}
const baseline = { completedAt: 101, evidence: current }
const next = { ...fixture, at: 102, commit: "next", traces: [], baseline }
const plan = (evidence: BloodEvidence) => planChange(evidence.change, undefined, { stage: "local", mode: "shadow" })

describe("Blood compiler evidence", () => {
  it("can score both tests in one file without running them", () => {
    expect(Schema.is(BloodEvidence)(current)).toBe(true)
    expect(Schema.is(PendingChange)(current.change)).toBe(true)
    expect(current.change.candidates.map((c) => [c.target, c.graphDistance])).toEqual([[clamped, 2], [unrelated, -1]])
    expect(current.definitions).toMatchObject([
      { name: "bump", mutates: true, callees: 1 },
      { name: "clamp", ensures: true, cc: 2 }
    ])
    expect(analyzeBlood({ ...fixture, traces: [] }).change).toEqual(current.change)
    expect(plan(current).priorityOrder).toEqual([clamped, unrelated])
    expect(plan(current).skippedTargets).toEqual([])
    const edited = analyzeBlood({ ...fixture, changed: ["src/tests.blood"] })
    expect(plan(edited).decisions.every((item) => item.mandatory)).toBe(true)
    const sibling = analyzeBlood({ ...fixture, changed: ["test/clamped.test.blood"], reaching: null })
    expect(new HistoryIndex().extract(sibling.change, sibling.change.candidates[0]!)[FI.directTestFileMatch]).toBe(0)
  })

  it("preserves the ordered VM history without signatures, raw kinds, diagnostics or test output", () => {
    expect(current.traces[0]).toMatchObject({ passed: true, steps: 77, events: 82, truncated: false })
    expect(bloodProfile(current)[0]!.symbols.find((s) => s.symbol === "fixture:clamp")).toEqual({
      symbol: "fixture:clamp",
      calls: 2,
      returns: 2,
      steps: 27,
      branches: { 1: 1, 2: 1, 3: 1, 4: 2, 5: 1, 6: 2 }
    })
    const history = ["Call", "Branch", { Branch: {} }, { Trap: "secret" }, "secret"].map((kind, step) => ({
      kind,
      step,
      symbol: "fixture:clamped"
    }))
    const failed = { ...observation, history, stdout: "secret", stderr: "secret", stop: "Failed" }
    const evidence = analyzeBlood({
      ...fixture,
      check: { ...fixture.check, diagnostics: ["secret"] },
      traces: [{ ...report, ok: false, exit_code: 1, choices: [{ ...test, observation: failed }] }]
    })
    expect(evidence.traces[0]).toMatchObject({ passed: false, truncated: true, stop: "Failed" })
    expect(evidence.traces[0]!.history.map((e) => e.kind)).toEqual(["Call", "Branch", "Branch", "Other", "Other"])
    expect(JSON.stringify(evidence)).not.toMatch(/secret|pub fn/)
    expect(evidence.change).toEqual(current.change)
  })

  it("uses prior completed coverage once per qualified function and feeds the live 51-feature model", () => {
    const evidence = analyzeBlood(next)
    const vector = new HistoryIndex().extract(evidence.change, evidence.change.candidates[0]!)
    expect(vector).toHaveLength(51)
    expect(vector[FI.symbolOverlapRatio]).toBe(0.5)
    expect(plan(evidence).decisions[0]!.probability).toBeGreaterThan(plan(current).decisions[0]!.probability)
    expect(plan(evidence).decisions[1]!.probability).toBe(plan(current).decisions[1]!.probability)
    const outline = [...fixture.map.outline, fixture.map.outline[1]!]
    const ambiguous = analyzeBlood({ ...next, map: { ...fixture.map, outline } })
    expect(ambiguous.change.candidates[0]!.impact!.symbolOverlapRatio).toBe(0)
    const moved = analyzeBlood({ ...next, map: { skipped: 0, outline: [] } })
    expect(moved.change.candidates[0]!.impact!.symbolOverlapRatio).toBe(0)
    const shadow = {
      ...current,
      traces: [{
        ...current.traces[0]!,
        events: 2,
        history: [
          { step: 1, kind: "Call", symbol: "std:clamp", block: -1 },
          { step: 2, kind: "Call", symbol: "clamp", block: -1 }
        ]
      }]
    }
    expect(
      analyzeBlood({ ...next, baseline: { ...baseline, evidence: shadow } }).change.candidates[0]!.impact!
        .symbolOverlapRatio
    ).toBe(0)
  })

  it("drops package cache paths while still refusing unexpected host paths", () => {
    const dep = { ...fixture.map.outline[0]!, file: "/private/cache/foo.blood" }
    const analyze = (module: string) =>
      analyzeBlood({
        ...fixture,
        map: { skipped: 0, outline: [{ ...dep, module }, ...fixture.map.outline] }
      })
    expect(analyze(".blood/pkgs/hash")).toEqual(current)
    expect(() => analyze("src")).toThrow(/inconsistent/)
  })

  it("isolates native and static entry profiles by build, compiler and platform", () => {
    const withProfile = analyzeBlood({ ...fixture, profile: nativeProfile })
    expect(withProfile.change).toEqual(current.change)
    expect(withProfile.profile?.summary?.heap_bytes).toBe(8)
    expect(Schema.is(BloodEvidence)(withProfile)).toBe(true)
    expect(JSON.stringify(withProfile)).not.toContain("private")
    const census = {
      objects_scanned: 2,
      objects_total: 2,
      total_fns: 5,
      total_insns: 20,
      total_calls: 3,
      total_branches: 8,
      trap_calls: 1
    }
    const profile = { ...nativeProfile, summary: null, static_census: census }
    expect(analyzeBlood({ ...fixture, profile }).profile?.static_census).toEqual(census)
    for (const change of [{ head: "bad" }, { head: "12345678" }, { emit_hash: "12345678" }, { triple: "x" }]) {
      expect(() => analyzeBlood({ ...fixture, profile: { ...profile, target: { ...profile.target, ...change } } }))
        .toThrow()
    }
    expect(() => analyzeBlood({ ...fixture, profile: { ...nativeProfile, summary: null } })).toThrow()
  })

  it("makes every test mandatory when a changed input cannot be resolved", () => {
    for (const file of ["package.blood", "pkg/workspace.blood", "package.lock", "fixture.bin", "deleted.blood"]) {
      const evidence = analyzeBlood({
        ...fixture,
        changed: [file],
        reaching: file === "deleted.blood" ? null : fixture.reaching
      })
      expect(evidence.change.candidates.every((item) => item.impact?.hasOpenImport && item.mandatory)).toBe(true)
    }
    expect(Schema.is(BloodEvidence)(analyzeBlood({ ...fixture, reaching: null }))).toBe(true)
    const clean = analyzeBlood({ ...fixture, changed: [], reaching: null })
    expect(clean.change.candidates.every((c) => !c.mandatory)).toBe(true)
  })

  it("refuses mixed snapshots, corrupt identities, partial lists and leaked future evidence", () => {
    const duplicate = [test, test]
    for (
      const input of [
        { ...fixture, changed: ["../example.blood"] },
        { ...fixture, check: { ...fixture.check, ok: false } },
        { ...fixture, map: { ...fixture.map, skipped: 5 } },
        { ...fixture, listing: { ...fixture.listing, choices: duplicate } },
        { ...fixture, reaching: { ...fixture.reaching, compiler_hash: "other" } },
        { ...fixture, reaching: { ...fixture.reaching, choices: [{ ...test, name: "unknown" }] } },
        { ...fixture, traces: duplicate.map(() => report) },
        ...[
          { head: "old" },
          { executed: 0 },
          { target: "other" },
          { refused: 1 },
          { omitted: 1 },
          { picked: 0 },
          { choices: [{ ...test, observation: null }] },
          { choices: [{ ...test, id: "not-listed" }] },
          { choices: [{ ...test, observation: { ...observation, events: 1 } }] }
        ].map((override) => ({ ...fixture, traces: [{ ...report, ...override }] })),
        { ...next, commit: fixture.commit },
        { ...next, at: 101 },
        { ...next, baseline: { ...baseline, completedAt: 99 } },
        { ...next, baseline: { ...baseline, evidence: { ...current, triple: "other" } } }
      ]
    ) expect(() => analyzeBlood(input)).toThrow(/inconsistent/)
    for (const name of ["--help", "bt1_token", "foo.blood", "a/b", "unknown"]) {
      expect(() => bloodTraceTargets(fixture.listing, [name])).toThrow()
    }
    expect(() => bloodTraceTargets(fixture.listing, ["clamped", "clamped"])).toThrow()
  })
})

describe("predict blood", () => {
  it("keeps live collection and report scoring distinct", () => {
    for (
      const args of [
        ["jest", "--trace", "test"],
        ["blood", "--data", "a", "--trace", "test"],
        ["blood", "--changed", "x", "--base", "HEAD"],
        ["blood", "--base", "--help"],
        ["blood", "--commit", "x"]
      ]
    ) expect(() => parsePredictArgs(args)).toThrow()
  })

  it("collects explicit traces through the process boundary and scores native reports without a toolchain", async () => {
    const dir = repository({ "src/limit.blood": "example" })
    const out = vi.spyOn(console, "log").mockImplementation(() => {})
    const errors = vi.spyOn(console, "error").mockImplementation(() => {})
    try {
      const env = { PATH: dir + ":" + process.env.PATH, HOME: dir }
      const run = (...args: Array<string>) => predict(["blood", ...args], dir, env)
      const data = join(dir, "native.json")
      writeFileSync(data, JSON.stringify(current))
      expect(await run("--data", data, "--json")).toBe(0)
      const score = JSON.parse(out.mock.calls.at(-1)![0])
      expect(score.evidence).toEqual(current)
      expect(score.plan.priorityOrder).toEqual([clamped, unrelated])
      writeFileSync(data, JSON.stringify({ evidence: current, completedAt: 101 }))
      expect(await run("--data", data, "--json")).toBe(0)
      expect(JSON.parse(out.mock.calls.at(-1)![0]).evidence).toEqual(current)
      const compiler = join(dir, "blood")
      const install = (exit: number, adjust = "") =>
        writeFileSync(
          compiler,
          [
            "#!/usr/bin/env node",
            "const args = process.argv.slice(2)",
            "const input = " + JSON.stringify(fixture),
            "const trace = args.includes('--trace')",
            "const result = trace ? input.traces[0] : args.includes('--all-reaching') ? input.reaching :",
            "  args[0] === 'test' ? input.listing : input[args[0]]",
            "if (args.includes('missing.blood')) process.exit(2)",
            "if (trace) { result.ok = " + (exit === 0) + "; result.exit_code = " + exit + " }",
            adjust,
            "console.log(JSON.stringify(result))",
            "process.exitCode = trace ? " + exit + " : 0"
          ].join("\n"),
          { mode: 0o755 }
        )
      install(0)
      commit(dir, "clean compiler fixture", { "src/limit.blood": "updated" })
      expect(await run("--json")).toBe(0)
      const collect = (maxBytes: number) =>
        Effect.runPromise(
          collectBlood({ cwd: dir, env, maxBytes, at: 102, commit: "demo", changed: [] })
            .pipe(Effect.provide(NodeServices.layer))
        )
      await expect(collect(0)).rejects.toThrow(/positive/)
      await expect(collect(20)).rejects.toThrow(/limit/)
      const explicit = ["--commit", "next", "--changed", "src/limit.blood"]
      const file = join(dir, "profile.json")
      writeFileSync(file, JSON.stringify(nativeProfile))
      writeFileSync(data, JSON.stringify(baseline))
      expect(await run(...explicit, "--baseline", data, "--profile", file, "--trace", "clamped", "--json")).toBe(0)
      const result = JSON.parse(out.mock.calls.at(-1)![0])
      expect(result.evidence.change.candidates[0].impact.symbolOverlapRatio).toBe(0.5)
      expect(result.evidence.profile.summary.runs).toBe(1)
      expect(result.profiles).toEqual(bloodProfile(current))
      expect(await run("--base", "HEAD", "--json")).toBe(0)
      expect(JSON.parse(out.mock.calls.at(-1)![0]).evidence.traces).toEqual([])
      expect(await run("--changed", "missing.blood", "--json")).toBe(0)
      expect(JSON.parse(out.mock.calls.at(-1)![0]).plan.decisions.every((d: { mandatory: boolean }) => d.mandatory))
        .toBe(true)
      install(1)
      expect(await run(...explicit, "--trace", "clamped")).toBe(1)
      expect(await run(...explicit, "--trace", "unknown")).toBe(4)
      expect(await run("--changed", "../bad")).toBe(4)
      expect(await run("--base", "missing")).toBe(4)
      expect(await run("--json")).toBe(0)
      expect(await run("--data", dir)).toBe(4)
      expect(await run(...explicit, "--baseline", data)).toBe(0)
      writeFileSync(data, JSON.stringify({ ...baseline, completedAt: 1 }))
      expect(await run(...explicit, "--baseline", data)).toBe(4)
      install(0, "if (trace) result.exit_code = 1")
      expect(await run(...explicit, "--trace", "clamped")).toBe(4)
      install(0, "if (trace) { result.choices[0].id = '7:4'; result.choices[0].name = 'unrelated' }")
      expect(await run(...explicit, "--trace", "clamped")).toBe(4)
      install(0, "console.log('broken')")
      expect(await run(...explicit)).toBe(4)
      writeFileSync(data, "null")
      expect(await run(...explicit, "--baseline", data)).toBe(4)
      writeFileSync(data, "invalid")
      expect(await run("--data", data)).toBe(4)
      writeFileSync(data, "{}")
      expect(await run("--data", data)).toBe(4)
    } finally {
      errors.mockRestore()
      out.mockRestore()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
