/**
 * Saving a completed run as a flow. The run records are the control plane's own
 * shapes; discovery, rendering, the offline engine and the file writes are real.
 */
import * as NodeServices from "@effect/platform-node/NodeServices"
import * as AgentSession from "@smthrs/agent/AgentSession"
import { Control, type ControlSchema } from "@smthrs/control"
import * as Descriptor from "@smthrs/registry/Descriptor"
import * as Registry from "@smthrs/registry/Registry"
import { Cause, Effect, Exit, Option, Stream } from "effect"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import * as FlowContract from "../src/commands/FlowContract.ts"
import * as RunPromote from "../src/commands/RunPromote.ts"
import * as Delegate from "../src/Delegate.ts"

const runId = "run-1"
const flowId = "summarize"
const task = "Three tests passed"
const changed = "Two tests failed"
const source = (capabilities = "capabilities: []\n") =>
  `---\ndescription: Summarize a test result.\nmodel: openai:gpt-4o-mini\n${capabilities}---\n\nSummarize the arguments.\n`

let root: string
let flows: string

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "smithers-run-promote-")))
  flows = join(root, ".smithers", "flows")
  await mkdir(join(flows, flowId), { recursive: true })
  await writeFile(join(flows, flowId, "flow.mdx"), source())
})
afterEach(() => rm(root, { recursive: true, force: true }))

/** Each call discovers the project again, as a new process does. */
const run = <A, E>(operation: Effect.Effect<A, E, Registry.Registry | Control.Control>) =>
  Effect.runPromise(
    operation.pipe(
      Effect.provide(Registry.layerProject({ root })),
      Effect.provide(NodeServices.layer),
      Effect.provide(Control.layerNoop),
      // The suite may itself run under an agent; who accepts is this test's input.
      Effect.provideService(Delegate.Principal, "person")
    )
  )

const digestOnDisk = Effect.gen(function*() {
  const registry = yield* Registry.Registry
  return Descriptor.executionDigest(Option.getOrThrow(yield* registry.getOption(flowId)))!
})

let sequence = 0
const event = (kind: string, payload: unknown): ControlSchema.ControlEvent => ({
  sequence: ++sequence,
  kind,
  runId,
  occurredAt: sequence,
  payload: payload as ControlSchema.ControlEvent["payload"]
})
type Input = string | RunPromote.Evidence["input"]
const inputOf = (input: Input) => typeof input === "string" ? { args: input } : input
const rendered = (input: Input, scope: object = {}) =>
  event("control.agent.prompt-rendered", {
    ...(AgentSession.promptRendered(AgentSession.prompt("", inputOf(input))).payload as object),
    ...scope
  })
const answered = (text = "PRIVATE ANSWER") => event("control.agent.resolved", { text })
const completed = () => event("control.run.completed", {})

interface Change {
  readonly run?: Partial<ControlSchema.RunSummary>
  readonly plan?: Partial<ControlSchema.PlanSummary>
  readonly events?: ReadonlyArray<ControlSchema.ControlEvent>
}

/** Reads through a control plane holding one completed run, changed as given. */
const over = <A, E, R>(operation: Effect.Effect<A, E, R>, change: Change = {}) =>
  Effect.gen(function*() {
    const unavailable = yield* Control.Control
    const executionDigest = yield* digestOnDisk
    const envelope = { capabilities: [], flows: [], budget: {} }
    const summary: ControlSchema.RunSummary = {
      runId,
      flowId,
      status: "completed",
      planId: "plan-1",
      planDigest: "plan-digest",
      executionDigest,
      createdAt: 0,
      updatedAt: 0,
      ...change.run
    }
    const plan: ControlSchema.PlanSummary = {
      card: {
        planId: "plan-1",
        flowId,
        digest: "plan-digest",
        inputSummary: "",
        envelope,
        deployClass: false,
        executionDigest,
        nodes: [],
        approval: {
          target: { _tag: "Plan", planId: "plan-1", digest: "plan-digest", envelope },
          scope: "run",
          idempotencyKey: "approval-1"
        }
      },
      input: { args: task },
      decision: "approved",
      ...change.plan
    }
    return yield* operation.pipe(Effect.provideService(
      Control.Control,
      Control.make({
        ...unavailable,
        list: (request) =>
          Effect.succeed(
            request._tag === "plans" ? { _tag: "plans", items: [plan] } : { _tag: "runs", items: [summary] }
          ),
        watch: () => Stream.fromIterable(change.events ?? [rendered(task), answered(), completed()])
      })
    ))
  })

