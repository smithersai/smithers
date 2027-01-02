import * as ChangeRecord from "@smthrs/agent/ChangeRecord"
import { afterEach, beforeEach, expect, it, spyOn } from "bun:test"
import { execFile } from "node:child_process"
import {
  appendFileSync,
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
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

it("prints no check since the last edit only for a turn whose check came before its edit", async () => {
  const chat = Session.create(cwd)
  const events = readFileSync(join(import.meta.dir, "fixtures/fix-add.jsonl"), "utf8").trim().split("\n")
    .map((line): Extract<Session.Record, { type: "event" }> => ({ ...JSON.parse(line), type: "event" }))
  const start = events.findIndex(({ event }) => event._tag === "cell-call-started" && event.call.flowName === "edit")
  const settled = events[start + 1]!
  if (settled.event._tag !== "cell-call-settled") throw new Error("Expected a recorded settlement")
  const shell = (at: number, command: string): Session.Record => ({
    type: "shell",
    at,
    excluded: false,
    result: { command, output: "", exitCode: 0, cancelled: false }
  })
  chat.append({ type: "user", at: 1, text: "fix add" })
  chat.append(shell(2, "npm test"))
  chat.append({ ...events.find(({ event }) => event._tag === "cell-produced")!, at: 3 })
  chat.append({ ...events[start]!, at: 4 })
  chat.append({
    type: "patch",
    receipt: {
      call: Changes.identity(settled.event.identity),
      patches: [{ path: "math.js", patch: "--- math.js\n+++ math.js\n@@ -1 +1 @@\n-a - b\n+a + b\n" }]
    }
  })
  chat.append({ ...settled, at: 5 })
  chat.append({ type: "user", at: 6, text: "inspect" })
  chat.append(shell(7, "git status"))
  chat.append({ type: "user", at: 8, text: "check" })
  chat.append(shell(9, "npm test"))
  const result = await run(true)
  expect(result.status, result.stderr).toBe(0)
  const { turns } = JSON.parse(result.stdout)
  expect(turns.map((turn: { checks: unknown }) => turn.checks)).toEqual([
    { status: "not-run", reason: "No check since the last edit" },
    { status: "not-run", reason: "No attempt recorded" },
    { status: "unknown", reason: "Run inputs unverified" }
  ])
  expect(turns[0].commands).toEqual([
    expect.objectContaining({ command: "npm test", exitCode: 0, editedAfter: { path: "math.js", turn: 1 } })
  ])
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
      saved + "private\n",
      saved + "{\"type\":\"user\"}\n",
      saved + "private\n{\"type\":\"user\",\"at\":3,\"text\":\"private\"}\n"
    ]
  ) {
    writeFileSync(writer.file, data)
    expect(inspect(cwd)).toMatchObject({ error: expect.stringContaining("damaged") })
    expect(readFileSync(writer.file, "utf8")).toBe(data)
  }
})

it("blames damage on the latest session or on the worker that holds it, without writing or revealing contents", () => {
  const chat = Session.create(cwd)
  chat.append({ type: "user", at: 1, text: "private" })
  const workers = ["private-first", "private-second"].map((id) => {
    const worker = Session.create(cwd, "worker")
    worker.append({ type: "user", at: 2, text: "private" })
    chat.append({
      type: "tab",
      tab: { id, depth: 0, title: id, prompt: id, seat: "local", file: worker.file, status: "queued", startedAt: 1 }
    })
    return worker.file
  })
  const names = () => readdirSync(root, { recursive: true }).map(String).sort()
  const before = names()
  for (
    const [file, source] of [
      [chat.file, "The latest session"],
      [workers[0]!, "Worker 1 of the latest session"],
      [workers[1]!, "Worker 2 of the latest session"]
    ] as const
  ) {
    const saved = readFileSync(file, "utf8")
    const header = saved.slice(0, saved.indexOf("\n") + 1)
    for (
      const [data, line] of [
        [header, 1],
        [`${header}private\n`, 2],
        // A whole line that is not a valid record, just after the saved ones.
        [`${saved}{"type":"user"}\n`, saved.split("\n").length]
      ] as const
    ) {
      writeFileSync(file, data)
      expect(inspect(cwd)).toEqual({ error: `${source} is damaged at line ${line}.` })
      expect(readFileSync(file, "utf8")).toBe(data)
      expect(names()).toEqual(before)
    }
    writeFileSync(file, saved)
    expect(inspect(cwd)).toHaveProperty("json")
  }
})

