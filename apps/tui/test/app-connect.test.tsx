/** The app opened with no model: what still works, what a prompt says, and how `/connect` leaves. */
import { testRender } from "@opentui/react/test-utils"
import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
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

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "tui-connect-"))
  mkdirSync(join(root, "project"))
  previousRoot = process.env.SMITHERS_TUI_SESSION_DIR
  process.env.SMITHERS_TUI_SESSION_DIR = join(root, "sessions")
  runs = 0
  disposed = 0
  connects = []
})
afterEach(async () => {
  await act(async () => setup?.renderer.destroy())
  setup = undefined
  if (previousRoot === undefined) delete process.env.SMITHERS_TUI_SESSION_DIR
  else process.env.SMITHERS_TUI_SESSION_DIR = previousRoot
  rmSync(root, { recursive: true, force: true })
})

const mount = async (seat: string, models: ReadonlyArray<Models.Model> = []) => {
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
        onConnect={(session) => {
          connects.push(session)
        }}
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

test("a message with no model starts nothing, says how to connect and stays in the composer", async () => {
  await mount(Models.unconnected)
  expect(setup!.captureCharFrame()).toContain("no model · /connect")
  await enter("fix the failing test")
  expect(runs).toBe(0)
  expect(setup!.captureCharFrame()).toContain("No model is connected. Type /connect to connect one.")
  expect(setup!.captureCharFrame()).toContain("fix the failing test")
  expect(connects).toEqual([])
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