describe("what a run proves", () => {
  it("keeps the approved input and flow identity, and nothing the agent wrote", async () => {
    const [found, executionDigest] = await run(Effect.all([over(RunPromote.evidence(runId)), digestOnDisk]))
    expect(found).toEqual({ runId, flowId, executionDigest, input: { args: task } })
  })

  it.each<[string, Change, string]>([
    ["a failed run", { run: { status: "failed" } }, "its status is failed"],
    ["a parked run", { run: { status: "parked" } }, "its status is parked"],
    ["a run its journal has not committed", { run: { recordedStatus: "running" } }, "its status is running"],
    ["a child run", { run: { parentRunId: "run-0" } }, "continues another run"],
    ["a later round", { run: { roundOrdinal: 1 } }, "continues another run"],
    ["a run without a plan", { run: { planId: "plan-2" } }, "approved plan is missing"],
    ["a run of another plan revision", { run: { planDigest: "other" } }, "approved plan is missing"],
    ["a run of other code", { run: { executionDigest: "other" } }, "approved plan is missing"],
    ["an unapproved plan", { plan: { decision: "pending" } }, "approved plan is missing"],
    ["a bare input value", { plan: { input: [task] } }, "not a JSON object"],
    ["a code flow", { events: [completed()] }, "no Markdown task"],
    [
      "only a step's prompt",
      { events: [rendered(task, { step: { stepId: "a" } }), answered(), completed()] },
      "no Markdown task"
    ],
    ["a redacted input", { events: [rendered("[REDACTED]"), answered(), completed()] }, "redacted or cut short"],
    [
      "an input too long to record",
      {
        plan: { input: { args: "x".repeat(AgentSession.maxTracedBytes + 1) } },
        events: [rendered("x".repeat(AgentSession.maxTracedBytes + 1)), answered(), completed()]
      },
      "redacted or cut short"
    ],
    ["no answer", { events: [rendered(task), completed()] }, "no answer"],
    ["a blank answer", { events: [rendered(task), answered(" "), completed()] }, "no answer"],
    [
      "an answer before a failure",
      { events: [rendered(task), answered(), event("control.run.failed", {})] },
      "no answer"
    ]
  ])("refuses %s", async (_name, change, reason) => {
    const refusal = await run(Effect.flip(over(RunPromote.evidence(runId), change)))
    expect(refusal).toMatchObject({ code: "run_not_saveable" })
    expect((refusal as Error).message).toContain(reason)
    expect((refusal as Error).message).not.toContain("PRIVATE ANSWER")
  })

  it("names an unknown run", async () => {
    expect(await run(Effect.flip(over(RunPromote.evidence("run-2"))))).toMatchObject({ code: "run_not_found" })
  })
})

describe("suggesting a save", () => {
  const suggest = (change?: Change) => run(over(RunPromote.suggestedName(runId, root), change))
  const given = (input: Input): Change => ({
    plan: { input: inputOf(input) },
    events: [rendered(input), answered(), completed()]
  })

  it("names a save that needs no other option to be proposed", async () => {
    const name = await suggest()
    expect(name).toBe("summarize-saved")
    const proposal = await run(over(Effect.gen(function*() {
      return yield* RunPromote.propose(yield* RunPromote.evidence(runId), { name: name! }, root)
    })))
    expect(proposal).toMatchObject({ status: "proposed", flow: name, vary: task })
    expect(await readdir(flows)).toEqual([flowId])
  })

  it.each<[string, Input]>([
    ["has a second input", { args: task, tone: "short" }],
    ["repeats its instructions", "arguments"],
    ["holds a machine path", "Read /Users/ada/report.txt"]
  ])("stays silent for a run whose task %s", async (_name, input) => {
    expect(await suggest(given(input))).toBeUndefined()
  })

  it("stays silent when the name is taken or the flow declares no capabilities", async () => {
    await mkdir(join(flows, "summarize-saved"))
    expect(await suggest()).toBeUndefined()
    await rm(join(flows, "summarize-saved"), { recursive: true })
    await writeFile(join(flows, flowId, "flow.mdx"), source(""))
    expect(await suggest()).toBeUndefined()
  })

  it("names a flow for a completed agent run only", async () => {
    expect(await suggest()).toBe("summarize-saved")
    expect(await suggest({ run: { status: "failed" } })).toBeUndefined()
    expect(await suggest(given(""))).toBeUndefined()
    // A saved flow already takes new input, so saving its run again is not worth offering.
    await mkdir(join(flows, flowId, "fixtures"))
    await writeFile(join(flows, flowId, FlowContract.path), "{}")
    expect(await suggest()).toBeUndefined()
  })

  it("stays silent when the control plane cannot answer", async () => {
    expect(await run(RunPromote.suggestedName(runId, root))).toBeUndefined()
  })

  it.each<[string, Effect.Effect<never>, (cause: Cause.Cause<never>) => boolean]>([
    ["cancellation", Effect.interrupt, Cause.hasInterruptsOnly],
    ["a defect", Effect.die("broken control plane"), Cause.hasDies]
  ])("does not swallow %s", async (_name, stopped, matches) => {
    const exit = await run(Effect.gen(function*() {
      const control = Control.make({ ...(yield* Control.Control), list: () => stopped })
      return yield* Effect.exit(
        RunPromote.suggestedName(runId, root).pipe(Effect.provideService(Control.Control, control))
      )
    }))
    expect(Exit.isFailure(exit) && matches(exit.cause)).toBe(true)
  })
})

