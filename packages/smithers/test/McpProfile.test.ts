/**
 * The `pi` MCP profile over one run the real CLI recorded: what it serves, what
 * it refuses, and that reading leaves the project's stores untouched.
 */
import { execFileSync, spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { PassThrough, type Readable, type Writable } from "node:stream"
import { fileURLToPath } from "node:url"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { makeCli } from "../src/Cli.ts"
import { childEnvironment } from "./support/node-child.ts"

const bin = fileURLToPath(new URL("../src/bin.ts", import.meta.url))
const modules = fileURLToPath(new URL("../node_modules", import.meta.url))
const source = `import { Action, Flow } from "@smthrs/flow"
import { Node } from "@smthrs/plan"
import { Effect, FileSystem, Schema } from "effect"
class CheckFailed extends Schema.TaggedError<CheckFailed>()("release/CheckFailed", { message: Schema.String }) {}
const Changelog = Action.make("release/Changelog", {
  payload: { note: Schema.String }, success: Schema.String, error: CheckFailed
})
export const layer = Changelog.toLayer(() => Effect.gen(function*() {
  const fs = yield* FileSystem.FileSystem
  const version = (yield* fs.readFileString("VERSION").pipe(Effect.orDie)).trim()
  return yield* new CheckFailed({ message: "CHANGELOG.md has no entry for " + version })
}))
export default Flow.make("release-check", {
  description: "Check the changelog", capabilities: ["fs:read:**"],
  effects: { reads: ["VERSION"], writes: [], mode: "expected", onConflict: "serialize", tier: "sealed" },
  payload: { note: Schema.String }, success: Schema.String, error: CheckFailed,
  body: Node.capture({}, ({ note }) => Changelog.call({ note }))
})
`

type Reply = {
  readonly id?: number
  readonly error?: { readonly message: string }
  readonly result?: {
    readonly isError?: boolean
    readonly content?: ReadonlyArray<{ readonly text: string }>
    readonly tools?: ReadonlyArray<
      { readonly name: string; readonly annotations?: { readonly readOnlyHint?: boolean } }
    >
    readonly instructions?: string
  }
}

/** One MCP session over a server's streams, past its handshake. */
const session = async (input: Writable, output: Readable) => {
  let buffer = ""
  let next = 0
  const waiting = new Map<number, (reply: Reply) => void>()
  output.on("data", (chunk) => {
    const lines = (buffer + chunk).split("\n")
    buffer = lines.pop()!
    for (const line of lines) {
      const reply = JSON.parse(line) as Reply
      waiting.get(reply.id!)?.(reply)
    }
  })
  const request = (method: string, params: unknown) =>
    new Promise<Reply>((resolve) => {
      waiting.set(++next, resolve)
      input.write(`${JSON.stringify({ jsonrpc: "2.0", id: next, method, params })}\n`)
    })
  const { result } = await request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "pi-profile-test", version: "1" }
  })
  input.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`)
  const tools = async () => (await request("tools/list", {})).result!.tools!
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const reply = await request("tools/call", { name, arguments: args })
    const text = reply.error?.message ?? reply.result?.content?.[0]?.text ?? ""
    return { refused: reply.error !== undefined || reply.result?.isError === true, text }
  }
  return { call, instructions: result?.instructions, tools }
}

let directory: string
let root: string
let revision: string
let environment: Record<string, string | undefined>

const spawnCli = (args: ReadonlyArray<string>, extra: Record<string, string> = {}) =>
  spawn(process.execPath, ["--no-warnings", bin, ...args], {
    cwd: root,
    stdio: ["pipe", "pipe", "pipe"],
    env: childEnvironment({ PATH: process.env.PATH, ...environment, ...extra })
  })

const command = async (args: ReadonlyArray<string>, extra?: Record<string, string>) => {
  const child = spawnCli(args, extra)
  let stdout = "", stderr = ""
  child.stdout.on("data", (chunk) => stdout += chunk)
  child.stderr.on("data", (chunk) => stderr += chunk)
  child.stdin.end()
  const code = await new Promise<number | null>((resolve) => child.once("close", resolve))
  return { code, stdout, stderr }
}

/** Serves the profile in this process from `cwd`, as a host starts it there. */
const serve = async (cwd = root, extra: Record<string, string> = {}) => {
  vi.spyOn(process, "cwd").mockReturnValue(cwd)
  const input = new PassThrough(), output = new PassThrough()
  await makeCli({
    mcpStdio: { input, output },
    environment: { ...environment, SMITHERS_MCP_PROFILE: "pi", ...extra }
  }).serve(["--mcp"])
  return session(input, output)
}

/** Every file of the project's stores, by content. */
const stores = async () => {
  const names = (await readdir(join(root, ".flows"))).filter((name) => name.endsWith(".db")).sort()
  return Promise.all(names.map(async (name) => [
    name,
    createHash("sha256").update(await readFile(join(root, ".flows", name))).digest("hex")
  ]))
}

beforeAll(async () => {
  directory = await realpath(await mkdtemp(join(tmpdir(), "smithers-pi-profile-")))
  root = join(directory, "project")
  const home = join(directory, "home")
  await mkdir(join(root, ".smithers/flows/release-check"), { recursive: true })
  await mkdir(join(directory, "empty"))
  await mkdir(home)
  await writeFile(join(root, ".smithers/flows/release-check/flow.ts"), source)
  await writeFile(join(root, "VERSION"), "1.4.0\n")
  await writeFile(join(root, ".gitignore"), ".flows/\nnode_modules\n")
  await symlink(modules, join(root, "node_modules"), "dir")
  const git = (...args: ReadonlyArray<string>) =>
    execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.invalid", ...args], {
      cwd: root,
      encoding: "utf8"
    }).trim()
  git("init", "--quiet")
  git("add", "--all")
  git("commit", "--quiet", "--message", "fixture")
  revision = git("rev-parse", "HEAD")
  environment = {
    HOME: home,
    XDG_CONFIG_HOME: home,
    XDG_DATA_HOME: home,
    SMITHERS_BACKEND: "sqlite",
    SMITHERS_DISABLE_SYSTEM_KEYRING: "1",
    SMITHERS_WORKSPACE_JJ_EXPORT_BINARY: process.env.SMITHERS_WORKSPACE_JJ_EXPORT_BINARY
  }
  const started = await command([
    "flow",
    "start",
    "release-check",
    "--data",
    JSON.stringify({ note: "private-input" }),
    "--wait",
    "--json"
  ])
  expect(started.code, started.stdout + started.stderr).toBe(1)
  // A launch that could not start exits 1 too, and records no run to serve.
  expect(JSON.parse(started.stdout), started.stderr).toMatchObject({ status: "failed" })
}, 180_000)

afterEach(() => {
  vi.restoreAllMocks()
})

afterAll(() => rm(directory, { recursive: true, force: true }))

describe("the pi MCP profile", () => {
  it("hands over the recorded failure, unchanged across a real reconnect", { timeout: 180_000 }, async () => {
    const before = await stores()
    const pi = await serve()
    expect((await pi.tools()).map((tool) => [tool.name, tool.annotations?.readOnlyHint])).toEqual([
      ["runs_handoff", true],
      ["runs_list", true]
    ])
    expect(pi.instructions).toContain("cannot start, change or approve")
    const { runs } = JSON.parse((await pi.call("runs_list")).text)
    expect(runs).toMatchObject([{ flowId: "release-check", status: "failed" }])
    const run = runs[0].runId as string
    const answer = await pi.call("runs_handoff", { run, expectedRevision: revision })
    expect(JSON.parse(answer.text)).toEqual({
      ...runs[0],
      complete: true,
      revision: { state: "recorded", value: revision, matchesExpected: true },
      failedCheck: {
        state: "recorded",
        check: "release/Changelog",
        error: "release/CheckFailed",
        message: "CHANGELOG.md has no entry for 1.4.0",
        attempts: 1
      },
      changedFiles: { state: "unavailable", reason: expect.stringContaining("no files copied back") },
      nextAction: {
        state: "recorded",
        actor: "person",
        action: "Fix the cause, then start a fresh run.",
        command: "smthrs flow start release-check"
      },
      inspect: `smthrs runs show ${run}`
    })
    expect(answer.text).not.toContain("private-input")
    expect(answer.text).not.toContain(directory)

    const child = spawnCli(["--mcp"], { SMITHERS_MCP_PROFILE: "pi" })
    try {
      const reconnected = await session(child.stdin, child.stdout)
      expect(await reconnected.call("runs_handoff", { run, expectedRevision: revision })).toEqual(answer)
    } finally {
      child.stdin.end()
      await new Promise((resolve) => child.once("close", resolve))
    }
    expect(await stores()).toEqual(before)

    const shown = await command(["runs", "show", run, "--json"])
    expect(JSON.parse(shown.stdout), shown.stderr).toMatchObject({
      runId: run,
      status: "failed",
      failure: { action: "release/Changelog", message: "CHANGELOG.md has no entry for 1.4.0" }
    })
  })

  it("refuses stale revisions, inexact runs, overrides and every other tool", { timeout: 120_000 }, async () => {
    const before = await stores()
    const pi = await serve()
    const run = JSON.parse((await pi.call("runs_list", { limit: 1 })).text).runs[0].runId as string
    const refusals: ReadonlyArray<readonly [string, Record<string, unknown>, string]> = [
      ["runs_handoff", { run, expectedRevision: "f".repeat(40) }, "is stale"],
      ["runs_handoff", { run, expectedRevision: revision.slice(0, 12) }, "expectedRevision"],
      ["runs_handoff", { run: `${run}0` }, "Run not found"],
      ["runs_handoff", { run: run.slice(0, -1) }, "Run not found"],
      ["runs_handoff", { run, root: join(directory, "empty") }, "--root is not accepted over MCP"],
      ["runs_list", { remote: "http://127.0.0.1:1" }, "--remote is not accepted over MCP"],
      ["runs_list", { mcpConfig: "servers.json" }, "--mcp-config is not accepted over MCP"],
      ["runs_list", { limit: 51 }, "limit"],
      ["runs_show", { run }, "runs_show"],
      ["flow_start", { flow: "release-check" }, "flow_start"],
      ["approvals_approve", {}, "approvals_approve"],
      ["call_write_tool", { name: "flow_start", arguments: { flow: "release-check" } }, "call_write_tool"]
    ]
    for (const [name, args, reason] of refusals) {
      const answer = await pi.call(name, args)
      expect(answer.refused, `${name} ${JSON.stringify(args)}: ${answer.text}`).toBe(true)
      expect(answer.text).toContain(reason)
      expect(answer.text).not.toContain(directory)
    }
    expect(await stores()).toEqual(before)
  })

  it("reads this machine only and creates no store", { timeout: 60_000 }, async () => {
    const empty = join(directory, "empty")
    const pi = await serve(empty)
    expect(JSON.parse((await pi.call("runs_list")).text)).toEqual({ runs: [] })
    expect(await pi.call("runs_handoff", { run: "run-1" })).toMatchObject({
      refused: true,
      text: expect.stringContaining("Run not found")
    })
    expect(await readdir(empty)).toEqual([])
    const remote = await serve(empty, { SMITHERS_REMOTE: "http://127.0.0.1:1" })
    expect(await remote.call("runs_list")).toMatchObject({
      refused: true,
      text: expect.stringContaining("reads runs on this machine only")
    })
  })

  it("refuses an unknown profile and HTTP instead of serving the ordinary tools", async () => {
    const cli = (profile: string) => makeCli({ environment: { ...environment, SMITHERS_MCP_PROFILE: profile } })
    await expect(cli("PI").serve(["--mcp"])).rejects.toThrow("SMITHERS_MCP_PROFILE must be pi or unset")
    await expect(cli("pi").serve(["--http"])).rejects.toThrow("served over --mcp, not --http")
  })

  it("is what doctor checks while the host selects it", { timeout: 60_000 }, async () => {
    let out = ""
    await makeCli({ environment: { ...environment, SMITHERS_MCP_PROFILE: "pi" } })
      .serve(["mcp", "doctor", "--format", "json"], { stdout: (text) => void (out += text) })
    const report = JSON.parse(out)
    expect(report).toMatchObject({ ok: true, errors: [] })
    expect(JSON.stringify(report)).toContain("runs_handoff")
    expect(JSON.stringify(report)).not.toContain("flow_run")
  })
})
