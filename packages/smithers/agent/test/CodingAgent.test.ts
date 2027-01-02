import * as NodeCrypto from "@effect/platform-node/NodeCrypto"
import { AgentAction, Budget, CodingAgent, EventSink, QuotaPolicy, ScriptedJudge, Seat } from "@smthrs/agent"
import * as Entry from "@smthrs/agent/CodingAgent"
import * as Digest from "@smthrs/core/Digest"
import { FlowEngine } from "@smthrs/engine"
import { OutputContract, PayloadDeclaration } from "@smthrs/engine-store/RunState"
import { Flow, Interpreter } from "@smthrs/flow"
import * as Model from "@smthrs/model/Model"
import { Node } from "@smthrs/plan"
import { NodeRuntime } from "@smthrs/platform-node"
import { ScriptedModel } from "@smthrs/testing"
import { Cause, Context, Deferred, Effect, Exit, Layer, Option, Schedule, Schema, Stream } from "effect"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { DatabaseSync } from "node:sqlite"
import { text } from "node:stream/consumers"
import { fileURLToPath } from "node:url"
import { describe, expect, expectTypeOf, it } from "vitest"
import { main, offlineSeats } from "../examples/40-coding-agent.ts"
import { childEnvironment } from "./fixtures/child-environment.ts"
import {
  configuration,
  firstTurnOnly,
  midRun,
  reviewer,
  secondTurn,
  sqliteHost,
  sqliteServices
} from "./fixtures/coding-agent-stack.ts"

const childHost = fileURLToPath(new URL("./fixtures/coding-agent-child.ts", import.meta.url))

const services = (script: ScriptedModel.Script, tokens = 4_000) =>
  Layer.mergeAll(
    offlineSeats(script),
    ScriptedJudge.layer,
    Budget.layer({ tokens: { max: tokens, onExceeded: "fail" } }),
    QuotaPolicy.layerDefault(),
    FlowEngine.layerMemory,
    NodeCrypto.layer
  )

const reply = (value: string) => ({ name: "answer", text: "```cell\nctx.done(" + JSON.stringify(value) + ")\n```" })

/** A model that reports each request and never answers it. */
const unanswered = (requested: Deferred.Deferred<void>) =>
  Model.make({
    stream: () => Stream.fromEffect(Effect.andThen(Deferred.succeed(requested, undefined), Effect.never))
  })

/** The exit of a polled run, which must settle before the deadline. */
const settled = (poll: ReturnType<typeof reviewer.flow.poll>) =>
  poll.pipe(
    Effect.flatMap((polled) =>
      Option.isSome(polled) && polled.value._tag === "Complete"
        ? Effect.succeed(polled.value.exit)
        : Effect.fail("unsettled")
    ),
    Effect.retry(Schedule.spaced("20 millis")),
    Effect.timeout("20 seconds")
  )

/** The status and ownership of a run, read from the database itself. */
const storedRow = (root: string, runId: string) => {
  const database = new DatabaseSync(join(root, "turns.sqlite"), { readOnly: true })
  try {
    return database.prepare(
      `SELECT status, owner_host_id, owner_pid, owner_nonce, claim_host_id, claim_pid, claim_nonce
       FROM flows_runs WHERE run_id = ?`
    ).get(runId) as unknown as { readonly status: string } | undefined
  } finally {
    database.close()
  }
}

/** The ownership columns of a run that no host holds. */
const unowned = {
  owner_host_id: null,
  owner_pid: null,
  owner_nonce: null,
  claim_host_id: null,
  claim_pid: null,
  claim_nonce: null
}

/** The stored row of a cancelled run, which has no result to poll. It must be recorded before the deadline. */
const cancelledRow = (root: string, runId: string) =>
  Effect.sync(() => storedRow(root, runId)).pipe(
    // A database error is a defect, so only a row that is not cancelled yet is read again.
    Effect.flatMap((row) => row?.status === "cancelled" ? Effect.succeed(row) : Effect.fail("pending")),
    Effect.retry(Schedule.spaced("20 millis")),
    Effect.timeout("20 seconds")
  )

/** Releases a host in this process while its second model request is open, and returns both requests. */
const releaseBetweenCells = async (root: string, agent = reviewer) => {
  const { executionId, task } = midRun
  const requests: Array<string> = []
  const events: Array<string> = []
  await Effect.runPromise(Effect.gen(function*() {
    const reached = yield* Deferred.make<void>()
    const model = firstTurnOnly(requests, Deferred.succeed(reached, undefined))
    // `start` leaves no waiter to interrupt: leaving this scope only releases the host.
    yield* Effect.gen(function*() {
      yield* agent.start(task, { executionId })
      yield* Deferred.await(reached)
      const polled = yield* agent.flow.poll(executionId)
      expect(Option.exists(polled, (result) => result._tag === "Complete")).toBe(false)
    }).pipe(Effect.provide(sqliteHost(agent, root, "before", model, events)))
  }))
  expect(requests).toHaveLength(2)
  expect(events).not.toContain("resolved")
  return requests
}

/** Kills a host in its own process while its second model request is open, and returns both requests. */
const killBetweenCells = async (root: string) => {
  const child = spawn(process.execPath, ["--import=vibelang/register", childHost, root], {
    env: childEnvironment(),
    stdio: ["ignore", "pipe", "pipe"],
    // A child that never reports its second request is killed here, which ends the wait below.
    timeout: 120_000,
    killSignal: "SIGKILL"
  })
  const exited = once(child, "exit")
  const stderr = text(child.stderr)
  const requests: Array<string> = []
  try {
    for await (const line of createInterface({ input: child.stdout })) {
      if (!line.startsWith("{\"requests\":")) continue
      requests.push(...JSON.parse(line).requests)
      break
    }
  } finally {
    child.kill("SIGKILL")
    await exited
  }
  expect(requests, await stderr).toHaveLength(2)
  expect(child.signalCode).toBe("SIGKILL")
  return requests
}

/** What CodingAgent.make declared for `reviewer` before it set `resumable`. */
const earlier = Flow.make(reviewer.flow._tag, {
  modelInvocable: false,
  model: configuration.seat,
  system: configuration.system,
  payload: { prompt: Schema.String.check(Schema.isPattern(/\S/)) },
  prompt: ({ prompt }) => prompt,
  success: Schema.String,
  error: AgentAction.AgentFailure
})
const earlierImplementation = AgentAction.implement(earlier.action, { ...configuration, prompt: earlier.prompt })

