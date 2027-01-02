import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join, relative } from "node:path"
import type * as Host from "../src/host.ts"
import * as Palette from "../src/palette.ts"
import * as Session from "../src/session.ts"
import { type Tab, Workspace } from "../src/workspace.ts"

/** The directories the current case created: only these are removed after it, never a path read from the environment. */
const directories: Array<string> = []
const directory = (prefix: string): string => {
  const path = mkdtempSync(join(tmpdir(), prefix))
  directories.push(path)
  return path
}

let previousSessionDirectory: string | undefined
beforeEach(() => {
  previousSessionDirectory = process.env.SMITHERS_TUI_SESSION_DIR
})
afterEach(() => {
  if (previousSessionDirectory === undefined) delete process.env.SMITHERS_TUI_SESSION_DIR
  else process.env.SMITHERS_TUI_SESSION_DIR = previousSessionDirectory
  for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true })
})

const host: Host.Host = {
  cwd: "/work/repo",
  judged: false,
  dispose: async () => {},
  run: () => ({ done: new Promise(() => {}), cancel: () => {} })
}

/**
 * A chat session whose worker tab was saved as `status` before a second user turn.
 * With `settled`, the worker failed and the chat recorded that after the second turn.
 */
const session = (status: Tab["status"], settled?: string) => {
  process.env.SMITHERS_TUI_SESSION_DIR = directory("tui-sessions-")
  const worker = Session.create(host.cwd, "worker")
  worker.append({
    type: "outcome",
    at: 2,
    prompt: "fix",
    outcome: settled === undefined ? { _tag: "done", answer: "fixed" } : { _tag: "failed", message: settled }
  })
  const chat = Session.create(host.cwd)
  const tab: Tab = {
    id: "fix",
    title: "Fix",
    prompt: "fix",
    seat: "worker:test",
    file: worker.file,
    status,
    startedAt: 1,
    depth: 0
  }
  chat.append({ type: "user", at: 1, text: "delegate" })
  chat.append({ type: "tab", tab })
  chat.append({ type: "user", at: 3, text: "next" })
  if (settled !== undefined) {
    chat.append({ type: "tab", tab: { ...tab, status: "failed", message: settled, endedAt: 4 } })
  }
  const turn = Session.turns(Session.load(chat.file)).find((each) => each.text === "next")!
  const forked = Session.fork(chat.file, host.cwd, turn)
  if (forked._tag !== "Forked") throw new Error(forked._tag)
  const workspace = new Workspace({
    host,
    workerSeat: "worker:test",
    history: () => [],
    persist: forked.writer.append,
    restored: Session.restore(forked.records).workspace
  })
  return { chat, worker, forked, workspace }
}

