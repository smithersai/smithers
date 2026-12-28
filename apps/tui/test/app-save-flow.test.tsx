import { testRender } from "@opentui/react/test-utils"
import { afterEach, beforeEach, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setImmediate, setTimeout } from "node:timers/promises"
import { act } from "react"
import { App } from "../src/app.tsx"
import * as Approvals from "../src/approvals.ts"
import type { Listed, Port } from "../src/flows.ts"
import type * as Host from "../src/host.ts"
import type * as Models from "../src/models.ts"
import * as Session from "../src/session.ts"

// `/save-flow` through the keys a person presses. The session file, the draft, its offline
// check, the write and the undo are real; the flow Port records what would run. No model is called.
const first = "Summarize what changed in src/cart.ts"
const second = "Now add a test for src/cart.ts"
const flow = "cart-notes"
const chatgpt: Models.Model = { seat: "openai:gpt-6.1-sol", label: "GPT-6.1 Sol", provider: "Codex subscription" }
const variables = ["SMITHERS_TUI_SESSION_DIR", "SMITHERS_DELEGATE_ACT"] as const

let root = ""
let cwd = ""
let previous: ReadonlyArray<string | undefined> = []
let setup: Awaited<ReturnType<typeof testRender>> | undefined
let changed: Array<string> = []
let planned: Array<{ readonly flow: string; readonly input: unknown }> = []

const frame = () => setup!.captureCharFrame()
/** The screen's words, whatever the wrapping. */
const words = () => frame().replace(/\s+/g, " ")
const source = () => join(cwd, ".smithers", "flows", flow, "flow.mdx")
const settle = async () => {
  await act(async () => {
    await setTimeout(20)
  })
  await setup!.renderOnce()
}
const shows = async (text: string) => {
  const deadline = Date.now() + 10_000
  while (!words().includes(text) && Date.now() < deadline) await settle()
  if (!words().includes(text)) throw new Error(`The screen never showed ${JSON.stringify(text)}:\n${frame()}`)
}
const press = async (...keys: Array<string>) => {
  for (const key of keys) {
    await act(async () => {
      await setup!.mockInput.pressKeys([key])
    })
    await settle()
  }
}
const type = async (text: string) => {
  await act(async () => {
    await setup!.mockInput.typeText(text)
  })
  await settle()
}

const mount = async (
  seat: string,
  models: ReadonlyArray<Models.Model>,
  said: ReadonlyArray<{ readonly text: string; readonly by?: Session.By }> = [
    { text: first, by: "user" },
    { text: second, by: "user" }
  ]
) => {
  const writer = Session.create(cwd)
  for (const each of said) {
    writer.append({ type: "user", at: 1, ...each })
    writer.append({ type: "outcome", at: 2, prompt: each.text, outcome: { _tag: "done", answer: "Done." } })
  }
  const host: Host.Host = {
    cwd,
    judged: false,
    run: () => {
      throw new Error("/save-flow must not start a turn")
    },
    dispose: async () => {}
  }
  const listed = (): ReadonlyArray<Listed> =>
    existsSync(source())
      ? [{
        name: flow,
        description: "Saved",
        kind: "markdown",
        modelInvocable: false,
        flows: [],
        capabilities: [],
        path: source()
      }]
      : []
  const port: Port = {
    discover: async () => listed(),
    // Like FlowControl.input, Markdown flows accept the input that the saved form collects.
    input: async () => undefined,
    body: async () => {
      throw new Error("not read")
    },
    changed: (name) => void changed.push(name),
    plan: async (name, input) => {
      planned.push({ flow: name, input })
      return { raw: {} }
    },
    start: () => new Promise(() => {}),
    resume: async (runId) => ({ runId }),
    watch: () => ({ done: new Promise(() => {}), close: () => {} }),
    events: async () => [],
    cancel: async () => {},
    dispose: async () => {}
  }
  await act(async () => {
    setup = await testRender(
      <App
        host={host}
        flows={port}
        seat={seat}
        models={models}
        contextWindow={() => 10_000}
        resume={writer.file}
      />,
      { width: 120, height: 44, exitOnCtrlC: false }
    )
    await setImmediate()
  })
  await settle()
}

