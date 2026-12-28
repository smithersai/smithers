/**
 * What a run handoff may claim from the journal records a run left behind.
 *
 * `McpProfile.test.ts` reads a real run. These records are the ones one small
 * run cannot leave: rewinds, lost evidence, mixed revisions and copied files.
 */
import * as AgentSession from "@smthrs/agent/AgentSession"
import { Control, type ControlSchema } from "@smthrs/control"
import { Effect, Stream } from "effect"
import { hostname } from "node:os"
import { describe, expect, it } from "vitest"
import * as RunHandoff from "../src/commands/RunHandoff.ts"

const first = "a".repeat(40)
const second = "b".repeat(40)
/** Shaped like a GitHub token, and not one. */
const secret = `ghp_${"q".repeat(36)}`

const summary = (fields: Partial<ControlSchema.RunSummary> = {}): ControlSchema.RunSummary => ({
  runId: "run-1",
  flowId: "release check",
  status: "completed",
  createdAt: 1,
  updatedAt: 2,
  ...fields
})

type Row = readonly [kind: string, payload: Record<string, unknown>]

/** One record the engine projection copied into the run's journal. */
const engine = (eventType: string, payload: unknown, envelope: Record<string, unknown> = {}): Row => [
  "control.engine.event",
  { executionId: "run-1", generation: 0, eventType, payload, ...envelope }
]
const planned = (sourceRevision: unknown, envelope?: Record<string, unknown>) =>
  engine("flows.engine.plan-recorded", { graph: { nodes: [], sourceRevision } }, envelope)
const bundle = { runId: "run-1", stepKeyDigest: "step", attempt: 1, bundleIdentity: "bundle" }
const proposed = (changedPaths: unknown) => engine("flows.engine.diff-bundle-captured", { ...bundle, changedPaths })
const copied = engine("flows.engine.copy-back-settled", bundle)
const failed = (failure: unknown, envelope?: Record<string, unknown>) =>
  engine("flows.engine.run-decision", { decision: "transitioned", status: "failed", failure }, envelope)
const failure = { tag: "Check", message: "wrong total", action: "check/Total", attempts: 1, retryable: false }

const control = (run: ControlSchema.RunSummary, rows: ReadonlyArray<Row>) =>
  Control.Control.of({
    list: () => Effect.succeed({ _tag: "runs", items: [run] }),
    watch: () =>
      Stream.fromIterable(rows.map(([kind, payload], sequence) => ({
        runId: run.runId,
        sequence,
        kind,
        occurredAt: sequence,
        payload
      })))
  } as unknown as Control.Service)

const read = (run: ControlSchema.RunSummary, rows: ReadonlyArray<Row>, expected?: string) =>
  Effect.runPromise(
    RunHandoff.read(run.runId, expected).pipe(Effect.provideService(Control.Control, control(run, rows)))
  )

describe("the source revision", () => {
  it("is recorded only when every plan names the same one", async () => {
    const recorded = await read(summary(), [planned(first), planned(first, { executionId: "child" })])
    expect(recorded.revision).toEqual({ state: "recorded", value: first })
    const mixed = await read(summary(), [planned(first), planned(second, { executionId: "child" })])
    expect(mixed.revision).toEqual({
      state: "unavailable",
      reason: "The run recorded 2 source revisions, so no single one describes it."
    })
    const none = await read(summary(), [planned(undefined), planned("HEAD")])
    expect(none.revision).toEqual({ state: "unavailable", reason: "The run recorded no source revision." })
  })

  it("confirms the caller's revision or refuses the run", async () => {
    expect((await read(summary(), [planned(first)], first)).revision)
      .toEqual({ state: "recorded", value: first, matchesExpected: true })
    await expect(read(summary(), [planned(first)], second)).rejects.toMatchObject({ code: "stale_revision" })
    await expect(read(summary(), [], second)).rejects.toMatchObject({ code: "revision_unavailable" })
    await expect(read(summary(), [planned(first), planned(second)], second))
      .rejects.toMatchObject({ code: "revision_unavailable" })
  })

  const child = { executionId: "child" }
  const lost: Row = ["control.engine.projection-gap", { executionId: "run-1", generation: 0, reason: "compacted" }]
  const unnamed = "A plan in the run recorded no source revision, so no single one describes it."
  const childOnly = "Only child executions recorded a source revision, so none describes the run itself."
  it.each<[string, ReadonlyArray<Row>, string]>([
    ["the root's plan named none", [planned(undefined), planned(first, child)], unnamed],
    ["the root's plan named a malformed one", [planned("HEAD"), planned(first, child)], unnamed],
    ["a child's plan named none", [planned(first), planned(undefined, child)], unnamed],
    ["a child's plan carried no graph", [planned(first), engine("flows.engine.plan-recorded", {}, child)], unnamed],
    ["only a child recorded a plan", [planned(first, child)], childOnly],
    ["the root's plan was lost", [lost, planned(first, child)], childOnly],
    ["a rewind dropped the root's plan", [planned(first), planned(first, { ...child, generation: 1 })], childOnly]
  ])("is neither recorded nor matched when %s", async (_name, rows, reason) => {
    expect((await read(summary(), rows)).revision).toEqual({ state: "unavailable", reason })
    await expect(read(summary(), rows, first)).rejects.toMatchObject({
      code: "revision_unavailable",
      message: expect.stringContaining(reason)
    })
  })

  it("is recorded but not matched when part of the record was lost", async () => {
    const rows = [planned(first), lost, planned(first, child)]
    expect(await read(summary(), rows)).toMatchObject({
      complete: false,
      revision: { state: "recorded", value: first }
    })
    await expect(read(summary(), rows, first)).rejects.toMatchObject({
      code: "revision_unavailable",
      message: expect.stringContaining("Part of the run's record is missing.")
    })
    await expect(read(summary(), rows, second)).rejects.toMatchObject({ code: "stale_revision" })
  })

  // The shape every real module run records: its `agent/run` root plans nothing.
  it("comes from the module child of a root that records no plan", async () => {
    const run = summary({ executionDigest: "approved" })
    const module = { executionId: AgentSession.moduleExecutionId("run-1", "approved") }
    const rows = [engine("flows.engine.run-decision", { decision: "transitioned" }), planned(first, module)]
    const matched = { state: "recorded", value: first, matchesExpected: true }
    expect((await read(run, rows, first)).revision).toEqual(matched)
    expect((await read(run, [...rows, planned(first, child)], first)).revision).toEqual(matched)
    await expect(read(run, [...rows, planned(undefined, child)], first))
      .rejects.toMatchObject({ code: "revision_unavailable" })
    const foreign = { executionId: AgentSession.moduleExecutionId("run-2", "approved") }
    await expect(read(run, [planned(first, foreign)], first)).rejects.toMatchObject({ code: "revision_unavailable" })
  })
})

