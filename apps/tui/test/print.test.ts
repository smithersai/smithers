import * as Seat from "@smthrs/agent/Seat"
import * as Evaluator from "@smthrs/model/Evaluator"
import { expect, it } from "bun:test"
import { Effect } from "effect"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type * as Host from "../src/host.ts"
import * as Log from "../src/log.ts"
import * as Print from "../src/print.ts"
import * as Runtime from "../src/runtime.ts"
import * as Session from "../src/session.ts"
import { Workspace } from "../src/workspace.ts"

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

/** A host whose runs settle only when the test says so; it records every run's input. */
const fake = (overrides: Partial<Host.Host> = {}) => {
  const controls = new Map<string, (outcome: Host.Outcome) => void>()
  const inputs = new Map<string, Host.TurnInput>()
  const cancelled: Array<string> = []
  const host: Host.Host = {
    cwd: mkdtempSync(join(tmpdir(), "tui-print-")),
    judged: false,
    dispose: async () => {},
    run: (input) => {
      inputs.set(input.source!, input)
      return {
        done: new Promise((resolve) => controls.set(input.source!, resolve)),
        cancel: () => {
          cancelled.push(input.source!)
          controls.get(input.source!)?.({ _tag: "cancelled" })
        }
      }
    },
    ...overrides
  }
  return { host, controls, inputs, cancelled }
}

const flow = async (ports: Runtime.Ports, name: string) => {
  const bindings = await Effect.runPromise(Runtime.source(ports).bindings())
  return bindings.find((binding) => binding.descriptor.name === name)!
}

it("runs the prompt as a worker that delegates, waits for its children and prints their aggregate", async () => {
  const { host, controls, inputs } = fake()
  const printed = Print.run({ host, prompt: "Review the range", workerSeat: "worker:test", delegable: [] })
  await tick()
  const root = inputs.get(Print.rootId)!
  expect(root).toMatchObject({ prompt: "Review the range", role: "worker", seat: "worker:test" })
  const delegate = await flow(root.runtime!, "agent.delegate")
  const wait = await flow(root.runtime!, "agent.wait")
  for (const id of ["billing", "auth"]) {
    expect(await Effect.runPromise(delegate.run({ input: { id, title: id, prompt: `Review ${id}` } } as never)))
      .toMatchObject({ outcome: "success", value: { id: `${Print.rootId}/${id}` } })
  }
  await tick()
  expect(inputs.get(`${Print.rootId}/billing`)).toMatchObject({ prompt: "Review billing", role: "worker" })
  const waited = Effect.runPromise(wait.run({ input: { ids: ["billing", "auth"] } } as never))
  controls.get(`${Print.rootId}/billing`)!({ _tag: "done", answer: "2 defects" })
  controls.get(`${Print.rootId}/auth`)!({ _tag: "done", answer: "clean" })
  expect(await waited).toMatchObject({
    outcome: "success",
    value: [{ status: "done", answer: "2 defects" }, { status: "done", answer: "clean" }]
  })
  controls.get(Print.rootId)!({ _tag: "done", answer: "billing: 2 defects; auth: clean" })
  expect(await printed).toEqual({ _tag: "done", answer: "billing: 2 defects; auth: clean" })
})

it("offers no worker the custom terminal UI, since a print run has no screen", async () => {
  const { host, inputs, controls } = fake()
  const printed = Print.run({ host, prompt: "Review", workerSeat: "worker:test", delegable: [] })
  await tick()
  const delegate = await flow(inputs.get(Print.rootId)!.runtime!, "agent.delegate")
  await Effect.runPromise(delegate.run({ input: { id: "child", title: "Child", prompt: "x" } } as never))
  await tick()
  for (const id of [Print.rootId, `${Print.rootId}/child`]) {
    const { runtime } = inputs.get(id)!
    expect(await flow(runtime!, "ui.publish")).toBeUndefined()
    expect(await flow(runtime!, "agent.wait")).toBeDefined()
  }
  controls.get(`${Print.rootId}/child`)!({ _tag: "done", answer: "done" })
  controls.get(Print.rootId)!({ _tag: "done", answer: "done" })
  await printed
})

