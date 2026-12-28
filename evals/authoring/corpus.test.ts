/**
 * Proves the corpus teaches flows that work.
 *
 * Each assistant turn is written to its own module, typechecked against the
 * current workspace packages, and run through the real flow engine and agent
 * loop. Only the model is scripted. A row that stops matching the API, or stops
 * doing what its user turn asks, fails here.
 */
import * as NodeCrypto from "@effect/platform-node/NodeCrypto"
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import * as NodePath from "@effect/platform-node/NodePath"
import * as Agent from "@smthrs/agent/Agent"
import * as AgentAction from "@smthrs/agent/AgentAction"
import * as Budget from "@smthrs/agent/Budget"
import * as QuotaPolicy from "@smthrs/agent/QuotaPolicy"
import * as ScriptedJudge from "@smthrs/agent/ScriptedJudge"
import * as Seat from "@smthrs/agent/Seat"
import * as SeatResolver from "@smthrs/agent/SeatResolver"
import { FlowEngine } from "@smthrs/engine"
import { Interpreter } from "@smthrs/flow"
import * as Model from "@smthrs/model/Model"
import * as ModelEvent from "@smthrs/model/ModelEvent"
import * as Registry from "@smthrs/registry/Registry"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Stream from "effect/Stream"
import * as TestClock from "effect/testing/TestClock"
import { strict as assert } from "node:assert"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { after, describe, test } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const directory = mkdtempSync(join(realpathSync(tmpdir()), "authoring-corpus-"))
const fileOf = (row: number): string => join(directory, `row-${String(row).padStart(2, "0")}.ts`)

const sources = readFileSync(join(here, "data/pilot-sft.jsonl"), "utf8").trimEnd().split("\n")
  .map((line) => (JSON.parse(line) as { messages: ReadonlyArray<{ content: string }> }).messages.at(-1)!.content)

symlinkSync(join(here, "node_modules"), join(directory, "node_modules"))
writeFileSync(join(directory, "package.json"), JSON.stringify({ type: "module" }))
sources.forEach((source, index) => writeFileSync(fileOf(index + 1), source))

const load = (row: number) => import(pathToFileURL(fileOf(row)).href)

/** Answers one model request from its text, or says the request was unexpected. */
type Script = (asked: string) => unknown

/** The services an agent step needs, with `script` as the model behind every seat. */
const agents = (script: Script) => {
  const model = Model.make({
    stream: (request) =>
      Stream.suspend(() => {
        const asked = [
          ...request.system.map((part) => part.text),
          ...request.messages.flatMap((message) =>
            message.content.flatMap((part) => (part.type === "text" ? [part.text] : []))
          )
        ].join("\n")
        const answer = script(asked)
        if (answer === undefined) return Stream.die(new Error(`No scripted answer for:\n${asked}`))
        const cell = `ctx.done(${JSON.stringify(answer)})`
        return Stream.fromIterable([
          ModelEvent.ModelEvent.TextStart({ type: "text-start", id: "cell" }),
          ModelEvent.ModelEvent.TextDelta({ type: "text-delta", id: "cell", text: "```cell\n" + cell + "\n```" }),
          ModelEvent.ModelEvent.TextEnd({ type: "text-end", id: "cell" }),
          ModelEvent.ModelEvent.Settle({ type: "settle", stopReason: "stop" })
        ])
      })
  })
  return Layer.mergeAll(
    AgentAction.layerHost({
      registry: Registry.makeNoop({
        list: () => Effect.succeed([]),
        visible: () => Effect.succeed([]),
        getOption: () => Effect.succeed(Option.none())
      }),
      limits: { calls: 8 },
      capabilityEnvelope: [],
      maxFrames: 4
    }),
    SeatResolver.layer({
      resolve: (id) =>
        Effect.succeed(Seat.make({
          id,
          modelId: Seat.modelIdOf(id),
          model,
          route: {
            prepare: () =>
              Effect.succeed({
                routeId: "corpus",
                protocolId: "corpus",
                method: "POST",
                url: "https://example.invalid/v1/messages",
                publicHeaders: { "content-type": "application/json" },
                body: new TextEncoder().encode("{}"),
                bodyText: "{}"
              })
          },
          contextWindowTokens: 200_000
        }))
    }),
    Agent.layer
  ).pipe(
    Layer.provideMerge(Layer.mergeAll(QuotaPolicy.layerUnclassified(), Budget.layerUnbounded())),
    Layer.provideMerge(Agent.layerDefaults),
    Layer.provideMerge(ScriptedJudge.layer)
  )
}