it("blames a failed read on its worker, counting workers without a file, and any other failure on the session", () => {
  // No worker is involved when the directory itself cannot be resolved.
  expect(inspect(join(root, "missing"))).toEqual({ error: "Could not read the latest session." })
  const chat = Session.create(cwd)
  const tab = (id: string, file: string): Session.Record => ({
    type: "tab",
    tab: { id, depth: 0, title: id, prompt: id, seat: "local", file, status: "queued", startedAt: 1 }
  })
  chat.append(tab("private-first", Session.create(cwd, "worker").file))
  expect(inspect(cwd)).toHaveProperty("json")
  const second = Session.create(cwd, "worker").file
  chat.append(tab("private-second", second))
  const before = readFileSync(chat.file)
  const missing = { json: JSON.stringify({ version: 1, turns: [] }) }
  const failed = { error: "Could not read worker 2 of the latest session." }
  const requireRegular = Session.requireRegular
  const check = spyOn(Session, "requireRegular")
  try {
    // Only ENOENT means that the file is missing. Any other code is a failed read.
    for (
      const [code, expected] of [
        ["ENOENT", missing],
        ["ENAMETOOLONG", failed],
        ["ENOTDIR", failed],
        ["EACCES", failed],
        ["EIO", failed]
      ] as const
    ) {
      check.mockClear()
      check.mockImplementation((path) => {
        if (path === second) throw Object.assign(new Error(`${code}: private`), { code })
        requireRegular(path)
      })
      expect(inspect(cwd)).toEqual(expected)
      expect(check).toHaveBeenCalledWith(second)
    }
  } finally {
    check.mockRestore()
  }
  expect(inspect(cwd)).toEqual(missing)
  // The file system itself refuses a path below a regular file with ENOTDIR, whatever length of name it accepts.
  const workers = join(Session.directory(cwd), "workers")
  rmSync(workers, { recursive: true, force: true })
  writeFileSync(workers, "")
  expect(() => lstatSync(second)).toThrow("ENOTDIR")
  expect(inspect(cwd)).toEqual({ error: "Could not read worker 1 of the latest session." })
  expect(readFileSync(chat.file)).toEqual(before)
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

it("keeps the conversation's evidence and counts a once-launched worker whose file is missing", () => {
  const chat = Session.create(cwd)
  chat.append({ type: "user", at: 1, text: "fix add" })
  const events = readFileSync(join(import.meta.dir, "fixtures/fix-add.jsonl"), "utf8").trim().split("\n")
  for (const line of events) {
    const { at, event }: Extract<Session.Record, { type: "event" }> = JSON.parse(line)
    if (event._tag !== "model-delta") chat.append({ type: "event", at, event })
  }
  const read = () => {
    const result = inspect(cwd)
    if ("error" in result) throw new Error(result.error)
    return JSON.parse(result.json)
  }
  const evidence = read()
  expect(evidence.turns).not.toHaveLength(0)
  const tab = {
    id: "fix",
    depth: 0,
    title: "Fix",
    prompt: "fix add",
    seat: "local",
    file: Session.create(cwd, "worker").file,
    startedAt: 1
  }
  for (const status of ["queued", "requested", "cancelled"] as const) {
    chat.append({ type: "tab", tab: { ...tab, status } })
    expect(read()).toEqual(evidence)
    chat.append({ type: "tab", tab: { ...tab, status, launchedAt: 2 } })
    expect(read()).toEqual({ ...evidence, workersWithoutHistory: 1 })
    chat.append({ type: "tab", tab: { ...tab, status, continuedFrom: 2 } })
    expect(read()).toEqual({ ...evidence, workersWithoutHistory: 1 })
  }
  chat.append({ type: "tab", tab: { ...tab, status: "running", launchedAt: 2 } })
  expect(read()).toEqual({ ...evidence, workersWithoutHistory: 1 })
  // A file that exists but cannot be read is damage, not missing history.
  mkdirSync(resolve(tab.file, ".."), { recursive: true })
  writeFileSync(tab.file, "damaged\n")
  expect(inspect(cwd)).toHaveProperty("error")
})

it("reads a worker's torn first write as a missing file and a partly copied seed as no new evidence", () => {
  const chat = Session.create(cwd)
  const worker = Session.create(cwd, "worker")
  chat.append({ type: "user", at: 1, text: "check" })
  chat.append({
    type: "shell",
    at: 2,
    excluded: false,
    result: { command: "npm test", output: "", exitCode: 0, cancelled: false }
  })
  const tab = { id: "fix", depth: 0, title: "Fix", prompt: "fix add", seat: "local", file: worker.file, startedAt: 1 }
  const read = (state: { status: "queued" | "running" | "failed"; launchedAt?: number; continuedFrom?: number }) => {
    chat.append({ type: "tab", tab: { ...tab, ...state } })
    const result = inspect(cwd)
    if ("error" in result) throw new Error(result.error)
    return JSON.parse(result.json)
  }
  // The worker has no file yet.
  const evidence = read({ status: "queued" })
  expect(evidence.turns).not.toHaveLength(0)
  const withoutHistory = { ...evidence, workersWithoutHistory: 1 }

  worker.append({ type: "user", at: 3, text: "fix add" })
  const events = readFileSync(join(import.meta.dir, "fixtures/fix-add.jsonl"), "utf8").trim().split("\n")
  for (const line of events) {
    const { at, event }: Extract<Session.Record, { type: "event" }> = JSON.parse(line)
    if (event._tag !== "model-delta") worker.append({ type: "event", at, event })
  }
  const saved = readFileSync(worker.file, "utf8")
  const count = Session.load(worker.file).length

  for (const torn of ["", "\n", saved.slice(0, 20)]) {
    writeFileSync(worker.file, torn)
    expect(read({ status: "queued" })).toEqual(evidence)
    expect(read({ status: "queued", continuedFrom: count })).toEqual(withoutHistory)
    expect(read({ status: "running", launchedAt: 2 })).toEqual(withoutHistory)
    expect(read({ status: "failed" })).toEqual(withoutHistory)
    expect(readFileSync(worker.file, "utf8")).toBe(torn)
  }

  writeFileSync(worker.file, saved)
  const worked = expect.objectContaining({ worker: "fix" })
  // The launched worker has one record of its own after its seed.
  expect(read({ status: "running", launchedAt: 2, continuedFrom: count - 1 }).turns).toContainEqual(worked)
  // Only the seed is left: whole before a launch, but missing the launched worker's own request.
  expect(read({ status: "queued", continuedFrom: count }).turns).toContainEqual(worked)
  expect(read({ status: "running", launchedAt: 2, continuedFrom: count })).toEqual(withoutHistory)
  expect(read({ status: "running", launchedAt: 2, continuedFrom: count + 1 })).toEqual(withoutHistory)

  // The same launched worker still refuses a finished unreadable line, a lone header, a foreign file and a link.
  for (const data of ["damaged\n", saved.slice(0, saved.indexOf("\n") + 1), saved.replace(cwd, root)]) {
    writeFileSync(worker.file, data)
    expect(inspect(cwd)).toMatchObject({ error: expect.stringContaining("damaged") })
    expect(readFileSync(worker.file, "utf8")).toBe(data)
  }
  const empty = join(root, "empty.jsonl")
  writeFileSync(empty, "")
  rmSync(worker.file)
  symlinkSync(empty, worker.file)
  expect(inspect(cwd)).toMatchObject({ error: expect.stringContaining("damaged") })
})

it("keeps the conversation's evidence when a worker's first request was cut short after its header", () => {
  const chat = Session.create(cwd)
  const worker = Session.create(cwd, "worker")
  chat.append({ type: "user", at: 1, text: "check" })
  chat.append({
    type: "shell",
    at: 2,
    excluded: false,
    result: { command: "npm test", output: "", exitCode: 0, cancelled: false }
  })
  const tab = { id: "fix", depth: 0, title: "Fix", prompt: "fix add", seat: "local", file: worker.file, startedAt: 1 }
  const read = (
    state: {
      status: "queued" | "requested" | "running" | "cancelled" | "done" | "failed"
      launchedAt?: number
      continuedFrom?: number
    }
  ) => {
    chat.append({ type: "tab", tab: { ...tab, ...state } })
    const result = inspect(cwd)
    if ("error" in result) throw new Error(result.error)
    return JSON.parse(result.json)
  }
  // The worker has no file yet.
  const evidence = read({ status: "queued" })
  expect(evidence.turns).not.toHaveLength(0)
  const withoutHistory = { ...evidence, workersWithoutHistory: 1 }

  worker.append({ type: "user", at: 3, text: "fix add" })
  const saved = readFileSync(worker.file, "utf8")
  const header = saved.slice(0, saved.indexOf("\n") + 1)
  // The second cut loses only the request's closing brace and newline.
  for (const torn of [`${header}{`, saved.slice(0, -2)]) {
    writeFileSync(worker.file, torn)
    expect(Session.load(worker.file)).toHaveLength(1)
    for (const status of ["queued", "requested", "cancelled"] as const) {
      expect(read({ status })).toEqual(evidence)
      expect(read({ status, launchedAt: 2 })).toEqual(withoutHistory)
      expect(read({ status, continuedFrom: 2 })).toEqual(withoutHistory)
    }
    expect(read({ status: "running", launchedAt: 2 })).toEqual(withoutHistory)
    expect(read({ status: "done", launchedAt: 2 })).toEqual(withoutHistory)
    expect(read({ status: "failed" })).toEqual(withoutHistory)
    expect(readFileSync(worker.file, "utf8")).toBe(torn)
  }

  // A foreign or invalid header, a finished unreadable request and a lone header are still damage.
  const torn = saved.slice(0, -2)
  for (const state of [{ status: "queued" }, { status: "running", launchedAt: 2 }] as const) {
    chat.append({ type: "tab", tab: { ...tab, ...state } })
    for (
      const data of [
        torn.replace(cwd, root),
        torn.replace("\"version\":1", "\"version\":2"),
        `${torn}\n`,
        header,
        header.trimEnd()
      ]
    ) {
      writeFileSync(worker.file, data)
      expect(inspect(cwd)).toMatchObject({ error: expect.stringContaining("damaged") })
      expect(readFileSync(worker.file, "utf8")).toBe(data)
    }
  }
})

it("counts a done worker saved without a launch when its file is missing or its first write was cut short", () => {
  const chat = Session.create(cwd)
  const worker = Session.create(cwd, "worker")
  const read = () => {
    const result = inspect(cwd)
    if ("error" in result) throw new Error(result.error)
    return JSON.parse(result.json)
  }
  chat.append({ type: "user", at: 1, text: "check" })
  chat.append({
    type: "shell",
    at: 2,
    excluded: false,
    result: { command: "npm test", output: "", exitCode: 0, cancelled: false }
  })
  const evidence = read()
  expect(evidence.turns).not.toHaveLength(0)
  const withoutHistory = { ...evidence, workersWithoutHistory: 1 }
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
  expect(lstatSync(worker.file, { throwIfNoEntry: false })).toBeUndefined()
  expect(read()).toEqual(withoutHistory)

  worker.append({ type: "user", at: 3, text: "fix add" })
  const saved = readFileSync(worker.file, "utf8")
  const header = saved.slice(0, saved.indexOf("\n") + 1)
  for (const torn of ["", "\n", saved.slice(0, 20), `${header}{`, saved.slice(0, -2)]) {
    writeFileSync(worker.file, torn)
    expect(read()).toEqual(withoutHistory)
    expect(readFileSync(worker.file, "utf8")).toBe(torn)
  }
  // A lone header, a finished unreadable line and a foreign file are still damage.
  for (const data of [header, "damaged\n", saved.replace(cwd, root)]) {
    writeFileSync(worker.file, data)
    expect(inspect(cwd)).toMatchObject({ error: expect.stringContaining("damaged") })
    expect(readFileSync(worker.file, "utf8")).toBe(data)
  }
})

it("counts an active worker saved without a launch when its file is missing or its first write was cut short", () => {
  const chat = Session.create(cwd)
  const worker = Session.create(cwd, "worker")
  const tab = { id: "fix", depth: 0, title: "Fix", prompt: "fix add", seat: "local", file: worker.file, startedAt: 1 }
  const read = () => {
    const result = inspect(cwd)
    if ("error" in result) throw new Error(result.error)
    return JSON.parse(result.json)
  }
  chat.append({ type: "user", at: 1, text: "check" })
  chat.append({
    type: "shell",
    at: 2,
    excluded: false,
    result: { command: "npm test", output: "", exitCode: 0, cancelled: false }
  })
  const evidence = read()
  expect(evidence.turns).not.toHaveLength(0)
  const withoutHistory = { ...evidence, workersWithoutHistory: 1 }

  worker.append({ type: "user", at: 3, text: "fix add" })
  const saved = readFileSync(worker.file, "utf8")
  const header = saved.slice(0, saved.indexOf("\n") + 1)
  for (const status of ["running", "waiting", "parked"] as const) {
    chat.append({ type: "tab", tab: { ...tab, status } })
    const conversation = readFileSync(chat.file)

    rmSync(worker.file)
    expect(read()).toEqual(withoutHistory)
    expect(lstatSync(worker.file, { throwIfNoEntry: false })).toBeUndefined()

    for (const torn of ["", "\n", saved.slice(0, 20), `${header}{`, saved.slice(0, -2)]) {
      writeFileSync(worker.file, torn)
      expect(read()).toEqual(withoutHistory)
      expect(readFileSync(worker.file, "utf8")).toBe(torn)
    }
    // A lone header, a finished unreadable line and a foreign file are still damage.
    for (const data of [header, "damaged\n", saved.replace(cwd, root)]) {
      writeFileSync(worker.file, data)
      expect(inspect(cwd)).toMatchObject({ error: expect.stringContaining("damaged") })
      expect(readFileSync(worker.file, "utf8")).toBe(data)
    }
    // A whole first request is history, so the worker is not counted.
    writeFileSync(worker.file, saved)
    expect(read()).not.toHaveProperty("workersWithoutHistory")
    expect(readFileSync(worker.file, "utf8")).toBe(saved)
    expect(readFileSync(chat.file)).toEqual(conversation)
  }

  // A failed read is not a missing file, whatever the status is.
  const workers = join(Session.directory(cwd), "workers")
  rmSync(workers, { recursive: true, force: true })
  writeFileSync(workers, "")
  expect(() => lstatSync(worker.file)).toThrow("ENOTDIR")
  expect(inspect(cwd)).toEqual({ error: "Could not read worker 1 of the latest session." })
})

it("counts a finished worker whose file lost its own receipt, even after an earlier completed run", () => {
  const chat = Session.create(cwd)
  const worker = Session.create(cwd, "worker")
  chat.append({ type: "user", at: 1, text: "check" })
  chat.append({
    type: "shell",
    at: 2,
    excluded: false,
    result: { command: "npm test", output: "", exitCode: 0, cancelled: false }
  })
  const tab = { id: "fix", depth: 0, title: "Fix", prompt: "fix add", seat: "local", file: worker.file, startedAt: 1 }
  const read = (
    state: { status: "queued" | "running" | "cancelled" | "done"; launchedAt?: number; continuedFrom?: number }
  ) => {
    chat.append({ type: "tab", tab: { ...tab, ...state } })
    const result = inspect(cwd)
    if ("error" in result) throw new Error(result.error)
    return JSON.parse(result.json)
  }
  // The worker has no file yet.
  const evidence = read({ status: "queued" })
  expect(evidence.turns).not.toHaveLength(0)

  worker.append({ type: "user", at: 3, text: "fix add" })
  const events = readFileSync(join(import.meta.dir, "fixtures/fix-add.jsonl"), "utf8").trim().split("\n")
  for (const line of events) {
    const { at, event }: Extract<Session.Record, { type: "event" }> = JSON.parse(line)
    if (event._tag !== "model-delta") worker.append({ type: "event", at, event })
  }
  const now = Date.now()
  const firstCut = readFileSync(worker.file, "utf8")
  worker.append({ type: "outcome", at: now, prompt: "fix add", outcome: { _tag: "done", answer: "Fixed" } })
  const firstWhole = readFileSync(worker.file, "utf8")
  const count = Session.load(worker.file).length
  worker.append({ type: "user", at: now + 1, text: "check again" })
  const secondCut = readFileSync(worker.file, "utf8")
  worker.append({ type: "outcome", at: now + 2, prompt: "check again", outcome: { _tag: "done", answer: "Checked" } })
  const secondWhole = readFileSync(worker.file, "utf8")
  const requestOnly = `${firstCut.split("\n").slice(0, 2).join("\n")}\n`

  for (
    const [cut, continuedFrom] of [[requestOnly, undefined], [firstCut, undefined], [secondCut, count]] as const
  ) {
    writeFileSync(worker.file, cut)
    expect(read({ status: "done", launchedAt: 2, continuedFrom })).toEqual({ ...evidence, workersWithoutHistory: 1 })
    // An older save without a launch, or a run that never finished, promises no receipt.
    expect(read({ status: "done", continuedFrom })).not.toHaveProperty("workersWithoutHistory")
    expect(read({ status: "running", launchedAt: 2, continuedFrom })).not.toHaveProperty("workersWithoutHistory")
    expect(read({ status: "cancelled", launchedAt: 2, continuedFrom })).not.toHaveProperty("workersWithoutHistory")
    expect(readFileSync(worker.file, "utf8")).toBe(cut)
  }
  for (const [whole, continuedFrom] of [[firstWhole, undefined], [secondWhole, count]] as const) {
    writeFileSync(worker.file, whole)
    const complete = read({ status: "done", launchedAt: 2, continuedFrom })
    expect(complete.turns).toContainEqual(expect.objectContaining({ worker: "fix" }))
    expect(complete).not.toHaveProperty("workersWithoutHistory")
  }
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

it("reads a continued legacy conversation's old and new workers but refuses other folders and links", () => {
  const current = Session.directory(cwd)
  // The legacy folder has the current name without its 12-digit hash.
  const legacy = current.slice(0, -12)
  const work = (at: number, exitCode: number): string => {
    const worker = Session.create(cwd, "worker")
    worker.append({ type: "user", at, text: "check" })
    worker.append({
      type: "shell",
      at: at + 1,
      excluded: false,
      result: { command: "check", exitCode, cancelled: false, output: "" }
    })
    return worker.file
  }
  const tab = (id: string, file: string): Session.Record => ({
    type: "tab",
    tab: { id, depth: 0, title: id, prompt: "check", seat: "local", file, status: "queued", startedAt: 1 }
  })
  const started = Session.create(cwd)
  started.append(tab("old", work(1, 3).replace(current, legacy)))
  renameSync(current, legacy)
  const chat = Session.reopen(started.file.replace(current, legacy), cwd)
  const added = work(3, 4)
  chat.append(tab("new", added))

  const snapshot = () =>
    readdirSync(root, { recursive: true }).map(String).sort().map((name) => {
      const path = join(root, name)
      return [name, lstatSync(path).isFile() ? readFileSync(path, "utf8") : ""]
    })
  const inspectUnchanged = () => {
    const before = snapshot()
    const result = inspect(cwd)
    expect(snapshot()).toEqual(before)
    return result
  }
  const accepted = inspectUnchanged()
  if ("error" in accepted) throw new Error(accepted.error)
  const output = JSON.parse(accepted.json)
  expect(output.turns).toMatchObject([
    { worker: "old", commands: [{ exitCode: 3 }] },
    { worker: "new", commands: [{ exitCode: 4 }] }
  ])
  expect(output).not.toHaveProperty("workersWithoutHistory")

  const refused = { error: "Invalid worker session path." }
  for (
    const folder of [
      join(Session.directory(root), "workers"),
      join(current, "other"),
      join(current, "workers", "nested")
    ]
  ) {
    const file = join(folder, "worker.jsonl")
    mkdirSync(folder, { recursive: true })
    copyFileSync(added, file)
    chat.append(tab("new", file))
    expect(inspectUnchanged()).toEqual(refused)
  }

  chat.append(tab("new", added))
  for (const folder of [join(legacy, "workers"), join(current, "workers"), current]) {
    const target = join(root, "target")
    renameSync(folder, target)
    symlinkSync(target, folder, "junction")
    expect(inspectUnchanged()).toEqual(refused)
    unlinkSync(folder)
    renameSync(target, folder)
  }
  expect(inspectUnchanged()).toEqual(accepted)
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

it("places a restored !cmd at its launch, before the edits and the next task that came while it ran", () => {
  const chat = Session.create(cwd)
  const events = readFileSync(join(import.meta.dir, "fixtures/fix-add.jsonl"), "utf8").trim().split("\n")
    .map((line): Extract<Session.Record, { type: "event" }> => JSON.parse(line))
    .filter(({ event }) => event._tag !== "model-delta")
  const times = events.map(({ at }) => at)
  chat.append({ type: "user", at: Math.min(...times) - 2, text: "fix add" })
  chat.append({ type: "shell-start", at: Math.min(...times) - 1, id: "launch", excluded: false })
  for (const { at, event } of events) {
    chat.append({ type: "event", at, event })
    if (event._tag === "cell-call-settled" && event.flowName === "edit") {
      chat.append({
        type: "patch",
        receipt: {
          call: Changes.identity(event.identity),
          patches: [{ path: "math.js", patch: "--- math.js\n+++ math.js\n@@ -1 +1 @@\n-a - b\n+a + b\n" }]
        }
      })
    }
  }
  chat.append({ type: "user", at: Math.max(...times) + 1, text: "next task" })
  chat.append({
    type: "shell",
    at: Math.max(...times) + 2,
    id: "launch",
    excluded: false,
    result: { command: "npm test", output: "", exitCode: 0, cancelled: false }
  })
  const before = readFileSync(chat.file)
  const result = inspect(cwd)
  if ("error" in result) throw new Error(result.error)
  const { turns } = JSON.parse(result.json)
  // Placed at its completion, the command would read as the next task's and as covering those edits.
  expect(turns[0].commands).toContainEqual(
    expect.objectContaining({ command: "npm test", exitCode: 0, editedAfter: { turn: 1, path: "math.js" } })
  )
  expect(turns.at(-1).commands).toEqual([])
  expect(readFileSync(chat.file)).toEqual(before)
})

it("never certifies a !cmd whose process ended before its result, and keeps cancelled, legacy and excluded results", () => {
  const chat = Session.create(cwd)
  const ran = (command: string, exitCode: number | null, cancelled = false) => ({
    command,
    output: "",
    exitCode,
    cancelled
  })
  chat.append({ type: "user", at: 1, text: "check" })
  chat.append({ type: "shell", at: 2, excluded: false, result: ran("npm test", 0) })
  chat.append({ type: "shell-start", at: 3, id: "excluded", excluded: true })
  chat.append({ type: "shell", at: 4, id: "excluded", excluded: true, result: ran("npm run lint", 1) })
  chat.append({ type: "shell-start", at: 5, id: "cancelled", excluded: false })
  chat.append({ type: "shell", at: 6, id: "cancelled", excluded: false, result: ran("npm run build", null, true) })
  chat.append({ type: "shell-start", at: 7, id: "lost", excluded: false })
  const before = readFileSync(chat.file)
  const result = inspect(cwd)
  if ("error" in result) throw new Error(result.error)
  const [turn] = JSON.parse(result.json).turns
  expect(turn.commands).toEqual([
    expect.objectContaining({ command: "npm test", outcome: "exited", exitCode: 0 }),
    expect.objectContaining({ command: "npm run lint", outcome: "exited", exitCode: 1 }),
    expect.objectContaining({ command: "npm run build", outcome: "stopped" }),
    expect.objectContaining({ command: "shell script", outcome: "unknown" })
  ])
  expect(turn.commands.map((command: { exitCode?: number }) => command.exitCode)).toEqual([0, 1, undefined, undefined])
  expect(turn.checks).toEqual(ChangeRecord.evaluate({ exitCode: undefined }, undefined))
  expect(readFileSync(chat.file)).toEqual(before)
})

it.each(
  [
    ["before", false],
    ["before", true],
    ["torn", false],
    ["torn", true],
    ["landed", false],
    ["landed", true]
  ] as const
)("reads a !cmd whose launch write failed once (%s) as a healthy journal does: excluded=%j", (fail, excluded) => {
  const events = readFileSync(join(import.meta.dir, "fixtures/fix-add.jsonl"), "utf8").trim().split("\n")
    .map((line): Extract<Session.Record, { type: "event" }> => JSON.parse(line))
    .filter(({ event }) => event._tag !== "model-delta")
  const times = events.map(({ at }) => at)
  const launch: Session.Record = {
    type: "shell-start",
    at: Math.min(...times) - 1,
    id: "launch",
    excluded,
    label: "npm test"
  }
  const records: Array<Session.Record> = [{ type: "user", at: Math.min(...times) - 2, text: "fix add" }, launch]
  for (const { at, event } of events) {
    records.push({ type: "event", at, event })
    if (event._tag === "cell-call-settled" && event.flowName === "edit") {
      records.push({
        type: "patch",
        receipt: {
          call: Changes.identity(event.identity),
          patches: [{ path: "math.js", patch: "--- math.js\n+++ math.js\n@@ -1 +1 @@\n-a - b\n+a + b\n" }]
        }
      })
    }
  }
  records.push({ type: "user", at: Math.max(...times) + 1, text: "next task" })
  records.push({
    type: "shell",
    at: Math.max(...times) + 2,
    id: "launch",
    excluded,
    result: { command: "npm test", output: "", exitCode: 0, cancelled: false }
  })
  const healthy = Session.create(cwd)
  for (const record of records) healthy.append(record)
  const expected = inspect(cwd)
  if ("error" in expected) throw new Error(expected.error)
  utimesSync(healthy.file, 1, 1)

  const disk = Session.create(cwd)
  const failures: Array<Session.WriteFailed> = []
  const chat = Session.guarded({
    file: disk.file,
    append: (record) => {
      // Only the launch's first write fails.
      if (record !== launch || failures.length > 0) return disk.append(record)
      if (fail === "torn") appendFileSync(disk.file, `{"type":"shell-start","at"`)
      if (fail === "landed") disk.append(record)
      throw new Error("EIO: i/o error")
    }
  }, (failure) => failures.push(failure))
  for (const record of records) expect(chat.append(record)).toBe(record !== launch)
  expect(failures).toHaveLength(1)
  expect(chat.hasGap()).toBe(true)

  const saved = Session.load(chat.file)
  expect(saved.slice(1)).toEqual(Session.load(healthy.file).slice(1))
  expect(saved[2]).toMatchObject({ type: "shell-start", id: "launch", excluded })
  // An excluded command's name is not saved with its launch, nor its result told to the agent.
  expect("label" in saved[2]!).toBe(!excluded)
  expect(Session.restore(saved).entries).toHaveLength(excluded ? 0 : 1)

  const result = inspect(cwd)
  if ("error" in result) throw new Error(result.error)
  expect(result).toEqual(expected)
  const { turns } = JSON.parse(result.json)
  expect(turns[0].commands).toContainEqual(expect.objectContaining({ command: "npm test", exitCode: 0 }))
  expect(turns.at(-1).commands).toEqual([])
})

it("reads a !cmd whose launch and result were both refused as unknown, and keeps the next command's result", () => {
  const disk = Session.create(cwd)
  let full = false
  const chat = Session.guarded({
    file: disk.file,
    append: (record) => {
      if (full) throw new Error("ENOSPC: no space left on device")
      disk.append(record)
    }
  }, () => {})
  const launch = (at: number, id: string): Session.Record => ({ type: "shell-start", at, id, excluded: false })
  const done = (at: number, id: string, command: string): Session.Record => ({
    type: "shell",
    at,
    id,
    excluded: false,
    result: { command, output: "", exitCode: 0, cancelled: false }
  })
  expect(chat.append({ type: "user", at: 1, text: "check" })).toBe(true)
  full = true
  expect(chat.append(launch(2, "refused"))).toBe(false)
  expect(chat.append(done(3, "refused", "npm test"))).toBe(false)
  full = false
  expect(chat.append(launch(4, "next"))).toBe(true)
  expect(chat.append(done(5, "next", "npm run lint"))).toBe(true)
  expect(Session.load(chat.file).slice(2)).toEqual([
    launch(2, "refused"),
    launch(4, "next"),
    done(5, "next", "npm run lint")
  ])
  const result = inspect(cwd)
  if ("error" in result) throw new Error(result.error)
  const [turn] = JSON.parse(result.json).turns
  expect(turn.commands).toEqual([
    expect.objectContaining({ outcome: "unknown" }),
    expect.objectContaining({ command: "npm run lint", outcome: "exited", exitCode: 0 })
  ])
  expect(turn.commands[0]).not.toHaveProperty("exitCode")
})

it("claims no order between saved workers sharing a millisecond, and still finds a later edit by another worker", () => {
  const chat = Session.create(cwd)
  const events = readFileSync(join(import.meta.dir, "fixtures/fix-add.jsonl"), "utf8").trim().split("\n")
    .map((line): Extract<Session.Record, { type: "event" }> => ({ ...JSON.parse(line), type: "event" }))
  const cell = events.find(({ event }) => event._tag === "cell-produced")!
  const work = (id: string, flow: "bash" | "edit", at: number) => {
    const start = events.findIndex(({ event }) => event._tag === "cell-call-started" && event.call.flowName === flow)
    const settled = events[start + 1]!
    if (settled.event._tag !== "cell-call-settled") throw new Error("Expected a recorded settlement")
    const call = Changes.identity(settled.event.identity)
    const worker = Session.create(cwd, "worker")
    worker.append({ type: "user", at: 1, text: id })
    worker.append({ ...cell, at })
    worker.append({ ...events[start]!, at })
    worker.append({
      type: "patch",
      receipt: flow === "bash"
        ? { call, inputs: [{ path: "math.js", changed: false }], patches: [] }
        : { call, patches: [{ path: "math.js", patch: "--- math.js\n+++ math.js\n@@ -1 +1 @@\n-a - b\n+a + b\n" }] }
    })
    worker.append({ ...settled, at })
    chat.append({
      type: "tab",
      tab: { id, depth: 0, title: id, prompt: id, seat: "local", file: worker.file, status: "done", startedAt: 1 }
    })
  }
  const command = () => {
    const result = inspect(cwd)
    if ("error" in result) throw new Error(result.error)
    return JSON.parse(result.json).turns[0].commands[0]
  }
  work("check", "bash", 5)
  work("tied", "edit", 5)
  expect(command()).toMatchObject({ outcome: "exited", observedInputs: ["math.js"] })
  expect(command()).not.toHaveProperty("editedAfter")
  expect(command()).not.toHaveProperty("staleInput")
  work("later", "edit", 7)
  expect(command()).toMatchObject({
    editedAfter: { path: "math.js", turn: 3 },
    staleInput: { path: "math.js", turn: 3, when: "after" }
  })
})

it("refuses a !cmd result that names no open launch or differs from it, so it never certifies from its completion", () => {
  const writer = Session.create(cwd)
  writer.append({ type: "user", at: 1, text: "private" })
  const saved = readFileSync(writer.file, "utf8")
  const line = (record: object) => JSON.stringify(record) + "\n"
  const start = (id: unknown, excluded: unknown = false) => line({ type: "shell-start", at: 2, id, excluded })
  const result = { command: "npm test", output: "", exitCode: 0, cancelled: false }
  const done = (id: unknown, excluded: unknown = false) => line({ type: "shell", at: 3, id, excluded, result })
  for (
    const data of [
      saved + done("a"),
      saved + done(7),
      saved + line({ type: "shell", at: 3, id: "a", result }),
      saved + line({ type: "shell", at: 3, id: 7, result }),
      saved + start("a") + start("a") + done("a"),
      saved + start("a") + done("a", true),
      saved + start("a") + done("a", "false"),
      saved + start("a") + done("a") + done("a"),
      saved + start("a") + done("a") + done("a", null),
      saved + start("") + done(""),
      saved + start(1) + done(1),
      saved + start("a", "false") + done("a"),
      saved + line({ type: "shell-start", id: "a", excluded: false }) + done("a")
    ]
  ) {
    writeFileSync(writer.file, data)
    expect(inspect(cwd)).toMatchObject({ error: expect.stringContaining("damaged") })
    expect(readFileSync(writer.file, "utf8")).toBe(data)
  }
  writeFileSync(writer.file, saved + start("a") + done("a"))
  expect(inspect(cwd)).toHaveProperty("json")
})

it("refuses a !cmd exit outside the safe integers 0 to 255, and keeps null, stopped and endpoint exits", () => {
  const writer = Session.create(cwd)
  writer.append({ type: "user", at: 1, text: "private" })
  const saved = readFileSync(writer.file, "utf8")
  const shell = (exitCode: unknown, cancelled = false) =>
    JSON.stringify({
      type: "shell",
      at: 2,
      excluded: false,
      result: { command: "npm test", output: "", exitCode, cancelled }
    }) + "\n"
  for (const exitCode of [256, -1, 1.5, 2 ** 53, "0"]) {
    for (const cancelled of [false, true]) {
      const data = saved + shell(exitCode, cancelled)
      writeFileSync(writer.file, data)
      expect(inspect(cwd)).toMatchObject({ error: expect.stringContaining("damaged") })
      expect(readFileSync(writer.file, "utf8")).toBe(data)
    }
  }
  writeFileSync(writer.file, saved + shell(0) + shell(255) + shell(null) + shell(130, true))
  const result = inspect(cwd)
  if ("error" in result) throw new Error(result.error)
  const [turn] = JSON.parse(result.json).turns
  expect(turn.commands.map((entry: { outcome: string; exitCode?: number }) => [entry.outcome, entry.exitCode]))
    .toEqual([["exited", 0], ["exited", 255], ["unknown", undefined], ["stopped", undefined]])
})