it("refuses a delegate model this machine cannot reach before any child starts", async () => {
  const { host, inputs, controls } = fake()
  const printed = Print.run({ host, prompt: "Review", workerSeat: "worker:test", delegable: ["sol"] })
  await tick()
  const delegate = await flow(inputs.get(Print.rootId)!.runtime!, "agent.delegate")
  expect(
    await Effect.runPromise(
      delegate.run({ input: { id: "fast", title: "Fast", prompt: "x", model: "cerebras" } } as never)
    )
  ).toMatchObject({
    outcome: "failure",
    message: "Flow agent.delegate failed: Model cerebras is not available here; use sol or omit model"
  })
  await tick()
  expect([...inputs.keys()]).toEqual([Print.rootId])
  controls.get(Print.rootId)!({ _tag: "done", answer: "done" })
  await printed
})

it("refuses an ask that reaches the person at once, since nobody is at the terminal", async () => {
  const { host, inputs, controls } = fake()
  const printed = Print.run({ host, prompt: "Review", workerSeat: "worker:test", delegable: [] })
  await tick()
  const ports = inputs.get(Print.rootId)!.runtime!
  expect(ports.ask!({ question: "Which range?", options: ["a", "b"] })).rejects.toThrow(Print.unattended)
  // A child's ask goes to its parent first; only past the root does it reach the person.
  const delegate = await flow(ports, "agent.delegate")
  await Effect.runPromise(delegate.run({ input: { id: "child", title: "Child", prompt: "x" } } as never))
  await tick()
  const child = inputs.get(`${Print.rootId}/child`)!.runtime!
  const asked = child.ask!({ question: "Approve the deploy?", to: "person" })
  expect(asked).rejects.toThrow(Print.unattended)
  await asked.catch(() => {})
  controls.get(`${Print.rootId}/child`)!({ _tag: "done", answer: "done" })
  controls.get(Print.rootId)!({ _tag: "done", answer: "done" })
  expect(await printed).toEqual({ _tag: "done", answer: "done" })
})

it("stops unfinished children once the root settles, and reports a root failure", async () => {
  const { host, inputs, controls, cancelled } = fake()
  const printed = Print.run({ host, prompt: "Review", workerSeat: "worker:test", delegable: [] })
  await tick()
  const delegate = await flow(inputs.get(Print.rootId)!.runtime!, "agent.delegate")
  await Effect.runPromise(delegate.run({ input: { id: "slow", title: "Slow", prompt: "x" } } as never))
  await tick()
  controls.get(Print.rootId)!({ _tag: "failed", message: "boom", detail: "boom" })
  const outcome = await printed
  // Nothing here names the cause, so the outcome says which log does.
  expect(outcome).toMatchObject({ _tag: "failed", headline: "Worker stopped unexpectedly", log: Log.path() })
  expect(cancelled).toEqual([`${Print.rootId}/slow`])
})

it("prints a setup failure's instruction, which the interactive card keeps under Ctrl+O", async () => {
  // The host's refusal when no judge can route an `auto` worker and no key is set.
  const instruction = `AI_GATEWAY_API_KEY is not set. ${Evaluator.unconfiguredMessage}`
  const error = new Seat.SeatUnrouted({ seat: Seat.auto, reason: "unconfigured", message: instruction })
  const failed: Host.Outcome = { _tag: "failed", message: instruction, detail: instruction, error }
  const { host, controls } = fake()
  const printed = Print.run({ host, prompt: "Review", workerSeat: "worker:test", delegable: [] })
  await tick()
  controls.get(Print.rootId)!(failed)
  const outcome = await printed
  expect(outcome).toEqual({ _tag: "failed", headline: "Model could not be chosen", line: instruction })
  expect(outcome).not.toHaveProperty("log")
  // The same failure on an interactive card: the headline only, the instruction in details.
  const interactive = fake()
  const workspace = new Workspace({
    host: interactive.host,
    workerSeat: "worker:test",
    history: () => [],
    persist: () => {}
  })
  workspace.request({ id: "card", title: "Card", prompt: "Review", by: "user" })
  await tick()
  interactive.controls.get("card")!(failed)
  await tick()
  expect(workspace.snapshot().tabs.find((tab) => tab.id === "card")?.failure)
    .toMatchObject({ headline: "Model could not be chosen", line: "" })
  workspace.dispose()
})

it("keeps a named model: no routing, and every worker nobody chose a seat for runs on it", async () => {
  const { host, inputs, controls } = fake({ routes: true })
  const printed = Print.run({
    host,
    prompt: "Review",
    workerSeat: "worker:test",
    model: "openai:gpt-6.1-sol",
    delegable: []
  })
  await tick()
  const root = inputs.get(Print.rootId)!
  expect(root.seat).toBe("openai:gpt-6.1-sol")
  const delegate = await flow(root.runtime!, "agent.delegate")
  await Effect.runPromise(delegate.run({ input: { id: "child", title: "Child", prompt: "x" } } as never))
  await tick()
  expect(inputs.get(`${Print.rootId}/child`)?.seat).toBe("openai:gpt-6.1-sol")
  controls.get(`${Print.rootId}/child`)!({ _tag: "done", answer: "ok" })
  controls.get(Print.rootId)!({ _tag: "done", answer: "ok" })
  await printed
})

