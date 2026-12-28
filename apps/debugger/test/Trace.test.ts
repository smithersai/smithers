/** How a run's records become frames, steps and lines. The records are written out here, so each case is one shape. */
import { describe, expect, it } from "vitest"
import type { Engine, Inspection } from "../src/core/Engine.ts"
import type { RunRecord, Store } from "../src/core/Store.ts"
import * as Trace from "../src/core/Trace.ts"

const value = (text: string) => ({ text, bytes: text.length, clipped: false })

interface Shape {
  readonly status?: string
  readonly parent?: string | null
  readonly result?: string
  readonly steps?: ReadonlyArray<{ readonly action: string; readonly status: string; readonly kind?: string; readonly attempts?: number }>
  readonly events?: ReadonlyArray<{ readonly eventType: string; readonly payload: unknown }>
  readonly children?: ReadonlyArray<{ readonly runId: string; readonly flowName: string }>
}

const inspection = (runId: string, flowName: string, shape: Shape): Inspection => ({
  run: { runId, flowName, status: shape.status ?? "running", createdAtMs: 1, startedAtMs: 1, finishedAtMs: null, parentRunId: shape.parent ?? null, input: value("{}"), result: shape.result === undefined ? null : value(shape.result) },
  steps: (shape.steps ?? []).map((step, index) => ({
    nodeId: `node-${index}`,
    action: step.action,
    kind: step.kind ?? "ActionCall",
    status: step.status,
    scheduledAtMs: index,
    settledAtMs: null,
    seq: index,
    output: null,
    attempts: Array.from({ length: step.attempts ?? 0 }, (_, attempt) => ({ attempt: attempt + 1, state: "succeeded", startedAtMs: 1, finishedAtMs: 2, outcome: null, error: null }))
  })),
  children: shape.children ?? [],
  journal: { events: (shape.events ?? []).map((event, seq) => ({ seq, eventType: event.eventType, emittedAtMs: seq, payload: value(JSON.stringify(event.payload)) })), afterSeq: -1, nextSeq: 0, hasMore: false }
}) as unknown as Inspection

const traceOf = (source: string, runs: Readonly<Record<string, Inspection>>, records: ReadonlyArray<string>) =>
  Trace.make(
    {
      source: () => source,
      run: (runId: string) => records.includes(runId) ? { runId, scriptId: "demo", revision: 1, startedAt: "", skill: null, retryOf: null } satisfies RunRecord : undefined
    } as unknown as Store,
    { inspect: async (runId: string) => runs[runId] } as unknown as Engine
  )

const lines = async (body: string, steps: Shape["steps"]) => {
  const source = `const X = Action.make("demo/x", {})\nconst Y = Action.make("demo/y", {})\nexport default Flow.make("demo", {\n${body}\n})\n`
  const view = await traceOf(source, { run: inspection("run", "demo", { ...(steps === undefined ? {} : { steps }) }) }, ["run"]).view("run")
  return view!.steps.map((step) => [step.tag, step.line])
}
const done = (action: string) => ({ action, status: "completed", attempts: 1 })

describe("the line a step was called from", () => {
  it("follows the calls in order", async () => {
    const body = "  body: () =>\n    Node.andThen(X.call({ n: 1 }),\n      X.call({ n: 2 }))"
    expect(await lines(body, [done("demo/x"), done("demo/x")])).toEqual([["demo/x", 5], ["demo/x", 6]])
    // The first call failed, so the second never ran. Nothing chose between them: it is still the first.
    expect(await lines(body, [done("demo/x")])).toEqual([["demo/x", 5]])
  })

  it("puts every step of a single call on its line, however often it ran", async () => {
    const body = "  body: ({ all, skip }) =>\n    skip ? Y.call({}) : Node.all(all.map((n) => X.call({ n })))"
    expect(await lines(body, [done("demo/x"), done("demo/x"), done("demo/x")])).toEqual([["demo/x", 5], ["demo/x", 5], ["demo/x", 5]])
  })

  it("shows no line when a branch chose one of several calls", async () => {
    for (const choice of ["ok\n    ? X.call({ n: 1 })\n    : X.call({ n: 2 })", "ok && X.call({ n: 1 }) ||\n    X.call({ n: 2 })", "Option.match(ok, { onSome: () => X.call({}),\n    onNone: () => X.call({}) })"]) {
      expect(await lines(`  body: ({ ok }) => ${choice}`, [done("demo/x")])).toEqual([["demo/x", null]])
    }
  })

  it("shows no line when one of several calls repeats", async () => {
    const body = "  body: ({ all }) =>\n    Node.andThen(X.call({ n: 0 }),\n      Node.all(all.map((n) => X.call({ n }))))"
    expect(await lines(body, [done("demo/x"), done("demo/x"), done("demo/x")])).toEqual([["demo/x", null], ["demo/x", null], ["demo/x", null]])
  })

  it("does not take optional chaining or an optional field for a branch", async () => {
    const body = "  body: (input: { n?: number }) =>\n    Node.andThen(X.call({ n: input?.n }),\n      X.call({ n: 2 }))"
    expect(await lines(body, [done("demo/x")])).toEqual([["demo/x", 5]])
  })
})