const propose = (request: Partial<RunPromote.Request> = {}, input: Input = task) =>
  Effect.gen(function*() {
    return yield* RunPromote.propose(
      { runId, flowId, executionDigest: yield* digestOnDisk, input: inputOf(input) },
      { name: "status", vary: task, example: changed, ...request },
      root
    )
  })
const refusalOf = (request: Partial<RunPromote.Request>, input?: Input) => run(Effect.flip(propose(request, input)))
const contents = (proposal: RunPromote.Proposal, name: string) =>
  proposal.files.find((file) => file.path.endsWith(name))!.contents

describe("proposing a flow", () => {
  it("shows the exact files, checked offline on two inputs, and writes nothing", async () => {
    const proposal = await run(propose())
    expect(proposal).toMatchObject({ status: "proposed", flow: "status", source: flowId, capabilities: [] })
    expect(proposal.check.cases.map((entry) => entry.args)).toEqual([task, changed])
    const flow = contents(proposal, "flow.mdx")
    expect(flow).toContain("[args]")
    expect(flow).not.toContain(task)
    expect(flow).toContain("model: \"openai:gpt-4o-mini\"")
    expect(flow).toContain("disable-model-invocation: true")
    expect(flow).toContain("Summarize a test result. (saved from summarize)")
    const { cases } = JSON.parse(contents(proposal, "contract.json")) as FlowContract.Contract
    expect(cases[1]!.task).toContain(changed)
    expect(cases[1]!.task).not.toContain(task)
    for (const file of proposal.files) expect(RunPromote.render(proposal)).toContain(file.contents.trimEnd())
    expect(RunPromote.render(proposal)).toContain(proposal.digest)
    expect(await readdir(flows)).toEqual([flowId])
  })

  it("binds the digest to the run's files, whichever process asks", async () => {
    const [first, again, other] = [
      await run(propose()),
      await run(propose()),
      await run(propose({ example: "Nothing ran" }))
    ]
    expect(again.digest).toBe(first.digest)
    expect(other.digest).not.toBe(first.digest)
  })

  it("varies the run's only args when no text is named", async () => {
    expect(await run(propose({ vary: undefined }))).toEqual(await run(propose()))
  })

  it.each<[string, Input]>([
    ["came with another field", { args: task, tone: "short" }],
    ["is not called args", { topic: task }],
    ["is blank", " "],
    ["is not text", { args: 3 }],
    ["is missing", {}],
    ["also appears in the instructions", "arguments"]
  ])("asks what varies when the input %s", async (_name, input) => {
    expect(await refusalOf({ vary: undefined }, input)).toMatchObject({ code: "vary_required" })
    expect(await readdir(flows)).toEqual([flowId])
  })

  it("refuses a default input the example does not replace", async () => {
    expect(await refusalOf({ vary: undefined, example: `${task} again` })).toMatchObject({
      code: "input_not_separated"
    })
  })

  it("uses an edited task template", async () => {
    const proposal = await run(propose({ template: "Say only this: [args]" }))
    expect(contents(proposal, "flow.mdx")).toMatch(/---\n\nSay only this: \[args\]\n$/)
  })

  it("writes this project's own paths relative to it", async () => {
    const proposal = await run(propose({}, `Read ${root}/notes.txt, then report: ${task}`))
    expect(contents(proposal, "flow.mdx")).toContain("Read notes.txt, then report: [args]")
    expect(JSON.stringify(proposal)).not.toContain(root)
  })

  it.each<[string, Partial<RunPromote.Request>, string]>([
    ["blank varying text", { vary: " " }, "vary_required"],
    ["varying text the task never says", { vary: "Four tests" }, "vary_not_found"],
    ["an example that repeats the first input", { example: `${task} again` }, "input_not_separated"],
    ["a template without an input", { template: "Always do this." }, "template_without_input"],
    ["the source flow's own name", { name: flowId }, "flow_exists"]
  ])("refuses %s", async (_name, request, code) => {
    expect(await refusalOf(request)).toMatchObject({ code })
    expect(await readdir(flows)).toEqual([flowId])
  })

  it("shows the task when it asks what varies", async () => {
    const refusal = await refusalOf({ vary: undefined }, { args: task, tone: "short" }) as Error
    expect(refusal.message).toContain(task)
  })

  it.each(["../escape", "nested/name", ""])("refuses the name %j as a usage error", async (name) => {
    expect(await refusalOf({ name })).toMatchObject({ _tag: "/cli/UsageError" })
  })

  it("refuses a flow that already takes named inputs", async () => {
    await writeFile(
      join(flows, flowId, "flow.mdx"),
      source("capabilities: []\nmetadata:\n  smithers.input.result: All tests passed\n")
        .replace("Summarize the arguments.", "Summarize [args.result].")
    )
    expect(await refusalOf({})).toMatchObject({
      code: "already_parameterized",
      message: expect.stringContaining("already takes result")
    })
    expect(await readdir(flows)).toEqual([flowId])
  })

  it("refuses a flow edited since the run", async () => {
    const executionDigest = await run(digestOnDisk)
    await writeFile(join(flows, flowId, "flow.mdx"), source().replace("Summarize the", "Translate the"))
    const refusal = await run(Effect.flip(RunPromote.propose(
      { runId, flowId, executionDigest, input: { args: task } },
      { name: "status", vary: task },
      root
    )))
    expect(refusal).toMatchObject({ code: "run_not_saveable" })
    expect((refusal as Error).message).toContain("changed since the run")
  })
})