it("routes the root like any unchosen worker when no model is named", async () => {
  const { host, inputs, controls } = fake({ routes: true })
  const printed = Print.run({ host, prompt: "Review", workerSeat: "worker:test", delegable: [] })
  await tick()
  expect(inputs.get(Print.rootId)?.seat).toBe("auto")
  controls.get(Print.rootId)!({ _tag: "done", answer: "ok" })
  await printed
})

it("reports each denied flow once on the notice line, from any worker", async () => {
  const { host, inputs, controls } = fake()
  const lines: Array<string> = []
  const printed = Print.run({
    host,
    prompt: "Review",
    workerSeat: "worker:test",
    delegable: [],
    onNotice: (line) => lines.push(line)
  })
  await tick()
  const denial = {
    _tag: "cell-call-settled",
    flowName: "bash",
    result: { outcome: "failure", code: "capability_refused", message: "Denied: bash" }
  }
  inputs.get(Print.rootId)!.onEvent(denial as never)
  inputs.get(Print.rootId)!.onEvent(denial as never)
  controls.get(Print.rootId)!({ _tag: "done", answer: "ok" })
  await printed
  expect(lines).toEqual(["denied bash; SMITHERS_TUI_APPROVE=all allows"])
})

const open = (cwd: string, continued: boolean): Print.Conversation => {
  const conversation = Print.conversation(cwd, continued)
  if ("error" in conversation) throw new Error(conversation.error)
  return conversation
}

it("hands a continued conversation its earlier answer, on a worker of its own", async () => {
  const first = fake()
  const cwd = first.host.cwd
  expect(Print.conversation(cwd, true)).toEqual({ error: "No conversation to continue in this directory" })
  const opened = open(cwd, false)
  const options = { workerSeat: "worker:test", delegable: [] }
  const printed = Print.run({ ...options, host: first.host, prompt: "Find the cause", conversation: opened })
  await tick()
  expect(first.inputs.get(Print.rootId)?.history).toEqual([])
  first.controls.get(Print.rootId)!({ _tag: "done", answer: "The cache key is stale" })
  await printed

  const second = fake({ cwd })
  const next = open(cwd, true)
  expect(next.writer.file).toBe(opened.writer.file)
  const again = Print.run({ ...options, host: second.host, prompt: "Fix it", conversation: next })
  await tick()
  expect(second.inputs.get("print-2")).toMatchObject({
    prompt: "Fix it",
    history: [{ kind: "exchange", user: "Find the cause", answer: "The cache key is stale" }]
  })
  second.controls.get("print-2")!({ _tag: "failed", message: "boom", detail: "boom" })
  expect(await again).toMatchObject({ _tag: "failed" })

  // A failed turn is not lost: the next one is told what was asked and that it did not finish.
  const history = open(cwd, true).history
  expect(history[0]).toMatchObject({ user: "Find the cause", answer: "The cache key is stale" })
  expect(history[1]).toMatchObject({ kind: "exchange", user: "Fix it" })
  expect(JSON.stringify(history[1])).toContain("stopped before it finished")
  expect(JSON.stringify(history[1])).toContain("Last error: boom")
})

it("continues a killed run from its worker's steps, and never restarts that worker on its own", async () => {
  const { host, inputs } = fake()
  const opened = open(host.cwd, false)
  void Print.run({ host, prompt: "Rename it", workerSeat: "worker:test", delegable: [], conversation: opened })
  await tick()
  const step = (event: object) => inputs.get(Print.rootId)!.onEvent(event as never)
  step({ _tag: "cell-produced", cell: { text: "await ctx.call(\"edit\", {})" } })
  step({ _tag: "cell-printed", text: "renamed src/index.js" })
  // The process dies here: nothing settles the turn.
  const saved = Session.restore(Session.load(opened.writer.file))
  expect(saved.workspace.tabs.map(({ id, status }) => ({ id, status }))).toEqual([{ id: "print", status: "cancelled" }])
  const reopened = fake({ cwd: host.cwd })
  const workspace = new Workspace({
    host: reopened.host,
    workerSeat: "worker:test",
    history: () => [],
    persist: () => {},
    restored: saved.workspace
  })
  await tick()
  expect(reopened.inputs.size).toBe(0)
  workspace.dispose()

  const next = open(host.cwd, true)
  expect(next.root).toBe("print-2")
  expect(next.history).toHaveLength(1)
  expect(next.history[0]).toMatchObject({ kind: "exchange", user: "Rename it" })
  expect(JSON.stringify(next.history[0])).toContain("ctx.call")
  expect(JSON.stringify(next.history[0])).toContain("renamed src/index.js")
})

