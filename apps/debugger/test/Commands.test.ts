/** Commands against real runs: what they wait for, what they resume and what they run again. */
import { afterEach, describe, expect, it } from "vitest"
import * as Core from "../src/core/Core.ts"
import { makeBench, makeDataDir, sleeper, until } from "./support.ts"

type Bench = Awaited<ReturnType<typeof makeBench>>
const benches: Array<Bench> = []
const bench = async (): Promise<Bench> => {
  const made = await makeBench()
  benches.push(made)
  return made
}

afterEach(async () => {
  for (const made of benches.splice(0)) await made.close()
})

const input = (label: string) => JSON.stringify({ label })

/** How often the step of a `sleeper` began. A step resumed after a kill keeps its attempt, so attempts would not tell. */
const begun = (view: any): number => view.events.filter((event: any) => JSON.stringify(event).includes("began")).length

/** Saves scripts, starts a run of each one named in `started` and kills the debugger in the middle of their steps. */
const interrupted = async ({ post, serve, stop }: Bench, scripts: Readonly<Record<string, string>>, started: ReadonlyArray<string>): Promise<ReadonlyArray<string>> => {
  const child = await serve()
  for (const [id, source] of Object.entries(scripts)) expect((await post("script/save", { id, source })).body.data).toMatchObject({ saved: true })
  const runIds: Array<string> = []
  for (const id of started) {
    const { runId } = (await post("script/run", { id, input: input("killed") })).body.data
    await until("its step to start", async () => begun((await post("run/show", { run: runId })).body.data) === 1 ? true : undefined)
    runIds.push(runId)
  }
  await stop(child, "SIGKILL")
  return runIds
}

describe("a command with no debugger serving", () => {
  it("reads without resuming the runs it reads", async () => {
    const at = await bench()
    const [runId] = await interrupted(at, { long: sleeper("long", 40) }, ["long"])
    const [listed, doctor] = await Promise.all([at.ask("script", "list"), at.ask("doctor")])
    expect(listed.scripts).toMatchObject([{ id: "long", runs: 1, running: 1 }])
    expect(doctor.runs).toMatchObject({ total: 1, running: 1, completed: 0 })
    expect(begun(await at.ask("run", "show", "--run", runId!))).toBe(1)
  })

  it("runs one script without waiting for another script's unfinished run", async () => {
    const at = await bench()
    const [left] = await interrupted(at, { long: sleeper("long", 40), quick: sleeper("quick", 1) }, ["long"])
    const began = Date.now()
    const started = await at.ask("script", "run", "--id", "quick", "--input", input("alone"))
    expect(Date.now() - began).toBeLessThan(30_000)
    expect(await at.ask("run", "show", "--run", started.runId)).toMatchObject({ status: "completed", result: JSON.stringify("alone done") })
    expect(begun(await at.ask("run", "show", "--run", left!))).toBe(1)
  })

  it("cancels an unfinished run without running its step, or another script's, again", async () => {
    const at = await bench()
    const ids = ["first", "second", "long"]
    const runIds = await interrupted(at, Object.fromEntries(ids.map((id) => [id, sleeper(id, 40)])), ids)
    const runId = runIds[2]!
    expect(await at.ask("run", "cancel", "--run", runId)).toEqual({ runId, cancelRequested: true })
    const [first, second, long] = await Promise.all(runIds.map((run) => at.ask("run", "show", "--run", run)))
    expect(long.status).toBe("cancelled")
    expect([first, second, long].map(begun)).toEqual([1, 1, 1])
    expect([first.status, second.status]).toEqual(["running", "running"])
  })

  it("resumes its own script's unfinished run on the revision it started with", async () => {
    const at = await bench()
    const child = await at.serve()
    const old = sleeper("slow", 3)
    await at.post("script/save", { id: "slow", source: old })
    const { runId } = (await at.post("script/run", { id: "slow", input: input("old") })).body.data
    await at.post("script/save", { id: "slow", source: old.replace("done", "DONE") })
    await at.stop(child, "SIGKILL")
    // Revision 2 cannot start beside it: both answer to the same names in the engine.
    const refused = await at.cli("script", "run", "--id", "slow", "--input", input("new"))
    expect(refused.stdout + refused.stderr).toContain("revision_busy")
    expect(await at.ask("run", "show", "--run", runId)).toMatchObject({ revision: 1, status: "completed", result: JSON.stringify("old done") })
    expect(await at.ask("script", "run", "--id", "slow", "--input", input("new"), "--wait", "true")).toMatchObject({ revision: 2, result: JSON.stringify("new DONE") })
  })
})

const parked = (id: string, wait: string) =>
  `import { Action, Flow, Sleep, WaitFor } from "@smthrs/flow"
import { Node } from "@smthrs/plan"

const Say = Action.make("${id}/say", { payload: { label: Schema.String }, success: Schema.String })

export const Inner = Flow.make("${id}/inner", {
  payload: { label: Schema.String },
  success: Schema.String,
  error: Schema.Union([Sleep.SleepRequestInvalid, WaitFor.WaitForRequestInvalid]),
  body: ({ label }) => Node.andThen(${wait}, Say.call({ label }))
})

export default Flow.make("${id}", {
  payload: { label: Schema.String },
  success: Schema.String,
  error: Schema.Union([Sleep.SleepRequestInvalid, WaitFor.WaitForRequestInvalid]),
  body: ({ label }) => Inner.child({ label })
})

export const layer = Layer.mergeAll(Sleep.layer, WaitFor.layer, Say.toLayer(effect ({ label }) => \`\${label} said\`))
`

