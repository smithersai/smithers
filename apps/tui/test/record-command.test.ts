import { afterEach, beforeEach, expect, it } from "bun:test"
import { execFile } from "node:child_process"
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import * as Changes from "../src/changes.ts"
import { inspect } from "../src/record-command.ts"
import * as Session from "../src/session.ts"

let root: string
let cwd: string
let previous: string | undefined
beforeEach(() => {
  previous = process.env.SMITHERS_TUI_SESSION_DIR
  root = realpathSync(mkdtempSync(join(tmpdir(), "tui-record-")))
  cwd = join(root, "project")
  mkdirSync(cwd)
  process.env.SMITHERS_TUI_SESSION_DIR = join(cwd, "sessions")
})
afterEach(() => {
  if (previous === undefined) delete process.env.SMITHERS_TUI_SESSION_DIR
  else process.env.SMITHERS_TUI_SESSION_DIR = previous
  rmSync(root, { recursive: true, force: true })
})

const run = (directory = false) => {
  const app = resolve(import.meta.dir, "../src/main.tsx")
  const args = ["bun", app, "--record", "--approve", "ask", ...(directory ? ["project"] : [])]
  const probe = `Bun.plugin({
    name: "refuse-interactive",
    setup(build) {
      build.onLoad({filter: /\\/@opentui\\/|\\/apps\\/tui\\/src\\/(run\\.tsx|host\\.ts|native\\.ts|flow-control\\.ts)$/},
        () => { throw new Error("interactive runtime loaded") })
    }
  })
  process.argv = ${JSON.stringify(args)}
  await import(${JSON.stringify(app)})`
  const preload = Bun.resolveSync("vibelang/bun", import.meta.dir)
  const argsForBun = ["--no-install", "--preload", preload, "-e", probe]
  const options = {
    cwd: directory ? root : cwd,
    encoding: "utf8" as const,
    timeout: 60_000,
    env: {
      HOME: root,
      TMPDIR: root,
      SMITHERS_TUI_SESSION_DIR: "sessions",
      SMITHERS_DEBUG: "true",
      SMITHERS_BOX: "invalid"
    }
  }
  // Keep the worker event loop live while the nested Bun process exits.
  // A missing session is an expected status 1, with its own stderr contract.
  return new Promise<{ status: number; stdout: string; stderr: string }>((resolve, reject) => {
    execFile(process.execPath, argsForBun, options, (error, stdout, stderr) => {
      if (error && (error.killed || error.signal || error.code !== 1)) return reject(error)
      resolve({ status: error ? 1 : 0, stdout, stderr })
    })
  })
}

it("prints only the latest saved change record without starting the terminal or touching the project", async () => {
  const old = Session.create(cwd)
  old.append({ type: "user", at: 1, text: "earlier" })
  utimesSync(old.file, 1, 1)
  const writer = Session.create(cwd)
  const secret = "private-argument-for-test-only"
  writer.append({ type: "user", at: 2, text: "private prompt" })
  writer.append({
    type: "shell",
    at: 3,
    excluded: false,
    result: { command: `check --token ${secret}`, exitCode: 4, cancelled: false, output: "private output" }
  })
  appendFileSync(writer.file, "{\"type\":\"user\",\"at\":4,")
  const before = readFileSync(writer.file)
  const result = await run(true)
  expect(result.status, result.stderr).toBe(0)
  expect(result.stderr).toBe("")
  expect(result.stdout.trimEnd().split("\n")).toHaveLength(1)
  expect(result.stdout).not.toContain(secret)
  expect(result.stdout).not.toContain("private")
  expect(JSON.parse(result.stdout)).toMatchObject({
    version: 1,
    turns: [{ turn: 1, commands: [{ command: expect.stringContaining("check"), exitCode: 4 }] }]
  })
  expect(readFileSync(writer.file)).toEqual(before)
  expect(readdirSync(cwd)).toEqual(["sessions"])
  expect(readdirSync(Session.root())).toHaveLength(1)
}, 65_000)