describe("worker ownership across directories", () => {
  const outcome: Session.Record = {
    type: "outcome",
    at: 2,
    prompt: "fix",
    outcome: { _tag: "done", answer: "fixed" }
  }
  let root: string
  let source: string
  let target: string
  beforeEach(() => {
    root = directory("tui-sessions-")
    source = directory("tui-source-")
    target = directory("tui-target-")
    process.env.SMITHERS_TUI_SESSION_DIR = root
  })

  /** A saved worker of `cwd` holding one outcome. */
  const worker = (cwd: string): string => {
    const writer = Session.create(cwd, "worker")
    writer.append(outcome)
    return writer.file
  }

  /** A saved chat of `source` with one finished tab for each of `files`, then the turn a fork starts before. */
  const chat = (...files: ReadonlyArray<string>): string => {
    const writer = Session.create(source)
    writer.append({ type: "user", at: 1, text: "delegate" })
    for (const [index, file] of files.entries()) {
      writer.append({
        type: "tab",
        tab: {
          id: `fix-${index}`,
          title: "Fix",
          prompt: "fix",
          seat: "worker:test",
          file,
          status: "done",
          startedAt: 1,
          depth: 0
        }
      })
    }
    writer.append({ type: "user", at: 3, text: "next" })
    return writer.file
  }

  const fork = (file: string) => Session.fork(file, target, Session.turns(Session.load(file))[0]!)

  /** The worker files the fork of `file` names, in tab order. */
  const copied = (file: string): ReadonlyArray<string> => {
    const forked = fork(file)
    if (forked._tag !== "Forked") throw new Error(forked._tag)
    return forked.records.flatMap((record) => record.type === "tab" ? [record.tab.file] : [])
  }

  /** A path in the source's own workers folder, filled by `plant`. */
  const planted = (plant: (file: string) => void): string => {
    const file = join(dirname(worker(source)), "planted.jsonl")
    plant(file)
    return file
  }

  it("copies workers saved under absolute and source-relative paths into the target directory", () => {
    const absolute = worker(source)
    const copies = copied(chat(absolute, relative(source, worker(source))))
    expect(copies).toHaveLength(2)
    for (const copy of copies) {
      const [header, ...records] = Session.load(copy)
      expect(Session.isHeaderFor(header, target)).toBe(true)
      expect(records).toEqual([outcome])
      expect(dirname(copy)).not.toBe(dirname(absolute))
    }
  })

  it("copies the workers of a continued legacy conversation from both of its folders", () => {
    const old = worker(source)
    const legacy = `${dirname(dirname(old))}-legacy`
    const moved = join(legacy, "workers", basename(old))
    mkdirSync(dirname(moved), { recursive: true })
    renameSync(old, moved)
    const current = chat(moved, worker(source))
    const file = join(legacy, basename(current))
    renameSync(current, file)
    expect(copied(file).map((copy) => Session.load(copy).slice(1))).toEqual([[outcome], [outcome]])
  })

  it("gives a worker whose file was never written an unwritten file of its own", () => {
    const absent = Session.create(source, "worker").file
    const copies = copied(chat(absent))
    expect(copies).toHaveLength(1)
    expect(copies[0]).not.toBe(absent)
    expect(existsSync(copies[0]!)).toBe(false)
  })

  it("refuses a worker it cannot read, rather than taking its file for missing, before writing any copy", () => {
    const unread = worker(source)
    const file = chat(unread)
    // A path below a regular file fails with ENOTDIR, where a missing file fails with ENOENT.
    rmSync(dirname(unread), { recursive: true })
    writeFileSync(dirname(unread), "")
    const saved = readdirSync(root, { recursive: true }).sort()
    expect(() => fork(file)).toThrow("ENOTDIR")
    expect(readdirSync(root, { recursive: true }).sort()).toEqual(saved)
  })

  const refused: ReadonlyArray<readonly [name: string, save: () => string]> = [
    ["a worker of another directory", () => worker(target)],
    ["a file with another directory's header", () => planted((file) => copyFileSync(worker(target), file))],
    ["a file without a header", () => planted((file) => writeFileSync(file, JSON.stringify(outcome) + "\n"))],
    ["a link", () => planted((file) => symlinkSync(worker(source), file))],
    ["a folder", () => planted((file) => mkdirSync(file))]
  ]
  for (const [name, save] of refused) {
    it(`refuses ${name} before writing any copy`, () => {
      const file = chat(worker(source), save())
      const saved = readdirSync(root, { recursive: true }).sort()
      expect(() => fork(file)).toThrow(Session.Corrupt)
      expect(readdirSync(root, { recursive: true }).sort()).toEqual(saved)
    })
  }

  it("refuses a saved worker when the source has no header to own it", () => {
    const file = chat(worker(source))
    writeFileSync(file, readFileSync(file, "utf8").split("\n").slice(1).join("\n"))
    expect(() => fork(file)).toThrow(Session.Corrupt)
  })
})