/** From the chat to the draft's form, with both steps checked. */
const openForm = async () => {
  await type("/save-flow")
  await press("ESCAPE", "RETURN")
  await shows("[x] Now add a test")
  await press("ARROW_UP", " ")
  await shows("[x] Summarize what changed")
  await press("RETURN")
  await shows("Text to change")
}
/** Fills the form up to its Access choice. */
const fillForm = async () => {
  await type(flow)
  await press("TAB", "TAB")
  await type("src/price.ts")
  await press("TAB", "ARROW_RIGHT")
}
/** The save key waits until the draft has been on screen long enough to read. */
const save = async () => {
  await shows("not saved yet")
  await act(async () => {
    await setTimeout(Approvals.armMs + 50)
  })
  await press("y")
  await shows("saved as a draft")
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "tui-app-save-flow-")))
  cwd = join(root, "workspace")
  mkdirSync(cwd)
  previous = variables.map((name) => process.env[name])
  process.env.SMITHERS_TUI_SESSION_DIR = join(root, "sessions")
  // The suite may run under an agent; here a person presses the keys.
  delete process.env.SMITHERS_DELEGATE_ACT
  changed = []
  planned = []
})
afterEach(async () => {
  try {
    await act(async () => {
      setup?.renderer.destroy()
      await setImmediate()
    })
  } finally {
    setup = undefined
    variables.forEach((name, index) => {
      const value = previous[index]
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    })
    rmSync(root, { recursive: true, force: true })
  }
})

test("a ChatGPT chat saves a flow on that login, tests it and runs it with new input", async () => {
  await mount(chatgpt.seat, [chatgpt])
  await openForm()
  // The first path in the steps is offered as the text that changes, and the chat's model as the flow's.
  expect(words()).toContain("src/cart.ts")
  expect(words()).toMatch(/Model codex:gpt-6\.1-sol Each run chooses/)
  await fillForm()
  await press("RETURN")
  await shows("not saved yet")
  expect(words()).toContain("Model, the same on every run codex:gpt-6.1-sol")
  expect(words()).toContain("src/price.ts")
  expect(existsSync(source())).toBe(false)
  await save()
  const text = readFileSync(source(), "utf8")
  expect(text).toContain("model: \"codex:gpt-6.1-sol\"")
  expect(text).toContain("capabilities: [\"fs:read:**\"]")
  expect(text).toContain("## Step 1\n\nSummarize what changed in [args]\n\n## Step 2\n\nNow add a test for [args]")
  expect(changed).toEqual([flow])

  await press("t")
  await shows("Prompt checks passed (2). No model ran, so the task is untested.")
  await press("r")
  await shows(`Run ${flow}`)
  await type("src/tax.ts")
  await press("RETURN")
  const deadline = Date.now() + 5000
  while (planned.length === 0 && Date.now() < deadline) await settle()
  expect(planned).toEqual([{ flow, input: { args: "src/tax.ts" } }])
}, 30_000)

test("a second changing text makes named inputs, which the run form shows with their defaults", async () => {
  await mount(chatgpt.seat, [chatgpt])
  await openForm()
  await fillForm()
  // Past Model, to the optional pair. Text nobody said is refused at the field that holds it.
  await press("TAB", "TAB")
  await type("a tests")
  await press("RETURN")
  await shows("The chosen steps do not say that text.")
  await press("BACKSPACE", "TAB")
  await type("a benchmark")
  await press("RETURN")
  await shows("Inputs, and the text each has when left alone src-cart-ts: \"src/cart.ts\" a-test: \"a test\"")
  await shows("Now add a benchmark for src/price.ts")
  await save()
  const text = readFileSync(source(), "utf8")
  expect(text).toContain("Summarize what changed in [args.src-cart-ts]")
  expect(text).toContain("Now add [args.a-test] for [args.src-cart-ts]")

  await press("t")
  await shows("Prompt checks passed (3). No model ran, so the task is untested.")
  await press("r")
  await shows(`Run ${flow}`)
  await shows("src/cart.ts")
  await shows("a test")
  await press("TAB")
  await type(" and a benchmark")
  await press("RETURN")
  const deadline = Date.now() + 5000
  while (planned.length === 0 && Date.now() < deadline) await settle()
  expect(planned).toEqual([
    { flow, input: { "src-cart-ts": "src/cart.ts", "a-test": "a test and a benchmark" } }
  ])
}, 30_000)