describe("private text", () => {
  const token = `ghp_${"a1B2".repeat(9)}`
  it.each([
    ["a credential", token],
    ["another machine path", "/Users/ada/private/report.txt"],
    ["text a terminal hides", "\u202egnihton"]
  ])("never proposes %s, whether or not the varying text is named", async (_name, secret) => {
    for (const request of [{}, { vary: undefined }]) {
      const refusal = await refusalOf(request, `${task} for ${secret}`) as Error
      expect(refusal).toMatchObject({ code: "private_text" })
      expect(refusal.message).not.toContain(secret)
    }
  })

  it("does not include a shared system path, so a completed run that names one still saves", async () => {
    const proposal = await run(propose({}, `${task} for /opt/team and /tmp/name`))
    expect(proposal).toMatchObject({ status: "proposed", vary: task })
    expect(contents(proposal, "flow.mdx")).toContain("/opt/team and /tmp/name")
  })

  it("is not echoed when the varying text is missing", async () => {
    const refusal = await refusalOf({ vary: undefined }, { args: `${task} for ${token}`, tone: "short" }) as Error
    expect(refusal).toMatchObject({ code: "vary_required" })
    expect(refusal.message).not.toContain(token)
  })

  it.each<[string, Partial<RunPromote.Request>]>([
    ["vary", { vary: token }],
    ["example", { example: token }],
    ["description", { description: `Uses ${token}` }],
    ["template", { template: `[args] ${token}` }]
  ])("is refused in --%s", async (_name, request) => {
    const refusal = await refusalOf(request) as Error
    expect(refusal).toMatchObject({ code: "private_text" })
    expect(refusal.message).not.toContain(token)
  })
})