describe("a worker continued after the fork point", () => {
  type Save = Omit<Tab, "file">
  const delegate: Session.Record = { type: "user", at: 1, text: "delegate" }
  const a: Save = {
    id: "fix",
    title: "Fix",
    prompt: "A",
    seat: "worker:test",
    status: "requested",
    startedAt: 1,
    depth: 0
  }
  const failed: Save = { ...a, status: "failed", message: "interrupted", endedAt: 6 }
  const done = (save: Save): Save => ({ ...save, status: "done", answer: `${save.prompt} done` })
  /** A request that continues the worker after the first `continuedFrom` records of its file, header included. */
  const next = (prompt: string, continuedFrom: number): Save => ({
    ...a,
    prompt,
    continuationId: prompt,
    continuedFrom
  })
  /** The two records a finished run adds to its worker's file. */
  const work = (prompt: string): Array<Session.Record> => [
    { type: "user", at: 2, text: prompt },
    { type: "outcome", at: 2, prompt, outcome: { _tag: "done", answer: `${prompt} done` } }
  ]
  const tabs = (saves: ReadonlyArray<Save>, file: string): Array<Session.Record> =>
    saves.map((save) => ({ type: "tab", tab: { ...save, file } }))

  /** A chat that saved `before` ahead of its turn B and `after` behind it, and the worker file holding `records`. */
  const saved = (
    before: ReadonlyArray<Save>,
    after: ReadonlyArray<Save>,
    records: ReadonlyArray<Session.Record>
  ) => {
    const root = directory("tui-sessions-")
    process.env.SMITHERS_TUI_SESSION_DIR = root
    const worker = Session.create(host.cwd, "worker", { seed: records }).file
    const chat = Session.create(host.cwd, "chat", {
      seed: [delegate, ...tabs(before, worker), { type: "user", at: 5, text: "B" }, ...tabs(after, worker)]
    }).file
    return { root, chat, worker }
  }

  /** Forks `chat` before B, its newest turn. */
  const fork = (chat: string) => Session.fork(chat, host.cwd, Session.turns(Session.load(chat))[0]!)

  const c = next("C", 3)
  const p = next("P", 3)
  const cases: ReadonlyArray<{
    readonly name: string
    readonly before: ReadonlyArray<Save>
    readonly after: ReadonlyArray<Save>
    readonly records: ReadonlyArray<Session.Record>
    /** The saves and the worker records the fork keeps. */
    readonly saves: ReadonlyArray<Save>
    readonly history: Array<Session.Record>
  }> = [
    {
      name: "a later run finished",
      before: [done(a)],
      after: [c, done(c)],
      records: [...work("A"), ...work("C")],
      saves: [done(a)],
      history: work("A")
    },
    {
      name: "a later run is pending",
      before: [done(a)],
      after: [c],
      records: work("A"),
      saves: [done(a)],
      history: work("A")
    },
    {
      name: "several later runs followed",
      before: [done(a)],
      after: [c, done(c), next("D", 5)],
      records: [...work("A"), ...work("C"), ...work("D")],
      saves: [done(a)],
      history: work("A")
    },
    {
      name: "a later run was saved without a continuation id",
      before: [done(a)],
      after: [done({ ...a, prompt: "C", continuedFrom: 3 })],
      records: [...work("A"), ...work("C")],
      saves: [done(a)],
      history: work("A")
    },
    {
      name: "the original run settled after the fork point",
      before: [a],
      after: [done(a), c],
      records: [...work("A"), ...work("C")],
      saves: [a, done(a)],
      history: work("A")
    },
    {
      name: "an earlier continuation settled after the fork point",
      before: [done(a), p],
      after: [done(p), next("C", 5)],
      records: [...work("A"), ...work("P"), ...work("C")],
      saves: [done(a), p, done(p)],
      history: [...work("A"), ...work("P")]
    },
    {
      name: "the original was interrupted before its first record and a later run finished",
      before: [a],
      after: [failed, next("C", 0), done(next("C", 0))],
      records: work("C"),
      saves: [a, failed],
      history: []
    },
    {
      name: "the original was interrupted before its first record and a later run is pending",
      before: [a],
      after: [failed, next("C", 0)],
      records: [],
      saves: [a, failed],
      history: []
    },
    {
      name: "the original recorded nothing and a later run was saved without a continuation id",
      before: [a],
      after: [failed, done({ ...a, prompt: "C", continuedFrom: 0 })],
      records: work("C"),
      saves: [a, failed],
      history: []
    },
    {
      name: "runs saved without continuation ids began at the same empty file",
      before: [failed, { ...a, prompt: "P", continuedFrom: 0 }],
      after: [
        { ...failed, prompt: "P", continuedFrom: 0 },
        { ...a, prompt: "C", continuedFrom: 0 },
        done({ ...a, prompt: "C", continuedFrom: 0 })
      ],
      records: work("C"),
      saves: [failed, { ...a, prompt: "P", continuedFrom: 0 }, { ...failed, prompt: "P", continuedFrom: 0 }],
      history: []
    },
    {
      name: "the original settled under another prompt with no start recorded",
      before: [a],
      after: [done({ ...a, prompt: "A again" })],
      records: work("A"),
      saves: [a, done({ ...a, prompt: "A again" })],
      history: work("A")
    }
  ]
  for (const { name, before, after, records, saves, history } of cases) {
    it(`carries only the run in scope when ${name}`, async () => {
      const { chat, worker } = saved(before, after, records)
      const sources = () => [chat, worker].map((file) => Session.ifPresent(() => readFileSync(file, "utf8")))
      const original = sources()
      const forked = fork(chat)
      if (forked._tag !== "Forked") throw new Error(forked._tag)
      const restored = Session.restore(forked.records).workspace
      const copy = restored.tabs[0]!.file
      expect(copy).not.toBe(worker)
      expect(forked.records).toEqual([delegate, ...tabs(saves, copy)])
      expect(forked.records).toEqual(Session.load(forked.writer.file).slice(1))
      expect(existsSync(copy)).toBe(history.length > 0)
      expect(existsSync(copy) ? Session.load(copy).slice(1) : []).toEqual(history)

      let runs = 0
      const workspace = new Workspace({
        host: {
          ...host,
          run: () => {
            runs += 1
            return { done: new Promise(() => {}), cancel: () => {} }
          }
        },
        workerSeat: "worker:test",
        history: () => [],
        persist: forked.writer.append,
        restored
      })
      await Promise.resolve()
      const last = saves.at(-1)!
      expect(workspace.snapshot().tabs.map(({ prompt, status }) => ({ prompt, status }))).toEqual([
        { prompt: last.prompt, status: last.status }
      ])
      expect(runs).toBe(0)
      workspace.dispose()
      expect(sources()).toEqual(original)
    })
  }

  it("copies a file two workers share once, up to the first later run", () => {
    const { chat } = saved([done(a), { ...done(a), id: "other" }], [c, done(c)], [...work("A"), ...work("C")])
    const forked = fork(chat)
    if (forked._tag !== "Forked") throw new Error(forked._tag)
    const files = forked.records.flatMap((record) => record.type === "tab" ? [record.tab.file] : [])
    expect(files).toHaveLength(2)
    expect(files[1]).toBe(files[0]!)
    expect(Session.load(files[0]!).slice(1)).toEqual(work("A"))
  })

  // The worker file holds five records, so a run cannot have started after a sixth.
  const malformed: ReadonlyArray<unknown> = [undefined, null, -1, 1.5, "3", 6]
  for (const start of malformed) {
    it(`refuses a later run that starts at ${JSON.stringify(start)} before writing any copy`, () => {
      const { root, chat } = saved(
        [done(a)],
        [{ ...c, continuedFrom: start as number }],
        [...work("A"), ...work("C")]
      )
      const files = readdirSync(root, { recursive: true }).sort()
      expect(() => fork(chat)).toThrow(Session.Corrupt)
      expect(readdirSync(root, { recursive: true }).sort()).toEqual(files)
    })
  }

  it("refuses a worker file without a header even when none of its records would be copied", () => {
    const { root, chat, worker } = saved([a], [failed, next("C", 0)], work("C"))
    writeFileSync(worker, readFileSync(worker, "utf8").split("\n").slice(1).join("\n"))
    const files = readdirSync(root, { recursive: true }).sort()
    expect(() => fork(chat)).toThrow(Session.Corrupt)
    expect(readdirSync(root, { recursive: true }).sort()).toEqual(files)
  })
})