for (const [plugin, kept] of [["code", 1], ["workspace", 2], ["supervised", 4]] as const) {
  it(`bounds the steps retold after an interrupted ${plugin} turn and keeps the journal`, async () => {
    const { host, inputs } = fake()
    const opened = open(host.cwd, false)
    void Print.run({
      host,
      prompt: "Update both files",
      workerSeat: "worker:test",
      delegable: [],
      conversation: opened
    })
    await tick()
    const step = (event: object) => inputs.get(Print.rootId)!.onEvent(event as never)
    const files = ["first", "second", "third", "fourth"]
    for (const name of files) {
      step({ _tag: "cell-produced", cell: { text: "read " + name } })
      step({ _tag: "cell-printed", text: "receipt " + name })
      step({ _tag: "cell-settled", outcome: { _tag: "settled" } })
    }
    const next = Print.conversation(host.cwd, true, undefined, plugin)
    if ("error" in next) throw new Error(next.error)
    const text = JSON.stringify(next.history)
    expect(text).toContain("Update both files")
    expect(files.filter((name) => text.includes("receipt " + name))).toEqual(files.slice(-kept))
    expect(files.filter((name) => text.includes("read " + name))).toEqual(files.slice(-kept))
    expect(text.includes("Prior transcript truncated.")).toBe(kept < files.length)

    const resumed = fake({ cwd: host.cwd })
    const finishing = Print.run({
      host: resumed.host,
      prompt: "Finish the edit",
      workerSeat: "worker:test",
      delegable: [],
      conversation: next
    })
    await tick()
    resumed.controls.get(next.root)!({ _tag: "done", answer: "Updated both files" })
    await finishing
    const later = Print.conversation(host.cwd, true, undefined, plugin)
    if ("error" in later) throw new Error(later.error)
    expect(later.history).toMatchObject([
      { user: "Update both files" },
      { user: "Finish the edit", answer: "Updated both files" }
    ])
    const history = JSON.stringify(later.history)
    expect(history.includes("receipt fourth")).toBe(plugin === "supervised")
    expect(history.includes("read fourth")).toBe(plugin === "supervised")
    const saved = Session.restore(Session.load(opened.writer.file))
    const worker = saved.workspace.tabs.find((tab) => tab.id === Print.rootId)!
    expect(JSON.stringify(Session.load(worker.file))).toContain("receipt first")
  })
}

it("shows a printed answer when a terminal opens the conversation", async () => {
  const { host, inputs, controls } = fake()
  const conversation = open(host.cwd, false)
  const printed = Print.run({ host, prompt: "Why?", workerSeat: "worker:test", delegable: [], conversation })
  await tick()
  inputs.get(Print.rootId)!.onEvent({
    _tag: "resolved",
    message: { role: "assistant", content: [{ type: "text", text: "Because of the key" }] }
  } as never)
  controls.get(Print.rootId)!({ _tag: "done", answer: "Because of the key" })
  await printed
  const { transcript, workspace } = Session.restore(Session.load(conversation.writer.file))
  expect(transcript.items.map((item) => [item.kind, "text" in item ? item.text : ""])).toEqual([
    ["user", "Why?"],
    ["answer", "Because of the key"]
  ])
  expect(workspace.tabs).toMatchObject([{ id: "print", status: "done", answer: "Because of the key" }])
})

it("tells a turn every stopped run before it, in order, and still does once a later turn answers", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "tui-print-"))
  const options = { workerSeat: "worker:test", delegable: [] }
  const start = async (prompt: string, continued: boolean) => {
    const { host, inputs, controls } = fake({ cwd })
    const conversation = open(cwd, continued)
    void Print.run({ ...options, host, prompt, conversation })
    await tick()
    return { input: inputs.get(conversation.root)!, settle: controls.get(conversation.root)! }
  }
  const first = await start("Rename it", false)
  first.input.onEvent({ _tag: "cell-produced", cell: { text: "rename()" } } as never)
  first.input.onEvent({ _tag: "cell-printed", text: "renamed src/index.js" } as never)
  // Killed, and the next run is killed before its first step.
  await start("Carry on", true)
  const third = await start("Finish it", true)
  const asked = (history: ReadonlyArray<object>) => history.map((entry) => "user" in entry ? entry.user : undefined)
  expect(asked(third.input.history)).toEqual(["Rename it", "Carry on"])
  expect(JSON.stringify(third.input.history[0])).toContain("renamed src/index.js")
  third.settle({ _tag: "done", answer: "Finished" })
  await tick()
  const { history } = open(cwd, true)
  expect(asked(history)).toEqual(["Rename it", "Carry on", "Finish it"])
  expect(JSON.stringify(history[0])).toContain("renamed src/index.js")
  expect(history[2]).toMatchObject({ answer: "Finished" })
})