describe("changed files", () => {
  it("counts a proposal only once it was copied back", async () => {
    expect((await read(summary(), [proposed(["src/a.ts"])])).changedFiles).toMatchObject({ state: "unavailable" })
    expect((await read(summary(), [proposed("src/a.ts"), copied])).changedFiles).toMatchObject({ state: "unavailable" })
    expect((await read(summary(), [proposed(["src/b.ts", "src/a.ts"]), copied, copied])).changedFiles)
      .toEqual({ state: "recorded", paths: ["src/a.ts", "src/b.ts"], omitted: 0 })
  })

  it("lists plain project paths, bounded, and counts the rest", async () => {
    const unsafe = ["/etc/passwd", "../up.ts", "a/./b.ts", "a\\b.ts", "a\nb.ts", "a\u202eb.ts", "x".repeat(301), 7]
    const many = Array.from({ length: 60 }, (_, index) => `src/${String(index).padStart(2, "0")}.ts`)
    const { changedFiles } = await read(summary(), [proposed([...unsafe, ...many]), copied])
    expect(changedFiles).toEqual({ state: "recorded", paths: many.slice(0, 50), omitted: 10 + unsafe.length })
  })

  it("redacts a token in a name, refuses a coloured one, and leaves an ordinary name exact", async () => {
    const paths = [`src/${secret}.ts`, `src/\u001b[31m${secret}.ts`, "docs/two  spaces.md"]
    expect((await read(summary(), [proposed(paths), copied])).changedFiles)
      .toEqual({ state: "recorded", paths: ["docs/two  spaces.md", "src/[REDACTED].ts"], omitted: 1 })
  })
})

describe("lost and replaced evidence", () => {
  it("drops everything read before a rewind and says the record is incomplete", async () => {
    const handoff = await read(summary({ status: "failed" }), [
      planned(first),
      proposed(["src/a.ts"]),
      copied,
      failed(failure),
      ["control.engine.projection-gap", { executionId: "run-1", generation: 1, reason: "rewound" }],
      planned(second, { generation: 1 }),
      planned(first, { generation: 0 })
    ])
    expect(handoff).toMatchObject({
      complete: false,
      revision: { state: "recorded", value: second },
      failedCheck: { state: "unavailable" },
      changedFiles: { state: "unavailable" }
    })
  })

  it("reports a compacted journal as incomplete and ignores unrelated records", async () => {
    const compacted: Row = ["control.engine.projection-gap", { executionId: "run-1", generation: null }]
    expect((await read(summary(), [planned(first), compacted])).complete).toBe(false)
    expect(
      await read(summary(), [
        planned(first),
        ["control.run.completed", {}],
        ["control.engine.event", { eventType: "flows.engine.plan-recorded" }],
        engine("flows.engine.node-settled", { nodeId: "root" })
      ])
    ).toMatchObject({ complete: true, revision: { state: "recorded", value: first } })
  })
})