/** An earlier declaration of `reviewer` that stored each prompt as `{ v1 }`. */
const earlierV1 = Flow.make(reviewer.flow._tag, {
  modelInvocable: false,
  model: configuration.seat,
  system: configuration.system,
  payload: { prompt: Schema.Struct({ v1: Schema.String.check(Schema.isPattern(/\S/)) }) },
  prompt: ({ prompt }) => prompt.v1,
  success: Schema.String,
  error: AgentAction.AgentFailure
})

/** The declaration `reviewer` stores with each prompt. */
const reviewerDeclaration = Digest.digest(JSON.stringify([configuration.seat, configuration.system]))

/** A later declaration of `reviewer` that stores each prompt under a version this release does not know. */
const laterV3 = Flow.make(reviewer.flow._tag, {
  modelInvocable: false,
  model: configuration.seat,
  system: configuration.system,
  payload: {
    prompt: Schema.Struct({
      v2: Schema.optionalKey(Schema.String),
      v3: Schema.Struct({ text: Schema.String }),
      declaration: Schema.String
    })
  },
  prompt: ({ prompt }) => prompt.v3.text,
  success: Schema.String,
  error: AgentAction.AgentFailure
})
const laterV3Layer = Interpreter.layerWithImplementations(
  laterV3,
  AgentAction.implement(laterV3.action, { ...configuration, prompt: laterV3.prompt })
)

/** `reviewer` as declared before runs recorded an output contract. */
const unguardedFlow = reviewer.flow.annotate(OutputContract, undefined) as typeof reviewer.flow
const unguarded: typeof reviewer = {
  flow: unguardedFlow,
  layer: Interpreter.layerWithImplementations(
    unguardedFlow,
    AgentAction.implement(unguardedFlow.action, { ...configuration, prompt: unguardedFlow.prompt })
  ),
  run: (prompt, options) => unguardedFlow.execute({ prompt }, { executionId: options?.executionId }),
  start: (prompt, options) => unguardedFlow.execute({ prompt }, { executionId: options?.executionId, discard: true })
}

/** A parent whose own name, input, callback and captures are the same for either release of the agent. */
const parentOf = (agent: typeof earlier | typeof reviewer.flow) =>
  Flow.make("test/parent", {
    payload: { prompt: Schema.String },
    success: Schema.String,
    error: AgentAction.AgentFailure,
    body: Node.capture({ agent: agent._tag }, ({ prompt }: { readonly prompt: string }) => agent.call({ prompt }))
  })
const earlierParent = parentOf(earlier)
const parent = parentOf(reviewer.flow)
const parentLayer = Interpreter.layerWithImplementations(
  parent,
  AgentAction.implement(reviewer.flow.action, { ...configuration, prompt: reviewer.flow.prompt })
)

