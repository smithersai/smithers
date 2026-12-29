/** The app opened with no model: what still works, what a prompt says, and how `/connect` leaves. */
import { testRender } from "@opentui/react/test-utils"
import { afterEach, beforeEach, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setImmediate } from "node:timers/promises"
import { act } from "react"
import { App } from "../src/app.tsx"
import type * as Host from "../src/host.ts"
import * as Models from "../src/models.ts"

let root = ""
let previousRoot: string | undefined
let setup: Awaited<ReturnType<typeof testRender>> | undefined
let runs = 0
let disposed = 0
let connects: Array<string> = []
let drafts: Array<string | undefined> = []

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "tui-connect-"))
  mkdirSync(join(root, "project"))
  previousRoot = process.env.SMITHERS_TUI_SESSION_DIR
  process.env.SMITHERS_TUI_SESSION_DIR = join(root, "sessions")
  runs = 0
  disposed = 0
  connects = []
  drafts = []
})
afterEach(async () => {
  await act(async () => setup?.renderer.destroy())
  setup = undefined
  if (previousRoot === undefined) delete process.env.SMITHERS_TUI_SESSION_DIR
  else process.env.SMITHERS_TUI_SESSION_DIR = previousRoot
  rmSync(root, { recursive: true, force: true })
})

const mount = async (seat: string, models: ReadonlyArray<Models.Model> = [], menu = true, initialDraft?: string) => {
  const host: Host.Host = {
    cwd: join(root, "project"),
    judged: false,
    run: () => {
      runs++
      return { done: new Promise<Host.Outcome>(() => {}), cancel: () => {} }
    },
    dispose: async () => {
      disposed++
    }
  }
  await act(async () => {
    setup = await testRender(
      <App
        host={host}
        seat={seat}
        models={models}
        contextWindow={() => 10000}
        initialDraft={initialDraft}
        {...(menu ?
          {
            onConnect: (session: string, draft?: string) => {
              connects.push(session)
              drafts.push(draft)
            }
          } :
          {})}
      />,
      { width: 100, height: 30 }
    )
  })
  await setup!.renderOnce()
}
const enter = async (text: string) => {
  await act(async () => {
    await setup!.mockInput.typeText(text)
  })
  await setup!.renderOnce()
  await act(async () => {
    setup!.mockInput.pressEnter()
    await setImmediate()
  })
  await setup!.renderOnce()
}
const until = async (condition: () => boolean) => {
  const deadline = Date.now() + 5000
  while (!condition() && Date.now() < deadline) {
    await act(async () => {
      await setImmediate()
    })
    await setup!.renderOnce().catch(() => {})
  }
  expect(condition()).toBe(true)
}

test("with no menu, a message starts nothing, says how to connect and stays in the composer", async () => {
  await mount(Models.unconnected, [], false)
  expect(setup!.captureCharFrame()).toContain("no model · /connect")
  await enter("fix the failing test")
  expect(runs).toBe(0)
  expect(setup!.captureCharFrame()).toContain("No model is connected. Type /connect to connect one.")
  expect(setup!.captureCharFrame()).toContain("fix the failing test")
  expect(connects).toEqual([])
})

test("/help opens the command list before a model is connected", async () => {
  await mount(Models.unconnected)
  await enter("/help")
  await until(() => setup!.captureCharFrame().includes("/model"))
  expect(setup!.captureCharFrame()).not.toContain("Unknown command")
  expect(runs).toBe(0)
  expect(connects).toEqual([])
})

test("/model with no model says how to connect one, and /login from there opens setup", async () => {
  await mount(Models.unconnected)
  await enter("/model")
  await until(() => setup!.captureCharFrame().includes("Select model"))
  expect(setup!.captureCharFrame()).toContain("No model connected. Press esc, then type /login.")
  expect(setup!.captureCharFrame()).toContain("OPENAI_API_KEY")
  await act(async () => setup!.mockInput.pressEscape())
  await until(() => !setup!.captureCharFrame().includes("Select model"))
  await enter("/login")
  await until(() => connects.length === 1)
  expect(drafts).toEqual([undefined])
  expect(runs).toBe(0)
})

test("a first message opens setup without starting a turn or writing the message", async () => {
  await mount(Models.unconnected)
  await enter("fix the failing test")
  await until(() => connects.length === 1)
  expect(drafts).toEqual(["fix the failing test"])
  expect(disposed).toBe(1)
  expect(runs).toBe(0)
  expect(existsSync(connects[0]!)).toBe(false)
})

test("the restored message can be edited before the first turn", async () => {
  await mount("replay:test", [], true, "fix this bug")
  expect(setup!.captureCharFrame()).toContain("fix this bug")
  expect(runs).toBe(0)
  await enter(" in math.js")
  await until(() => runs === 1)
  expect(setup!.captureCharFrame()).toContain("fix this bug in math.js")
})

test("/login opens the same setup menu as /connect without restoring the command", async () => {
  await mount(Models.unconnected)
  await enter("/login")
  await until(() => connects.length === 1)
  expect(drafts).toEqual([undefined])
  expect(runs).toBe(0)
})

test("/connect shuts the session down, then hands over the conversation it holds", async () => {
  await mount(Models.unconnected)
  await enter("!echo looked-around")
  // The typed line shows it once; the finished command's output shows it again.
  await until(() => setup!.captureCharFrame().split("looked-around").length > 2)
  await enter("/connect")
  await until(() => connects.length === 1)
  expect(disposed).toBe(1)
  expect(readFileSync(connects[0]!, "utf8")).toContain("looked-around")
})

test("/connect still leaves for the menu after /model named a model nothing here can reach", async () => {
  await mount(Models.unconnected)
  await enter("/model openai:gpt-6.1-sol")
  await enter("/connect")
  await until(() => connects.length === 1)
  expect(disposed).toBe(1)
})

test("/connect with a model connected names it and changes nothing", async () => {
  await mount("replay:test", [{ seat: "replay:test", label: "Replay", provider: "Fixture" }])
  await enter("/connect")
  expect(setup!.captureCharFrame()).toContain("Replay is connected. Type /model to switch.")
  expect(connects).toEqual([])
  expect(disposed).toBe(0)
})