describe("the failed check and the next action", () => {
  it("names the recorded check without a child's or an earlier status's failure", async () => {
    const child = failed({ ...failure, action: "check/Child" }, { executionId: "child" })
    expect((await read(summary({ status: "failed" }), [failed(failure), child])).failedCheck).toEqual({
      state: "recorded",
      check: "check/Total",
      error: "Check",
      message: "wrong total",
      attempts: 1
    })
    expect((await read(summary(), [failed(failure)])).failedCheck)
      .toEqual({ state: "none", reason: "The run is completed, not failed." })
    const { action: _action, ...unnamed } = failure
    expect((await read(summary({ status: "failed" }), [failed({ ...unnamed, nodeId: "root/1" })])).failedCheck)
      .toMatchObject({ check: "root/1" })
    expect((await read(summary({ status: "failed" }), [failed(unnamed)])).failedCheck)
      .toMatchObject({ check: "release check" })
  })

  it("bounds and redacts recorded text", async () => {
    const { failedCheck } = await read(summary({ status: "failed" }), [
      failed({ ...failure, message: `\u001b[31m${secret} ${"x".repeat(2_000)}` })
    ])
    expect(JSON.stringify(failedCheck)).not.toContain(secret)
    expect(JSON.stringify(failedCheck)).not.toContain("\\u001b")
    expect(JSON.stringify(failedCheck).length).toBeLessThan(700)
  })

  it.each([
    ["coloured", `\u001b[31m${secret}\u001b[0m`],
    ["partly highlighted", `ghp_\u001b[1m${"q".repeat(18)}\u001b[0m${"q".repeat(18)}`],
    ["split by an invisible character", `ghp_${"q".repeat(10)}\u200b${"q".repeat(26)}`],
    ["on the bound", `${"x".repeat(480)} ${secret}`]
  ])("redacts a token that is %s in every text it reports", async (_name, text) => {
    const handoff = await read(summary({ status: "failed", flowId: text, waitingReason: text }), [
      failed({ ...failure, tag: text, message: text, action: text })
    ])
    const shown = expect.stringMatching(/^(?:x{480} )?\[REDACTED\]$/)
    expect(handoff).toMatchObject({
      flowId: shown,
      waitingReason: shown,
      failedCheck: { state: "recorded", check: shown, error: shown, message: shown }
    })
    expect(JSON.stringify(handoff)).not.toContain("q".repeat(10))
  })

  it("shows several recorded lines as one, and marks a cut without splitting a character", async () => {
    const messageOf = async (message: string) => {
      const { failedCheck } = await read(summary({ status: "failed" }), [failed({ ...failure, message })])
      return failedCheck.state === "recorded" ? failedCheck.message : undefined
    }
    expect(await messageOf("wrong total\r\n\texpected 30")).toBe("wrong total expected 30")
    expect(await messageOf("😀".repeat(600))).toBe(`${"😀".repeat(499)}…`)
  })

  const dead = JSON.stringify({ hostId: hostname(), pid: 2_147_483_646, nonce: "gone" })
  it.each<[string, Partial<ControlSchema.RunSummary>, ReadonlyArray<Row>, unknown]>([
    ["approval", { status: "waiting-approval", waitingReason: "approval" }, [], {
      state: "recorded",
      actor: "person",
      command: "smthrs approvals list"
    }],
    ["released", { status: "parked", waitingReason: "released" }, [], { command: "smthrs runs resume run-1" }],
    ["permanent failure", { status: "failed" }, [failed(failure)], {
      action: "Fix the cause, then start a fresh run.",
      command: "smthrs flow start 'release check'"
    }],
    ["retryable failure", { status: "failed" }, [failed({ ...failure, retryable: true })], {
      action: "Once the cause clears, start a fresh run."
    }],
    ["unexplained failure", { status: "failed" }, [], { command: "smthrs runs show run-1" }],
    ["unknown write", { status: "failed" }, [
      failed({ ...failure, tag: "@smthrs/flow/IrreversibleRetryRequiresIdempotencyKey" })
    ], { action: "Check the destination for the original write before starting another run." }],
    ["dead worker", { status: "running", ownerId: dead }, [], {
      action: "Check unfinished writes at their destination. Resume only when repeating them is safe."
    }],
    ["completed", {}, [], { state: "none", reason: "The run is completed and waits for no person." }]
  ])("tells a person what to do after: %s", async (_name, fields, rows, expected) => {
    expect((await read(summary(fields), rows)).nextAction).toMatchObject(expected as object)
  })
})

it("lists runs without what they were given or answered", async () => {
  const run = summary({ status: "parked", waitingReason: "event", ownerId: "private-owner", planId: "private-plan" })
  const recent = (service: Control.Service) =>
    Effect.runPromise(RunHandoff.recent(5).pipe(Effect.provideService(Control.Control, service)))
  expect(await recent(control(run, []))).toEqual([{
    runId: "run-1",
    flowId: "release check",
    status: "parked",
    waitingReason: "event",
    createdAt: 1,
    updatedAt: 2
  }])
  const other = { list: () => Effect.succeed({ _tag: "flows", items: [] }) } as unknown as Control.Service
  expect(await recent(other)).toEqual([])
})
