/**
 * `runs export` and `runs import`: a run one machine started is finished on
 * another. The first machine is a separate root whose stores name another host.
 */
import * as ScriptedJudge from "@smthrs/agent/ScriptedJudge"
import { Control, ControlRuntime } from "@smthrs/control"
import * as DisasterRecovery from "@smthrs/engine-store/DisasterRecovery"
import { Effect, Layer } from "effect"
import { Cli } from "incur"
import { execFile } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { promisify } from "node:util"
import { afterEach, expect, it, vi } from "vitest"
import { appendHistoryCommands } from "../src/cli/HistoryCommands.ts"
import * as NodeControl from "../src/NodeControl.ts"
import { childEnvironment } from "./support/node-child.ts"

const roots: Array<string> = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const temporary = (name: string): string => {
  const root = mkdtempSync(join(tmpdir(), `smithers-transfer-${name}-`))
  roots.push(root)
  return root
}

/** A step that finishes, a person's answer, and a step after it. Each writes its name beside the checkout. */
const source = `import { Action, Flow, HumanTask } from "@smthrs/flow"
import { Node } from "@smthrs/plan"
import { Effect, Layer, Schema } from "effect"
import { appendFileSync } from "node:fs"
import { join } from "node:path"
const ran = join(import.meta.dirname, "../../../ran.txt")
const step = (name) => Action.make(name, {
  payload: {}, success: Schema.String, tier: "irreversible", implementationVersion: "v1", idempotencyKey: name
})
const First = step("move/first")
const implement = (action) => action.toLayer(() => Effect.sync(() => {
  appendFileSync(ran, action.name + "\\n")
  return action.name
}), { implementationVersion: "v1" })
export const layer = Layer.mergeAll(HumanTask.layer, implement(First))
export default Flow.make("steps", {
  description: "Steps", capabilities: [],
  effects: { reads: [], writes: [], mode: "expected", onConflict: "serialize", tier: "irreversible" },
  payload: {}, success: Schema.Json, error: HumanTask.HumanTaskFailed,
  body: Node.capture({ v: 1 }, () => First.call({}).pipe(
    Node.bindPlanned(Node.capture({ name: "ask" }, () =>
      HumanTask.action.call({ name: "ask", kind: "ask", prompt: "Go?", maxAttempts: 3 })
    ))
  ))
})
`

/** Two steps without keys. The second takes its process down unless the checkout says it may finish. */
const crashing = `import { Action, Flow } from "@smthrs/flow"
import { Node } from "@smthrs/plan"
import { Effect, Layer, Schema } from "effect"
import { appendFileSync, existsSync } from "node:fs"
import { join } from "node:path"
const beside = (name) => join(import.meta.dirname, "../../..", name)
const step = (name) => Action.make(name, {
  payload: {}, success: Schema.String, tier: "sealed", implementationVersion: "v1"
})
const First = step("move/first"), Second = step("move/second")
const implement = (action) => action.toLayer(() => Effect.gen(function*() {
  if (action === Second && !existsSync(beside("may-finish"))) {
    appendFileSync(beside("interrupted.txt"), action.name + "\\n")
    process.kill(process.pid, "SIGKILL")
    return yield* Effect.never
  }
  appendFileSync(beside("ran.txt"), action.name + "\\n")
  return action.name
}), { implementationVersion: "v1" })
export const layer = Layer.mergeAll(implement(First), implement(Second))
export default Flow.make("steps", {
  description: "Steps", capabilities: ["fs:write:**"],
  effects: { reads: [], writes: ["ran.txt", "interrupted.txt"], mode: "expected", onConflict: "serialize", tier: "sealed" },
  payload: {}, success: Schema.String,
  body: Node.capture({ v: 1 }, () => First.call({}).pipe(Node.andThen(Second.call({}))))
})
`

const checkout = (name: string, flow = source): string => {
  const root = temporary(name)
  symlinkSync(resolve("node_modules"), join(root, "node_modules"), "dir")
  mkdirSync(join(root, ".smithers", "flows", "steps"), { recursive: true })
  writeFileSync(join(root, ".smithers", "flows", "steps", "flow.ts"), flow)
  return root
}

const within = <A>(
  root: string,
  body: Effect.Effect<A, unknown, Control.Control | ControlRuntime.ControlRuntime>
): Promise<A> => {
  const registry = NodeControl.layerRegistry(root)
  const engine = NodeControl.engineDurable(root, registry)
  return Effect.runPromise(body.pipe(
    Effect.provide(Layer.merge(
      NodeControl.layerControl({ root, evaluator: ScriptedJudge.layer }, registry, engine),
      Layer.merge(engine.runtime, registry)
    )),
    Effect.scoped,
    Effect.timeout("60 seconds")
  ))
}

