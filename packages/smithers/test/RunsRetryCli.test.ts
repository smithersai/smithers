/**
 * `smthrs runs retry` through the real CLI, control plane and SQLite engine:
 * a new run of the source's approved plan that serves the steps before the
 * chosen one from the source's record and runs that step and every later one.
 */
import { execFile } from "node:child_process"
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { temporaryEnvironment } from "./temporaryEnvironment.ts"

const execute = promisify(execFile)
const bin = fileURLToPath(new URL("../src/bin.ts", import.meta.url))
const preload = fileURLToPath(new URL("./fixtures/scripted-native-host.ts", import.meta.url))
const modules = fileURLToPath(new URL("../node_modules", import.meta.url))

describe("runs retry", () => {
  let root: string
  /** The source run: it failed at `retry/Work`. */
  let failed: string
  /** The retry of `failed`, which completed. */
  let retried: string

  const command = async (args: ReadonlyArray<string>) => {
    const result = await execute(process.execPath, [
      "--no-warnings",
      "--import",
      preload,
      bin,
      ...args,
      "--root",
      root,
      "--json"
    ], {
      cwd: root,
      env: {
        PATH: process.env["PATH"],
        ...temporaryEnvironment(),
        HOME: join(root, "home"),
        XDG_CONFIG_HOME: join(root, "config"),
        SMITHERS_WORKSPACE_JJ_EXPORT_BINARY: process.env["SMITHERS_WORKSPACE_JJ_EXPORT_BINARY"],
        SMITHERS_FFI_LIBRARY_PATH: process.env["SMITHERS_FFI_LIBRARY_PATH"],
        SMITHERS_BACKEND: "sqlite"
      },
      // Generous: a shared host under load makes one CLI process slow, never wrong.
      timeout: 240_000
    }).then(
      (result) => ({ ...result, code: 0 }),
      (error) => ({ stdout: String(error.stdout), stderr: String(error.stderr), code: error.code as number })
    )
    return { ...result, json: result.stdout.trim() === "" ? undefined : JSON.parse(result.stdout) }
  }

  /** The action calls every run so far executed, in order. */
  const calls = async () => (await readFile(join(root, "calls.log"), "utf8")).trim().split("\n")

  beforeAll(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), "smithers-runs-retry-")))
    await mkdir(join(root, ".smithers", "flows", "retry"), { recursive: true })
    await symlink(modules, join(root, "node_modules"), "dir")
    await writeFile(join(root, "fail-work"), "")
    await writeFile(
      join(root, ".smithers", "flows", "retry", "flow.ts"),
      `
import { Action, Flow } from "@smthrs/flow"
import { Node } from "@smthrs/plan"
import { Effect, Layer, Schema } from "effect"
import { appendFileSync, existsSync } from "node:fs"
const call = (name: string) => appendFileSync(${JSON.stringify(join(root, "calls.log"))}, name + "\\n")
const Load = Action.make("retry/Load", { implementationVersion: "v1", payload: {}, success: Schema.String })
const Work = Action.make("retry/Work", { implementationVersion: "v1", payload: {}, success: Schema.String })
const Finish = Action.make("retry/Finish", {
  implementationVersion: "v1", payload: { part: Schema.String }, success: Schema.String
})
export const layer = Layer.mergeAll(
  Load.toLayer(() => Effect.sync(() => { call("load"); return "loaded" }), { implementationVersion: "v1" }),
  Work.toLayer(() => Effect.suspend(() => {
    call("work")
    return existsSync(${
        JSON.stringify(join(root, "fail-work"))
      }) ? Effect.die(new Error("work broke")) : Effect.succeed("worked")
  }), { implementationVersion: "v1" }),
  Finish.toLayer(({ part }) => Effect.sync(() => { call("finish " + part); return part }), { implementationVersion: "v1" })
)
export default Flow.make("retry", {
  description: "Four steps, the second of which fails while fail-work exists", capabilities: ["fs:write:**"],
  effects: { reads: [], writes: ["calls.log"], mode: "expected", onConflict: "serialize", tier: "irreversible" },
  payload: {}, success: Schema.String,
  body: () => Load.call({}).pipe(
    Node.andThen(Work.call({})),
    Node.andThen(Finish.call({ part: "a" })),
    Node.andThen(Finish.call({ part: "b" }))
  )
})
`
    )
    const started = await command(["flow", "start", "retry", "--data", "{}", "--wait"])
    expect(started.code, started.stdout + started.stderr).not.toBe(0)
    expect(started.json, started.stderr).toMatchObject({ status: "failed", cause: "work broke" })
    expect(await calls()).toEqual(["load", "work"])
    failed = started.json.runId
    await rm(join(root, "fail-work"))
  }, 600_000)

  afterAll(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it("reruns the failed step and every later one, and serves the earlier ones from the source", async () => {
    const result = await command(["runs", "retry", failed])
    expect(result.code, result.stdout + result.stderr).toBe(0)
    expect(result.json).toMatchObject({ _tag: "Accepted", status: "completed" })
    retried = result.json.runId
    expect(retried).not.toBe(failed)
    // `load` ran once, in the source; the retry ran `work` again and both finishes.
    expect(await calls()).toEqual(["load", "work", "work", "finish a", "finish b"])
    // The source run is left as it was: a retry, not a history fork.
    const source = await command(["runs", "show", failed])
    expect(source.json, source.stderr).toMatchObject({ runId: failed, status: "failed" })
  }, 600_000)

  it("refuses a run with no failed step when no step is named", async () => {
    const result = await command(["runs", "retry", retried])
    expect(result.code).not.toBe(0)
    expect(result.json, result.stderr).toMatchObject({ code: "InvalidInput" })
    expect(result.json.message).toContain(`run ${retried} has no failed step; name the step to retry from`)
  }, 600_000)

  it("refuses an unknown step and lists the steps that ran", async () => {
    const result = await command(["runs", "retry", retried, "--from", "retry/Nope"])
    expect(result.code).not.toBe(0)
    expect(result.json.message, result.stderr).toContain(
      `run ${retried} ran no step retry/Nope; its steps are retry/Load, retry/Work, retry/Finish`
    )
  }, 600_000)

  it("refuses an action that ran more than once, then retries from the node it names", async () => {
    const ambiguous = await command(["runs", "retry", retried, "--from", "retry/Finish"])
    expect(ambiguous.code).not.toBe(0)
    const message: string = ambiguous.json.message
    expect(message, ambiguous.stderr).toContain(`run ${retried} ran retry/Finish 2 times; name one node: `)
    const nodes = message.slice(message.indexOf("name one node: ") + "name one node: ".length).split(", ")
    expect(nodes).toHaveLength(2)

    const result = await command(["runs", "retry", retried, "--from", nodes[1]!])
    expect(result.code, result.stdout + result.stderr).toBe(0)
    expect(result.json).toMatchObject({ _tag: "Accepted", status: "completed" })
    // Only the last step ran again.
    expect((await calls()).slice(5)).toEqual(["finish b"])
  }, 600_000)

  it("retries from a step named by its action", async () => {
    const result = await command(["runs", "retry", retried, "--from", "retry/Work", "--wait"])
    expect(result.code, result.stdout + result.stderr).toBe(0)
    expect(result.json).toMatchObject({ _tag: "Accepted", status: "completed" })
    expect((await calls()).slice(6)).toEqual(["work", "finish a", "finish b"])
  }, 600_000)

  it("refuses to replay completed writes when a parallel action was interrupted (#5474)", async () => {
    const directory = join(root, ".smithers", "flows", "parallel")
    const log = join(root, "parallel.log")
    const release = join(root, "release")
    await mkdir(directory, { recursive: true })
    await writeFile(log, "")
    await writeFile(
      join(directory, "flow.ts"),
      `
import { Action, Flow } from "@smthrs/flow"
import { Node } from "@smthrs/plan"
import { Effect, Layer, Schema } from "effect"
import { appendFileSync, existsSync } from "node:fs"
const step = (name: string) =>
  Action.make(name, { payload: {}, success: Schema.String, tier: "sealed", implementationVersion: "1" })
const first = step("First")
const second = step("Second")
const blocked = step("Blocked")
const handler = (name: string) => Effect.gen(function*() {
  appendFileSync(${JSON.stringify(log)}, name + "\\n")
  if (name === "Blocked" && !existsSync(${JSON.stringify(release)})) return yield* Effect.never
  return name
})
const version = { implementationVersion: "1" }
export const layer = Layer.mergeAll(
  first.toLayer(() => handler("First"), version),
  second.toLayer(() => handler("Second"), version),
  blocked.toLayer(() => handler("Blocked"), version)
)
export default Flow.make("parallel", {
  description: "Two writes and an interrupted action", capabilities: ["fs:write:**"],
  effects: { reads: [], writes: ["parallel.log"], mode: "expected", onConflict: "serialize", tier: "sealed" },
  payload: {}, success: Schema.Unknown,
  body: Node.capture({ v: 1 }, () => Node.all({ a: first.call({}), b: second.call({}), c: blocked.call({}) }))
})
`
    )
    const started = await command(["up", "parallel", "-d", "--data", "{}"])
    expect(started.code, started.stdout + started.stderr).toBe(0)
    const runId: string = started.json.runId
    const writes = async () => (await readFile(log, "utf8")).trim().split("\n").sort()
    const once = ["Blocked", "First", "Second"]
    let stopped: Awaited<ReturnType<typeof command>>
    try {
      await expect.poll(writes, { interval: 100, timeout: 60_000 }).toEqual(once)
    } finally {
      // Checked after this block, so a failed poll is reported as itself.
      stopped = await command(["cancel", runId])
    }
    // The detached host can settle before or after the cancel returns. The
    // receipt says which, and the exit status must match that receipt.
    expect(stopped, stopped.stdout + stopped.stderr).toMatchObject(
      stopped.json?._tag === "Terminal"
        ? { code: 130, json: { _tag: "Terminal", runId, status: "cancelled" } }
        : { code: 0, json: { _tag: "Accepted", runId } }
    )
    // An accepted cancel is only a request. The followed log ends once the
    // host has committed the terminal status.
    const followed = await command(["runs", "logs", runId, "--follow"])
    expect(followed.code, followed.stdout + followed.stderr).toBe(0)
    expect(followed.json.map((event: { readonly kind: string }) => event.kind)).toContain("control.run.cancelled")
    expect((await command(["runs", "show", runId])).json.status).toBe("cancelled")
    // Now the host has settled first, so this cancel must answer Terminal.
    const again = await command(["cancel", runId])
    expect(again, again.stdout + again.stderr).toMatchObject({
      code: 130,
      json: { _tag: "Terminal", runId, status: "cancelled" }
    })
    // A buggy retry would now finish and append all three writes again.
    await writeFile(release, "")
    for (const from of [[], ["--from", "Blocked"], ["--from", "First"]]) {
      const result = await command(["runs", "retry", runId, ...from, "--wait"])
      expect(await writes()).toEqual(once)
      expect(result.code).not.toBe(0)
      expect(result.json, result.stderr).toMatchObject({ code: "InvalidInput" })
      expect(result.json.message).toContain("scheduled Blocked")
      expect(result.json.message).toContain("Check the journal and external effects")
    }
  }, 600_000)

  it("distinguishes an exited worker from an unresolved irreversible write", async () => {
    const folder = join(root, ".smithers", "flows", "outbox")
    const file = join(root, "outbox.log")
    await mkdir(folder, { recursive: true })
    await writeFile(
      join(folder, "flow.ts"),
      `
import { Action, Flow } from "@smthrs/flow"
import { Node } from "@smthrs/plan"
import { Effect, Layer, Schema } from "effect"
import { appendFileSync, existsSync } from "node:fs"
const log = ${JSON.stringify(file)}
const prepare = Action.make("Prepare", { payload: {}, success: Schema.String, implementationVersion: "1" })
const send = Action.make("Send", {
  payload: {}, success: Schema.String, tier: "irreversible", implementationVersion: "1"
})
export const layer = Layer.mergeAll(
  prepare.toLayer(() => Effect.succeed("ready"), { implementationVersion: "1" }),
  send.toLayer(() => Effect.sync(() => {
    const first = !existsSync(log)
    appendFileSync(log, "sent\\n")
    if (first) process.kill(process.pid, "SIGKILL")
    return "sent"
  }), { implementationVersion: "1" })
)
export default Flow.make("outbox", {
  description: "Lose the receipt after the write", capabilities: ["fs:write:**"],
  effects: { reads: [], writes: ["outbox.log"], mode: "expected", onConflict: "serialize", tier: "irreversible" },
  payload: {}, success: Schema.String,
  body: Node.capture({}, () => prepare.call({}).pipe(Node.andThen(send.call({}))))
})
`
    )
    // A foreground worker exits before the next process opens the journal.
    await command(["flow", "start", "outbox", "--data", "{}", "--wait"])
    expect(await readFile(file, "utf8")).toBe("sent\n")
    const listed = await command(["runs", "list", "--flow", "outbox"])
    expect(listed.json.items, listed.stdout + listed.stderr).toHaveLength(1)
    const [row] = listed.json.items
    const id = row.runId
    const stopped = await command(["runs", "show", id])
    const resumed = await command(["runs", "resume", id])
    const observed = await command(["runs", "show", id])
    const terminal = await command(["runs", "resume", id])
    const retry = await command(["runs", "retry", id, "--from", "Prepare", "--wait"])
    expect(await readFile(file, "utf8")).toBe("sent\n")
    expect(row.recovery).toMatchObject({ reason: "local-worker-exited" })
    expect(stopped.json).toMatchObject({
      status: "running",
      recovery: row.recovery,
      health: { attention: "unhealthy" }
    })
    expect(resumed.code).toBe(1)
    expect(resumed.json.cause).toContain("may have completed")
    expect(observed.json).toMatchObject({
      status: "failed",
      recovery: { reason: "outcome-unknown" },
      failure: { action: "Send", retryable: false, message: expect.stringContaining("may have completed") }
    })
    expect(terminal.json.next).toContain("destination")
    expect(terminal.json.next).not.toContain("flow start")
    expect(retry.code).toBe(1)
    expect(retry.json.message).toContain("destination")
  }, 600_000)
})