describe("workers across a fork", () => {
  it("undo in a fork writes only its copied worker history", () => {
    const { chat, worker, forked, workspace } = session("done")
    const sourceChat = readFileSync(chat.file, "utf8")
    const sourceWorker = readFileSync(worker.file, "utf8")
    workspace.undone("fix", ["call"], ["a.ts"], 5)
    const file = workspace.snapshot().tabs[0]!.file
    expect(readFileSync(worker.file, "utf8")).toBe(sourceWorker)
    expect(readFileSync(chat.file, "utf8")).toBe(sourceChat)
    expect(file).not.toBe(worker.file)
    expect(Session.load(file).at(-1)).toMatchObject({ type: "undo", calls: ["call"] })
    expect(Session.restore(Session.load(forked.writer.file)).workspace.tabs[0]!.file).toBe(file)
    workspace.dispose()
  })

  it("recovers a running tab from its worker file and records it in the fork, not the source", () => {
    const { chat, forked, workspace } = session("running")
    const before = readFileSync(chat.file, "utf8")
    expect(workspace.read("fix")).toMatchObject({ status: "done", answer: "fixed" })
    expect(readFileSync(chat.file, "utf8")).toBe(before)
    expect(Session.load(forked.writer.file).at(-1)).toMatchObject({ type: "tab", tab: { status: "done" } })
    workspace.dispose()
  })

  it("keeps a worker's failure that settled after the fork point", () => {
    const { forked, workspace } = session("requested", "tests red")
    expect(workspace.read("fix")).toMatchObject({ status: "failed", message: "tests red" })
    expect(Session.load(forked.writer.file).filter((record) => record.type === "tab")).toHaveLength(2)
    workspace.dispose()
  })

  it("retries a failed tab without touching the source chat or its worker file", async () => {
    const { chat, worker, forked, workspace } = session("requested", "tests red")
    const sourceChat = readFileSync(chat.file, "utf8")
    const sourceWorker = readFileSync(worker.file, "utf8")
    workspace.retry("fix", "user")
    await Promise.resolve()
    const file = workspace.snapshot().tabs[0]?.file
    expect(file).not.toBe(worker.file)
    expect(Session.load(forked.writer.file).at(-1)).toMatchObject({ type: "tab", tab: { id: "fix", file } })
    expect(readFileSync(chat.file, "utf8")).toBe(sourceChat)
    expect(readFileSync(worker.file, "utf8")).toBe(sourceWorker)
    workspace.dispose()
  })

  it("marks the fork in session rows", () => {
    const { chat, forked, workspace } = session("done")
    const rows = Palette.sessionRows(Session.list(host.cwd), "", Date.now())
    expect(rows.find((row) => row.file === chat.file)?.detail).toBe("just now")
    expect(rows.find((row) => row.file === forked.writer.file)?.detail).toBe("fork · just now")
    workspace.dispose()
  })
})