/**
 * Hosts a row's flow on the memory engine under stable callback admission, the
 * policy a durable host runs, and evaluates `use` against it.
 */
const hosted = <A, E, R>(row: { default: never; layer: never }, script: Script, use: Effect.Effect<A, E, R>) =>
  Effect.runPromise(
    Effect.scoped(use.pipe(
      Effect.provide(
        Interpreter.layerWithImplementations(row.default, row.layer).pipe(
          Layer.provideMerge(agents(script)),
          Layer.provideMerge(FlowEngine.layerMemory),
          Layer.provideMerge(NodeCrypto.layer)
        )
      )
    )) as Effect.Effect<A, E>
  )

/** Lets every fiber that can run without the clock run. */
const settle = Effect.promise(async () => {
  for (let turn = 0; turn < 50; turn++) await new Promise((done) => setImmediate(done))
})

/** Waits until `ready` holds, without moving the clock. */
const until = (ready: () => boolean, what: string) =>
  Effect.gen(function*() {
    for (let turn = 0; turn < 200 && !ready(); turn++) yield* settle
    assert.ok(ready(), `never happened: ${what}`)
  })

describe("corpus", () => {
  after(() => rmSync(directory, { recursive: true, force: true }))

  test("every assistant turn typechecks against the current packages", { timeout: 300_000 }, () => {
    // The call every row but two used to make. It must fail, or a clean run proves nothing.
    writeFileSync(
      join(directory, "retired.ts"),
      'import { Node } from "@smthrs/plan"\nexport const node = Node.andThen(Node.succeed(1), () => Node.succeed(2))\n'
    )
    writeFileSync(
      join(directory, "tsconfig.json"),
      JSON.stringify({ extends: join(here, "tsconfig.json"), include: ["*.ts"], exclude: [] })
    )
    const { status, stderr, stdout } = spawnSync(
      join(here, "node_modules/.bin/vibelang"),
      ["-p", join(directory, "tsconfig.json"), "--noEmit", "--pretty", "false"],
      { cwd: directory, encoding: "utf8" }
    )
    const errors = stdout.split("\n").filter((line) => /\berror\b/.test(line))
    assert.deepEqual(errors.filter((line) => !line.includes("retired.ts")), [], stdout + stderr)
    assert.ok(errors.length > 0 && status !== 0, `the retired call typechecked: ${stdout}${stderr}`)
  })

  test("discovery reads each flow's authority from its source", async () => {
    const root = join(directory, "project")
    const flows = sources.flatMap((source, index) => {
      const tag = /^export default Flow\.make\("([^"]+)"/m.exec(source)?.[1]
      return tag === undefined ? [] : [{ row: index + 1, source, tag }]
    })
    // Row 1 carries its own host so it can run in CI, and row 10 is a reducer.
    assert.deepEqual(flows.map(({ row }) => row), [2, 3, 4, 5, 6, 7, 8, 9])
    for (const { source, tag } of flows) {
      mkdirSync(join(root, ".smithers/flows", tag), { recursive: true })
      writeFileSync(join(root, ".smithers/flows", tag, "flow.ts"), source)
    }
    const listed = await Effect.runPromise(
      Effect.flatMap(Registry.Registry, (registry) => registry.list()).pipe(
        Effect.provide(
          Registry.layerProject({ root }).pipe(Layer.provide(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer)))
        )
      )
    )
    assert.deepEqual(listed.map(({ name }) => name).sort(), flows.map(({ tag }) => tag).sort())
    for (const { capabilities, description, name } of listed) {
      assert.ok(description.length > 0, `${name} has no description`)
      // An unreadable declaration falls back to the wildcard.
      assert.ok(capabilities.length > 0 && !capabilities.includes("*"), `${name} declares ${capabilities.join(", ")}`)
    }
  })

  test("row 1 hands typed research to the writing step", async () => {
    const { main } = await load(1)
    assert.deepEqual(await Effect.runPromise(main), {
      article: "Durable workflows survive restarts because their steps are recorded, not remembered.",
      wordCount: 12
    })
  })

  test("row 2 returns at once and checks again only after each wait", async () => {
    const row = await load(2)
    const checks: Array<string> = []
    const script: Script = (asked) => {
      checks.push(/This is check number (\d+)/.exec(asked)![1]!)
      // An answer that misses the schema fails the check. The loop must survive it.
      return checks.at(-1) === "2" ? { wrong: true } : { status: "green" }
    }
    const seen = () => [...new Set(checks)]
    await hosted(row, script, Effect.gen(function*() {
      yield* row.start("the build", "ralph-1")
      for (const round of ["1", "2", "3"]) {
        yield* until(() => checks.includes(round), `check ${round}`)
        yield* settle
        yield* TestClock.adjust(row.intervalMs - 1)
        yield* settle
        assert.equal(seen().at(-1), round, "a round started before its wait ended")
        yield* TestClock.adjust(1)
      }
      yield* until(() => checks.includes("4"), "check 4")
    }).pipe(Effect.provide(TestClock.layer())))
    assert.deepEqual(seen(), ["1", "2", "3", "4"])
  })

  const reviewer = (approveOn: number) => {
    const turns: Array<string> = []
    let reviews = 0
    const script: Script = (asked) => {
      if (asked.includes("You are a senior engineer")) {
        turns.push(`fix ${/Issues:\n(.+)/.exec(asked)![1]}`)
        return { filesChanged: ["src/index.ts"], changesSummary: "done" }
      }
      reviews += 1
      turns.push(`review ${/Check each one:\n(.+)/.exec(asked)?.[1] ?? "first"}`)
      return reviews >= approveOn
        ? { approved: true, feedback: "LGTM", issues: [] }
        : { approved: false, feedback: "not yet", issues: [`issue ${reviews}`] }
    }
    return { script, turns }
  }

  test("row 3 reviews, fixes, and stops at the approval", async () => {
    const row = await load(3)
    const { script, turns } = reviewer(2)
    const result = await hosted(
      row,
      script,
      row.default.execute({ directory: "src", focus: "errors" }, { executionId: "review-1" })
    )
    assert.deepEqual(result, { finalSummary: "Code review passed - LGTM!", totalIterations: 2 })
    assert.deepEqual(turns, ["review first", "fix issue 1", "review issue 1"])
  })

  test("row 3 gives up after three rounds", async () => {
    const row = await load(3)
    const { script, turns } = reviewer(99)
    const result = await hosted(
      row,
      script,
      row.default.execute({ directory: "src", focus: "errors" }, { executionId: "review-2" })
    )
    assert.deepEqual(result, { finalSummary: "Stopped after 3 rounds without an approval.", totalIterations: 3 })
    assert.deepEqual(turns, [
      "review first",
      "fix issue 1",
      "review issue 1",
      "fix issue 2",
      "review issue 2",
      "fix issue 3"
    ])
  })

  /** Runs the gate with a condition that first holds on check `passOn`. */
  const gate = async (passOn: number, maxChecks: number) => {
    const row = await load(4)
    let checks = 0
    const result = await hosted(
      row,
      () => {
        checks += 1
        return checks >= passOn ? { satisfied: true, status: "green" } : { satisfied: false, status: `pending ${checks}` }
      },
      Effect.gen(function*() {
        const running = yield* Effect.forkChild(
          row.default.execute(
            { condition: "CI is green", checkCmd: "gh run list --limit 1", maxChecks },
            { executionId: `gate-${passOn}-${maxChecks}` }
          ) as Effect.Effect<unknown>
        )
        for (let round = 1; round < Math.min(passOn, maxChecks); round++) {
          yield* until(() => checks === round, `check ${round}`)
          yield* settle
          yield* TestClock.adjust(4_999)
          yield* settle
          assert.equal(checks, round, "a check ran before five seconds passed")
          yield* TestClock.adjust(1)
        }
        return yield* Fiber.join(running)
      }).pipe(Effect.provide(TestClock.layer()))
    )
    return { checks, result }
  }

  test("row 4 polls every five seconds until the condition holds", async () => {
    assert.deepEqual(await gate(3, 30), {
      checks: 3,
      result: { passed: true, totalChecks: 3, finalStatus: "green", summary: "Gate passed after 3 check(s)." }
    })
  })

  test("row 4 returns the last status when the checks run out", async () => {
    assert.deepEqual(await gate(99, 2), {
      checks: 2,
      result: {
        passed: false,
        totalChecks: 2,
        finalStatus: "pending 2",
        summary: "Gate did not pass in 2 check(s). Last status: pending 2"
      }
    })
  })

  /** Runs the fan-out over the items the split step reports. */
  const fanOut = async (items: ReadonlyArray<string>, maxItems: number) => {
    const row = await load(5)
    return hosted(
      row,
      (asked) => {
        if (asked.includes("You split a text")) return { items }
        const item = /Item: (.+)/.exec(asked)![1]!
        return item === "broken" ? { wrong: true } : { output: item.toUpperCase() }
      },
      row.default.execute({ input: "text", operation: "shout", maxItems }, { executionId: "fan-1" })
    )
  }

  test("row 5 reports a failed item instead of failing the run", async () => {
    // Two equal items must stay two results, and the split step's fifth item is over the limit.
    assert.deepEqual(await fanOut(["same", "broken", "same", "last", "extra"], 4), {
      totalProcessed: 4,
      succeeded: 3,
      failed: 1,
      aggregatedOutput: "SAME\nSAME\nLAST",
      summary: "3/4 items succeeded."
    })
  })

  test("row 5 settles when the split finds nothing", async () => {
    assert.deepEqual(await fanOut([], 4), {
      totalProcessed: 0,
      succeeded: 0,
      failed: 0,
      aggregatedOutput: "",
      summary: "0/0 items succeeded."
    })
  })

  test("row 6 asks only the chosen specialists, then the moderator", async () => {
    const row = await load(6)
    const asked: Array<string> = []
    const synthesis = { overallVerdict: "comment", criticalIssues: [], suggestions: ["add a test"], summary: "fine" }
    const result = await hosted(
      row,
      (request) => {
        const specialist = /You are the (\w+) reviewer/.exec(request)?.[1]
        asked.push(specialist ?? "moderator")
        if (specialist !== undefined) return { verdict: "comment", findings: [], summary: `${specialist} says hi` }
        assert.ok(request.includes("security says hi") && request.includes("performance says hi"))
        return synthesis
      },
      row.default.execute(
        { directory: "src", context: "", panel: ["security", "performance"] },
        { executionId: "panel-1" }
      )
    )
    assert.deepEqual(result, synthesis)
    assert.deepEqual(asked.slice(0, 2).sort(), ["performance", "security"])
    assert.deepEqual(asked.slice(2), ["moderator"])
  })

  const lead = { company: "Acme", contactEmail: "a@example.com", dealSize: 50_000, employeeCount: 120, notes: "" }

  const router = (needsApproval: boolean) => {
    const recorded: Array<{ decision: unknown }> = []
    const script: Script = (asked) => {
      if (asked.includes("Parse this lead")) return lead
      if (asked.includes("Score this lead")) {
        return { score: needsApproval ? 55 : 90, tier: "mid-market", route: "inside-sales", needsApproval, reasoning: "fit" }
      }
      recorded.push(JSON.parse(/Record this lead\.\n\n(\{.*\})/.exec(asked)![1]!))
      return { crmRecordId: "crm-1", assignedTo: "inside-sales", nextAction: "call", status: "routed" }
    }
    return { recorded, script }
  }

  test("row 7 parks a borderline lead until a person decides", async () => {
    const row = await load(7)
    const { recorded, script } = router(true)
    const decision = { approved: true, reviewer: "dana", note: "go" }
    const result = await hosted(row, script, Effect.gen(function*() {
      const running = yield* Effect.forkChild(
        row.default.execute({ rawLead: "Acme, 120 seats" }, { executionId: "lead-1" }) as Effect.Effect<unknown>
      )
      // The gate refuses an answer until the run is parked on it.
      let refused = 0
      for (let turn = 0; turn < 200; turn++) {
        const answered = yield* Effect.exit(row.decide("lead-1", decision) as Effect.Effect<void, unknown>)
        if (answered._tag === "Success") break
        refused += 1
        assert.deepEqual(recorded, [], "the lead reached the CRM before anyone decided")
        yield* settle
      }
      assert.ok(refused > 0, "the gate took an answer before the run reached it")
      return yield* Fiber.join(running)
    }))
    assert.equal((result as { status: string }).status, "routed")
    assert.deepEqual(recorded.map((call) => call.decision), [decision])
  })

  test("row 7 routes a clear-cut lead without asking", async () => {
    const row = await load(7)
    const { recorded, script } = router(false)
    await hosted(row, script, row.default.execute({ rawLead: "Acme" }, { executionId: "lead-2" }))
    assert.deepEqual(recorded.map((call) => call.decision), [null])
  })

  test("row 8 forwards only valid fields, corrected", async () => {
    const row = await load(8)
    const fields = [
      { key: "employees", value: "120", confidence: 1 },
      { key: "industry", value: "robotic", confidence: 0.5 },
      { key: "founded", value: "1066", confidence: 0.1 }
    ]
    const result = await hosted(
      row,
      (asked) =>
        asked.includes("You check extracted fields")
          ? {
            fields: [
              { ...fields[0], valid: true },
              { ...fields[1], valid: true, correctedValue: "robotics" },
              { ...fields[2], valid: false }
            ]
          }
          : { entityName: "Acme", entityType: "company", fields },
      row.default.execute({ rawText: "Acme makes robots.", nextStep: "enrich" }, { executionId: "extract-1" })
    )
    assert.deepEqual(result, {
      entityName: "Acme",
      entityType: "company",
      fields: { employees: "120", industry: "robotics" },
      overallConfidence: 0.75,
      nextStep: "enrich"
    })
    assert.equal(
      row.forward({ extracted: { entityName: "A", entityType: "other", fields: [] }, validated: { fields: [] }, nextStep: "x" })
        .overallConfidence,
      0
    )
  })

  test("row 9 answers from the child run, and the tool replays its first run", async () => {
    const row = await load(9)
    let research = 0
    const script: Script = (asked) => {
      if (asked.includes("You research a topic")) {
        research += 1
        return { summary: "Runs resume." }
      }
      return { answer: `From: ${/Research: (.+)/.exec(asked)![1]}` }
    }
    await hosted(row, script, Effect.gen(function*() {
      assert.deepEqual(
        yield* row.default.execute({ topic: "durability" }, { executionId: "tool-1" }) as Effect.Effect<unknown>,
        { answer: "From: Runs resume." }
      )
      const [tool] = yield* row.researchTools(yield* Effect.context()).bindings() as Effect.Effect<
        ReadonlyArray<{
          descriptor: { name: string; input: unknown }
          run: (call: unknown) => Effect.Effect<{ outcome: string; value: unknown }>
        }>
      >
      assert.equal(tool!.descriptor.name, "research_topic")
      assert.ok(JSON.stringify(tool!.descriptor.input).includes("topic"), "the tool publishes no input schema")
      const call = { input: { topic: "durability" }, identity: { session: "s", frame: 0, cell: "c", ordinal: 0 } }
      for (let replay = 0; replay < 2; replay++) {
        const { outcome, value } = yield* tool!.run(call)
        assert.deepEqual({ outcome, value }, { outcome: "success", value: { summary: "Runs resume." } })
      }
    }))
    // One for the flow's child, one for the tool. The replayed call reused the tool's run.
    assert.equal(research, 2)
  })

  test("row 10 folds events into the probe's view", async () => {
    const { initialView, probe, reduce } = await load(10)
    const waiting = [{ _tag: "turn-opened" }, { _tag: "permission-required" }]
    assert.deepEqual(waiting.reduce(reduce, initialView("run-1")), {
      runId: "run-1",
      status: "waiting-approval",
      eventCount: 2,
      marker: ""
    })
    const events = [
      ...waiting,
      { _tag: "suspended" },
      { _tag: "transition-applied", transition: { _tag: "continue" } },
      { _tag: "transition-applied", transition: { _tag: "complete", output: "shipped" } },
      { _tag: "turn-closed" }
    ]
    assert.deepEqual(await Effect.runPromise(probe("run-1", Stream.fromIterable(events))), {
      runId: "run-1",
      status: "finished",
      eventCount: 6,
      marker: "shipped"
    })
  })
})