describe("the steps in flight", () => {
  const attempt = (kind: "started" | "finished", key: string) => ({ eventType: `flows.engine.attempt-${kind}`, payload: { stepKeyDigest: key, attempt: 1 } })
  const source = `const X = Action.make("demo/x", {})\nexport default Flow.make("demo", { body: () => X.call({}) })\n`

  it("marks as many waiting steps running as attempts are open, and no more", async () => {
    const events = [attempt("started", "a"), attempt("finished", "a"), attempt("started", "b")]
    const steps = [done("demo/x"), { action: "demo/x", status: "running" }, { action: "demo/x", status: "running" }]
    const view = await traceOf(source, { run: inspection("run", "demo", { events, steps }) }, ["run"]).view("run")
    expect(view!.steps.map((step) => step.status)).toEqual(["completed", "running", "pending"])
  })

  it("names a step that never started skipped once the run is over", async () => {
    const view = await traceOf(source, { run: inspection("run", "demo", { status: "failed", steps: [{ action: "demo/x", status: "running" }] }) }, ["run"]).view("run")
    expect(view!.steps.map((step) => step.status)).toEqual(["skipped"])
  })

  it("lists the first 500 events and reads the rest", async () => {
    const events = [...Array.from({ length: 600 }, () => ({ eventType: "telemetry.log", payload: { level: "INFO", message: "x" } })), attempt("started", "a")]
    const view = await traceOf(source, { run: inspection("run", "demo", { events, steps: [{ action: "demo/x", status: "running" }] }) }, ["run"]).view("run")
    expect(view!.events).toHaveLength(500)
    expect(view!.steps[0]!.status).toBe("running")
  })
})

describe("the result", () => {
  it("is what the script returned, never the engine's name for a suspension or a failure", async () => {
    const result = async (status: string, text: string) =>
      (await traceOf("", { run: inspection("run", "demo", { status, result: text }) }, ["run"]).view("run"))!.result
    expect(await result("completed", "\"done\"")).toBe("\"done\"")
    expect(await result("suspended", "{\"_tag\":\"Suspended\"}")).toBeNull()
    expect(await result("failed", "{\"failure\":\"Error\"}")).toBeNull()
  })
})

describe("the stack", () => {
  const nested = (depth: number) => {
    const runs: Record<string, Inspection> = {}
    for (let level = 0; level < depth; level++) runs[`run-${level}`] = inspection(`run-${level}`, "demo", { parent: level === 0 ? null : `run-${level - 1}` })
    return traceOf(`export default Flow.make("demo", { body: () => x })\n`, runs, ["run-0"])
  }

  it("shows a run nested past 32 deep", async () => {
    const view = await nested(40).view("run-39")
    expect(view?.stack).toHaveLength(40)
    expect(view).toMatchObject({ rootRunId: "run-0", runId: "run-39" })
  })

  it("says a stack is too deep rather than that the run does not exist", async () => {
    await expect(nested(Trace.maximumDepth).view(`run-${Trace.maximumDepth - 1}`)).resolves.toBeDefined()
    await expect(nested(Trace.maximumDepth + 1).view(`run-${Trace.maximumDepth}`)).rejects.toMatchObject({ code: "stack_too_deep" })
  })

  it("does not show a run this debugger did not start", async () => {
    const trace = traceOf("", { run: inspection("run", "demo", {}) }, [])
    expect(await trace.view("run")).toBeUndefined()
    expect(await trace.view("missing")).toBeUndefined()
  })

  it("names the child run a step started, from the journal and before it settles", async () => {
    const source = `export const C = Flow.make("demo/c", { body: () => x })\nexport default Flow.make("demo", { body: () =>\n  Node.all([C.child({}),\n  C.child({})]) })\n`
    const events = [{ eventType: "flows.engine.node-settled", payload: { nodeId: "node-0", childExecutionId: "child-b" } }]
    const steps = [{ action: "demo/c", kind: "FlowCall", status: "completed" }, { action: "demo/c", kind: "FlowCall", status: "running" }]
    const children = [{ runId: "child-a", flowName: "demo/c" }, { runId: "child-b", flowName: "demo/c" }]
    const runs = {
      run: inspection("run", "demo", { events, steps, children }),
      "child-a": inspection("child-a", "demo/c", { parent: "run" })
    }
    const trace = traceOf(source, runs, ["run"])
    expect((await trace.view("run"))!.steps.map((step) => [step.childRunId, step.status, step.line])).toEqual([["child-b", "completed", 3], ["child-a", "running", 4]])
    expect((await trace.view("child-a"))!.stack.map((frame) => [frame.flow, frame.callLine])).toEqual([["demo", null], ["demo/c", 4]])
  })
})