describe("--wait", () => {
  it("holds through a durable timer, and gives up on a wait that only an outside answer ends", async () => {
    const at = await bench()
    await at.serve()
    const timer = parked("timer", "Sleep.action.call({ millis: 4000 })")
    const signal = parked("signal", "WaitFor.action.call({ name: \"ship\" })")
    for (const [id, source] of [["timer", timer], ["signal", signal]] as const) expect((await at.post("script/save", { id, source })).body.data).toMatchObject({ saved: true, diagnostics: [] })
    const [slept, waiting] = await Promise.all([
      at.post("script/run", { id: "timer", input: input("awake"), wait: true }),
      at.post("script/run", { id: "signal", input: input("never"), wait: true })
    ])
    expect(slept.body.data).toMatchObject({ status: "completed", result: JSON.stringify("awake said") })
    expect(waiting.body.data).toMatchObject({ status: "suspended", result: null })
    // It is still unfinished, and the counts say so.
    expect((await at.post("script/list", {})).body.data.scripts.map((script: any) => [script.id, script.running])).toEqual([["signal", 1], ["timer", 0]])
    expect((await at.post("doctor", {})).body.data.runs).toMatchObject({ total: 2, running: 1, completed: 1 })
  })

  it("answers before an MCP client gives up", () => {
    // @modelcontextprotocol/sdk's DEFAULT_REQUEST_TIMEOUT_MSEC.
    expect(Core.waitLimitMs).toBeLessThan(60_000)
  })
})

const echo = `import { Action, Flow } from "@smthrs/flow"

const Check = Action.make("echo/check", { payload: { apiToken: Schema.String, note: Schema.String }, success: Schema.String })

export default Flow.make("echo", {
  payload: { apiToken: Schema.String, note: Schema.String },
  success: Schema.String,
  body: ({ apiToken, note }) => Check.call({ apiToken, note })
})

export const layer = Check.toLayer(effect ({ apiToken, note }) => \`\${apiToken.length} \${apiToken.startsWith("tok_")} \${note.length}\`)
`

describe("run again", () => {
  it("gives the script the input it had, where the view shows it redacted and cut", async () => {
    const at = await bench()
    await at.serve()
    await at.post("script/save", { id: "echo", source: echo })
    const first = (await at.post("script/run", { id: "echo", input: JSON.stringify({ apiToken: "tok_abc123", note: "n".repeat(20_000) }), wait: true })).body.data
    expect(first).toMatchObject({ status: "completed", result: JSON.stringify("10 true 20000") })
    const shown = (await at.post("run/show", { run: first.runId })).body.data
    expect(shown.input).not.toContain("tok_abc123")
    expect(() => JSON.parse(shown.input)).toThrow()

    const again = (await at.post("run/again", { run: first.runId })).body.data
    expect(again.runId).not.toBe(first.runId)
    const view = await until("the second run", async () => {
      const { data } = (await at.post("run/show", { run: again.runId })).body
      return data.status === "completed" || data.status === "failed" ? data : undefined
    })
    expect(view).toMatchObject({ status: "completed", revision: 1, result: first.result })
    expect((await at.post("run/again", { run: "echo-missing" })).body.error.message).toContain("run_not_found")
  })
})

describe("a run with more than 500 journal events", () => {
  it("still tells the steps in flight from the ones that are waiting", async () => {
    const at = await bench()
    await at.serve()
    const chatty = `import { Action, Flow } from "@smthrs/flow"
import { Node } from "@smthrs/plan"

const Talk = Action.make("chatty/talk", { payload: { part: Schema.Number }, success: Schema.String })
const Hold = Action.make("chatty/hold", { payload: { name: Schema.String }, success: Schema.String })

export default Flow.make("chatty", {
  payload: {},
  success: Schema.Struct({ left: Schema.String, right: Schema.String }),
  body: () =>
    Node.andThen(Talk.call({ part: 1 }), Node.andThen(Talk.call({ part: 2 }), Node.andThen(Talk.call({ part: 3 }),
      Node.all({ left: Hold.call({ name: "left" }), right: Hold.call({ name: "right" }) }))))
})

export const layer = Layer.mergeAll(
  Talk.toLayer(effect ({ part }) => {
    // A step journals at most 256 lines at a time.
    for (let line = 0; line < 240; line++) try log(\`part \${part} line \${line}\`)
    return "talked"
  }),
  Hold.toLayer(effect ({ name }) => {
    try sleep("6 seconds")
    return name
  })
)
`
    expect((await at.post("script/save", { id: "chatty", source: chatty })).body.data).toMatchObject({ saved: true, diagnostics: [] })
    const { runId } = (await at.post("script/run", { id: "chatty", input: "{}" })).body.data
    const view = await until("both holds to be scheduled", async () => {
      const { data } = (await at.post("run/show", { run: runId })).body
      return data.steps.length === 5 && data.steps[2].status === "completed" ? data : undefined
    })
    expect(view.events).toHaveLength(500)
    await new Promise((resolve) => setTimeout(resolve, 1000))
    const held = (await at.post("run/show", { run: runId })).body.data
    expect(held.steps.slice(2).map((step: any) => [step.tag, step.status])).toEqual([["chatty/talk", "completed"], ["chatty/hold", "running"], ["chatty/hold", "running"]])
  })
})

describe("script save", () => {
  it("lets other work go on while the compiler runs", async () => {
    const core = Core.make({ dataDir: makeDataDir(), hostId: "test" })
    let turns = 0
    const timer = setInterval(() => turns += 1, 5)
    try {
      expect(await core.commands["script/save"]!({ id: "slow", source: sleeper("slow", 1) })).toMatchObject({ saved: true, revision: 1 })
      expect(turns).toBeGreaterThan(3)
    } finally {
      clearInterval(timer)
      await core.close()
    }
  })
})