it("fails on a missing session without creating storage", async () => {
  const result = await run()
  expect(result.status, result.stderr).toBe(1)
  expect(result.stdout).toBe("")
  expect(result.stderr).toBe("No saved session in this directory.\n")
  expect(readdirSync(cwd)).toEqual([])
}, 65_000)

it("refuses damaged, malformed and foreign sessions without quarantining them or revealing their contents", () => {
  const writer = Session.create(cwd)
  writer.append({ type: "user", at: 2, text: "private" })
  const saved = readFileSync(writer.file, "utf8")
  for (
    const data of [
      "",
      "not JSON",
      saved.replace(cwd, root),
      saved.replace("\"version\":1", "\"version\":2"),
      saved + "{\"type\":\"user\"}\n",
      saved + "private\n{\"type\":\"user\",\"at\":3,\"text\":\"private\"}\n"
    ]
  ) {
    writeFileSync(writer.file, data)
    expect(inspect(cwd)).toMatchObject({ error: expect.stringContaining("damaged") })
    expect(readFileSync(writer.file, "utf8")).toBe(data)
  }
})

it("inspects pending workers without opening missing files or following references outside the session", () => {
  const chat = Session.create(cwd)
  const tab = {
    id: "queued",
    depth: 0,
    title: "Queued",
    prompt: "check",
    seat: "local",
    file: Session.create(cwd, "worker").file,
    status: "queued",
    startedAt: 1
  } as const
  chat.append({ type: "tab", tab })
  expect(inspect(cwd)).toEqual({ json: JSON.stringify({ version: 1, turns: [] }) })
  chat.append({ type: "tab", tab: { ...tab, status: "cancelled", endedAt: 2 } })
  expect(inspect(cwd)).toEqual({ json: JSON.stringify({ version: 1, turns: [] }) })
  chat.append({ type: "tab", tab: { ...tab, status: "failed", endedAt: 2, message: "Start failed" } })
  expect(inspect(cwd)).toEqual({ json: JSON.stringify({ version: 1, turns: [], workersWithoutHistory: 1 }) })
  chat.append({ type: "tab", tab: { ...tab, file: chat.file } })
  expect(inspect(cwd)).toEqual({ error: "Invalid worker session path." })
})

it("folds real saved worker calls and their patch receipts only for the selected session", () => {
  const chat = Session.create(cwd)
  const worker = Session.create(cwd, "worker")
  const fixture = readFileSync(join(import.meta.dir, "fixtures/fix-add.jsonl"), "utf8")
  worker.append({ type: "user", at: 1, text: "fix add" })
  for (const line of fixture.trim().split("\n")) {
    const { at, event }: Extract<Session.Record, { type: "event" }> = JSON.parse(line)
    if (event._tag === "model-delta") continue
    worker.append({ type: "event", at, event })
    if (event._tag === "cell-call-settled" && event.flowName === "edit") {
      worker.append({
        type: "patch",
        receipt: {
          call: Changes.identity(event.identity),
          patches: [{ path: "math.js", patch: "--- math.js\n+++ math.js\n@@ -1 +1 @@\n-a - b\n+a + b\n" }]
        }
      })
    }
  }
  chat.append({
    type: "tab",
    tab: {
      id: "fix",
      depth: 0,
      title: "Fix",
      prompt: "fix add",
      seat: "local",
      file: worker.file,
      status: "done",
      startedAt: 1
    }
  })
  const result = inspect(cwd)
  if ("error" in result) throw new Error(result.error)
  const output = JSON.parse(result.json)
  expect(output.turns[0].worker).toBe("fix")
  expect(output.turns[0].files).toMatchObject([{ path: "math.js", added: 1, removed: 1 }])
  expect(output.turns[0].commands).toContainEqual(expect.objectContaining({ command: "node check.mjs", exitCode: 0 }))
  expect(result.json).not.toContain("a + b")
})

it("reads a saved physical checkout through a directory alias", () => {
  const chat = Session.create(cwd)
  chat.append({ type: "user", at: 1, text: "test" })
  const alias = join(root, "alias")
  symlinkSync(cwd, alias, "junction")
  const original = inspect(cwd)
  expect(original).toHaveProperty("json")
  expect(inspect(alias)).toEqual(original)
})