it("keeps a stopped run in its place after a compaction, and lets one that was compacted away go", () => {
  const cwd = mkdtempSync(join(tmpdir(), "tui-print-"))
  const { writer } = open(cwd, false)
  const turn = (text: string, answer?: string) => {
    writer.append({ type: "user", at: 1, text, by: "user" })
    writer.append({
      type: "outcome",
      at: 2,
      prompt: text,
      outcome: answer === undefined ? { _tag: "cancelled" } : { _tag: "done", answer }
    })
  }
  const asked = () => open(cwd, true).history.map((entry) => "user" in entry ? entry.user : undefined)
  turn("one", "1")
  turn("two", "2")
  turn("stopped")
  turn("three", "3")
  writer.append({ type: "compact", at: 3, dropped: 1 })
  expect(asked()).toEqual(["two", "stopped", "three"])
  turn("four", "4")
  writer.append({ type: "compact", at: 4, dropped: 2 })
  expect(asked()).toEqual(["four"])
})

it("says once that a conversation could not be saved, and still answers", async () => {
  const { host, controls } = fake()
  const lines: Array<string> = []
  const conversation = Print.conversation(host.cwd, false, (failure) => lines.push(failure._tag))
  if ("error" in conversation) throw new Error(conversation.error)
  // A directory where the file belongs refuses every append.
  mkdirSync(conversation.writer.file, { recursive: true })
  const printed = Print.run({ host, prompt: "Review", workerSeat: "worker:test", delegable: [], conversation })
  await tick()
  controls.get(Print.rootId)!({ _tag: "done", answer: "ok" })
  expect(await printed).toEqual({ _tag: "done", answer: "ok" })
  expect(lines).toEqual(["SessionWriteFailed"])
})

it("saves a killed worker's chosen model, so resuming it by hand never chooses again", async () => {
  const { host, inputs } = fake({ routes: true })
  const conversation = open(host.cwd, false)
  void Print.run({ host, prompt: "Review", workerSeat: "worker:test", delegable: [], conversation })
  await tick()
  inputs.get(Print.rootId)!.onSeat!({ seat: "openai:gpt-6.1-sol", variant: null, backups: [] })
  await tick()
  const [tab] = Session.restore(Session.load(conversation.writer.file)).workspace.tabs
  expect(tab).toMatchObject({ id: Print.rootId, status: "cancelled", seat: "openai:gpt-6.1-sol" })
})

it("refuses to continue a conversation another running process has open", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "tui-print-"))
  const { writer } = open(cwd, false)
  writer.append({ type: "user", at: 1, text: "Rename it", by: "user" })
  const before = readFileSync(writer.file, "utf8")
  writeFileSync(`${writer.file}.terminal-${process.ppid}`, "")
  const refused = Print.conversation(cwd, true)
  expect(refused).toHaveProperty("error")
  expect("error" in refused && refused.error).toContain("open in another Smithers process")
  // The other process is still running that turn, so nothing settles it.
  expect(readFileSync(writer.file, "utf8")).toBe(before)
})

it("never pays a model to caption a worker nobody will see", async () => {
  const asked: Array<string> = []
  const { host, inputs, controls } = fake({
    describe: async ({ title }) => {
      asked.push(title)
      return title
    }
  })
  const printed = Print.run({ host, prompt: "Review", workerSeat: "worker:test", delegable: [] })
  await tick()
  const delegate = await flow(inputs.get(Print.rootId)!.runtime!, "agent.delegate")
  await Effect.runPromise(delegate.run({ input: { id: "child", title: "Child", prompt: "x" } } as never))
  await tick()
  controls.get(`${Print.rootId}/child`)!({ _tag: "done", answer: "ok" })
  controls.get(Print.rootId)!({ _tag: "done", answer: "ok" })
  await printed
  expect(asked).toEqual([])
})