const until = (runId: string, status: string) =>
  Effect.gen(function*() {
    const runtime = yield* ControlRuntime.ControlRuntime
    for (let attempt = 0; attempt < 1_000; attempt++) {
      const run = yield* runtime.getRun(runId as never)
      if (run.status === status) return run
      yield* Effect.sleep("10 millis")
    }
    return yield* Effect.die(`the run never became ${status}`)
  })

/** Runs the flow up to its question and returns the parked run's id. */
const park = (root: string): Promise<string> =>
  within(
    root,
    Effect.gen(function*() {
      const control = yield* Control.Control
      const card = yield* control.plan({ flowId: "steps", input: {} })
      yield* control.approve(card.approval)
      const launched = yield* control.run({
        _tag: "Plan",
        planId: card.planId,
        digest: card.digest,
        envelope: card.envelope,
        idempotencyKey: "start"
      })
      if (launched._tag !== "Accepted" || launched.runId === undefined) return yield* Effect.die("not accepted")
      yield* until(launched.runId, "parked")
      return launched.runId
    })
  )

const database = <A>(root: string, name: "control" | "engine", body: (db: DatabaseSync) => A): A => {
  const db = new DatabaseSync(join(root, ".flows", `${name}.db`))
  try {
    return body(db)
  } finally {
    db.close()
  }
}
const parkedBy = (root: string) =>
  database(
    root,
    "control",
    (db) => db.prepare("SELECT json_extract(state_json, '$.parkedBy') AS owner FROM flows_runs").get()!["owner"]
  )

/** Makes the stores say what they would after the run was driven on a machine this one cannot see. */
const drivenElsewhere = (root: string, name: "control" | "engine" = "control", pid = 4242) =>
  database(
    root,
    name,
    (db) =>
      db.prepare("UPDATE flows_runs SET state_json = json_set(state_json, '$.parkedBy', ?)")
        .run(JSON.stringify({ hostId: "machine-a", pid, nonce: "gone" }))
  )

const invoke = async (root: string, ...args: ReadonlyArray<string>) => {
  let stdout = ""
  const codes: Array<number> = []
  await appendHistoryCommands(Cli.create("runs"), { environment: {} }).serve(
    [...args, "--root", root, "--json"],
    { stdout: (text) => void (stdout += text), exit: (code) => void codes.push(code) }
  )
  return { stdout, codes, json: () => JSON.parse(stdout) }
}

it("moves a run parked on another machine, and only this checkout holds it afterwards", async () => {
  const first = checkout("a")
  const runId = await park(first)
  drivenElsewhere(first)
  const bundle = join(temporary("bundle"), "runs")

  const exported = await invoke(first, "export", bundle)
  expect(exported.codes, exported.stdout).toEqual([])
  expect(exported.json()).toMatchObject({ directory: bundle, unfinished: [{ runId, status: "suspended" }] })

  const second = checkout("b")
  const imported = await invoke(second, "import", bundle)
  expect(imported.codes, imported.stdout).toEqual([])
  expect(imported.json()).toMatchObject({ unfinished: [{ runId }] })
  expect(parkedBy(second)).toBeNull()

  // Before the import cleared it, the recorded parker refused every resume here.
  const resumed = await within(
    second,
    Effect.gen(function*() {
      const control = yield* Control.Control
      const receipt = yield* control.resume({ runId: runId as never, idempotencyKey: "resume" })
      yield* until(runId, "parked")
      return receipt
    })
  )
  expect(resumed).toMatchObject({ _tag: "Accepted" })
  expect(resumed).not.toHaveProperty("handedTo")
  // The finished step was replayed from its record, not run again.
  expect(readFileSync(join(first, "ran.txt"), "utf8")).toBe("move/first\n")
  expect(existsSync(join(second, "ran.txt"))).toBe(false)
}, 120_000)

