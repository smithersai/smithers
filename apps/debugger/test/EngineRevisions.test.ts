/**
 * Two revisions of one script share tags, so a revision must stay registered
 * while the engine is still admitting a run of it. The engine's packages are
 * replaced here, so a test decides when a run's first record appears.
 */
import * as Effect from "effect/Effect"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { afterEach, assert, beforeEach, describe, expect, it, vi } from "vitest"
import * as Engine from "../src/core/Engine.ts"
import type { Store } from "../src/core/Store.ts"

const { statuses } = vi.hoisted(() => ({ statuses: new Map<string, string>() }))

vi.mock("@smthrs/engine-store", async () => {
  const Context = await import("effect/Context")
  const Effect = await import("effect/Effect")
  const Layer = await import("effect/Layer")
  class RunInspection extends Context.Service<RunInspection, any>()("test/RunInspection") {}
  return {
    RunInspection: {
      RunInspection,
      maximumJournalPage: 500,
      maximumListPage: 100,
      layerWith: () =>
        Layer.succeed(RunInspection, {
          inspect: (runId: string) =>
            Effect.suspend((): Effect.Effect<unknown, unknown> => {
              const status = statuses.get(runId)
              if (status === "unreadable") return Effect.fail(new Error("database is locked"))
              return status === undefined ? Effect.fail({ _tag: "@smthrs/engine-store/RunNotFound" }) : Effect.succeed({ run: { status } })
            })
        })
    }
  }
})

vi.mock("@smthrs/flow", async () => {
  const Layer = await import("effect/Layer")
  return { Action: { layerImplementations: Layer.empty }, Flow: {}, Interpreter: { layer: () => Layer.empty } }
})

vi.mock("@smthrs/platform-node", async () => {
  const Layer = await import("effect/Layer")
  return { NodeRuntime: { layerHost: () => Layer.empty } }
})

let dir: string

beforeEach(() => {
  statuses.clear()
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "debugger-engine-"))
  for (const revision of [1, 2]) {
    fs.writeFileSync(path.join(dir, `r${revision}.mjs`), `export default globalThis.debuggerTestFlows[${revision}]\n`)
  }
})

afterEach(() => fs.rmSync(dir, { force: true, recursive: true }))

/** A flow whose run is recorded, already completed, once `opened` resolves. */
const flow = (opened: Promise<void>, entered: () => void) => {
  const admit = (runId: string) =>
    Effect.promise(async () => {
      entered()
      await opened
      statuses.set(runId, "completed")
      return runId
    })
  return {
    _tag: "demo",
    poll: () => Effect.void,
    execute: (_payload: unknown, options: { readonly executionId: string }) => admit(options.executionId),
    retryFrom: (_source: string, options: { readonly executionId: string }) => admit(options.executionId)
  }
}

const engineOf = (flows: Readonly<Record<number, unknown>>): Engine.Engine => {
  Object.assign(globalThis, { debuggerTestFlows: flows })
  const store = {
    root: dir,
    engineFile: path.join(dir, "engine.db"),
    workspace: dir,
    scriptFile: (_id: string, revision: number) => path.join(dir, `r${revision}.mjs`)
  }
  return Engine.make(store as unknown as Store, "test")
}

const admissions: Readonly<Record<string, (engine: Engine.Engine) => Promise<void>>> = {
  start: (engine) => engine.start("demo", 1, "run-1", {}),
  retry: (engine) => engine.retryFrom("demo", 1, "run-0", "step", "run-1")
}

describe("revision_busy", () => {
  for (const [name, begin] of Object.entries(admissions)) {
    it(`refuses another revision while a ${name} is not recorded yet`, async () => {
      let open!: () => void
      const opened = new Promise<void>((resolve) => {
        open = resolve
      })
      let entered = false
      const engine = engineOf({
        1: flow(opened, () => {
          entered = true
        }),
        2: flow(Promise.resolve(), () => undefined)
      })
      const first = begin(engine)
      await vi.waitFor(() => assert.isTrue(entered), { timeout: 10_000 })
      const second = await engine.start("demo", 2, "run-2", {}).then(() => "started", (error: Engine.EngineError) => error.code)
      open()
      await first
      await engine.idle()
      await engine.close()
      assert.strictEqual(second, "revision_busy")
      assert.strictEqual(statuses.get("run-1"), "completed")
    })
  }
})

const inspected = (engine: Engine.Engine, runId: string): Promise<string> =>
  engine.inspect(runId).then((view) => view === undefined ? "undefined" : "a run", (error: Engine.EngineError) => error.code)

describe("a read that fails", () => {
  it("is never taken for a run that does not exist", async () => {
    const engine = engineOf({ 1: flow(Promise.resolve(), () => undefined), 2: flow(Promise.resolve(), () => undefined) })
    await engine.start("demo", 1, "run-1", {})
    await engine.idle()
    expect(await inspected(engine, "missing")).toBe("undefined")
    statuses.set("run-1", "unreadable")
    const codes = await Promise.all([
      inspected(engine, "run-1"),
      // `not_running` here would tell a person their live run is over.
      engine.cancel("demo", 1, "run-1").then(() => "cancelled", (error: Engine.EngineError) => error.code),
      // Revision 1 may still have this run in flight, so revision 2 must not replace it.
      engine.start("demo", 2, "run-2", {}).then(() => "started", (error: Engine.EngineError) => error.code)
    ])
    expect(codes).toEqual(["engine_unreadable", "engine_unreadable", "engine_unreadable"])
    statuses.set("run-1", "completed")
    await engine.start("demo", 2, "run-2", {})
    await engine.close()
  })
})