test("the person can let each run choose; esc keeps that choice and undo takes the files back", async () => {
  await mount(chatgpt.seat, [chatgpt])
  await openForm()
  await fillForm()
  await press("TAB", "ARROW_RIGHT", "RETURN")
  await shows("Model, not named Smithers picks a model for each run")
  expect(words()).not.toContain("cannot be named")
  await press("ESCAPE")
  await shows("Text to change")
  expect(words()).toContain(flow)
  await press("RETURN")
  await save()
  expect(readFileSync(source(), "utf8")).not.toMatch(/^model:/m)
  await press("u")
  await shows(`Removed ${flow}`)
  expect(existsSync(source())).toBe(false)
  expect(changed).toEqual([flow, flow])
}, 30_000)

test("a pinned account never reaches the form or the file", async () => {
  await mount("sol@codex-work", [chatgpt])
  await openForm()
  expect(words()).toMatch(/Model codex:gpt-6\.1-sol Each run chooses/)
  await fillForm()
  await press("RETURN")
  await save()
  const text = readFileSync(source(), "utf8")
  expect(text).toContain("model: \"codex:gpt-6.1-sol\"")
  expect(text).not.toContain("codex-work")
}, 30_000)

test("an older chat reopens, and none of its steps is kept until the person checks it", async () => {
  await mount(chatgpt.seat, [chatgpt], [{ text: first }, { text: "Check it again", by: "action" }, { text: second }])
  expect(words()).toContain(first)
  await type("/save-flow")
  await press("ESCAPE", "RETURN")
  await shows("[ ] May not be yours: Now add a test")
  expect(words()).toContain("[ ] May not be yours: Summarize what changed")
  expect(words()).toContain("Step 2: you did not type it")
  // Enter keeps nothing the person has not checked, and space cannot check a button's step.
  await press("RETURN", "ARROW_UP", " ")
  expect(words()).toContain("[ ] May not be yours: Now add a test")
  expect(words()).not.toContain("[x]")
  await press("ARROW_DOWN", " ")
  await shows("[x] May not be yours: Now add a test")
  await press("RETURN")
  await shows("Text to change")
  await fillForm()
  await press("RETURN")
  await save()
  const text = readFileSync(source(), "utf8")
  expect(text).toContain("Now add a test for [args]")
  expect(text).not.toContain("Summarize what changed")
}, 30_000)

test("a replay offers no model and the review says each run picks one", async () => {
  await mount("replay:test", [{ seat: "replay:test", label: "Replay", provider: "Fixture" }])
  await openForm()
  expect(words()).not.toContain("Each run chooses")
  await fillForm()
  await press("RETURN")
  await shows("This chat's model cannot be named in a flow. Smithers picks a model for each run")
  await press("ESCAPE")
  await shows("Text to change")
  expect(existsSync(source())).toBe(false)
  expect(changed).toEqual([])
}, 30_000)

test("leaving the example blank keeps the form open until the person supplies it", async () => {
  await mount(chatgpt.seat, [chatgpt])
  await openForm()
  await type(flow)
  await press("TAB", "TAB", "TAB", "ARROW_RIGHT", "RETURN")
  await shows("Needs: Changed to")
  expect(existsSync(source())).toBe(false)
  await press("ARROW_UP")
  await type("src/billing.ts")
  await press("RETURN")
  await shows("not saved yet")
  await shows("src/billing.ts")
  expect(existsSync(source())).toBe(false)
}, 30_000)