describe("capabilities", () => {
  const declare = (capabilities: string) => writeFile(join(flows, flowId, "flow.mdx"), source(capabilities))

  it("carries the declared list, or a narrower one", async () => {
    await declare("capabilities: [\"fs:read:**\"]\n")
    expect((await run(propose())).capabilities).toEqual(["fs:read:**"])
    expect((await run(propose({ capabilities: ["fs:read:src/**"] }))).capabilities).toEqual(["fs:read:src/**"])
  })

  it.each(["fs:write:**", "*", "not a capability"])("never adds %j", async (capability) => {
    await declare("capabilities: [\"fs:read:**\"]\n")
    expect(await refusalOf({ capabilities: [capability] })).toMatchObject({ code: "capability_not_held" })
  })

  it("does not turn an undeclared list into every capability", async () => {
    await declare("")
    expect(await refusalOf({})).toMatchObject({ code: "capabilities_undeclared" })
  })
})

describe("accepting a proposal", () => {
  const accept = (digest?: string) =>
    Effect.gen(function*() {
      const proposal = yield* propose()
      return yield* RunPromote.accept(proposal, digest ?? proposal.digest, root)
    })

  it("writes the reviewed bytes, which a new process discovers and checks", async () => {
    const before = await readFile(join(flows, flowId, "flow.mdx"), "utf8")
    const proposal = await run(propose())
    const saved = await run(accept(proposal.digest))
    expect(saved).toMatchObject({ status: "saved", digest: proposal.digest, directory: ".smithers/flows/status" })
    for (const file of proposal.files) expect(await readFile(join(root, file.path), "utf8")).toBe(file.contents)
    const [report, descriptor] = await run(Effect.all([
      FlowContract.check("status"),
      Effect.flatMap(Registry.Registry, (registry) => registry.get("status"))
    ]))
    expect(report.passed).toBe(true)
    expect(descriptor).toMatchObject({ capabilities: [], modelInvocable: false })

    // Removing the one directory undoes the save.
    await rm(join(root, saved.directory), { recursive: true })
    expect(await run(Effect.flip(FlowContract.check("status")))).toMatchObject({ code: "flow_not_found" })
    expect(await readdir(flows)).toEqual([flowId])
    expect(await readFile(join(flows, flowId, "flow.mdx"), "utf8")).toBe(before)
  })

  it("writes nothing for a digest that names other bytes", async () => {
    expect(await run(Effect.flip(accept("0".repeat(64))))).toMatchObject({ code: "digest_mismatch" })
    expect(existsSync(join(flows, "status"))).toBe(false)
  })

  it("writes nothing for an agent, even with the right digest", async () => {
    const refusal = await run(Effect.flip(accept().pipe(Effect.provideService(Delegate.Principal, "agent"))))
    expect(refusal).toMatchObject({ code: "person_only" })
    expect(existsSync(join(flows, "status"))).toBe(false)
  })

  it("leaves a flow that took the name after the review alone", async () => {
    const theirs = join(flows, "status", "flow.mdx")
    const refusal = await run(Effect.gen(function*() {
      const proposal = yield* propose()
      yield* Effect.promise(async () => {
        await mkdir(join(flows, "status"))
        await writeFile(theirs, "theirs")
      })
      return yield* Effect.flip(RunPromote.accept(proposal, proposal.digest, root))
    }))
    expect(refusal).toMatchObject({ code: "flow_exists" })
    expect(await readFile(theirs, "utf8")).toBe("theirs")
    expect(await readdir(join(flows, "status"))).toEqual(["flow.mdx"])
  })

  it("does not write through a linked flows directory", async () => {
    const outside = join(root, "outside")
    const refusal = await run(Effect.gen(function*() {
      const proposal = yield* propose()
      yield* Effect.promise(async () => {
        await rename(flows, outside)
        await symlink(outside, flows)
      })
      return yield* Effect.flip(RunPromote.accept(proposal, proposal.digest, root))
    }))
    expect(refusal).toMatchObject({ code: "unsafe_flow_path" })
    expect(await readdir(outside)).toEqual([flowId])
  })

  it("removes what it wrote when the written flow fails its check", async () => {
    const refusal = await run(Effect.gen(function*() {
      const proposal = yield* propose()
      const files = proposal.files.map((file) =>
        // The task, not the description: only the task is under contract.
        file.path.endsWith("flow.mdx")
          ? { ...file, contents: file.contents.replace("Summarize the arguments", "Ignore the arguments") }
          : file
      )
      return yield* Effect.flip(RunPromote.accept({ ...proposal, files }, proposal.digest, root))
    }))
    expect(refusal).toMatchObject({ code: "flow_contract_failed" })
    expect(await readdir(flows)).toEqual([flowId])
  })
})
