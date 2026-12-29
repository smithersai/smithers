/**
 * `smthrs runs effects` through the real CLI and SQLite engine, over workers
 * that die for real between an outside write and its receipt.
 */
import { execFile } from "node:child_process"
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import * as Effects from "../src/history/Effects.ts"
import { temporaryEnvironment } from "./temporaryEnvironment.ts"

const execute = promisify(execFile)
const bin = fileURLToPath(new URL("../src/bin.ts", import.meta.url))
const preload = fileURLToPath(new URL("./fixtures/scripted-native-host.ts", import.meta.url))
const modules = fileURLToPath(new URL("../node_modules", import.meta.url))

describe("runs effects", () => {
  let root: string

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
      timeout: 240_000
    }).then(
      (result) => ({ ...result, code: 0 }),
      (error) => ({ stdout: String(error.stdout), stderr: String(error.stderr), code: error.code as number })
    )
    return { ...result, json: result.stdout.trim() !== "" ? JSON.parse(result.stdout) : undefined }
  }

  /** A flow that prepares, then sends; the first send dies after its write when `die` is set. */
  const flow = async (name: string, options: { readonly key?: string; readonly die: boolean }) => {
    const folder = join(root, ".smithers", "flows", name)
    await mkdir(folder, { recursive: true })
    await writeFile(
      join(folder, "flow.ts"),
      `
import { Action, Flow } from "@smthrs/flow"
import { Node } from "@smthrs/plan"
import { Effect, Layer, Schema } from "effect"
import { appendFileSync, existsSync } from "node:fs"
const log = ${JSON.stringify(join(root, `${name}.log`))}
const prepare = Action.make("Prepare", { payload: {}, success: Schema.String, implementationVersion: "1" })
const send = Action.make("Send", {
  payload: {}, success: Schema.String, tier: "irreversible", implementationVersion: "1",
  ${options.key === undefined ? "" : `idempotencyKey: () => ${JSON.stringify(options.key)}`}
})
export const layer = Layer.mergeAll(
  prepare.toLayer(() => Effect.succeed("ready"), { implementationVersion: "1" }),
  send.toLayer(() => Effect.sync(() => {
    const first = !existsSync(log)
    appendFileSync(log, "sent\\n")
    if (first && ${options.die}) process.kill(process.pid, "SIGKILL")
    return "sent"
  }), { implementationVersion: "1" })
)
export default Flow.make(${JSON.stringify(name)}, {
  description: "Send once", capabilities: ["fs:write:**"],
  effects: { reads: [], writes: [${
        JSON.stringify(`${name}.log`)
      }], mode: "expected", onConflict: "serialize", tier: "irreversible" },
  payload: {}, success: Schema.String,
  body: Node.capture({}, () => prepare.call({}).pipe(Node.andThen(send.call({}))))
})
`
    )
  }
  const start = async (name: string): Promise<string> => {
    await command(["flow", "start", name, "--data", "{}", "--wait"])
    const listed = await command(["runs", "list", "--flow", name])
    expect(listed.json.items, listed.stdout + listed.stderr).toHaveLength(1)
    return listed.json.items[0].runId
  }

  beforeAll(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), "smithers-runs-effects-")))
    await symlink(modules, join(root, "node_modules"), "dir")
  })
  afterAll(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it("names the write whose receipt was lost, before and after a resume refuses it", async () => {
    await flow("outbox", { die: true })
    const id = await start("outbox")
    const stopped = await command(["runs", "effects", id])
    expect(stopped.code, stopped.stdout + stopped.stderr).toBe(0)
    expect(stopped.json).toMatchObject({
      runId: id,
      verdict: "unknown",
      counts: { ran: 0, unknown: 1, running: 0, waiting: 0 },
      effects: [{ action: "Send", outcome: "unknown", tier: "irreversible", repeated: false }],
      sealedSteps: { started: 1, unfinished: 0 }
    })
    expect(stopped.json.effects[0].next).toContain("Smithers will not run it again")

    expect((await command(["runs", "resume", id])).code).toBe(1)
    const refused = await command(["runs", "effects", id])
    expect(refused.json).toMatchObject({ verdict: "unknown", counts: { ran: 0, unknown: 1 } })
    expect(await readFile(join(root, "outbox.log"), "utf8")).toBe("sent\n")

    const person = Effects.render(refused.json)
    expect(person).toContain("1 effect may or may not have happened")
    expect(person).toMatch(/unknown\s+Send/)
  }, 600_000)

  it("says a keyed write was asked for twice when a resume runs it again", async () => {
    await flow("keyed", { die: true, key: "order-42" })
    const id = await start("keyed")
    const stopped = await command(["runs", "effects", id])
    expect(stopped.json, stopped.stderr).toMatchObject({
      verdict: "unknown",
      effects: [{ outcome: "unknown", keyed: true, invocationKey: expect.stringMatching(/^key1_/) }]
    })
    expect(stopped.json.effects[0].next).toContain("A resume runs it again")
    // The same dead worker, had it been a runner: its pid says nothing here, so its lease has to.
    const db = new DatabaseSync(join(root, ".flows", "engine.db"))
    const { executionId } = stopped.json.effects[0]
    const lease = (host: string, heartbeat: number) =>
      db.prepare("UPDATE flows_runs SET owner_host_id = ?, heartbeat_at_ms = ? WHERE run_id = ?")
        .run(host, heartbeat, executionId)
    const { host } = db.prepare("SELECT owner_host_id AS host FROM flows_runs WHERE run_id = ?").get(executionId)!
    lease("runner-one", Date.now())
    expect(await Effects.read(root, id)).toMatchObject({ verdict: "active", effects: [{ outcome: "running" }] })
    lease("runner-one", Date.now() - 3_600_000)
    expect(await Effects.read(root, id)).toMatchObject({ verdict: "unknown", effects: [{ outcome: "unknown" }] })
    lease(String(host), Date.now() - 3_600_000)
    db.close()
    const resumed = await command(["runs", "resume", id])
    expect(resumed.code, resumed.stdout + resumed.stderr).toBe(0)
    expect(await readFile(join(root, "keyed.log"), "utf8")).toBe("sent\nsent\n")
    const settled = await command(["runs", "effects", id])
    expect(settled.json, settled.stderr).toMatchObject({
      status: "completed",
      verdict: "settled",
      counts: { ran: 1, unknown: 0 },
      effects: [{ outcome: "ran", repeated: true }]
    })
  }, 600_000)

  it("accounts for a clean run, and refuses an unknown one", async () => {
    await flow("clean", { die: false })
    const id = await start("clean")
    expect((await command(["runs", "effects", id])).json).toMatchObject({
      verdict: "settled",
      counts: { ran: 1, unknown: 0, running: 0, waiting: 0 },
      effects: [{ action: "Send", outcome: "ran", repeated: false }]
    })
    const missing = await command(["runs", "effects", "run-none"])
    expect(missing.code).not.toBe(0)
    expect(missing.json).toMatchObject({ code: "run_not_found" })
  }, 600_000)
})