it("finishes a run whose process died inside a step, and runs only that step", async () => {
  const cli = async (root: string, ...args: ReadonlyArray<string>) => {
    const { stdout } = await promisify(execFile)(process.execPath, [
      "--no-warnings",
      resolve("src/bin.ts"),
      ...args,
      "--root",
      root,
      "--json"
    ], {
      cwd: root,
      timeout: 60_000,
      env: childEnvironment({
        HOME: join(root, "home"),
        SMITHERS_BACKEND: "sqlite",
        SMITHERS_DISABLE_SYSTEM_KEYRING: "1",
        SMITHERS_WORKSPACE_JJ_EXPORT_BINARY: process.env.SMITHERS_WORKSPACE_JJ_EXPORT_BINARY
      })
    })
    return JSON.parse(stdout)
  }
  const first = checkout("a", crashing)
  const { runId } = await cli(first, "up", "steps", "-d", "--data", "{}")
  const bundle = join(temporary("bundle"), "runs")
  // A snapshot can succeed before the detached worker claims the run.
  // Seeing ran.txt after export says nothing about what that snapshot holds.
  // Begin the export only after the worker enters the second action.
  const interrupted = join(first, "interrupted.txt")
  let attempt = 0
  while (!existsSync(interrupted) && attempt++ < 200) {
    await new Promise((done) => setTimeout(done, 100))
  }
  expect(existsSync(interrupted)).toBe(true)
  let exported = await invoke(first, "export", bundle)
  while (exported.codes.length > 0 && exported.stdout.includes("run_active") && attempt++ < 200) {
    expect(existsSync(bundle)).toBe(false)
    await new Promise((done) => setTimeout(done, 100))
    exported = await invoke(first, "export", bundle)
  }
  expect(exported.codes, exported.stdout).toEqual([])
  expect(readFileSync(interrupted, "utf8")).toBe("move/second\n")
  expect(exported.json()).toMatchObject({ unfinished: [{ runId, status: "running" }] })

  const second = checkout("b", crashing)
  writeFileSync(join(second, "may-finish"), "")
  const imported = await invoke(second, "import", bundle)
  expect(imported.codes, imported.stdout).toEqual([])
  expect(await cli(second, "runs", "resume", runId)).toMatchObject({ runId, status: "completed" })
  expect(readFileSync(join(first, "ran.txt"), "utf8")).toBe("move/first\n")
  expect(readFileSync(join(second, "ran.txt"), "utf8")).toBe("move/second\n")
}, 180_000)

it("is what a plain copy lacks: the copied park waits for a process on the other machine", async () => {
  const first = checkout("a")
  const runId = await park(first)
  drivenElsewhere(first)
  const receipt = await within(
    first,
    Effect.flatMap(Control.Control, (control) => control.resume({ runId: runId as never, idempotencyKey: "resume" }))
  )
  expect(receipt).toMatchObject({ handedTo: { hostId: "machine-a", pid: 4242 } })
}, 120_000)

it.each(["control", "engine"] as const)(
  "rejects a commit to the %s store after its snapshot and permits a quiet retry",
  async (name) => {
    const root = checkout("changing")
    await park(root)
    drivenElsewhere(root)
    const bundle = join(temporary("bundle"), "runs")
    // Commit after the engine snapshot, before the export checks the recorded owners.
    const backup = DisasterRecovery.backup
    const copy = vi.spyOn(DisasterRecovery, "backup").mockImplementation((options) =>
      backup(options).pipe(Effect.tap(() =>
        Effect.sync(() => {
          if (options.directory !== join(bundle, "engine")) return
          expect(Number(drivenElsewhere(root, name, 4343).changes)).toBeGreaterThan(0)
        })
      ))
    )
    try {
      const refused = await invoke(root, "export", bundle)
      expect(refused.codes, refused.stdout).toEqual([1])
      expect(refused.stdout).toContain("runs_changed")
      expect(existsSync(bundle)).toBe(false)
    } finally {
      copy.mockRestore()
    }
    expect((await invoke(root, "export", bundle)).codes).toEqual([])
  },
  120_000
)

it("refuses to export a run whose process is alive, and leaves nothing behind", async () => {
  const root = checkout("live")
  // The run is parked by this test's own process, which is alive.
  const runId = await park(root)
  const bundle = join(temporary("bundle"), "runs")
  const refused = await invoke(root, "export", bundle)
  expect(refused.codes).toEqual([1])
  expect(refused.stdout).toContain("run_active")
  expect(refused.stdout).toContain(runId)
  expect(refused.stdout).toContain(String(process.pid))
  expect(existsSync(bundle)).toBe(false)
}, 120_000)

it("refuses a damaged export, an occupied checkout and an occupied directory without changing either", async () => {
  const first = checkout("a")
  await park(first)
  drivenElsewhere(first)
  const bundle = join(temporary("bundle"), "runs")
  expect((await invoke(first, "export", bundle)).codes).toEqual([])
  expect((await invoke(first, "export", bundle)).stdout).toContain("not_empty")
  expect((await invoke(first, "import", bundle)).stdout).toContain("runs_exist")
  expect((await invoke(checkout("empty"), "export", join(temporary("none"), "runs"))).stdout).toContain("runs_missing")

  const second = checkout("b")
  expect((await invoke(second, "import", temporary("other"))).stdout).toContain("not_an_export")
  const saved = readdirSync(join(bundle, "executions"), { recursive: true, withFileTypes: true })
    .find((entry) => entry.isFile())!
  const file = join(saved.parentPath, saved.name)
  const original = readFileSync(file)
  writeFileSync(file, "changed")
  const damaged = await invoke(second, "import", bundle)
  expect(damaged.codes).toEqual([1])
  expect(damaged.stdout).toContain("does not match its recorded digest")
  expect(readdirSync(join(second, ".flows"))).toEqual([])
  writeFileSync(file, original)
  writeFileSync(join(bundle, "engine", "store.sqlite3"), "changed")
  expect((await invoke(second, "import", bundle)).stdout).toContain("the manifest records")
  expect(readdirSync(join(second, ".flows"))).toEqual([])
}, 120_000)