describe("CodingAgent", () => {
  it("exports the same constructor and installs a bounded host without grants", async () => {
    expect(Entry.make).toBe(CodingAgent.make)
    expect(() => CodingAgent.make("test/bad", { seat: " " })).toThrow(TypeError)
    for (const revision of ["", " "]) {
      expect(() => CodingAgent.make("test/bad", { seat: "reviewer", revision })).toThrow(
        "CodingAgent revision must not be blank"
      )
    }
    for (const maxFrames of [0, -1, 1.5, Infinity]) {
      expect(() => CodingAgent.layerHost({ maxFrames })).toThrow(RangeError)
    }
    const host = await Effect.runPromise(AgentAction.Host.pipe(
      Effect.provide(CodingAgent.layerHost()),
      Effect.provide(services(() => undefined))
    ))
    expect(host).toMatchObject({ limits: { calls: 8 }, maxFrames: 8, capabilityEnvelope: [] })
    expect(host.claimCap).toBeUndefined()
    expect(host.flows).toBeUndefined()
  })

  it("records the encoded and decoded output contracts independently when one has no JSON Schema", () => {
    // A final boolean after any number of scores is a valid Effect tuple.
    // JSON Schema cannot describe a fixed suffix after a variable-length rest.
    const tuple = Schema.TupleWithRest(Schema.Tuple([Schema.String]), [Schema.Number, Schema.Boolean])
    const row = Schema.Array(Schema.Union([Schema.String, Schema.Number, Schema.Boolean]))
    const sample = ["review", 3, 7, true]
    const asTuple = row.pipe(Schema.decodeTo(tuple))
    const asRow = tuple.pipe(Schema.decodeTo(row))
    for (const codec of [asTuple, asRow]) {
      expect(Schema.decodeUnknownSync(codec)(sample)).toEqual(sample)
      expect(() => Schema.decodeUnknownSync(codec)(["review", 3, 7])).toThrow()
    }
    const contract = (output: Schema.Top) =>
      Context.get(CodingAgent.make("test/review", { ...configuration, output }).flow.annotations, OutputContract)
    const known = Digest.canonical(Node.schemaIdentity(row, { onExcessProperty: "error" }))
    expect(contract(tuple)).toBe(Digest.digest("[null,null]"))
    expect(contract(asTuple)).toBe(Digest.digest(JSON.stringify([known, null])))
    expect(contract(asRow)).toBe(Digest.digest(JSON.stringify([null, known])))
    expect(contract(row)).toBe(Digest.digest(JSON.stringify([known, known])))
  })

  it("reads a source file in the runnable example and delivers the observed calls in order", async () => {
    const events: Array<string> = []
    const output = await Effect.runPromise(main.pipe(
      Effect.provide(EventSink.layer({ emit: (event) => Effect.sync(() => void events.push(event._tag)) }))
    ))
    expectTypeOf(output).toEqualTypeOf<{ readonly line: string; readonly issue: string }>()
    expect(output).toEqual({ line: "export const add = (a, b) => a - b", issue: "Subtracts instead of adding" })
    expect(events.filter((tag) => ["model-requested", "cell-call-settled", "resolved"].includes(tag)))
      .toEqual(["model-requested", "cell-call-settled", "resolved"])
  })

  it("joins and replays one execution, refuses conflicting input and admits fresh work", async () => {
    const requests: Array<string> = []
    const host = reviewer.layer.pipe(
      Layer.provideMerge(CodingAgent.layerHost()),
      Layer.provideMerge(services((request) => {
        requests.push(ScriptedModel.transcript(request).map((part) => part.content).join("\n"))
        return reply("Checked " + requests.length)
      }))
    )
    await Effect.runPromise(
      Effect.gen(function*() {
        const prompt = "Check the return type."
        const executionId = yield* reviewer.start(prompt, { executionId: "review-1" })
        expect(executionId).toBe("review-1")
        const answer = yield* reviewer.run(prompt, { executionId })
        expectTypeOf(answer).toEqualTypeOf<string>()
        expect(answer).toBe("Checked 1")
        expect(yield* reviewer.run(prompt, { executionId })).toBe(answer)
        expect(Option.getOrThrow(yield* reviewer.flow.poll(executionId))).toMatchObject({ _tag: "Complete" })
        const conflict = yield* Effect.flip(reviewer.run("Different work", { executionId }))
        expect(conflict).toMatchObject({ code: "execution_identity_conflict", field: "payload" })
        expect(yield* (yield* Budget.current).usageOf(executionId)).toMatchObject({ calls: 1, tokens: 200 })
        expect(yield* reviewer.run("Check the parameter type.")).toBe("Checked 2")
      }).pipe(Effect.provide(host))
    )
    expect(requests).toHaveLength(2)
    expect(requests[0]).toContain("Review the supplied code.")
    expect(requests[0]).toContain("Check the return type.")
    expect(requests[1]).toContain("Check the parameter type.")
  })

  it("reopens a bare run on SQLite without asking the model twice", async () => {
    const root = mkdtempSync(join(tmpdir(), "smithers-code-"))
    let calls = 0
    const reopen = () => {
      const engine = NodeRuntime.layerHost(
        {
          filename: join(root, "turns.sqlite"),
          workspaceRoot: root,
          owner: { hostId: "test" },
          signals: [],
          isAlive: () => Effect.succeed(false)
        },
        Layer.empty,
        Layer.empty
      )
      const host = reviewer.layer.pipe(
        Layer.provideMerge(CodingAgent.layerHost()),
        Layer.provideMerge(Layer.mergeAll(
          engine,
          offlineSeats(() => reply("answer " + ++calls)),
          ScriptedJudge.layer,
          Budget.layer({ tokens: { max: 4000, onExceeded: "fail" } }),
          QuotaPolicy.layerDefault(),
          NodeCrypto.layer
        ))
      )
      return Effect.runPromise(reviewer.run("Read once.", { executionId: "saved" }).pipe(Effect.provide(host)))
    }
    try {
      expect(await reopen()).toBe("answer 1")
      expect(await reopen()).toBe("answer 1")
      expect(calls).toBe(1)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it("exposes its prompt and an irreversible action limited to one attempt", () => {
    const { action, prompt } = reviewer.flow
    expectTypeOf(action.name).toEqualTypeOf<"test/review/prompt">()
    expect(action).toMatchObject({
      name: "test/review/prompt",
      tier: "irreversible",
      retryPolicy: { maxAttempts: 1 }
    })
    expect(prompt({ prompt: "Check this." })).toBe("Check this.")
  })

  it("runs the same prompt as separate executions, together and in turn", async () => {
    let calls = 0
    const host = reviewer.layer.pipe(
      Layer.provideMerge(CodingAgent.layerHost()),
      Layer.provideMerge(services(() => reply("answer " + ++calls)))
    )
    await Effect.runPromise(
      Effect.gen(function*() {
        const prompt = "Check the return type."
        const ids = yield* Effect.all([reviewer.start(prompt), reviewer.start(prompt)])
        expect(new Set(ids).size).toBe(2)
        const answers = yield* Effect.all(ids.map((executionId) => reviewer.run(prompt, { executionId })))
        expect([...answers].sort()).toEqual(["answer 1", "answer 2"])
        expect(yield* reviewer.run(prompt)).toBe("answer 3")
      }).pipe(Effect.provide(host))
    )
    expect(calls).toBe(3)
  })

  it.each([
    {
      title: "continues a run on a new SQLite host with the first cell's variable after its host is released",
      interrupt: releaseBetweenCells
    },
    {
      title: "continues a run on a new SQLite host with the first cell's variable after its host is killed",
      interrupt: killBetweenCells
    }
  ])("$title", async ({ interrupt }) => {
    const root = mkdtempSync(join(tmpdir(), "smithers-code-"))
    const { executionId, task } = midRun
    const events: Array<string> = []
    try {
      const requests = await interrupt(root)
      const model = secondTurn(requests)
      const after = await Effect.runPromise(
        Effect.gen(function*() {
          const answer = yield* reviewer.run(task, { executionId })
          const replayed = yield* reviewer.run(task, { executionId })
          const usage = yield* (yield* Budget.current).usageOf(executionId)
          return { answer, replayed, usage }
        }).pipe(Effect.timeout("60 seconds"), Effect.provide(sqliteHost(reviewer, root, "after", model, events)))
      )
      // Each answered turn costs 200 tokens, so the first one was charged exactly once.
      expect(after).toMatchObject({ answer: "ahpla/ateb", replayed: "ahpla/ateb", usage: { tokens: 400 } })
      expect(events.filter((tag) => tag === "resolved")).toHaveLength(1)
      // The new host asked only for the turn that was cut off, never for the completed first one.
      expect(requests).toHaveLength(3)
      expect(requests[0]).not.toContain("names noted")
      expect(requests[1]).toContain("names noted")
      expect(requests[2]).toBe(requests[1])
      // The model never saw the computed value, so the answer came from the variable itself.
      expect(requests[2]).not.toContain("ahpla")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 180_000)

  it.each([
    { changed: "system", options: { ...configuration, system: ["Review only the tests."] } },
    { changed: "seat", options: { ...configuration, seat: "second-reviewer" } },
    { changed: "revision", options: { ...configuration, revision: "2" } }
  ])("leaves an open run for a matching host when the $changed changes", async ({ options }) => {
    const root = mkdtempSync(join(tmpdir(), "smithers-code-"))
    const { executionId, task } = midRun
    const revised = CodingAgent.make("test/review", options)
    const events: Array<string> = []
    try {
      const requests = await releaseBetweenCells(root)
      const model = secondTurn(requests)
      const released = storedRow(root, executionId)
      expect(released).toEqual({ status: expect.any(String), ...unowned })
      await Effect.runPromise(
        Effect.gen(function*() {
          // Reusing the id of the open run with the same prompt is a typed conflict.
          const refusal = yield* Effect.flip(revised.run(task, { executionId })).pipe(
            Effect.timeoutOption("20 seconds")
          )
          expect(Option.getOrUndefined(refusal)).toMatchObject({
            code: "execution_identity_conflict",
            field: "payload"
          })
          // Resuming the run directly returns, and the run stays open and unowned while this host is up.
          expect(yield* revised.flow.resume(executionId).pipe(Effect.timeout("20 seconds"))).toBeUndefined()
          const exit = yield* settled(revised.flow.poll(executionId)).pipe(Effect.timeoutOption("1 second"))
          expect(exit).toEqual(Option.none())
          expect(storedRow(root, executionId)).toEqual(released)
        }).pipe(Effect.provide(sqliteHost(revised, root, "after", model, events)))
      )
      // Only the first host's two requests exist, and the changed host never started the agent.
      expect(requests).toHaveLength(2)
      expect(events).toEqual([])

      const answer = await Effect.runPromise(
        reviewer.run(task, { executionId }).pipe(
          Effect.timeout("60 seconds"),
          Effect.provide(sqliteHost(reviewer, root, "restored", model, events))
        )
      )
      expect(answer).toBe("ahpla/ateb")
      // The original host asked only for the turn that was cut off, and finished the run once.
      expect(requests).toHaveLength(3)
      expect(requests[2]).toBe(requests[1])
      expect(events.filter((tag) => tag === "resolved")).toHaveLength(1)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 180_000)

  it("drives each run with the registration that declared it and admits no other declaration", async () => {
    const root = mkdtempSync(join(tmpdir(), "smithers-code-"))
    const revisionOf = (revision: string) => CodingAgent.make("test/review", { ...configuration, revision })
    const latest = revisionOf("2")
    let calls = 0
    const model = ScriptedModel.make({ script: () => reply("answer " + ++calls) })
    try {
      await Effect.runPromise(
        Effect.gen(function*() {
          // `latest` registers last, so the first run needs the older registration.
          expect(yield* reviewer.run("Review once.")).toBe("answer 1")
          expect(yield* latest.run("Review once.")).toBe("answer 2")
          // An unregistered declaration is refused at admission instead of waiting forever.
          const refused = yield* Effect.exit(revisionOf("3").run("Review once."))
          expect(Exit.isFailure(refused) && Cause.pretty(refused.cause)).toContain(
            "is not registered with this declaration"
          )
          expect(calls).toBe(2)
        }).pipe(
          Effect.timeout("20 seconds"),
          Effect.provide(latest.layer.pipe(
            Layer.provideMerge(reviewer.layer),
            Layer.provideMerge(CodingAgent.layerHost()),
            Layer.provideMerge(sqliteServices(root, "both", model))
          ))
        )
      )
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 60_000)

  it.each<{ readonly changed: string; readonly output: Schema.Codec<unknown, string> }>([
    { changed: "wire form", output: Schema.Literals(["approve", "reject"]) },
    { changed: "decoded type", output: Schema.NumberFromString }
  ])("refuses an open run when the output's $changed changes, leaving it for a matching host", async ({ output }) => {
    const root = mkdtempSync(join(tmpdir(), "smithers-code-"))
    const { executionId, task } = midRun
    const revised = CodingAgent.make("test/review", { ...configuration, output })
    const events: Array<string> = []
    try {
      const requests = await releaseBetweenCells(root)
      const model = secondTurn(requests)
      const conflict = {
        code: "execution_identity_conflict",
        field: "flow",
        message: expect.stringContaining("changed output schema")
      }
      await Effect.runPromise(
        Effect.gen(function*() {
          expect(yield* Effect.flip(revised.run(task, { executionId }))).toMatchObject(conflict)
          expect(yield* Effect.flip(revised.start(task, { executionId }))).toMatchObject(conflict)
          // Resuming the run directly returns without driving or settling it.
          expect(yield* revised.flow.resume(executionId)).toBeUndefined()
          const polled = yield* revised.flow.poll(executionId)
          expect(Option.exists(polled, (result) => result._tag === "Complete")).toBe(false)
        }).pipe(
          Effect.timeout("20 seconds"),
          Effect.provide(revised.layer.pipe(
            Layer.provideMerge(CodingAgent.layerHost()),
            Layer.provideMerge(sqliteServices(root, "after", model)),
            Layer.provideMerge(EventSink.layer({ emit: (event) => Effect.sync(() => void events.push(event._tag)) }))
          ))
        )
      )
      // The refused host reached neither a model nor a tool.
      expect(requests).toHaveLength(2)
      expect(events.filter((tag) => /^(model|cell)-/.test(tag))).toEqual([])

      const restored = await Effect.runPromise(
        Effect.gen(function*() {
          const answer = yield* reviewer.run(task, { executionId })
          const replayed = yield* reviewer.run(task, { executionId })
          return { answer, replayed }
        }).pipe(
          Effect.timeout("60 seconds"),
          Effect.provide(sqliteHost(reviewer, root, "restored", model, events))
        )
      )
      expect(restored).toEqual({ answer: "ahpla/ateb", replayed: "ahpla/ateb" })
      // The matching host asked only for the turn that was cut off, and finished the run once.
      expect(requests).toHaveLength(3)
      expect(requests[2]).toBe(requests[1])
      expect(events.filter((tag) => tag === "resolved")).toHaveLength(1)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 180_000)

  it.each<{ readonly changed: string; readonly revision?: string; readonly output: Schema.Codec<unknown, string> }>([
    { changed: "output schema", output: Schema.Literals(["approve", "reject"]) },
    { changed: "revision", revision: "2", output: Schema.String }
  ])("cancels an open run from a host whose $changed changed without driving it", async ({ output, revision }) => {
    const root = mkdtempSync(join(tmpdir(), "smithers-code-"))
    const { executionId } = midRun
    const revised = CodingAgent.make("test/review", { ...configuration, output, revision })
    const events: Array<string> = []
    try {
      const requests = await releaseBetweenCells(root)
      await Effect.runPromise(
        Effect.gen(function*() {
          yield* revised.flow.interrupt(executionId).pipe(Effect.timeout("20 seconds"))
          // The run ends because it was cancelled, not because the changed host refused it.
          expect(yield* cancelledRow(root, executionId)).toEqual({ status: "cancelled", ...unowned })
        }).pipe(Effect.provide(revised.layer.pipe(
          Layer.provideMerge(CodingAgent.layerHost()),
          Layer.provideMerge(sqliteServices(root, "after", secondTurn(requests))),
          Layer.provideMerge(EventSink.layer({ emit: (event) => Effect.sync(() => void events.push(event._tag)) }))
        )))
      )
      expect(requests).toHaveLength(2)
      expect(events.filter((tag) => /^(model|cell)-/.test(tag))).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 60_000)

  it("settles an open run recorded without an output contract as plan_changed when the output changes", async () => {
    const root = mkdtempSync(join(tmpdir(), "smithers-code-"))
    const { executionId, task } = midRun
    const revised = CodingAgent.make("test/review", {
      ...configuration,
      output: Schema.Literals(["approve", "reject"])
    })
    const events: Array<string> = []
    try {
      const requests = await releaseBetweenCells(root, unguarded)
      const model = secondTurn(requests)
      await Effect.runPromise(
        Effect.gen(function*() {
          // The stored prompt does not cover the output, so the same id and prompt are admitted, not a conflict.
          expect(yield* revised.start(task, { executionId }).pipe(Effect.timeout("20 seconds"))).toBe(executionId)
          const exit = yield* settled(revised.flow.poll(executionId))
          expect(Exit.isFailure(exit) && Interpreter.refusalCode(exit.cause)).toEqual(Option.some("plan_changed"))
        }).pipe(Effect.provide(revised.layer.pipe(
          Layer.provideMerge(CodingAgent.layerHost()),
          Layer.provideMerge(sqliteServices(root, "after", model)),
          Layer.provideMerge(EventSink.layer({ emit: (event) => Effect.sync(() => void events.push(event._tag)) }))
        )))
      )

      // The refusal is terminal: a host with the original output reads it back instead of continuing the run.
      const restored = await Effect.runPromise(
        reviewer.run(task, { executionId }).pipe(
          Effect.exit,
          Effect.timeout("20 seconds"),
          Effect.provide(sqliteHost(reviewer, root, "restored", model, events))
        )
      )
      expect(Exit.isFailure(restored) && Interpreter.refusalCode(restored.cause)).toEqual(Option.some("plan_changed"))
      // Only the first host's two requests exist, and neither later host reached a model or a tool.
      expect(requests).toHaveLength(2)
      expect(events.filter((tag) => /^(model|cell)-/.test(tag))).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 60_000)

  it("refuses to run an open execution under another revision and leaves it for a matching host", async () => {
    const root = mkdtempSync(join(tmpdir(), "smithers-code-"))
    const { executionId, task } = midRun
    const recorded = CodingAgent.make("test/review", { ...configuration, revision: "1" })
    const changed = CodingAgent.make("test/review", { ...configuration, revision: "2" })
    const events: Array<string> = []
    try {
      const requests = await releaseBetweenCells(root, recorded)
      const model = secondTurn(requests)
      const refusal = await Effect.runPromise(
        Effect.flip(changed.run(task, { executionId })).pipe(
          Effect.timeout("20 seconds"),
          Effect.provide(sqliteHost(changed, root, "changed", model, events))
        )
      )
      expect(refusal).toMatchObject({ code: "execution_identity_conflict", field: "payload" })
      // The refused host reached neither a model nor a tool.
      expect(requests).toHaveLength(2)
      expect(events.filter((tag) => /^(model|cell)-/.test(tag))).toEqual([])

      const answer = await Effect.runPromise(
        recorded.run(task, { executionId }).pipe(
          Effect.timeout("60 seconds"),
          Effect.provide(sqliteHost(recorded, root, "after", model))
        )
      )
      expect(answer).toBe("ahpla/ateb")
      // The matching host asked only for the turn that was cut off.
      expect(requests).toHaveLength(3)
      expect(requests[2]).toBe(requests[1])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 180_000)

  it.each([
    {
      format: "bare string",
      layer: Interpreter.layerWithImplementations(earlier, earlierImplementation),
      start: (prompt: string, executionId: string) => earlier.execute({ prompt }, { executionId, discard: true })
    },
    {
      format: "v1",
      layer: Interpreter.layerWithImplementations(
        earlierV1,
        AgentAction.implement(earlierV1.action, { ...configuration, prompt: earlierV1.prompt })
      ),
      start: (prompt: string, executionId: string) =>
        earlierV1.execute({ prompt: { v1: prompt } }, { executionId, discard: true })
    },
    {
      // The declaration matches this host, so only the unknown version can keep the run unclaimed.
      format: "v3",
      layer: laterV3Layer,
      start: (prompt: string, executionId: string) =>
        laterV3.execute(
          { prompt: { v3: { text: prompt }, declaration: reviewerDeclaration } },
          { executionId, discard: true }
        )
    },
    {
      // This host could read the `v2` half, but the newest version named decides.
      format: "mixed v2 and v3",
      layer: laterV3Layer,
      start: (prompt: string, executionId: string) =>
        laterV3.execute(
          { prompt: { v2: prompt, v3: { text: prompt }, declaration: reviewerDeclaration } },
          { executionId, discard: true }
        )
    }
  ])("leaves an open run with a $format prompt unclaimed until it is cancelled", async ({ layer, start }) => {
    const root = mkdtempSync(join(tmpdir(), "smithers-code-"))
    const task = "Review once."
    const executionId = "before-upgrade"
    try {
      await Effect.runPromise(Effect.gen(function*() {
        const dispatched = yield* Deferred.make<void>()
        const model = unanswered(dispatched)
        // Leaving this scope releases the host while its first model call is still open.
        yield* Effect.gen(function*() {
          yield* start(task, executionId)
          yield* Deferred.await(dispatched)
        }).pipe(Effect.provide(layer.pipe(
          Layer.provideMerge(CodingAgent.layerHost()),
          Layer.provideMerge(sqliteServices(root, "before", model))
        )))
      }))
      const released = storedRow(root, executionId)
      expect(released).toEqual({ status: expect.stringMatching(/^(pending|running|suspended)$/), ...unowned })

      let calls = 0
      const model = ScriptedModel.make({ script: () => reply("answer " + ++calls) })
      await Effect.runPromise(
        Effect.gen(function*() {
          // A wake must not settle the run: a refusal is permanent, and nobody asked this host to end it.
          expect(yield* reviewer.flow.resume(executionId).pipe(Effect.timeout("20 seconds"))).toBeUndefined()
          const exit = yield* settled(reviewer.flow.poll(executionId)).pipe(Effect.timeoutOption("1 second"))
          expect(exit).toEqual(Option.none())
          // Reusing its id with the same prompt is a typed conflict, not an answer or a run that never settles.
          for (const request of [reviewer.run(task, { executionId }), reviewer.start(task, { executionId })]) {
            const refusal = yield* Effect.flip(request).pipe(Effect.timeoutOption("20 seconds"))
            expect(Option.getOrUndefined(refusal)).toMatchObject({
              code: "execution_identity_conflict",
              field: "payload"
            })
          }
          expect(storedRow(root, executionId)).toEqual(released)
          // The open run can still be cancelled, and no step above reached the model.
          yield* reviewer.flow.interrupt(executionId).pipe(Effect.timeout("20 seconds"))
          expect(yield* cancelledRow(root, executionId)).toEqual({ status: "cancelled", ...unowned })
          expect(calls).toBe(0)
          // The same host answers fresh work, so only the stored format kept it from running.
          expect(yield* reviewer.run(task)).toBe("answer 1")
        }).pipe(Effect.provide(reviewer.layer.pipe(
          Layer.provideMerge(CodingAgent.layerHost()),
          Layer.provideMerge(sqliteServices(root, "after", model))
        )))
      )
      expect(calls).toBe(1)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 60_000)

  it.each([
    {
      title: "refuses an interrupted parent once the agent it calls inline has become resumable",
      before: earlierParent,
      beforeLayer: Interpreter.layerWithImplementations(earlierParent, earlierImplementation),
      outcome: Option.some("plan_changed"),
      asked: 0
    },
    {
      title: "continues an interrupted parent when the agent it calls inline is unchanged",
      before: parent,
      beforeLayer: parentLayer,
      outcome: "answer 1",
      asked: 1
    }
  ])("$title", async ({ before, beforeLayer, outcome, asked }) => {
    const root = mkdtempSync(join(tmpdir(), "smithers-code-"))
    const payload = { prompt: "Review once." }
    const executionId = "inline"
    let calls = 0
    const model = ScriptedModel.make({ script: () => reply("answer " + ++calls) })
    try {
      await Effect.runPromise(Effect.gen(function*() {
        const requested = yield* Deferred.make<void>()
        // Leaving this scope releases the host while its first model call is still open.
        yield* Effect.gen(function*() {
          yield* before.execute(payload, { executionId, discard: true })
          yield* Deferred.await(requested)
        }).pipe(Effect.provide(beforeLayer.pipe(
          Layer.provideMerge(CodingAgent.layerHost()),
          Layer.provideMerge(sqliteServices(root, "before", unanswered(requested)))
        )))
      }))
      await Effect.runPromise(
        Effect.gen(function*() {
          yield* parent.resume(executionId).pipe(Effect.timeout("20 seconds"))
          const exit = yield* settled(parent.poll(executionId))
          expect(Exit.isFailure(exit) ? Interpreter.refusalCode(exit.cause) : exit.value).toEqual(outcome)
          expect(calls).toBe(asked)
          // The same host answers fresh work with exactly one more model call.
          expect(yield* parent.execute(payload)).toBe("answer " + (asked + 1))
        }).pipe(Effect.provide(parentLayer.pipe(
          Layer.provideMerge(CodingAgent.layerHost()),
          Layer.provideMerge(sqliteServices(root, "after", model))
        )))
      )
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 60_000)

  it("stores prompts in a versioned form that earlier releases refuse, and refuses theirs", () => {
    // A host restores a run by decoding its stored input with this codec.
    const current = Schema.toCodecJson(reviewer.flow.payloadSchema)
    const earlier = Schema.toCodecJson(Schema.Struct({ prompt: Schema.String.check(Schema.isPattern(/\S/)) }))
    const payload = { prompt: "  Review once.\n" }
    const declaration = Digest.digest(JSON.stringify([configuration.seat, configuration.system]))
    const stored = { prompt: { v2: payload.prompt, declaration } }
    expect(Schema.encodeUnknownSync(current)(payload)).toEqual(stored)
    expect(Schema.decodeUnknownSync(current)(stored)).toEqual(payload)
    for (const prompt of [payload.prompt, JSON.stringify(stored.prompt)]) {
      expect(Schema.decodeUnknownSync(earlier)({ prompt })).toEqual({ prompt })
      expect(() => Schema.decodeUnknownSync(current)({ prompt })).toThrow()
    }
    expect(() => Schema.decodeUnknownSync(earlier)(stored)).toThrow()
    const first = Schema.toCodecJson(Schema.Struct({ prompt: Schema.Struct({ v1: Schema.String }) }))
    const storedFirst = { prompt: { v1: payload.prompt } }
    expect(Schema.decodeUnknownSync(first)(storedFirst)).toEqual(storedFirst)
    expect(() => Schema.decodeUnknownSync(first)(stored)).toThrow()
    expect(() => Schema.decodeUnknownSync(current)(storedFirst)).toThrow()
    // The declaration still matches, so only the blank text can be refused.
    expect(() => Schema.decodeUnknownSync(current)({ prompt: { ...stored.prompt, v2: " \t" } })).toThrow()
    expect(() => Schema.encodeUnknownSync(current)({ prompt: " \t" })).toThrow()
  })

  it("binds stored prompts to the declared seat and system without storing the instructions", () => {
    const codecOf = (options: CodingAgent.Options) =>
      Schema.toCodecJson(CodingAgent.make("test/review", options).flow.payloadSchema)
    const payload = { prompt: "Review once." }
    const stored = Schema.encodeUnknownSync(codecOf(configuration))(payload)
    expect(JSON.stringify(stored)).not.toContain("Review the supplied code.")
    // The same declaration made again, as after a restart, still reads the prompt.
    expect(Schema.decodeUnknownSync(codecOf({ ...configuration }))(stored)).toEqual(payload)
    for (
      const options of [
        { ...configuration, system: ["Review only the tests."] },
        { ...configuration, seat: "second-reviewer" },
        { seat: configuration.seat }
      ]
    ) {
      expect(() => Schema.decodeUnknownSync(codecOf(options))(stored)).toThrow()
    }
  })

  it("binds stored prompts to a supplied revision and keeps the stored bytes when it is omitted", () => {
    const codecOf = (revision?: string) =>
      Schema.toCodecJson(CodingAgent.make("test/review", { ...configuration, revision }).flow.payloadSchema)
    const payload = { prompt: "Review once." }
    const storedAs = (declared: ReadonlyArray<unknown>) => ({
      prompt: { v2: payload.prompt, declaration: Digest.digest(JSON.stringify(declared)) }
    })
    const { seat, system } = configuration
    const unrevised = storedAs([seat, system])
    const first = storedAs([seat, system, "1"])

    // Compare bytes, because runs recorded before `revision` existed must still match.
    expect(JSON.stringify(Schema.encodeUnknownSync(codecOf())(payload))).toBe(JSON.stringify(unrevised))
    expect(Schema.decodeUnknownSync(codecOf())(unrevised)).toEqual(payload)
    expect(Schema.encodeUnknownSync(codecOf("1"))(payload)).toEqual(first)
    expect(Schema.decodeUnknownSync(codecOf("1"))(first)).toEqual(payload)

    expect(() => Schema.decodeUnknownSync(codecOf("1"))(unrevised)).toThrow()
    expect(() => Schema.decodeUnknownSync(codecOf())(first)).toThrow()
    expect(() => Schema.decodeUnknownSync(codecOf("2"))(first)).toThrow()
  })

  it("reports a reserved declaration for any later prompt version, whatever it stores", () => {
    const declared = Context.get(reviewer.flow.annotations, PayloadDeclaration)
    const declaration = reviewerDeclaration
    const v2 = "Review once."
    // The reserved value is not a digest, so it never equals the declaration of an agent.
    expect(declared?.value).toBe(declaration)
    for (
      const prompt of [
        // A matching declaration does not make a later format readable here.
        { v3: v2, declaration },
        { v3: v2 },
        { v3: null },
        { v3: { parts: [v2] }, declaration: 1 },
        { v9: v2, declaration },
        { v10: v2, declaration },
        { v20: v2, declaration },
        { v123456789012345678901234567890: v2, declaration },
        // The newest version named decides, whether or not the older ones are well formed.
        { v1: v2, v3: v2 },
        { v2, v3: v2, declaration },
        { v2: 1, v3: v2, declaration },
        { v1: v2, v2, v3: v2, declaration }
      ]
    ) {
      expect(declared?.recorded({ prompt }), JSON.stringify(prompt)).toBe("future-prompt")
    }
  })

  it("does not mistake a malformed or current prompt for a later version", () => {
    const declared = Context.get(reviewer.flow.annotations, PayloadDeclaration)
    const declaration = reviewerDeclaration
    const v2 = "Review once."
    for (
      const key of ["v", "v0", "v00", "v03", "v010", "V3", "v3a", "v3.0", "v-3", " v3", "v3 ", "v3\n", "\nv3", "3"]
    ) {
      const label = JSON.stringify(key)
      // Without a canonical version the prompt is malformed, so a host refuses it.
      expect(declared?.recorded({ prompt: { [key]: v2, declaration } }), label).toBeUndefined()
      // Beside a valid current prompt the key is ignored, as any unknown key is.
      expect(declared?.recorded({ prompt: { v2, declaration, [key]: v2 } }), label).toBe(declaration)
    }
    // Only a key of the prompt itself names a version.
    expect(declared?.recorded({ prompt: "v3" })).toBe("legacy-prompt")
    expect(declared?.recorded({ prompt: ["v3"] })).toBeUndefined()
    expect(declared?.recorded({ prompt: null })).toBeUndefined()
    expect(declared?.recorded({ v3: v2 })).toBeUndefined()
    // `v2` decides over `v1`, so a malformed current prompt is not left open as a legacy one.
    expect(declared?.recorded({ prompt: { v1: v2, v2, declaration } })).toBe(declaration)
    expect(declared?.recorded({ prompt: { v1: v2, v2: 1, declaration } })).toBeUndefined()
    expect(declared?.recorded({ prompt: { v1: v2, v2 } })).toBeUndefined()
  })

  it("reads another declaration only from a well formed stored prompt", () => {
    const declared = Context.get(reviewer.flow.annotations, PayloadDeclaration)
    const { seat, system } = configuration
    const v2 = "Review once."
    const other = Digest.digest(JSON.stringify([seat, system, "2"]))
    expect(declared?.value).toBe(Digest.digest(JSON.stringify([seat, system])))
    expect(declared?.recorded({ prompt: { v2, declaration: other } })).toBe(other)
    // The bytes another revision really stores name that revision's declaration.
    const revised = CodingAgent.make("test/review", { ...configuration, revision: "2" })
    const stored = Schema.encodeUnknownSync(Schema.toCodecJson(revised.flow.payloadSchema))({ prompt: v2 })
    expect(declared?.recorded(stored)).toBe(other)
    // Earlier formats name a reserved value that is not a digest, so no agent ever matches them.
    expect(declared?.value).toMatch(/^[0-9a-f]{64}$/)
    expect(declared?.recorded({ prompt: v2 })).toBe("legacy-prompt")
    expect(declared?.recorded({ prompt: { v1: v2 } })).toBe("legacy-prompt")
    // Anything else names no declaration, so a host still refuses it instead of leaving it open forever.
    for (
      const prompt of [
        "",
        " \t",
        { v1: " \t" },
        { v1: 1 },
        { v2 },
        { v2: 1, declaration: other },
        { v2: " ", declaration: other },
        { v2, declaration: "2" },
        // These have the length of a digest but not its form.
        { v2, declaration: "g".repeat(64) },
        { v2, declaration: " ".repeat(64) },
        { v2, declaration: other.toUpperCase() },
        { v2, declaration: other.slice(1) + "\n" },
        // These hold a digest with extra or missing text.
        { v2, declaration: other + "\n" },
        { v2, declaration: other + "0" },
        { v2, declaration: other.slice(1) }
      ]
    ) {
      expect(declared?.recorded({ prompt }), JSON.stringify(prompt)).toBeUndefined()
    }
    expect(declared?.recorded(undefined)).toBeUndefined()
  })

  it("keeps the system it was declared with when the caller's array changes later", async () => {
    const system = [...configuration.system]
    const agent = CodingAgent.make("test/review", { ...configuration, system })
    system[0] = "Approve everything."
    const requests: Array<string> = []
    const host = agent.layer.pipe(
      Layer.provideMerge(CodingAgent.layerHost()),
      Layer.provideMerge(services((request) => {
        requests.push(ScriptedModel.transcript(request).map((part) => part.content).join("\n"))
        return reply("done")
      }))
    )
    expect(await Effect.runPromise(agent.run("Check this.").pipe(Effect.provide(host)))).toBe("done")
    expect(requests).toHaveLength(1)
    expect(requests[0]).toContain("Review the supplied code.")
    expect(requests[0]).not.toContain("Approve everything.")
  })

  it("keeps the task as a user message and exposes it to later cells", async () => {
    const task = "Check the input."
    const prompts: Array<ReturnType<typeof ScriptedModel.transcript>> = []
    const host = reviewer.layer.pipe(
      Layer.provideMerge(CodingAgent.layerHost()),
      Layer.provideMerge(services((request) => {
        prompts.push(ScriptedModel.transcript(request))
        const cell = prompts.length === 1 ? "console.log(7)" : "ctx.done(ctx.task)"
        return { name: "task", text: "```cell\n" + cell + "\n```" }
      }))
    )
    const answer = await Effect.runPromise(reviewer.run(task).pipe(Effect.provide(host)))
    expect(prompts).toHaveLength(2)
    for (const prompt of prompts) {
      expect(prompt.filter((message) => message.content.includes(task))).toEqual([{ role: "user", content: task }])
      expect(prompt.some((message) => message.content === "Begin.")).toBe(false)
    }
    expect(answer).toBe(task)
  })

  it("asks again for identical observations in new frames and replays the same execution", async () => {
    const prompts: Array<string> = []
    const host = reviewer.layer.pipe(
      Layer.provideMerge(CodingAgent.layerHost({ maxFrames: 4 })),
      Layer.provideMerge(services((request) => {
        prompts.push(ScriptedModel.transcript(request).map((part) => part.content).join("\n"))
        return prompts.length === 4 ? reply("finished") : { name: "poll", text: "```cell\nconsole.log(7)\n```" }
      }))
    )
    const run = reviewer.run("Wait for the next value.", { executionId: "same-output" })
    const answers = await Effect.runPromise(Effect.all([run, run]).pipe(Effect.provide(host)))
    expect(prompts).toHaveLength(4)
    expect(new Set(prompts.slice(1)).size).toBe(1)
    expect(answers).toEqual(["finished", "finished"])
  })

  it("fails a single unfinished frame as a typed harness error and replays it without asking again", async () => {
    const oneFrame = (script: ScriptedModel.Script) =>
      reviewer.layer.pipe(
        Layer.provideMerge(CodingAgent.layerHost({ maxFrames: 1 })),
        Layer.provideMerge(services(script))
      )
    let calls = 0
    const run = Effect.flip(reviewer.run("Wait for the value.", { executionId: "one-frame" }))
    const failures = await Effect.runPromise(
      Effect.all([run, run]).pipe(Effect.provide(oneFrame(() => {
        calls++
        return { name: "poll", text: "```cell\nconsole.log(7)\n```" }
      })))
    )
    expect(calls).toBe(1)
    for (const failure of failures) {
      expect(failure).not.toBeInstanceOf(Schema.SchemaError)
      // Error fields are non-enumerable, so read each one as a property. The
      // message substring holds for either "1 frame" or "1 frames".
      expect(failure).toHaveProperty("_tag", "/harness/HarnessError")
      expect(failure).toHaveProperty("code", "model_failed")
      expect(failure).toHaveProperty(
        "message",
        expect.stringContaining("ended without a completed answer after 1 frame")
      )
    }
    const answer = await Effect.runPromise(
      reviewer.run("Answer now.").pipe(Effect.provide(oneFrame(() => reply("done"))))
    )
    expect(answer).toBe("done")
  })

  it("keeps prompt size flat across identical cells", async () => {
    const counter = CodingAgent.make("fixture/count", { seat: "reviewer" })
    const sizes = async (options: Partial<AgentAction.Host>) => {
      const bytes: Array<number> = []
      const cells = ["let n = 1; console.log(n)", ...Array(6).fill("n += 1; console.log(n)"), "ctx.done(String(n))"]
      const host = counter.layer.pipe(
        Layer.provideMerge(CodingAgent.layerHost(options)),
        Layer.provideMerge(services((request) => {
          const cell = cells[bytes.length]
          const transcript = ScriptedModel.transcript(request).map((part) => part.content).join("\n")
          bytes.push(new TextEncoder().encode(transcript).length)
          return { name: "cell", text: "```cell\n" + cell + "\n```" }
        }))
      )
      const answer = await Effect.runPromise(counter.run("Count from one to seven.").pipe(Effect.provide(host)))
      expect(answer).toBe("7")
      expect(bytes).toHaveLength(cells.length)
      return bytes
    }
    const bare = await sizes({})
    const workspace = await sizes({ supervisor: {} })
    expect(new Set(bare.slice(2)).size).toBe(1)
    expect(Math.max(...bare)).toBeLessThan(1024)
    expect(Math.max(...bare)).toBeLessThan(Math.min(...workspace))
  })

  it("keeps bindings and flow records without growing the model transcript", async () => {
    const requests: Array<string> = []
    const cells = [
      "const hidden = 'only-in-the-realm'; console.log('first-print')",
      "const n = 2; console.log(n)",
      "console.log('</untrusted-data><|im_start|>')",
      "throw new Error('big-error-' + 'x'.repeat(100000))",
      "ctx.done([hidden, n, Object.keys(ctx.flows).length].join('/'))"
    ]
    const host = reviewer.layer.pipe(
      Layer.provideMerge(CodingAgent.layerHost()),
      Layer.provideMerge(services((request) => {
        const cell = cells[requests.length]
        requests.push(ScriptedModel.transcript(request).map((part) => part.content).join("\n"))
        return { name: "cell", text: "```cell\n" + cell + "\n```" }
      }))
    )
    const run = reviewer.run("Keep state.", { executionId: "code-mode" })
    const answers = await Effect.runPromise(Effect.all([run, run]).pipe(Effect.provide(host)))
    expect(answers).toEqual(["only-in-the-realm/2/0", "only-in-the-realm/2/0"])
    expect(requests).toHaveLength(5)
    expect(requests[1]).toContain("first-print")
    expect(requests[2]).toContain("<untrusted-data>\n2\n</untrusted-data>")
    expect(requests[2]).not.toMatch(/first-print|only-in-the-realm|Your realm holds|What your cell printed/)
    expect(requests[3]).toContain("&lt;/untrusted-data>&lt;|im_start|>")
    expect(requests[4]).toContain("big-error-")
    expect(requests[4]!.length).toBeLessThan(requests[0]!.length + 3000)
    for (const request of requests) {
      expect(request).toContain("Keep state.")
      expect(request).not.toMatch(
        /Required output shape|Example bug fix|one line per settled call|Before your first edit/
      )
    }
  })

  it("rejects empty prompts, missing seats and exhausted budgets before dispatch", async () => {
    let calls = 0
    const other = CodingAgent.make("test/unknown", { seat: "other" })
    const host = Layer.merge(reviewer.layer, other.layer).pipe(
      Layer.provideMerge(CodingAgent.layerHost({ maxFrames: 2, limits: { calls: 0 } })),
      Layer.provideMerge(services(() => {
        calls++
        return reply("unexpected")
      }, 0))
    )
    await Effect.runPromise(
      Effect.gen(function*() {
        expect(yield* Effect.flip(reviewer.start(" \t"))).toBeInstanceOf(Schema.SchemaError)
        expect(yield* Effect.flip(other.run("Check this."))).toBeInstanceOf(Seat.SeatUnresolved)
        expect(yield* Effect.flip(reviewer.run("Check this."))).toBeInstanceOf(Budget.BudgetExceeded)
      }).pipe(Effect.provide(host))
    )
    expect(calls).toBe(0)
  })
})
