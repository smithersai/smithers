import { KeyEvent } from "@opentui/core"
import { afterEach, beforeEach, describe, expect, it, setSystemTime, spyOn } from "bun:test"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { inspect } from "node:util"
import * as Failures from "../src/failures.ts"
import * as Flows from "../src/flows.ts"
import * as Dispatch from "../src/key-dispatch.ts"
import * as Panels from "../src/panels.ts"
import * as Session from "../src/session.ts"
import * as Shell from "../src/shell.ts"
import * as Summary from "../src/summary.ts"
import * as Transcript from "../src/transcript.ts"

let previousSessionDirectory: string | undefined
beforeEach(() => {
  previousSessionDirectory = process.env.SMITHERS_TUI_SESSION_DIR
})
afterEach(() => {
  if (previousSessionDirectory === undefined) delete process.env.SMITHERS_TUI_SESSION_DIR
  else process.env.SMITHERS_TUI_SESSION_DIR = previousSessionDirectory
})

beforeEach(() => {
  process.env.SMITHERS_TUI_SESSION_DIR = mkdtempSync(join(tmpdir(), "tui-sessions-"))
})

describe("a session's last turn", () => {
  /** Sixty answered turns in multibyte text, then a stopped one with a steer and a long step; `pad` shifts its bytes. */
  const conversation = (pad: number): string =>
    Session.create("/work/repo", "chat", {
      seed: [
        ...Array.from({ length: 60 }, (_, turn): Array<Session.Record> => [
          { type: "user", at: turn, text: `Earlier ${turn} ${"ü".repeat(1500)}` },
          { type: "outcome", at: turn, prompt: `Earlier ${turn}`, outcome: { _tag: "done", answer: "Done" } }
        ]).flat(),
        { type: "user", at: 100, text: `Last${" ".repeat(pad)}`, by: "user" },
        { type: "user", at: 101, text: "Steer it", steered: true },
        { type: "note", at: 102, text: "🙂".repeat(40_000) },
        { type: "outcome", at: 103, prompt: "Last", outcome: { _tag: "cancelled" } }
      ]
    }).file
  /** What `load` reads from the file's last prompt on. */
  const loaded = (file: string) => {
    const records = Session.load(file)
    return records.slice(Session.turns(records)[0]!.index)
  }

  it("reads the last turn back from the end, past spans that start inside a character, as load reads it", () => {
    for (const pad of [0, 1, 2, 3]) {
      const file = conversation(pad)
      expect(statSync(file).size).toBeGreaterThan(256 * 1024)
      expect(Session.lastTurn(file)).toEqual(loaded(file))
      expect(Session.lastTurn(file)?.map((record) => record.type)).toEqual(["user", "user", "note", "outcome"])
    }
  })

  it("drops a final line torn inside a character, as load does", () => {
    const file = conversation(0)
    appendFileSync(file, Buffer.from(`{"type":"note","at":104,"text":"🙂🙂`).subarray(0, -2))
    expect(loaded(file).at(-1)).toMatchObject({ type: "outcome", at: 103 })
    expect(Session.lastTurn(file)).toEqual(loaded(file))
  })

  it("refuses a record damaged before the last line, as load does", () => {
    const file = conversation(0)
    appendFileSync(file, "{damaged\n")
    appendFileSync(file, `${JSON.stringify({ type: "note", at: 104, text: "After" })}\n`)
    expect(() => Session.load(file)).toThrow(Session.Corrupt)
    expect(() => Session.lastTurn(file)).toThrow(Session.Corrupt)
  })

  it("names a damaged last line by its place in the whole file, as load and an append do", () => {
    const file = conversation(0)
    // The header and 124 records come before it.
    appendFileSync(file, "{damaged\n")
    const damaged = readFileSync(file)
    expect(() => Session.load(file)).toThrow(/damaged at line 126$/)
    expect(() => Session.lastTurn(file)).toThrow(/damaged at line 126$/)
    expect(() => Session.reopen(file).append({ type: "name", name: "after" })).toThrow(/damaged at line 126$/)
    expect(readFileSync(file).equals(damaged)).toBe(true)
  })

  it("finds no turn in a file with no prompt, and throws for a missing one", () => {
    const writer = Session.create("/work/repo")
    writer.append({ type: "note", at: 1, text: "A note" })
    writer.append({ type: "user", at: 2, text: "A steer alone", steered: true })
    expect(Session.lastTurn(writer.file)).toBeUndefined()
    writeFileSync(writer.file, "")
    expect(Session.lastTurn(writer.file)).toBeUndefined()
    expect(() => Session.lastTurn(`${writer.file}.missing`)).toThrow()
  })
})

describe("session files", () => {
  it("restores a person's flow run where it was started, as their line and one card, without opening a turn", () => {
    const writer = Session.create("/work/repo")
    const run = {
      id: "sum-1",
      flow: "sum",
      by: "user" as const,
      input: { a: 2, b: 3, unit: "kg" },
      requested: "{}",
      status: "done" as const,
      startedAt: 2,
      answer: "5"
    }
    writer.append({ type: "user", at: 1, text: "hello" })
    writer.append({ type: "outcome", at: 2, prompt: "hello", outcome: { _tag: "done", answer: "hi" } })
    writer.append({ type: "flow", run })
    writer.append({ type: "run", at: 3, surface: "flow:sum-1", title: "sum", request: "/flow sum" })
    writer.append({ type: "run", at: 3, surface: "flow:sum-1", title: "sum", request: "/flow sum" })
    writer.append({ type: "run", at: 4, surface: "flow:key-1", title: "audit" })
    const records = Session.load(writer.file)
    // A flow card is not a prompt: nothing reads as an interrupted turn.
    expect(Session.recover(records).receipt).toBeUndefined()
    const restored = Session.restore(records)
    expect(restored.transcript.items.map((item) => item.kind)).toEqual(["user", "run", "run"])
    expect(restored.transcript.items[1]).toMatchObject({ surface: "flow:sum-1", title: "sum", request: "/flow sum" })
    expect(restored.transcript.items[2]).not.toHaveProperty("request")
    expect(restored.flows).toEqual([run])
    expect(restored.entries).toEqual([{ kind: "exchange", user: "hello", answer: "hi" }])
  })

  it("keeps an existing worker file byte for byte when a seed would begin it", () => {
    const { append, file } = Session.create("/work/repo", "worker")
    append({ type: "user", at: 1, text: "kept 中文 🦉" })
    const kept = readFileSync(file)
    const seed: ReadonlyArray<Session.Record> = [{ type: "user", at: 2, text: "seeded" }]
    expect(() => Session.create("/work/repo", "worker", { file, seed })).toThrow("EEXIST")
    expect(readFileSync(file).equals(kept)).toBe(true)
  })

  it("keeps a worker file another writer began first byte for byte when a lazy first record collides", () => {
    const { append, file } = Session.create("/work/repo", "worker")
    const late = Session.create("/work/repo", "worker", { file })
    append({ type: "user", at: 1, text: "kept 中文 🦉" })
    const kept = readFileSync(file)
    expect(() => late.append({ type: "user", at: 2, text: "late" })).toThrow("EEXIST")
    expect(readFileSync(file).equals(kept)).toBe(true)
  })

  it("leaves no file when the first record is refused, and begins whole with the next one", () => {
    const writer = Session.create("/work/repo")
    // JSON holds no bigint, so this record cannot be written.
    expect(() => writer.append({ type: "note", at: 1, text: 1n as never })).toThrow()
    expect(existsSync(writer.file)).toBe(false)
    expect(Session.latest("/work/repo")).toBeUndefined()
    writer.append({ type: "user", at: 2, text: "saved" })
    expect(Session.load(writer.file).map((record) => record.type)).toEqual(["session", "user"])
  })

  it("drops a torn last line instead of failing the load", () => {
    const writer = Session.create("/work/repo")
    writer.append({ type: "user", at: 1, text: "fix add" })
    appendFileSync(writer.file, "{\"type\":\"user\",\"at\":2,\"te")
    expect(Session.load(writer.file).map((record) => record.type)).toEqual(["session", "user"])
  })

  it.each(["\n", "\n\n", "\n  "])("refuses an unreadable last line that has its newline (suffix %j)", (suffix) => {
    const { append, file } = Session.create("/work/repo")
    append({ type: "user", at: 1, text: "kept 中文 🦉" })
    appendFileSync(file, `{"type":"user","at":2,"te${suffix}`)
    const damaged = readFileSync(file)
    const next = Session.reopen(file, "/work/repo")
    const resume = () => next.append({ type: "user", at: 3, text: "after resume" })
    expect(() => Session.load(file)).toThrow(/damaged at line 3$/)
    expect(() => Session.lastTurn(file)).toThrow(/damaged at line 3$/)
    expect(resume).toThrow(/damaged at line 3$/)
    // A second try finds the same damage.
    expect(resume).toThrow(/damaged at line 3$/)
    expect(readFileSync(file).equals(damaged)).toBe(true)
  })

  it("refuses a damaged header that has its newline instead of writing another", () => {
    const file = join(process.env.SMITHERS_TUI_SESSION_DIR!, "header.jsonl")
    const damaged = `{"type":"session","vers\n`
    writeFileSync(file, damaged)
    expect(() => Session.load(file)).toThrow(/damaged at line 1$/)
    expect(() => Session.reopen(file, "/work/repo").append({ type: "user", at: 1, text: "first" }))
      .toThrow(/damaged at line 1$/)
    expect(readFileSync(file, "utf8")).toBe(damaged)
  })

  it("keeps a damaged last line byte for byte however often a guarded save is tried", () => {
    const { append, file } = Session.create("/work/repo")
    append({ type: "user", at: 1, text: "kept" })
    appendFileSync(file, "{oops\n")
    const damaged = readFileSync(file)
    const failures: Array<Session.WriteFailed> = []
    const writer = Session.guarded(Session.reopen(file), (failure) => failures.push(failure))
    expect(writer.append({ type: "name", name: "first try" })).toBe(false)
    expect(writer.append({ type: "user", at: 2, text: "second try" })).toBe(false)
    expect(writer.append({
      type: "outcome",
      at: 3,
      prompt: "second try",
      outcome: { _tag: "done", answer: "third try" }
    })).toBe(false)
    expect(readFileSync(file).equals(damaged)).toBe(true)
    expect(failures).toEqual([
      expect.objectContaining({ file, message: expect.stringMatching(/damaged at line 3$/) })
    ])
  })

  it("repairs a torn tail before appending after resume", () => {
    const writer = Session.create("/work/repo")
    writer.append({ type: "user", at: 1, text: "kept 中文 🦉" })
    appendFileSync(writer.file, "{\"type\":\"user\",\"at\":2,\"te")
    expect(Session.load(writer.file)).toHaveLength(2)
    Session.reopen(writer.file).append({ type: "user", at: 3, text: "after resume" })
    expect(Session.load(writer.file).filter((record) => record.type === "user").map((record) => record.text))
      .toEqual(["kept 中文 🦉", "after resume"])
  })

  it.each(["", "\n", "{\"type\":\"session\",\"vers"])("restores a missing header on resume (%j)", (torn) => {
    const cwd = "/work/repo"
    const other = Session.create(cwd)
    other.append({ type: "user", at: 1, text: "another conversation" })
    const kept = readFileSync(other.file)
    const { file } = Session.create(cwd)
    writeFileSync(file, torn)
    const writer = Session.reopen(file, cwd)
    // JSON holds no bigint, so this record cannot be written. No header is left without a record.
    expect(() => writer.append({ type: "note", at: 2, text: 1n as never })).toThrow()
    expect(readFileSync(file, "utf8")).toBe("")
    writer.append({ type: "user", at: 3, text: "first" })
    writer.append({ type: "user", at: 4, text: "second" })
    Session.reopen(file, cwd).append({ type: "user", at: 5, text: "third" })
    expect(Session.load(file)).toMatchObject([
      { type: "session", version: 1, id: expect.any(String), cwd, createdAt: expect.any(Number) },
      { type: "user", text: "first" },
      { type: "user", text: "second" },
      { type: "user", text: "third" }
    ])
    expect(readFileSync(other.file).equals(kept)).toBe(true)
  })

  it.each(["", "\n", "\n{\"type\":\"us"])("adds no header after a whole headerless record (suffix %j)", (suffix) => {
    const file = join(process.env.SMITHERS_TUI_SESSION_DIR!, "headerless.jsonl")
    writeFileSync(file, JSON.stringify({ type: "user", at: 1, text: "legacy" }) + suffix)
    Session.reopen(file, "/work/repo").append({ type: "user", at: 2, text: "after resume" })
    expect(Session.load(file)).toMatchObject([
      { type: "user", text: "legacy" },
      { type: "user", text: "after resume" }
    ])
  })

  it("repairs a large torn Unicode fragment across backward-read boundaries without changing complete bytes", () => {
    const writer = Session.create("/work/repo")
    writer.append({ type: "user", at: 1, text: "kept 中文 🦉".repeat(10_000) })
    const before = readFileSync(writer.file)
    const torn = Buffer.from("{\"type\":\"user\",\"text\":\"" + "中文 🦉".repeat(15_000))
    appendFileSync(writer.file, torn.subarray(0, torn.length - 2))
    Session.reopen(writer.file).append({ type: "name", name: "recovered" })
    expect(readFileSync(writer.file).subarray(0, before.length).equals(before)).toBe(true)
    expect(Session.load(writer.file).at(-1)).toEqual({ type: "name", name: "recovered" })
  })

  it("separates a complete final record without a newline before appending", () => {
    const writer = Session.create("/work/repo")
    writer.append({ type: "user", at: 1, text: "complete 🦉" })
    writeFileSync(writer.file, readFileSync(writer.file, "utf8").trimEnd())
    Session.reopen(writer.file).append({ type: "user", at: 2, text: "next" })
    expect(Session.load(writer.file).filter((record) => record.type === "user").map((record) => record.text))
      .toEqual(["complete 🦉", "next"])
  })

  it("refuses a record damaged before the last line with its line number", () => {
    const writer = Session.create("/work/repo")
    writer.append({ type: "user", at: 1, text: "one" })
    appendFileSync(writer.file, "{oops\n")
    writer.append({ type: "user", at: 2, text: "two" })
    expect(() => Session.load(writer.file)).toThrow(/line 3/)
  })

  it("quarantines a damaged file so the listing moves on", () => {
    const damaged = Session.create("/work/repo")
    damaged.append({ type: "user", at: 1, text: "one" })
    appendFileSync(damaged.file, "{oops\n")
    damaged.append({ type: "user", at: 2, text: "two" })
    const error = (() => {
      try {
        Session.load(damaged.file)
      } catch (error) {
        return error
      }
    })()
    expect(Session.quarantine(damaged.file, error)).toContain(".damaged")
    expect(existsSync(damaged.file)).toBe(false)
    expect(Session.list("/work/repo")).toEqual([])
  })

  /** What `read` throws, as the caller of `quarantine` catches it. */
  const quarantineCause = (read: () => unknown): unknown => {
    try {
      read()
    } catch (error) {
      return error
    }
    throw new Error("Expected the read to fail")
  }

  it("leaves a conversation in place when a read failed", () => {
    const healthy = Session.create("/work/repo")
    healthy.append({ type: "user", at: 1, text: "one" })
    const before = readFileSync(healthy.file)
    const folder = Session.directory("/work/repo")
    const unreadable = quarantineCause(() => Session.load(folder))
    const eio = Object.assign(new Error("EIO: i/o error, read"), { code: "EIO" })
    for (const error of [eio, unreadable]) {
      expect(Session.quarantine(healthy.file, error)).not.toContain("Moved to")
      expect(readFileSync(healthy.file).equals(before)).toBe(true)
      expect(existsSync(`${healthy.file}.damaged`)).toBe(false)
    }
    // A path that still cannot be read is not known to be damaged either.
    expect(Session.quarantine(folder, unreadable)).not.toContain("Moved to")
    expect(existsSync(folder)).toBe(true)
  })

  it("leaves a conversation in place when another file is the damaged one", () => {
    const healthy = Session.create("/work/repo")
    healthy.append({ type: "user", at: 1, text: "one" })
    const before = readFileSync(healthy.file)
    const other = Session.create("/work/repo")
    other.append({ type: "user", at: 1, text: "two" })
    appendFileSync(other.file, "{oops\n")
    const error = quarantineCause(() => Session.load(other.file))
    expect(error).toBeInstanceOf(Session.Corrupt)
    expect(Session.quarantine(healthy.file, error)).not.toContain("Moved to")
    expect(readFileSync(healthy.file).equals(before)).toBe(true)
    expect(existsSync(`${healthy.file}.damaged`)).toBe(false)
    expect(existsSync(other.file)).toBe(true)
  })

  it("sets aside a conversation whose records parse but do not restore, and no healthy one for that error", () => {
    const healthy = Session.create("/work/repo")
    healthy.append({ type: "user", at: 1, text: "one" })
    const malformed = Session.create("/work/repo")
    malformed.append({ type: "user", at: 1, text: "two" })
    appendFileSync(malformed.file, `${JSON.stringify({ type: "outcome", at: 2, prompt: "two" })}\n`)
    const error = quarantineCause(() => Session.restore(Session.load(malformed.file)))
    expect(Session.quarantine(healthy.file, error)).not.toContain("Moved to")
    expect(existsSync(healthy.file)).toBe(true)
    expect(Session.quarantine(malformed.file, error)).toContain(`Moved to ${basename(malformed.file)}.damaged.`)
    expect(existsSync(malformed.file)).toBe(false)
  })

  it("sets aside a conversation holding a line that is no record or lacks its required field", () => {
    for (const record of [null, { type: "tab" }, { type: "shell", at: 2, excluded: false }]) {
      const malformed = Session.create("/work/repo")
      malformed.append({ type: "user", at: 1, text: "one" })
      appendFileSync(malformed.file, `${JSON.stringify(record)}\n`)
      const error = quarantineCause(() => Session.restore(Session.load(malformed.file)))
      expect(Session.quarantine(malformed.file, error)).toContain(`Moved to ${basename(malformed.file)}.damaged.`)
      expect(existsSync(malformed.file)).toBe(false)
    }
  })

  it("leaves a conversation in place when an intact record is not supported", () => {
    const intact = Session.create("/work/repo")
    intact.append({ type: "user", at: 1, text: "one" })
    // A contribution kind this version does not know: whole, but `restore` throws on it.
    const contribution = { kind: "badge", badge: { id: "build" } }
    appendFileSync(intact.file, `${JSON.stringify({ type: "contribution", owner: "runtime:cell", contribution })}\n`)
    appendFileSync(intact.file, `${JSON.stringify({ type: "from-a-later-version", at: 2 })}\n`)
    const before = readFileSync(intact.file)
    const error = quarantineCause(() => Session.restore(Session.load(intact.file)))
    expect(Session.quarantine(intact.file, error)).not.toContain("Moved to")
    expect(readFileSync(intact.file).equals(before)).toBe(true)
    expect(existsSync(`${intact.file}.damaged`)).toBe(false)
    expect(Session.list("/work/repo")).toHaveLength(1)
  })

  it("leaves a conversation in place when a reducer throws on its intact records", () => {
    const intact = Session.create("/work/repo")
    intact.append({ type: "user", at: 1, text: "one" })
    const before = readFileSync(intact.file)
    const reducer = spyOn(Transcript, "user").mockImplementation(() => {
      throw new Error("reducer regression")
    })
    try {
      const error = quarantineCause(() => Session.restore(Session.load(intact.file)))
      expect(Session.quarantine(intact.file, error)).not.toContain("Moved to")
    } finally {
      reducer.mockRestore()
    }
    expect(readFileSync(intact.file).equals(before)).toBe(true)
    expect(existsSync(`${intact.file}.damaged`)).toBe(false)
    expect(Session.list("/work/repo")).toHaveLength(1)
  })

  it("sets a damaged file aside without replacing one set aside before", () => {
    const damaged = Session.create("/work/repo")
    damaged.append({ type: "user", at: 1, text: "one" })
    appendFileSync(damaged.file, "{oops\n")
    const content = readFileSync(damaged.file, "utf8")
    writeFileSync(`${damaged.file}.damaged`, "earlier")
    const said = Session.quarantine(damaged.file, quarantineCause(() => Session.load(damaged.file)))
    const aside = /Moved to (.+)\.$/.exec(said)![1]!
    expect(aside).not.toBe(`${basename(damaged.file)}.damaged`)
    expect(readFileSync(join(Session.directory("/work/repo"), aside), "utf8")).toBe(content)
    expect(readFileSync(`${damaged.file}.damaged`, "utf8")).toBe("earlier")
    expect(existsSync(damaged.file)).toBe(false)
    expect(Session.list("/work/repo")).toEqual([])
  })

  it("lists every other session when one holds garbage", () => {
    const good = Session.create("/work/repo")
    good.append({ type: "user", at: 1, text: "good" })
    const folder = Session.directory("/work/repo")
    writeFileSync(join(folder, "bad.jsonl"), "\u0000garbage\n{nope")
    expect(Session.list("/work/repo").map((row) => row.firstPrompt)).toContain("good")
  })

  it("keeps distinct paths whose slugs match in distinct folders", () => {
    expect(Session.directory("/tmp/foo-bar")).not.toBe(Session.directory("/tmp/foo/bar"))
    Session.create("/tmp/foo-bar").append({ type: "user", at: 1, text: "dash" })
    Session.create("/tmp/foo/bar").append({ type: "user", at: 1, text: "slash" })
    expect(Session.list("/tmp/foo-bar").map((row) => row.firstPrompt)).toEqual(["dash"])
    expect(Session.list("/tmp/foo/bar").map((row) => row.firstPrompt)).toEqual(["slash"])
  })

  it.each(["nested-project-", "项目👩🏽‍💻-"])(
    "saves long %s paths without exceeding a filesystem component",
    (part) => {
      const cwd = "/work/" + part.repeat(40) + "/repo"
      const other = cwd + "-other"
      expect(Buffer.byteLength(basename(Session.directory(cwd)))).toBeLessThanOrEqual(255)
      expect(Session.directory(cwd)).not.toBe(Session.directory(other))
      const chat = Session.create(cwd)
      chat.append({ type: "user", at: 1, text: "saved in a deep project" })
      const worker = Session.create(cwd, "worker")
      worker.append({ type: "user", at: 2, text: "worker saved too" })
      expect(Session.latest(cwd)).toBe(chat.file)
      expect(Session.list(cwd).map((row) => row.firstPrompt)).toEqual(["saved in a deep project"])
      expect(Session.load(worker.file).at(-1)).toMatchObject({ text: "worker saved too" })
      expect(Session.list(other)).toEqual([])
    }
  )

  it("still lists a session in the pre-hash folder when its header names this cwd", () => {
    const legacy = join(process.env.SMITHERS_TUI_SESSION_DIR!, "--tmp-foo-bar--")
    mkdirSync(legacy, { recursive: true })
    const line = (record: Session.Record) => JSON.stringify(record) + "\n"
    const header = (cwd: string): Session.Record => ({ type: "session", version: 1, id: cwd, cwd, createdAt: 1 })
    writeFileSync(join(legacy, "a.jsonl"), line(header("/tmp/foo-bar")) + line({ type: "user", at: 1, text: "mine" }))
    writeFileSync(join(legacy, "b.jsonl"), line(header("/tmp/foo/bar")) + line({ type: "user", at: 1, text: "other" }))
    expect(Session.list("/tmp/foo-bar").map((row) => row.firstPrompt)).toEqual(["mine"])
    expect(Session.list("/tmp/foo/bar").map((row) => row.firstPrompt)).toEqual(["other"])
  })

  it.skipIf(process.platform !== "darwin")(
    "finds an existing APFS Unicode folder whose name exceeds Linux's byte limit",
    () => {
      const cwd = "/" + "项".repeat(100)
      const oldFolder = join(
        process.env.SMITHERS_TUI_SESSION_DIR!,
        `--${cwd.slice(1)}--${createHash("sha256").update(cwd).digest("hex").slice(0, 12)}`
      )
      mkdirSync(oldFolder)
      const file = join(oldFolder, "old.jsonl")
      writeFileSync(
        file,
        JSON.stringify({ type: "session", version: 1, id: "old", cwd, createdAt: 1 }) + "\n" +
          JSON.stringify({ type: "user", at: 1, text: "before bounding" }) + "\n"
      )
      expect(Session.list(cwd).map((row) => row.firstPrompt)).toEqual(["before bounding"])
      expect(Session.latest(cwd)).toBe(file)
    }
  )

  it("writes owner-only folders and files, repairing a reopened file", () => {
    const writer = Session.create("/work/repo", "worker")
    writer.append({ type: "user", at: 1, text: "secret" })
    expect(statSync(writer.file).mode & 0o777).toBe(0o600)
    expect(statSync(Session.directory("/work/repo")).mode & 0o777).toBe(0o700)
    expect(statSync(join(Session.directory("/work/repo"), "workers")).mode & 0o777).toBe(0o700)
    const loose = join(Session.directory("/work/repo"), "loose.jsonl")
    writeFileSync(loose, "", { mode: 0o644 })
    Session.reopen(loose).append({ type: "name", name: "n" })
    expect(statSync(loose).mode & 0o777).toBe(0o600)
  })

  it("names a session from its last name record and its first prompt", () => {
    const writer = Session.create("/work/repo")
    writer.append({ type: "name", name: "first name" })
    writer.append({ type: "user", at: 1, text: "one" })
    writer.append({ type: "user", at: 2, text: "two" })
    writer.append({ type: "name", name: "second name" })
    expect(Session.list("/work/repo")).toMatchObject([{ name: "second name", firstPrompt: "one" }])
  })

  it("summarizes a session without a message by its first /flow line, else as untitled, never by its file", () => {
    const flow = (id: string, request: string): Session.Record => ({
      type: "flow-command",
      command: { id, flow: "review", argument: "", request, at: 1 }
    })
    const flows = Session.create("/work/flows")
    flows.append(flow("a", "/flow review src"))
    flows.append({ type: "flow-command-dispatched", id: "a" })
    flows.append(flow("b", "/flow review test"))
    expect(Session.list("/work/flows").map((row) => row.firstPrompt)).toEqual(["/flow review src"])
    flows.append({ type: "user", at: 2, text: "explain it" })
    expect(Session.list("/work/flows").map((row) => row.firstPrompt)).toEqual(["explain it"])
    const shell = Session.create("/work/shell")
    shell.append({ type: "flow-command-dispatched", id: "a" })
    expect(Session.list("/work/shell").map((row) => row.firstPrompt)).toEqual(["Untitled conversation"])
  })

  it("redacts a credential an older build saved in a name or first message", () => {
    const secret = "sk-ant-api03-Qx7Lm2Vb9Tz4Rk8Wp1Ns6Hd3"
    const writer = Session.create("/work/old")
    writer.append({ type: "compact", at: 1, dropped: 0 })
    // Written past the writer, which redacts.
    appendFileSync(
      writer.file,
      [{ type: "user", at: 1, text: `rotate ${secret}` }, { type: "name", name: `use ${secret}` }]
        .map((record) => JSON.stringify(record) + "\n").join("")
    )
    const [row] = Session.list("/work/old")
    expect(JSON.stringify(row)).not.toContain(secret)
    expect(row).toMatchObject({ name: "use [REDACTED_API_KEY]", firstPrompt: "rotate [REDACTED_API_KEY]" })
  })
})

describe("Session.guarded", () => {
  it("repairs a partial failed write before saving the next record", () => {
    const writer = Session.create("/work/repo")
    writer.append({ type: "user", at: 1, text: "before full disk" })
    let fail = true
    const reports: Array<Session.WriteFailed> = []
    const guarded = Session.guarded({
      file: writer.file,
      append: (record) => {
        if (fail) {
          fail = false
          appendFileSync(writer.file, "{\"type\":\"user\",\"text\":\"partial")
          throw new Error("ENOSPC: no space left on device")
        }
        writer.append(record)
      }
    }, (failure) => reports.push(failure))
    guarded.append({ type: "user", at: 2, text: "failed write" })
    guarded.append({ type: "user", at: 3, text: "after recovery" })
    expect(reports).toHaveLength(1)
    expect(Session.load(writer.file).filter((record) => record.type === "user").map((record) => record.text))
      .toEqual(["before full disk", "after recovery"])
  })

  it.each(["Second", "First"])(
    "saves a refused prompt %s before its turn's next record, not in the turn before",
    (text) => {
      const file = join(mkdtempSync(join(tmpdir(), "tui-session-")), "chat.jsonl")
      writeFileSync(file, "")
      const writer = Session.guarded(Session.reopen(file), () => {})
      const first: Session.Record = { type: "user", at: 1, text: "First" }
      const prompt: Session.Record = { type: "user", at: 3, text, by: "user" }
      const steer: Session.Record = { type: "user", at: 4, text: "Steer it", steered: true }
      const outcome: Session.Record = {
        type: "outcome",
        at: 5,
        prompt: text,
        outcome: { _tag: "failed", message: "Build broke" }
      }
      expect(writer.append(first)).toBe(true)
      chmodSync(file, 0o444)
      try {
        expect(writer.append({ type: "outcome", at: 2, prompt: "First", outcome: { _tag: "cancelled" } })).toBe(false)
        expect(writer.append(prompt)).toBe(false)
        expect(writer.append({ type: "caption", prose: "Refused with its prompt" })).toBe(false)
      } finally {
        chmodSync(file, 0o600)
      }
      expect(writer.append(steer)).toBe(true)
      expect(writer.append(outcome)).toBe(true)
      const saved = Session.load(file)
      expect(saved).toEqual([first, prompt, steer, outcome])
      expect(Session.recover(saved)).toEqual({
        records: [
          first,
          { type: "outcome", at: 3, prompt: "First", outcome: Session.interrupted },
          prompt,
          steer,
          outcome
        ]
      })
    }
  )

  const unrelatedRecords: Array<Session.Record> = [
    { type: "name", name: "Renamed later" },
    { type: "shell-start", at: 5, id: "launch", excluded: false },
    { type: "undo", at: 5, calls: ["call"], paths: ["a.ts"] }
  ]
  it.each(unrelatedRecords)(
    "never saves a refused prompt with a $type record after its outcome was refused too",
    (record) => {
      const file = join(mkdtempSync(join(tmpdir(), "tui-session-")), "chat.jsonl")
      writeFileSync(file, "")
      const reports: Array<Session.WriteFailed> = []
      const writer = Session.guarded(Session.reopen(file), (failure) => reports.push(failure))
      const settled: Array<Session.Record> = [
        { type: "user", at: 1, text: "First", by: "user" },
        { type: "outcome", at: 2, prompt: "First", outcome: { _tag: "done", answer: "Fixed" } }
      ]
      for (const each of settled) expect(writer.append(each)).toBe(true)
      chmodSync(file, 0o444)
      try {
        expect(writer.append({ type: "user", at: 3, text: "Second", by: "user" })).toBe(false)
        expect(writer.append({ type: "outcome", at: 4, prompt: "Second", outcome: { _tag: "cancelled" } })).toBe(false)
      } finally {
        chmodSync(file, 0o600)
      }
      expect(writer.append(record)).toBe(true)
      expect(Session.load(file)).toEqual([...settled, record])
      expect(writer.hasGap()).toBe(true)
      expect(reports).toHaveLength(1)
    }
  )

  /** A guarded conversation with one saved prompt, whose disk refuses every write while `full`. */
  const fillable = () => {
    const file = join(mkdtempSync(join(tmpdir(), "tui-session-")), "chat.jsonl")
    writeFileSync(file, "")
    const disk = Session.reopen(file)
    const state = { full: false }
    const writer = Session.guarded({
      file,
      append: (record) => {
        if (state.full) throw new Error("ENOSPC: no space left on device")
        disk.append(record)
      }
    }, () => {})
    const first: Session.Record = { type: "user", at: 1, text: "First" }
    expect(writer.append(first)).toBe(true)
    return { file, first, state, writer }
  }
  const launched = (id: string): Session.Record => ({ type: "shell-start", at: 2, id, excluded: false })
  const settled = (id: string): Session.Record => ({
    type: "shell",
    at: 3,
    id,
    excluded: false,
    result: { command: "npm test", output: "", exitCode: 0, cancelled: false }
  })

  it.each(["launch", "prompt"])(
    "saves a refused launch and a refused prompt in the order they came, %s first",
    (kind) => {
      const { file, first, state, writer } = fillable()
      const prompt: Session.Record = { type: "user", at: 2, text: "Second" }
      const refused = kind === "launch" ? [launched("a"), prompt] : [prompt, launched("a")]
      state.full = true
      for (const record of refused) expect(writer.append(record)).toBe(false)
      state.full = false
      expect(writer.append(settled("a"))).toBe(true)
      expect(Session.load(file)).toEqual([first, ...refused, settled("a")])
      expect(writer.hasGap()).toBe(true)
    }
  )

  it("never saves a result without its launch, and keeps only the last refused launch", () => {
    const { file, first, state, writer } = fillable()
    state.full = true
    for (const record of [launched("a"), settled("a"), launched("b")]) expect(writer.append(record)).toBe(false)
    expect(Session.load(file)).toEqual([first])
    state.full = false
    expect(writer.append(settled("b"))).toBe(true)
    const saved = Session.load(file)
    expect(saved).toEqual([first, launched("b"), settled("b")])
    expect(Session.unpaired(saved).size).toBe(0)
    expect(writer.hasGap()).toBe(true)
  })

  it.each([0, 1, 20])("saves a prompt once when its write throws %d bytes before its end", (missing) => {
    const file = join(mkdtempSync(join(tmpdir(), "tui-session-")), "chat.jsonl")
    writeFileSync(file, "")
    const disk = Session.reopen(file)
    let fail = true
    const writer = Session.guarded({
      file,
      append: (record) => {
        disk.append(record)
        if (!fail) return
        fail = false
        const written = readFileSync(file, "utf8")
        writeFileSync(file, written.slice(0, written.length - missing))
        throw new Error("EIO: i/o error")
      }
    }, () => {})
    const prompt: Session.Record = { type: "user", at: 1, text: "Fix it" }
    const outcome: Session.Record = { type: "outcome", at: 2, prompt: "Fix it", outcome: { _tag: "cancelled" } }
    expect(writer.append(prompt)).toBe(false)
    expect(writer.append(outcome)).toBe(true)
    expect(Session.load(file)).toEqual([prompt, outcome])
  })

  const contextRecords: Array<Session.Record> = [
    { type: "user", at: 1, text: "refused" },
    { type: "outcome", at: 1, prompt: "refused", outcome: { _tag: "done", answer: "refused" } },
    { type: "shell-start", at: 1, id: "launch", excluded: false },
    {
      type: "shell",
      at: 1,
      result: { command: "ls", output: "", exitCode: 0, cancelled: false },
      excluded: false
    },
    { type: "undo", at: 1, calls: ["call"], paths: ["a.ts"] }
  ]
  it.each(contextRecords)("keeps a gap after a refused $type record until the file is reopened", (record) => {
    const file = join(mkdtempSync(join(tmpdir(), "tui-session-")), "chat.jsonl")
    writeFileSync(file, "")
    const writer = Session.guarded(Session.reopen(file), () => {})
    // The first write restores the file's mode, so it must come before the file is made read-only.
    expect(writer.append({ type: "note", at: 0, text: "saved first" })).toBe(true)
    chmodSync(file, 0o444)
    try {
      expect(writer.append(record)).toBe(false)
    } finally {
      chmodSync(file, 0o600)
    }
    expect(writer.append({ type: "user", at: 2, text: "saved again" })).toBe(true)
    expect(writer.hasGap()).toBe(true)
    expect(Session.guarded(Session.reopen(file), () => {}).hasGap()).toBe(false)
  })

  it("has no gap after a refused note or compact, and a compact can be saved again", () => {
    const file = join(mkdtempSync(join(tmpdir(), "tui-session-")), "chat.jsonl")
    writeFileSync(file, "")
    const writer = Session.guarded(Session.reopen(file), () => {})
    // The first write restores the file's mode, so it must come before the file is made read-only.
    expect(writer.append({ type: "note", at: 0, text: "saved first" })).toBe(true)
    chmodSync(file, 0o444)
    try {
      expect(writer.append({ type: "note", at: 1, text: "refused" })).toBe(false)
      expect(writer.append({ type: "compact", at: 2, dropped: 1 })).toBe(false)
    } finally {
      chmodSync(file, 0o600)
    }
    expect(writer.hasGap()).toBe(false)
    expect(writer.append({ type: "compact", at: 3, dropped: 1 })).toBe(true)
    expect(Session.load(file)).toEqual([
      { type: "note", at: 0, text: "saved first" },
      { type: "compact", at: 3, dropped: 1 }
    ])
  })

  it.each(["before", "after"])(
    "counts a whole compact as saved when its write throws %s the newline, and keeps it once",
    (when) => {
      const file = join(mkdtempSync(join(tmpdir(), "tui-session-")), "chat.jsonl")
      const first: Session.Record = { type: "user", at: 1, text: "older file without a final newline" }
      const compact: Session.Record = { type: "compact", at: 2, dropped: 1 }
      const next: Session.Record = { type: "compact", at: 3, dropped: 2 }
      const last: Session.Record = { type: "note", at: 4, text: "reopened" }
      writeFileSync(file, JSON.stringify(first))
      const disk = Session.reopen(file)
      let fail = true
      const reports: Array<Session.WriteFailed> = []
      const writer = Session.guarded({
        file,
        append: (record) => {
          disk.append(record)
          if (!fail) return
          fail = false
          if (when === "before") writeFileSync(file, readFileSync(file, "utf8").trimEnd())
          throw new Error("EIO: i/o error")
        }
      }, (failure) => reports.push(failure))

      expect(writer.append(compact)).toBe(true)
      expect(writer.hasGap()).toBe(false)
      expect(reports).toEqual([])
      expect(Session.load(file)).toEqual([first, compact])
      expect(writer.append(next)).toBe(true)
      Session.reopen(file).append(last)
      expect(Session.load(file)).toEqual([first, compact, next, last])
    }
  )

  it("refuses a compact torn partway without a gap, and saves only its retry", () => {
    const file = join(mkdtempSync(join(tmpdir(), "tui-session-")), "chat.jsonl")
    const first: Session.Record = { type: "user", at: 1, text: "kept" }
    const retry: Session.Record = { type: "compact", at: 3, dropped: 1 }
    writeFileSync(file, JSON.stringify(first) + "\n")
    const disk = Session.reopen(file)
    let fail = true
    const reports: Array<Session.WriteFailed> = []
    const writer = Session.guarded({
      file,
      append: (record) => {
        if (!fail) return disk.append(record)
        fail = false
        appendFileSync(file, `{"type":"compact","at":2`)
        throw new Error("ENOSPC: no space left on device")
      }
    }, (failure) => reports.push(failure))

    expect(writer.append({ type: "compact", at: 2, dropped: 1 })).toBe(false)
    expect(writer.hasGap()).toBe(false)
    expect(reports).toHaveLength(1)
    expect(writer.append(retry)).toBe(true)
    expect(Session.load(file)).toEqual([first, retry])
  })

  it("keeps a gap when a failed compact cannot be read back", () => {
    const file = join(mkdtempSync(join(tmpdir(), "tui-session-")), "chat.jsonl")
    const compact: Session.Record = { type: "compact", at: 1, dropped: 1 }
    const next: Session.Record = { type: "user", at: 2, text: "saved again" }
    writeFileSync(file, "")
    const disk = Session.reopen(file)
    let fail = true
    const writer = Session.guarded({
      file,
      append: (record) => {
        disk.append(record)
        if (!fail) return
        fail = false
        chmodSync(file, 0o000)
        throw new Error("EIO: i/o error")
      }
    }, () => {})
    try {
      expect(writer.append(compact)).toBe(false)
    } finally {
      chmodSync(file, 0o600)
    }
    expect(writer.hasGap()).toBe(true)
    expect(writer.append(next)).toBe(true)
    expect(writer.hasGap()).toBe(true)
    expect(Session.load(file)).toEqual([compact, next])
  })

  it("never takes an earlier identical compact for a refused one", () => {
    const file = join(mkdtempSync(join(tmpdir(), "tui-session-")), "chat.jsonl")
    const compact: Session.Record = { type: "compact", at: 1, dropped: 1 }
    writeFileSync(file, "")
    const writer = Session.guarded(Session.reopen(file), () => {})
    expect(writer.append(compact)).toBe(true)
    chmodSync(file, 0o444)
    try {
      // The first is refused by its write, the second by the repair before it.
      expect(writer.append(compact)).toBe(false)
      expect(writer.append(compact)).toBe(false)
    } finally {
      chmodSync(file, 0o600)
    }
    expect(writer.hasGap()).toBe(false)
    expect(Session.load(file)).toEqual([compact])
    expect(writer.append(compact)).toBe(true)
    expect(Session.load(file)).toEqual([compact, compact])
  })

  it.each([true, false])(
    "tells whether a compact landed (%s) after an identical one and an older file's torn record",
    (whole) => {
      const file = join(mkdtempSync(join(tmpdir(), "tui-session-")), "chat.jsonl")
      const compact: Session.Record = { type: "compact", at: 1, dropped: 1 }
      const earlier = JSON.stringify(compact) + "\n"
      writeFileSync(file, `${earlier}{"type":"note","at":1,"text":"${"torn ".repeat(40)}`)
      const disk = Session.reopen(file)
      const writer = Session.guarded({
        file,
        append: (record) => {
          disk.append(record)
          if (!whole) writeFileSync(file, earlier)
          throw new Error("EIO: i/o error")
        }
      }, () => {})
      expect(writer.append(compact)).toBe(whole)
      expect(writer.hasGap()).toBe(false)
      expect(Session.load(file)).toEqual(whole ? [compact, compact] : [compact])
    }
  )

  it.each([0, 1])("saves a refused prompt identical to the last saved one, after %d other refusals", (refusals) => {
    const file = join(mkdtempSync(join(tmpdir(), "tui-session-")), "chat.jsonl")
    const prompt: Session.Record = { type: "user", at: 1, text: "Again" }
    const outcome: Session.Record = { type: "outcome", at: 2, prompt: "Again", outcome: { _tag: "cancelled" } }
    writeFileSync(file, "")
    const writer = Session.guarded(Session.reopen(file), () => {})
    expect(writer.append(prompt)).toBe(true)
    chmodSync(file, 0o444)
    try {
      if (refusals > 0) expect(writer.append(outcome)).toBe(false)
      expect(writer.append(prompt)).toBe(false)
    } finally {
      chmodSync(file, 0o600)
    }
    expect(writer.append(outcome)).toBe(true)
    expect(Session.load(file)).toEqual([prompt, prompt, outcome])
  })

  it("saves a new file's first prompt once when its write throws after creating the file", () => {
    const disk = Session.create("/work/first-throws")
    const prompt: Session.Record = { type: "user", at: 1, text: "Fix it" }
    const outcome: Session.Record = { type: "outcome", at: 2, prompt: "Fix it", outcome: { _tag: "cancelled" } }
    let fail = true
    const writer = Session.guarded({
      file: disk.file,
      append: (record) => {
        disk.append(record)
        if (!fail) return
        fail = false
        throw new Error("EIO: i/o error")
      }
    }, () => {})
    expect(writer.append(prompt)).toBe(false)
    expect(writer.append(outcome)).toBe(true)
    expect(Session.load(disk.file).slice(1)).toEqual([prompt, outcome])
  })

  it("reports the first refused write of each run of failures instead of throwing, and keeps saving once the disk accepts again", () => {
    const file = join(mkdtempSync(join(tmpdir(), "tui-session-")), "chat.jsonl")
    writeFileSync(file, "")
    const reports: Array<Session.WriteFailed> = []
    const writer = Session.guarded(Session.reopen(file), (failure) => reports.push(failure))
    const record = (text: string): Session.Record => ({ type: "user", at: 1, text })

    writer.append(record("saved"))
    chmodSync(file, 0o444)
    expect(() => writer.append(record("refused"))).not.toThrow()
    writer.append(record("refused again"))
    expect(reports).toEqual([{ _tag: "SessionWriteFailed", file, message: expect.stringContaining("EACCES") }])

    chmodSync(file, 0o600)
    writer.append(record("saved again"))
    chmodSync(file, 0o444)
    writer.append(record("refused after recovery"))
    expect(reports).toHaveLength(2)
    expect(Session.load(file).map((each) => (each.type === "user" ? each.text : each.type))).toEqual([
      "saved",
      "saved again"
    ])
  })
})

describe("credentials in a saved session", () => {
  const key = "sk-ant-api03-Qx7Lm2Vb9Tz4Rk8Wp1Ns6Hd3"
  const pat = "ghp_R4nD0mT0k3nV4lu3F0rT3st1ngPurp0s3s12"
  const pem =
    "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQ\n-----END OPENSSH PRIVATE KEY-----"
  const identity = { session: "tui-1-0", frame: 1, cell: "c", ordinal: 0, declaration: "d", layers: [] }
  const records: ReadonlyArray<Session.Record> = [
    { type: "user", at: 1, text: "why does auth fail" },
    {
      type: "shell",
      at: 2,
      excluded: false,
      result: {
        command: "cat ~/.config/gh/hosts.yml",
        output: `github.com:\n  oauth_token: ${pat}\n`,
        exitCode: 0,
        cancelled: false
      }
    },
    {
      type: "event",
      at: 3,
      event: {
        _tag: "cell-call-started",
        call: { flowName: "read", input: { path: "~/.ssh/id_ed25519" }, identity }
      } as never
    },
    {
      type: "event",
      at: 4,
      event: {
        _tag: "cell-call-settled",
        flowName: "read",
        identity,
        result: { outcome: "success", value: { content: pem } }
      } as never
    },
    { type: "event", at: 5, event: { _tag: "cell-printed", cell: "c", text: `ANTHROPIC_API_KEY=${key}\n` } as never },
    {
      type: "outcome",
      at: 6,
      prompt: "why does auth fail",
      outcome: { _tag: "done", answer: `Your token ${pat} is expired.` }
    }
  ]

  for (const kind of ["chat", "worker"] as const) {
    it(`a ${kind} file holds no credential the shell or a harness call surfaced, and still restores`, () => {
      const writer = Session.create(mkdtempSync(join(tmpdir(), "tui-cwd-")), kind)
      for (const record of records) writer.append(record)

      const saved = readFileSync(writer.file, "utf8")
      for (const secret of [key, pat, "b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQ"]) expect(saved).not.toContain(secret)

      const restored = Session.restore(Session.load(writer.file))
      expect(restored.prompts).toEqual(["why does auth fail", "!cat ~/.config/gh/hosts.yml"])
      const shell = restored.transcript.items.find((item) => item.kind === "shell")
      expect(shell).toMatchObject({ output: "github.com:\n  oauth_token: [REDACTED]\n" })
      expect(restored.entries).toContainEqual({
        kind: "exchange",
        user: "why does auth fail",
        answer: "Your token [REDACTED] is expired."
      })
    })
  }

  it("a session file holds no quoted multi-word or inspect-split credential", () => {
    const secret = "ZqSynthetic7Secret4Value9"
    const writer = Session.create(mkdtempSync(join(tmpdir(), "tui-cwd-")), "chat")
    writer.append({ type: "user", at: 1, text: `connect failed: password: 'correct horse ${secret}'` })
    writer.append({ type: "user", at: 2, text: inspect({ privateKey: `${secret}\n`.repeat(8) }) })
    const saved = readFileSync(writer.file, "utf8")
    expect(saved).toContain("[REDACTED")
    expect(saved).not.toContain(secret)
    expect(saved).not.toContain("horse")
  })

  it("a fork of a session saved before redaction copies no credential either", () => {
    const cwd = mkdtempSync(join(tmpdir(), "tui-cwd-"))
    const source = join(mkdtempSync(join(tmpdir(), "tui-old-")), "old.jsonl")
    writeFileSync(
      source,
      [...records, { type: "user", at: 7, text: "next" }].map((record) => JSON.stringify(record)).join("\n") + "\n"
    )
    const [turn] = Session.turns(Session.load(source))
    const forked = Session.fork(source, cwd, turn!)
    if (forked._tag !== "Forked") throw new Error(forked._tag)
    const saved = readFileSync(forked.writer.file, "utf8")
    for (const secret of [key, pat]) expect(saved).not.toContain(secret)
  })

  it("saves a !cmd launch without its text and pairs its redacted result by an id no rule rewrites", () => {
    const writer = Session.create(mkdtempSync(join(tmpdir(), "tui-cwd-")))
    const id = "9b2f6a0e-4c1d-4e8a-9f3b-2d7c5e1a8b64"
    writer.append({ type: "shell-start", at: 1, id, excluded: false })
    writer.append({
      type: "shell",
      at: 2,
      id,
      excluded: false,
      result: { command: `echo ${pat}`, output: `${pat}\n`, exitCode: 0, cancelled: false }
    })
    const [, launch, result] = readFileSync(writer.file, "utf8").trimEnd().split("\n")
    expect(JSON.parse(launch!)).toEqual({ type: "shell-start", at: 1, id, excluded: false })
    expect(result).not.toContain(pat)
    expect(JSON.parse(result!)).toMatchObject({ id, result: { command: "echo [REDACTED]" } })
    expect(Session.restore(Session.load(writer.file)).transcript.items).toEqual([
      expect.objectContaining({
        kind: "shell",
        at: 1,
        command: "echo [REDACTED]",
        result: expect.objectContaining({ exitCode: 0 })
      })
    ])
  })

  it("redacts what the TUI re-executes and marks it, so a restore never relaunches a placeholder", () => {
    const writer = Session.create(mkdtempSync(join(tmpdir(), "tui-cwd-")))
    const patch: Session.Record = {
      type: "patch",
      receipt: {
        call: "[]",
        patches: [{ path: ".env", patch: `-ANTHROPIC_API_KEY=${key}\n+ANTHROPIC_API_KEY=rotated\n` }]
      }
    }
    const flow: Extract<Session.Record, { type: "flow" }> = {
      type: "flow",
      run: {
        id: "r",
        flow: "deploy",
        by: "user",
        input: { token: pat, message: pat },
        requested: JSON.stringify({ token: pat }),
        status: "failed",
        startedAt: 1,
        message: `401 for ${pat}`
      }
    }
    const tab: Extract<Session.Record, { type: "tab" }> = {
      type: "tab",
      tab: {
        id: "t",
        title: "Rotate",
        prompt: `rotate ${pat}`,
        seat: "s",
        file: "/w.jsonl",
        depth: 1,
        status: "done",
        startedAt: 1,
        answer: `new token ${pat}`
      }
    }
    const monitor: Extract<Session.Record, { type: "monitor" }> = {
      type: "monitor",
      monitor: {
        id: "m",
        title: "Token",
        watch: "the token changes",
        source: { kind: "shell", command: `curl -H 'Authorization: Bearer ${pat}' https://example.com` },
        trigger: { kind: "interval", seconds: 60 },
        status: "active",
        seen: `token=${pat}`,
        updates: 0,
        createdAt: 1
      }
    }
    const queued: Session.Record = { type: "queued", at: 2, prompt: { id: "q", text: `use ${pat}`, scope: "chat" } }
    const command: Session.Record = {
      type: "flow-command",
      command: { id: "c", flow: "deploy", argument: pat, request: `/deploy ${pat}`, at: 3 }
    }
    const running = { ...flow, run: { ...flow.run, id: "r2", status: "running" as const } }
    for (const record of [patch, flow, tab, monitor, queued, command, running]) writer.append(record)
    const raw = readFileSync(writer.file, "utf8")
    for (const secret of [key, pat]) expect(raw).not.toContain(secret)
    expect(Session.load(writer.file).slice(1)).toEqual([
      {
        ...patch,
        receipt: {
          call: "[]",
          patches: [{
            path: ".env",
            patch: "-ANTHROPIC_API_KEY=[REDACTED]\n+ANTHROPIC_API_KEY=[REDACTED]\n",
            redacted: true
          }]
        }
      },
      {
        ...flow,
        redacted: true,
        run: {
          ...flow.run,
          input: { token: "[REDACTED]", message: "[REDACTED]" },
          requested: JSON.stringify({ token: "[REDACTED]" }),
          message: "401 for [REDACTED]"
        }
      },
      { ...tab, redacted: true, tab: { ...tab.tab, prompt: "rotate [REDACTED]", answer: "new token [REDACTED]" } },
      {
        ...monitor,
        redacted: true,
        monitor: {
          ...monitor.monitor,
          source: { kind: "shell", command: "curl -H 'Authorization: Bearer [REDACTED_TOKEN]' https://example.com" },
          seen: "token=[REDACTED]"
        }
      },
      { type: "queued", at: 2, prompt: { id: "q", text: "use [REDACTED]", scope: "chat" } },
      {
        type: "flow-command",
        redacted: true,
        command: { id: "c", flow: "deploy", argument: "[REDACTED]", request: "/deploy [REDACTED]", at: 3 }
      },
      {
        ...running,
        redacted: true,
        run: {
          ...running.run,
          input: { token: "[REDACTED]", message: "[REDACTED]" },
          requested: JSON.stringify({ token: "[REDACTED]" }),
          message: "401 for [REDACTED]"
        }
      }
    ])

    const restored = Session.restore(Session.load(writer.file))
    // No placeholder relaunches: the monitor stops, the command never dispatches, an unsettled run fails.
    expect(restored.monitors.map((each) => each.status)).toEqual(["stopped"])
    expect(restored.flowCommands).toEqual([])
    expect(restored.flows.map((run) => [run.id, run.status, run.redacted])).toEqual([
      ["r", "failed", true],
      ["r2", "failed", true]
    ])
    expect(restored.flows.find((run) => run.id === "r2")?.message).toBe(Session.notResumed)
    expect(restored.flows.every((run) => !Flows.actions(run).retry)).toBe(true)
  })

  // R2-Fable-D4-001: the tab record carries the chat's history and the relaunch's operands.
  it("redacts every text field of a tab record, and a tab whose relaunch bytes changed restores inert", () => {
    const base = {
      seat: "s",
      file: "/w.jsonl",
      depth: 1,
      startedAt: 1
    }
    const tab = (id: string, fields: Partial<Extract<Session.Record, { type: "tab" }>["tab"]>): Session.Record => ({
      type: "tab",
      tab: { ...base, id, title: "Check auth", prompt: "check auth", status: "running", ...fields }
    })
    const writer = Session.create(mkdtempSync(join(tmpdir(), "tui-cwd-")))
    const records = [
      tab("history", {
        history: [{ kind: "exchange", user: "why does auth fail", answer: `Your token ${pat} is expired.` }, {
          kind: "shell",
          text: `GH_TOKEN=${pat}`
        }]
      }),
      tab("answered", { answered: [["opus", `rotate ${pat}`]] }),
      tab("harness", { harness: { vendor: "claude", session: "v-1", prompt: `use ${pat}` } }),
      // Shown text only: nothing a relaunch sends changed, so the tab still resumes.
      tab("shown", {
        title: `Rotate ${pat}`,
        description: `Rotates ${pat}`,
        detail: `waiting on ${pat}`,
        failure: { headline: `401 for ${pat}` } as never
      }),
      tab("plain", {
        history: [{ kind: "exchange", user: "hello", answer: "hi" }],
        answered: [["opus", "fine"]],
        harness: { vendor: "codex", prompt: "continue" }
      }),
      tab("settled", { status: "done", history: [{ kind: "exchange", user: "q", answer: pat }] })
    ]
    for (const record of records) writer.append(record)
    const flow: Session.Record = {
      type: "flow",
      run: {
        id: "r",
        flow: "deploy",
        by: "user",
        input: {},
        requested: "{}",
        status: "failed",
        startedAt: 1,
        failure: `Refused ${pat}`
      }
    }
    writer.append(flow)

    const raw = readFileSync(writer.file, "utf8")
    expect(raw).not.toContain(pat)
    const loaded = Session.load(writer.file).slice(1)
    const saved = (id: string) =>
      loaded.flatMap((record) => record.type === "tab" && record.tab.id === id ? [record] : [])[0]!
    expect(saved("history").tab.history).toEqual([
      { kind: "exchange", user: "why does auth fail", answer: "Your token [REDACTED] is expired." },
      { kind: "shell", text: "GH_TOKEN=[REDACTED]" }
    ])
    expect(saved("answered").tab.answered).toEqual([["opus", "rotate [REDACTED]"]])
    expect(saved("harness").tab.harness).toEqual({ vendor: "claude", session: "v-1", prompt: "use [REDACTED]" })
    expect(saved("shown").tab).toMatchObject({
      title: "Rotate [REDACTED]",
      description: "Rotates [REDACTED]",
      detail: "waiting on [REDACTED]",
      failure: { headline: "401 for [REDACTED]" }
    })
    expect(loaded.flatMap((record) => record.type === "tab" ? [[record.tab.id, record.redacted]] : [])).toEqual([
      ["history", true],
      ["answered", true],
      ["harness", true],
      ["shown", undefined],
      ["plain", undefined],
      ["settled", true]
    ])
    expect(loaded.at(-1)).toMatchObject({ run: { failure: "Refused [REDACTED]" } })

    const restored = Session.restore(loaded)
    expect(restored.workspace.tabs.map((each) => [each.id, each.status, each.message])).toEqual([
      ["history", "failed", Session.notResumed],
      ["answered", "failed", Session.notResumed],
      ["harness", "failed", Session.notResumed],
      ["shown", "running", undefined],
      ["plain", "running", undefined],
      ["settled", "done", undefined]
    ])
    // The untouched tab is the record that was appended, byte for byte.
    expect(saved("plain")).toEqual(records[4] as never)
  })

  // R2-Astra-D4-003: an action's operands are free text an agent wrote; the journal never holds a credential in one.
  describe("executable panel actions", () => {
    const bearer = `curl -H 'Authorization: Bearer ${pat}' https://api.example.test`
    const nested = { kind: "flow", flow: "deploy", input: { env: { headers: [{ authorization: pat }] } } } as const
    const ordinary = { kind: "flow", flow: "open", input: { path: "docs/plain/README.md" } } as const
    const panel: Panels.Panel = {
      id: "ops",
      title: `Title ${pat}`,
      summary: `Summary ${pat}`,
      rows: [
        { id: "prompted", label: "Ask", details: [], action: { label: "Ask", prompt: bearer } },
        {
          id: "nested",
          label: `Row ${pat}`,
          details: [{ kind: "text", text: `detail ${pat}` }],
          action: { label: "Deploy", action: nested }
        },
        {
          id: "agent",
          label: "Agent",
          details: [],
          action: { label: "Go", action: { kind: "agent", agent: "fix", prompt: bearer } }
        },
        {
          id: "plain-prompt",
          label: "Plain",
          details: [],
          action: { label: `Ask ${pat}`, prompt: "explain the plan" }
        },
        { id: "plain-flow", label: "Open", details: [], action: { label: "Open", action: ordinary } },
        { id: "control", label: "docs/plain/README.md", details: [] }
      ]
    }
    type Contributed = Extract<Session.Record, { type: "contribution" }>
    const contribution = (contribution: Contributed["contribution"]): Contributed => ({
      type: "contribution",
      owner: "runtime:chat",
      contribution
    })
    const records: ReadonlyArray<Session.Record> = [
      { type: "panel", panel },
      { type: "card", at: 1, panel: { ...panel, id: "card" } },
      contribution({
        kind: "status",
        status: { id: "ci", text: `CI ${pat}`, action: { kind: "prompt", prompt: bearer } }
      }),
      contribution({ kind: "status", status: { id: "docs", text: "Docs", action: ordinary } }),
      contribution({ kind: "key", key: { id: "deploy", key: "alt+d", label: "Deploy", action: nested } }),
      contribution({ kind: "key", key: { id: "open", key: "alt+o", label: `Open ${pat}`, action: ordinary } }),
      // A clean key replaced by one that held a credential: neither is restored as runnable.
      contribution({ kind: "key", key: { id: "swap", key: "alt+s", label: "Swap", action: ordinary } }),
      contribution({ kind: "key", key: { id: "swap", key: "alt+s", label: "Swap", action: nested } }),
      { type: "user", at: 2, text: "next" }
    ]

    /** What pressing `a` on each restored row does. */
    const pressed = (restored: Panels.Panel) =>
      restored.rows.map((_, selected) => {
        const calls: Array<unknown> = []
        Dispatch.panelKey(
          new KeyEvent({
            name: "a",
            sequence: "a",
            raw: "a",
            ctrl: false,
            meta: false,
            option: false,
            shift: false,
            number: false,
            eventType: "press",
            source: "raw"
          }),
          restored,
          {
            surface: `ui:${restored.id}`,
            navigation: { ...Panels.initial(), selected },
            worker: undefined,
            flow: { retry: false, continue: false, stop: false }
          },
          {
            close: () => calls.push("close"),
            release: () => calls.push("release"),
            retryRun: () => calls.push("retry"),
            continueRun: () => calls.push("continue"),
            cancelRun: () => calls.push("cancel"),
            fillRun: () => calls.push("fill"),
            undo: () => calls.push("undo"),
            scroll: () => calls.push("scroll"),
            navigate: () => calls.push("navigate"),
            send: (prompt) => calls.push(["send", prompt]),
            perform: (action) => calls.push(["perform", action])
          }
        )
        return calls
      })

    const check = (file: string) => {
      const raw = readFileSync(file, "utf8")
      expect(raw).not.toContain(pat)
      expect(raw).not.toContain("Bearer ghp_")
      const restored = Session.restore(Session.load(file))
      expect(restored.workspace.panels.map((each) => each.id)).toEqual(["ops", "card"])
      for (const each of restored.workspace.panels) {
        expect(Panels.decode(each)).toEqual(each)
        expect(each.title).toBe("Title [REDACTED]")
        // The three actions that held the credential are gone and say why; the row stays.
        for (const row of each.rows.slice(0, 3)) {
          expect(row.action).toBeUndefined()
          expect(row.details.at(-1)).toEqual({ kind: "text", text: Session.inertAction })
        }
        expect(each.rows[1]).toMatchObject({ label: "Row [REDACTED]", details: [{ text: "detail [REDACTED]" }, {}] })
        expect(pressed(each)).toEqual([
          [],
          [],
          [],
          ["release", ["send", "explain the plan"]],
          [["perform", ordinary]],
          []
        ])
        expect(each.rows[3]!.action).toEqual({ label: "Ask [REDACTED]", prompt: "explain the plan" })
        expect(each.rows[5]).toEqual(panel.rows[5]!)
      }
      // The credentialed status item is shown and does nothing; the credentialed keys are not bound.
      expect(restored.contributions.map(({ contribution }) => contribution)).toEqual([
        { kind: "status", status: { id: "ci", text: "CI [REDACTED]" } },
        { kind: "status", status: { id: "docs", text: "Docs", action: ordinary } },
        { kind: "key", key: { id: "open", key: "alt+o", label: "Open [REDACTED]", action: ordinary } }
      ])
    }

    it("removes credentialed nested property names from executable actions and saved runs", () => {
      const input = { env: [{ headers: { [pat]: "ordinary" } }] }
      const action = { ...ordinary, input }
      const writer = Session.create(mkdtempSync(join(tmpdir(), "tui-cwd-")))
      writer.append({
        type: "panel",
        panel: {
          ...panel,
          rows: [
            { id: "unsafe", label: "Deploy", details: [], action: { label: "Run", action } },
            panel.rows[4]!
          ]
        }
      })
      writer.append({
        type: "flow",
        run: { id: "r", flow: "open", by: "user", input, requested: "open", status: "requested", startedAt: 1 }
      })
      writer.append({ type: "user", at: 2, text: "next" })
      const [turn] = Session.turns(Session.load(writer.file))
      const fork = Session.fork(writer.file, mkdtempSync(join(tmpdir(), "tui-cwd-")), turn!)
      if (fork._tag !== "Forked") throw new Error(fork._tag)
      for (const file of [writer.file, fork.writer.file]) {
        expect(readFileSync(file, "utf8")).not.toContain(pat)
        const restored = Session.restore(Session.load(file))
        expect(pressed(restored.workspace.panels[0]!)).toEqual([[], [["perform", ordinary]]])
        expect(restored.flows[0]).toMatchObject({
          status: "failed",
          redacted: true,
          input: { env: [{ headers: { "[REDACTED]": "ordinary" } }] }
        })
      }
    })

    it("holds no credential from a prompt or a nested flow input, and restores only the untouched actions", () => {
      const writer = Session.create(mkdtempSync(join(tmpdir(), "tui-cwd-")))
      for (const record of records) writer.append(record)
      check(writer.file)
      const loaded = Session.load(writer.file)
      const [turn] = Session.turns(loaded)
      const forked = Session.fork(writer.file, mkdtempSync(join(tmpdir(), "tui-cwd-")), turn!)
      if (forked._tag !== "Forked") throw new Error(forked._tag)
      check(forked.writer.file)
    })

    it("a fork of a session saved before actions were scrubbed copies no credential and no runnable placeholder", () => {
      const source = join(mkdtempSync(join(tmpdir(), "tui-old-")), "old.jsonl")
      writeFileSync(source, records.map((record) => JSON.stringify(record)).join("\n") + "\n")
      expect(readFileSync(source, "utf8")).toContain(pat)
      const [turn] = Session.turns(Session.load(source))
      const forked = Session.fork(source, mkdtempSync(join(tmpdir(), "tui-cwd-")), turn!)
      if (forked._tag !== "Forked") throw new Error(forked._tag)
      check(forked.writer.file)
    })

    it("keeps an action redaction leaves alone byte for byte, with no note (#2645)", () => {
      const writer = Session.create(mkdtempSync(join(tmpdir(), "tui-cwd-")))
      const record: Session.Record = {
        type: "panel",
        panel: { ...panel, title: "T", summary: "S", rows: panel.rows.slice(3) }
      }
      writer.append(record)
      writer.append(records[3]!)
      writer.append(records[5]!)
      const restored = Session.restore(Session.load(writer.file))
      expect(restored.workspace.panels[0]!.rows.map((row) => row.action)).toEqual([
        { label: "Ask [REDACTED]", prompt: "explain the plan" },
        { label: "Open", action: ordinary },
        undefined
      ])
      expect(restored.workspace.panels[0]!.rows.every((row) => row.details.length === 0)).toBe(true)
      expect(restored.contributions).toHaveLength(2)
    })

    it("a row already holding every detail it may loses its action without growing past the limit", () => {
      const full = Array.from(
        { length: Panels.maxDetails },
        (_, index) => ({ kind: "text" as const, text: `d${index}` })
      )
      const row = Panels.inert({ ...panel.rows[0]!, details: full }, Session.inertAction)
      expect(row.action).toBeUndefined()
      expect(row.details).toEqual(full)
    })
  })
})

const plan = {
  id: "release",
  title: "Release plan",
  summary: "Two steps left.",
  rows: [{ id: "tag", label: "Tag", details: [{ kind: "text" as const, text: "v1.0.0" }] }]
}

it("restores cards in place, runtime status and keys, and a worker's card placement", () => {
  const records: Session.Record[] = [
    { type: "user", at: 1, text: "Plan the release" },
    { type: "card", at: 2, panel: plan },
    {
      type: "contribution",
      owner: "runtime:chat",
      contribution: { kind: "status", status: { id: "ci", text: "CI ◌" } }
    },
    { type: "card", at: 3, panel: { ...plan, summary: "One step left." } },
    {
      type: "contribution",
      owner: "runtime:chat",
      contribution: { kind: "status", status: { id: "ci", text: "CI ✓" } }
    },
    {
      type: "contribution",
      owner: "runtime:fix",
      contribution: {
        kind: "key",
        key: { id: "fix/rerun", key: "alt+c", label: "Rerun", action: { kind: "prompt", prompt: "Rerun" } }
      }
    },
    { type: "panel", panel: { ...plan, id: "fix/plan" }, placement: "card" }
  ]
  const restored = Session.restore(records)
  const cards = restored.transcript.items.filter((item) => item.kind === "card")
  expect(cards).toHaveLength(1)
  expect(cards[0]).toMatchObject({ panel: { summary: "One step left." } })
  expect(restored.workspace.panels.map((panel) => panel.id)).toEqual(["release", "fix/plan"])
  expect(restored.workspace.cards).toEqual(["release", "fix/plan"])
  expect(restored.contributions).toEqual([
    { owner: "runtime:chat", contribution: { kind: "status", status: { id: "ci", text: "CI ✓" } } },
    {
      owner: "runtime:fix",
      contribution: (records[5] as Extract<Session.Record, { type: "contribution" }>).contribution
    }
  ])
})

it("stores model-call timing without duplicating the prompt and conversation", () => {
  for (const kind of ["chat", "worker"] as const) {
    const writer = Session.create("/work/private", kind)
    for (let frame = 0; frame < 20; frame++) {
      writer.append({
        type: "event",
        at: frame,
        event: {
          _tag: "model-requested",
          seat: "test",
          scope: "root",
          frame,
          request: { system: "private instruction".repeat(1000), messages: ["conversation".repeat(frame * 1000)] }
        } as never
      })
    }
    const saved = readFileSync(writer.file, "utf8")
    expect(saved.includes("private instruction")).toBe(false)
    expect(saved.includes("conversation")).toBe(false)
    expect(saved.length).toBeLessThan(8000)
    expect(
      Session.restore(Session.load(writer.file)).transcript.activity?.records.filter((r) =>
        r.kind === "control.agent.model-requested"
      )
    ).toHaveLength(20)
    expect(statSync(writer.file).mode & 0o777).toBe(0o600)
    expect(statSync(Session.directory("/work/private")).mode & 0o777).toBe(0o700)
  }
})

describe("a shell command's launch", () => {
  it("settles its result in the row the launch placed, keeping that turn after a next task entered while it ran", () => {
    const writer = Session.create("/work/shell")
    const passed = { command: "npm test", output: "12 passed", exitCode: 0, cancelled: false }
    const hidden = { command: "cat .env", output: "", exitCode: 0, cancelled: false }
    const lint = { command: "npm run lint", output: "clean", exitCode: 0, cancelled: false }
    writer.append({ type: "user", at: 1, text: "fix add" })
    writer.append({ type: "shell-start", at: 2, id: "passed", excluded: false })
    writer.append({ type: "user", at: 3, text: "next task" })
    writer.append({ type: "shell", at: 4, id: "passed", excluded: false, result: passed })
    writer.append({ type: "shell-start", at: 5, id: "hidden", excluded: true })
    writer.append({ type: "shell", at: 6, id: "hidden", excluded: true, result: hidden })
    // A result from before launches were saved stays where it was written.
    writer.append({ type: "shell", at: 7, excluded: false, result: lint })
    const restored = Session.restore(Session.load(writer.file))
    expect(restored.transcript.items.map((item) => [item.kind, item.at])).toEqual([
      ["user", 1],
      ["shell", 2],
      ["user", 3],
      ["shell", 5],
      ["shell", 7]
    ])
    expect(restored.transcript.items.filter((item) => item.kind === "shell")).toEqual([
      expect.objectContaining({ command: "npm test", excluded: false, output: "12 passed", result: passed }),
      expect.objectContaining({ command: "cat .env", excluded: true, result: hidden }),
      expect.objectContaining({ command: "npm run lint", excluded: false, result: lint })
    ])
    // The agent hears an included result when it finished, and never an excluded one.
    expect(restored.entries).toEqual([
      { kind: "shell", text: Shell.contextText(passed) },
      { kind: "shell", text: Shell.contextText(lint) }
    ])
  })

  it("shows a launch whose process ended first as stopped with no exit: never running, rerun, queued or in context", () => {
    const writer = Session.create("/work/shell")
    writer.append({ type: "user", at: 1, text: "fix add" })
    writer.append({ type: "outcome", at: 2, prompt: "fix add", outcome: { _tag: "done", answer: "fixed" } })
    writer.append({ type: "shell-start", at: 3, id: "lost", excluded: false })
    // A damaged file that repeats a launch still leaves no row running.
    writer.append({ type: "shell-start", at: 4, id: "again", excluded: true })
    writer.append({ type: "shell-start", at: 5, id: "again", excluded: true })
    const records = Session.load(writer.file)
    expect(Session.recover(records).receipt).toBeUndefined()
    const restored = Session.restore(records)
    const stopped = { command: "", output: "", exitCode: null, cancelled: true }
    expect(restored.transcript.items.filter((item) => item.kind === "shell")).toEqual([
      expect.objectContaining({ at: 3, excluded: false, result: stopped }),
      expect.objectContaining({ at: 4, excluded: true, result: stopped }),
      expect.objectContaining({ at: 5, excluded: true, result: stopped })
    ])
    expect(restored.entries).toEqual([{ kind: "exchange", user: "fix add", answer: "fixed" }])
    expect(restored.queued).toEqual([])
  })

  it("names a lost launch by its check name alone, and leaves excluded and older launches unnamed", () => {
    const writer = Session.create("/work/shell")
    writer.append({ type: "user", at: 1, text: "fix add" })
    // The write boundary cuts an untrusted label down and keeps an id that looks like a key.
    writer.append({
      type: "shell-start",
      at: 2,
      id: "sk-demo-launch",
      excluded: false,
      label: "npm test -- --token=hunter2"
    })
    writer.append({ type: "shell-start", at: 3, id: "script", excluded: false, label: "KEY=hunter2 ./deploy.sh" })
    writer.append({ type: "shell-start", at: 4, id: "hidden", excluded: true, label: "npm run lint" })
    writer.append({ type: "shell-start", at: 5, id: "older", excluded: false })
    const saved = readFileSync(writer.file, "utf8")
    expect(saved).not.toMatch(/hunter2|token|deploy|lint/)
    expect(saved.trimEnd().split("\n").slice(2).map((line) => JSON.parse(line))).toEqual([
      { type: "shell-start", at: 2, id: "sk-demo-launch", excluded: false, label: "npm test …" },
      { type: "shell-start", at: 3, id: "script", excluded: false, label: "shell script" },
      { type: "shell-start", at: 4, id: "hidden", excluded: true },
      { type: "shell-start", at: 5, id: "older", excluded: false }
    ])
    const restored = Session.restore(Session.load(writer.file))
    const shells = restored.transcript.items.filter((item) => item.kind === "shell")
    expect(shells.map((item) => item.command)).toEqual(["npm test …", "shell script", "", ""])
    for (const item of shells) expect(item.result).toMatchObject({ output: "", exitCode: null, cancelled: true })
    expect(Summary.panel(restored.transcript).rows.slice(1).map((row) => [row.label, row.status])).toEqual([
      ["Launch recorded · outcome unknown: npm test …", undefined],
      ["Launch recorded · outcome unknown: shell script", undefined],
      ["Launch recorded · outcome unknown", undefined],
      ["Launch recorded · outcome unknown", undefined]
    ])
    // The name is display only: nothing is told to the agent, queued or offered as a prompt.
    expect(restored.entries).toEqual([])
    expect(restored.prompts).toEqual(["fix add"])
    expect(restored.queued).toEqual([])
  })

  it.each(
    [
      ["npm test -- --token=hunter2", false, "Launch recorded · outcome unknown: npm test …"],
      [undefined, false, "Launch recorded · outcome unknown"],
      ["npm run lint", true, "Launch recorded · outcome unknown"]
    ] as const
  )("never claims a lost launch ran or stopped: label=%s excluded=%s", (label, excluded, expected) => {
    const writer = Session.create("/work/shell")
    writer.append({ type: "user", at: 1, text: "fix add" })
    writer.append({
      type: "shell-start",
      at: 2,
      id: "lost",
      excluded,
      ...(label === undefined ? {} : { label })
    })
    const panel = Summary.panel(Session.restore(Session.load(writer.file)).transcript)
    expect(panel.rows.at(-1)).toMatchObject({ label: expected })
    expect(panel.rows.at(-1)).not.toHaveProperty("status")
    expect(panel.summary).toBe(expected)
    expect(JSON.stringify(panel)).not.toMatch(/hunter2|token|lint/)
  })

  it("still says a launch settled by a cancelled result ran and stopped", () => {
    const writer = Session.create("/work/shell")
    const cancelled = { command: "npm test -- add", output: "", exitCode: null, cancelled: true }
    writer.append({ type: "user", at: 1, text: "fix add" })
    writer.append({ type: "shell-start", at: 2, id: "stopped", excluded: false, label: "npm test …" })
    writer.append({ type: "shell", at: 3, id: "stopped", excluded: false, result: cancelled })
    const panel = Summary.panel(Session.restore(Session.load(writer.file)).transcript)
    expect(panel.rows.at(-1)).toMatchObject({ label: "Ran npm test -- add (stopped)", status: "cancelled" })
    expect(panel.summary).toBe("Ran npm test … (stopped)")
  })

  it("never replays a damaged label, and shows a settled launch by its result's command", () => {
    const writer = Session.create("/work/shell")
    writer.append({ type: "user", at: 1, text: "fix add" })
    const damaged = [
      { type: "shell-start", at: 2, id: "text", excluded: false, label: "curl -H hunter2" },
      { type: "shell-start", at: 3, id: "shape", excluded: false, label: { text: "hunter2" } },
      { type: "shell-start", at: 4, id: "hidden", excluded: true, label: "npm test" }
    ]
    appendFileSync(writer.file, damaged.map((record) => `${JSON.stringify(record)}\n`).join(""))
    const passed = { command: "npm test -- add", output: "12 passed", exitCode: 0, cancelled: false }
    writer.append({ type: "shell-start", at: 5, id: "passed", excluded: false, label: "npm test …" })
    writer.append({ type: "shell", at: 6, id: "passed", excluded: false, result: passed })
    const restored = Session.restore(Session.load(writer.file))
    const shells = restored.transcript.items.filter((item) => item.kind === "shell")
    expect(shells.map((item) => item.command)).toEqual(["shell script", "", "", "npm test -- add"])
    expect(shells.at(-1)).toMatchObject({ at: 5, output: "12 passed", result: passed })
    expect(JSON.stringify(restored.transcript)).not.toContain("hunter2")
    expect(restored.entries).toEqual([{ kind: "shell", text: Shell.contextText(passed) }])
    expect(restored.prompts).toEqual(["fix add", "!npm test -- add"])
  })

  it("never tells or settles a result that names no open launch or differs from it, and leaves its launch stopped", () => {
    const writer = Session.create("/work/shell")
    const ran = (command: string, output: string) => ({ command, output, exitCode: 0, cancelled: false })
    const passed = ran("npm test", "12 passed")
    const lint = ran("npm run lint", "clean")
    writer.append({ type: "user", at: 1, text: "fix add" })
    writer.append({ type: "user", at: 2, text: "next task" })
    // Its launch was lost: placed at its completion, it would read as the next task's, after the edits.
    writer.append({ type: "shell", at: 3, id: "lost", excluded: false, result: ran("npm run build", "orphan output") })
    // An excluded launch never sends its output, whatever its result says.
    writer.append({ type: "shell-start", at: 4, id: "hidden", excluded: true })
    writer.append({ type: "shell", at: 5, id: "hidden", excluded: false, result: ran("cat .env", "TOKEN=secret") })
    // A launch settles once, and a repeated launch settles neither row.
    writer.append({ type: "shell-start", at: 6, id: "passed", excluded: false })
    writer.append({ type: "shell", at: 7, id: "passed", excluded: false, result: passed })
    writer.append({ type: "shell", at: 8, id: "passed", excluded: false, result: ran("npm test", "repeated output") })
    writer.append({ type: "shell-start", at: 9, id: "again", excluded: false })
    writer.append({ type: "shell-start", at: 10, id: "again", excluded: false })
    writer.append({ type: "shell", at: 11, id: "again", excluded: false, result: ran("npm run e2e", "again output") })
    writer.append({ type: "shell", at: 12, excluded: false, result: lint })
    const restored = Session.restore(Session.load(writer.file))
    expect(restored.transcript.items.map((item) => [item.kind, item.at])).toEqual([
      ["user", 1],
      ["user", 2],
      ["shell", 4],
      ["shell", 6],
      ["shell", 9],
      ["shell", 10],
      ["shell", 12]
    ])
    const stopped = { command: "", output: "", exitCode: null, cancelled: true }
    expect(restored.transcript.items.filter((item) => item.kind === "shell")).toEqual([
      expect.objectContaining({ excluded: true, result: stopped }),
      expect.objectContaining({ command: "npm test", result: passed }),
      expect.objectContaining({ result: stopped }),
      expect.objectContaining({ result: stopped }),
      expect.objectContaining({ command: "npm run lint", result: lint })
    ])
    expect(restored.entries).toEqual([
      { kind: "shell", text: Shell.contextText(passed) },
      { kind: "shell", text: Shell.contextText(lint) }
    ])
    expect(restored.prompts).toEqual(["fix add", "next task", "!npm test", "!npm run lint"])
    expect(JSON.stringify(restored.transcript.items)).not.toMatch(/orphan|secret|repeated|again output/)
  })

  const finished = (command: string) => ({ command, output: `${command} output`, exitCode: 0, cancelled: false })
  const retried = { _tag: "model-retried", scope: "run", frame: 0, code: "overloaded" }
  /** Restores one prompt and then `lines`, parsed as a session file's are. */
  const restoreLines = (...lines: ReadonlyArray<object>) => {
    const records: ReadonlyArray<Session.Record> = lines.map((line) => JSON.parse(JSON.stringify(line)))
    return Session.restore([{ type: "user", at: 1, text: "fix add" }, ...records])
  }
  const outputs = (transcript: Transcript.Transcript) =>
    transcript.items.flatMap((item) => item.kind === "shell" ? [item.output] : [])

  it("keeps a settled launch's row when its id repeats, and refuses every later result for that id", () => {
    const restored = restoreLines(
      { type: "shell-start", at: 2, id: "a", excluded: false },
      { type: "shell", at: 3, id: "a", excluded: false, result: finished("first") },
      { type: "shell-start", at: 4, id: "a", excluded: false },
      { type: "shell", at: 5, id: "a", excluded: false, result: finished("second") },
      { type: "shell", at: 6, id: "a", excluded: false, result: finished("third") }
    )
    const shells = restored.transcript.items.filter((item) => item.kind === "shell")
    expect(shells.map((item) => [item.at, item.result])).toEqual([
      [2, finished("first")],
      [4, { command: "", output: "", exitCode: null, cancelled: true }]
    ])
    expect(restored.entries).toEqual([{ kind: "shell", text: Shell.contextText(finished("first")) }])
    expect(restored.prompts).toEqual(["fix add", "!first"])
  })

  it("keeps rows in launch order, and entries and prompts in completion order, when launches settle in reverse", () => {
    const restored = restoreLines(
      { type: "shell-start", at: 2, id: "a", excluded: false },
      { type: "shell-start", at: 3, id: "b", excluded: true },
      { type: "shell-start", at: 4, id: "lost", excluded: false },
      { type: "shell-start", at: 5, id: "c", excluded: false },
      { type: "shell", at: 6, id: "orphan", excluded: false, result: finished("orphan") },
      { type: "shell", at: 7, id: "c", excluded: false, result: finished("c") },
      { type: "shell", at: 8, excluded: false, result: finished("older") },
      { type: "shell", at: 9, id: "b", excluded: true, result: finished("b") },
      { type: "compact", at: 10, dropped: 1 },
      { type: "shell", at: 11, id: "a", excluded: false, result: finished("a") }
    )
    const shells = restored.transcript.items.filter((item) => item.kind === "shell")
    expect(shells.map((item) => [item.id, item.at, item.command, item.output, item.unconfirmed === true])).toEqual([
      ["1", 2, "a", "a output", false],
      ["2", 3, "b", "b output", false],
      ["3", 4, "", "", true],
      ["4", 5, "c", "c output", false],
      ["5", 8, "older", "older output", false]
    ])
    expect(restored.transcript.nextId).toBe(6)
    expect(restored.entries).toEqual([
      { kind: "shell", text: Shell.contextText(finished("older")) },
      { kind: "shell", text: Shell.contextText(finished("a")) }
    ])
    expect(restored.prompts).toEqual(["fix add", "!c", "!older", "!!b", "!a"])
  })

  it("settles each launch in its own row after a cell above them is removed", () => {
    const { transcript } = restoreLines(
      { type: "event", at: 2, event: { _tag: "model-delta", delta: { type: "text-delta", text: "Listing" } } },
      { type: "shell-start", at: 3, id: "a", excluded: false },
      { type: "shell-start", at: 4, id: "b", excluded: false },
      { type: "event", at: 5, event: retried },
      { type: "shell", at: 6, id: "a", excluded: false, result: finished("a") },
      { type: "shell", at: 7, id: "b", excluded: false, result: finished("b") }
    )
    expect(transcript.items.map((item) => [item.id, item.kind])).toEqual([
      ["0", "user"],
      ["2", "shell"],
      ["3", "shell"],
      ["4", "note"]
    ])
    expect(outputs(transcript)).toEqual(["a output", "b output"])
  })

  it("shows each earlier step the results saved by then, and none that came later", () => {
    const { transcript } = restoreLines(
      { type: "shell-start", at: 2, id: "a", excluded: false },
      { type: "shell-start", at: 3, id: "b", excluded: false },
      { type: "event", at: 4, event: retried },
      { type: "shell", at: 5, id: "b", excluded: false, result: finished("b") },
      { type: "event", at: 6, event: retried },
      { type: "shell", at: 7, id: "a", excluded: false, result: finished("a") }
    )
    const steps = transcript.activity?.records.map((step) => outputs(Transcript.inspect(transcript, step.sequence)))
    expect(steps?.at(0)).toEqual(["", ""])
    expect(steps?.at(-1)).toEqual(["", "b output"])
    expect(outputs(transcript)).toEqual(["a output", "b output"])
  })

  it("restores shells alone without writing to the shared empty transcript", () => {
    const records: ReadonlyArray<Session.Record> = [
      { type: "shell-start", at: 1, id: "a", excluded: false },
      { type: "shell", at: 2, id: "a", excluded: false, result: finished("a") }
    ]
    const first = Session.restore(records).transcript
    expect(Session.restore(records).transcript).toEqual(first)
    expect(outputs(first)).toEqual(["a output"])
    expect(Transcript.empty.items).toEqual([])
  })
})

describe("a conversation open in one process", () => {
  const beside = (file: string) => readdirSync(join(file, "..")).filter((name) => name !== basename(file)).sort()
  const other = (file: string, mode: Session.Mode, pid = process.ppid, birth = "") => {
    mkdirSync(join(file, ".."), { recursive: true })
    writeFileSync(`${file}.${mode}-${pid}`, birth)
    return () => rmSync(`${file}.${mode}-${pid}`)
  }
  const linuxBirth = "linux 999999999999\n"
  const darwinBirth = "darwin Thu Jan  1 00:00:00 1970\n"
  /** A well-formed birth on this platform that no live process has. */
  const stranger = process.platform === "linux" ? linuxBirth : darwinBirth
  /** A well-formed birth from another platform. */
  const foreign = process.platform === "linux" ? darwinBirth : linuxBirth
  /** Whether this machine can tell a process's birth. */
  const tellsBirths = process.platform === "linux"
    ? existsSync(`/proc/${process.pid}/stat`)
    : process.platform === "darwin" && existsSync("/bin/ps")
  /** A program that runs `then`, where `held` is a real terminal's hold on the conversation. */
  const script = (file: string, then: string): string =>
    `import * as Session from ${JSON.stringify(join(import.meta.dir, "../src/session.ts"))}
      const file = ${JSON.stringify(file)}
      const held = Session.hold(file, "terminal")
      ${then}`
  /** Runs `then` in a process of its own, where `held` is a real terminal's hold on the conversation. */
  const elsewhere = (file: string, then: string): string =>
    Bun.spawnSync([process.execPath, "-e", script(file, then)]).stdout.toString()
  /** A real terminal in a process of its own, which has the conversation open until it is killed. */
  const liveTerminal = async (file: string, program = process.execPath) => {
    const child = Bun.spawn([program, "-e", script(file, `console.log("held"); setInterval(() => {}, 1000)`)], {
      stdout: "pipe"
    })
    // Its first output follows its hold.
    await child.stdout.getReader().read()
    return child
  }
  /** Resumes the conversation in another terminal as the app does: `{ pid }` when refused, else `{}`. */
  const resumeElsewhere = (file: string): unknown =>
    JSON.parse(elsewhere(
      file,
      `if ("release" in held) {
        const { receipt } = Session.recover(Session.load(file))
        if (receipt !== undefined) Session.reopen(file).append(receipt)
        held.release()
      }
      console.log(JSON.stringify(held))`
    ))
  const outcomes = (file: string) =>
    Session.load(file).flatMap((record) => record.type === "outcome" ? [record.outcome] : [])

  it("is marked until every hold in the process is released, and leaves nothing behind", () => {
    const { file } = Session.create("/work/held")
    const [first, second] = [Session.hold(file, "terminal"), Session.hold(file, "terminal")]
    if ("pid" in first || "pid" in second) throw new Error("refused its own conversation")
    first.release()
    first.release()
    expect(beside(file)).toEqual([`${basename(file)}.terminal-${process.pid}`])
    second.release()
    expect(beside(file)).toEqual([])
  })

  it("is never shared with another process, a print run or a terminal", () => {
    const { file } = Session.create("/work/held-elsewhere")
    for (
      const [theirs, ours] of [
        ["print", "print"],
        ["print", "terminal"],
        ["terminal", "print"],
        ["terminal", "terminal"]
      ] as const
    ) {
      const gone = other(file, theirs)
      expect(Session.hold(file, ours)).toEqual({ pid: process.ppid })
      // A refused process takes its own mark back and leaves the other's.
      expect(beside(file)).toEqual([`${basename(file)}.${theirs}-${process.ppid}`])
      gone()
    }
  })

  it("has no owner in a mark that names process 0, and still has one in a live process's mark", () => {
    const { file } = Session.create("/work/held-by-zero")
    other(file, "print", 0)
    other(file, "terminal", 0)
    const held = Session.hold(file, "terminal")
    if ("pid" in held) throw new Error(`refused for process ${held.pid}`)
    held.release()
    other(file, "terminal")
    expect(Session.hold(file, "print")).toEqual({ pid: process.ppid })
  })

  it("is not held when the disk refuses the mark, by a terminal or a print run", () => {
    const { file } = Session.create("/work/held-unmarked")
    const free = Session.hold(file, "terminal")
    if ("release" in free) free.release()
    for (const mode of ["terminal", "print"] as const) {
      // A directory where the mark belongs refuses the write.
      mkdirSync(`${file}.${mode}-${process.pid}`)
      expect(() => Session.hold(file, mode)).toThrow()
    }
  })

  it("takes back only its own hold when the look for others fails", () => {
    const { append, file } = Session.create("/work/held-unscanned")
    append({ type: "name", name: "Saved" })
    const refuseScan = () => {
      // A link to itself cannot be read, so the scan fails after the mark is written.
      const loop = `${file}.print-${process.ppid}`
      symlinkSync(loop, loop)
      expect(() => Session.hold(file, "terminal")).toThrow("ELOOP")
      rmSync(loop)
    }
    refuseScan()
    expect(beside(file)).toEqual([])
    expect(resumeElsewhere(file)).toEqual({})

    const held = Session.hold(file, "terminal")
    if ("pid" in held) throw new Error("refused its own conversation")
    refuseScan()
    expect(resumeElsewhere(file)).toEqual({ pid: process.pid })
    held.release()
    expect(beside(file)).toEqual([])
    expect(resumeElsewhere(file)).toEqual({})
  }, 30_000)

  it("is marked by a new conversation's first record, and not before", () => {
    const writer = Session.markedWriter(Session.create("/work/marked-new"), "terminal")
    expect(Session.list("/work/marked-new")).toEqual([])
    writer.append({ type: "user", at: 1, text: "First" })
    expect(beside(writer.file)).toEqual([`${basename(writer.file)}.terminal-${process.pid}`])
    expect(resumeElsewhere(writer.file)).toEqual({ pid: process.pid })
    writer.release()
    expect(beside(writer.file)).toEqual([])
  }, 30_000)

  it("is neither written nor repaired by a new conversation that could not mark it", () => {
    const failures: Array<Session.WriteFailed> = []
    const next = Session.markedWriter(Session.create("/work/marked-taken"), "terminal")
    const writer = Session.guarded(next, (failure) => failures.push(failure))
    const gone = other(next.file, "terminal")
    // The other process is halfway through a record.
    const torn = `{"type":"user"`
    writeFileSync(next.file, torn)
    writer.append({ type: "user", at: 1, text: "First" })
    writer.append({ type: "user", at: 2, text: "Second" })
    gone()
    // The first record is missing, so a free file takes none of the rest.
    writer.append({ type: "user", at: 3, text: "Third" })
    expect(readFileSync(next.file, "utf8")).toBe(torn)
    expect(beside(next.file)).toEqual([])
    expect(failures).toEqual([expect.objectContaining({ file: next.file, lost: true })])
  })

  it("reports the disk's own error for a refused first record as lost, and never shows it to a person", () => {
    const disk = new Error("ENOSPC: no space left on device")
    const { file } = Session.create("/work/marked-full")
    const next = Session.markedWriter({
      file,
      append: () => {
        throw disk
      }
    }, "terminal")
    const failures: Array<Session.WriteFailed> = []
    Session.guarded(next, (failure) => failures.push(failure)).append({ type: "user", at: 1, text: "First" })
    expect(failures).toEqual([{ _tag: "SessionWriteFailed", file, message: disk.message, lost: true }])
    expect(Failures.present("resume", failures[0]!).sentence).not.toContain("ENOSPC")

    // Every later record is refused with the same original error.
    let thrown: unknown
    try {
      next.append({ type: "user", at: 2, text: "Second" })
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(Session.Unsaved)
    expect((thrown as Session.Unsaved).cause).toBe(disk)
  })

  it("saves nothing after a refused first record whose mark cannot be removed", () => {
    const { file } = Session.create("/work/marked-stuck")
    const folder = Session.directory("/work/marked-stuck")
    const disk = "ENOSPC: no space left on device"
    const tried: Array<Session.Record> = []
    const next = Session.markedWriter({
      file,
      append: (record) => {
        tried.push(record)
        // A read-only folder keeps the mark.
        chmodSync(folder, 0o500)
        throw new Error(disk)
      }
    }, "terminal")
    const failures: Array<Session.WriteFailed> = []
    const writer = Session.guarded(next, (failure) => failures.push(failure))
    const first: Session.Record = { type: "name", name: "First" }
    try {
      expect(writer.append(first)).toBe(false)
      expect(beside(file)).toEqual([`${basename(file)}.terminal-${process.pid}`])
    } finally {
      chmodSync(folder, 0o700)
    }
    expect(writer.append({ type: "name", name: "Second" })).toBe(false)
    expect(tried).toEqual([first])
    expect(next.held?.()).toBe(false)
    expect(writer.hasGap()).toBe(true)
    expect(failures).toEqual([expect.objectContaining({ file, message: disk, lost: true })])
  })

  it("never saves a refused prompt after its writer's release", () => {
    const { append, file } = Session.create("/work/released-prompt")
    let full = false
    const next = Session.markedWriter({
      file,
      append: (record) => {
        if (full) throw new Error("ENOSPC: no space left on device")
        append(record)
      }
    }, "terminal")
    const writer = Session.guarded(next, () => {})
    expect(writer.append({ type: "user", at: 1, text: "Saved" })).toBe(true)
    full = true
    expect(writer.append({ type: "user", at: 2, text: "Refused" })).toBe(false)
    full = false
    next.release()
    const saved = readFileSync(file, "utf8")
    expect(writer.append({ type: "outcome", at: 3, prompt: "Refused", outcome: { _tag: "cancelled" } })).toBe(false)
    expect(readFileSync(file, "utf8")).toBe(saved)
    expect(beside(file)).toEqual([])
  })

  it("takes no record after its writer's release, whether unwritten, begun or resumed", () => {
    const cwd = "/work/released"
    const record: Session.Record = { type: "user", at: 1, text: "Saved" }
    const unwritten = Session.markedWriter(Session.create(cwd), "terminal")
    const begun = Session.markedWriter(Session.create(cwd), "terminal")
    begun.append(record)
    const { append, file } = Session.create(cwd)
    append(record)
    const [taken, other] = [Session.hold(file, "terminal"), Session.hold(file, "terminal")]
    if ("pid" in taken || "pid" in other) throw new Error("refused its own conversation")
    const resumed = Session.markedWriter(Session.reopen(file), "terminal", taken.release)
    resumed.append(record)

    const saved = (path: string) => existsSync(path) ? readFileSync(path, "utf8") : undefined
    for (const writer of [unwritten, begun, resumed]) {
      const before = saved(writer.file)
      writer.release()
      writer.release()
      expect(() => writer.append({ type: "user", at: 2, text: "Late" })).toThrow(Session.Unsaved)
      expect(saved(writer.file)).toBe(before)
    }
    // Releasing twice gave back one hold, and no late record took a mark.
    const held = () => readdirSync(Session.directory(cwd)).filter((name) => !name.endsWith(".jsonl"))
    expect(held()).toEqual([`${basename(file)}.terminal-${process.pid}`])
    other.release()
    expect(held()).toEqual([])
  })

  it("reports a record after its release once, and never repairs the file it gave up", () => {
    const failures: Array<Session.WriteFailed> = []
    const next = Session.markedWriter(Session.create("/work/released-guarded"), "terminal")
    const writer = Session.guarded(next, (failure) => failures.push(failure))
    writer.append({ type: "user", at: 1, text: "Saved" })
    next.release()
    // Another process is halfway through a record.
    appendFileSync(next.file, `{"type":"user"`)
    const torn = readFileSync(next.file, "utf8")
    writer.append({ type: "user", at: 2, text: "Late" })
    writer.append({ type: "user", at: 3, text: "Later" })
    expect(readFileSync(next.file, "utf8")).toBe(torn)
    expect(failures).toEqual([expect.objectContaining({ file: next.file, lost: true })])
  })

  it("repairs its own torn record while it holds the mark, and never another process's after its release", () => {
    const { append, file } = Session.create("/work/released-failing")
    const disk = "ENOSPC: no space left on device"
    let full = false
    const next = Session.markedWriter({
      file,
      append: (record) => {
        if (!full) return append(record)
        appendFileSync(file, `{"type":"user","text":"partial`)
        throw new Error(disk)
      }
    }, "terminal")
    const failures: Array<Session.WriteFailed> = []
    const writer = Session.guarded(next, (failure) => failures.push(failure))
    const user = (at: number, text: string): Session.Record => ({ type: "user", at, text })
    writer.append(user(1, "Saved"))
    full = true
    writer.append(user(2, "Refused"))
    full = false
    writer.append(user(3, "Retried"))
    full = true
    writer.append(user(4, "Refused again"))
    full = false
    next.release()
    // Another process continues the conversation and is halfway through a record.
    Session.reopen(file).append(user(5, "Theirs"))
    appendFileSync(file, `{"type":"user"`)
    const torn = readFileSync(file)
    writer.append(user(6, "Late"))
    writer.append(user(7, "Later"))
    expect(readFileSync(file).equals(torn)).toBe(true)
    expect(Session.load(file).flatMap((record) => record.type === "user" ? [record.text] : []))
      .toEqual(["Saved", "Retried", "Theirs"])
    // One report for each run of failures, and no mark taken back.
    expect(failures.map((failure) => failure.message)).toEqual([disk, disk])
    expect(beside(file)).toEqual([])
  })

  it("belongs to one terminal while its turn runs, and that turn settles once", () => {
    const writer = Session.create("/work/held-live")
    const held = Session.hold(writer.file, "terminal")
    if ("pid" in held) throw new Error("refused its own conversation")
    writer.append({ type: "user", at: 1, text: "Live turn" })
    const live = readFileSync(writer.file, "utf8")
    expect(resumeElsewhere(writer.file)).toEqual({ pid: process.pid })
    // The refused terminal settles nothing and takes only its own mark back.
    expect(readFileSync(writer.file, "utf8")).toBe(live)
    expect(beside(writer.file)).toEqual([`${basename(writer.file)}.terminal-${process.pid}`])

    const answered = { _tag: "done", answer: "Finished" } as const
    writer.append({ type: "outcome", at: 2, prompt: "Live turn", outcome: answered })
    held.release()
    expect(resumeElsewhere(writer.file)).toEqual({})
    expect(outcomes(writer.file)).toEqual([answered])
    expect(Session.restore(Session.load(writer.file)).entries).toHaveLength(1)
    expect(beside(writer.file)).toEqual([])
  }, 30_000)

  it("opens again after its terminal crashes, and the unfinished turn is interrupted once", () => {
    const writer = Session.create("/work/held-crashed")
    writer.append({ type: "user", at: 1, text: "Lost turn" })
    elsewhere(writer.file, `process.kill(process.pid, "SIGKILL")`)
    // The crash left its mark behind.
    expect(beside(writer.file)).toHaveLength(1)
    expect(resumeElsewhere(writer.file)).toEqual({})
    expect(resumeElsewhere(writer.file)).toEqual({})
    expect(outcomes(writer.file)).toHaveLength(1)
    expect(beside(writer.file)).toEqual([])
  }, 30_000)

  it("is held by a live terminal, whatever the time on its mark or on the clock", async () => {
    const { file } = Session.create("/work/held-live")
    const child = await liveTerminal(file)
    const mark = `${file}.terminal-${child.pid}`
    const now = Date.now()
    const decade = 315_360_000_000
    try {
      // A mark aged to the epoch, then a clock that jumps forward, then one that jumps back.
      for (const [written, clock] of [[0, now], [now, now + decade], [now, now - decade]] as const) {
        utimesSync(mark, new Date(written), new Date(written))
        setSystemTime(new Date(clock))
        expect(Session.hold(file, "terminal")).toEqual({ pid: child.pid })
        expect(beside(file)).toEqual([basename(mark)])
      }
    } finally {
      setSystemTime()
      child.kill("SIGKILL")
    }
  }, 30_000)

  it("is held by a live process whose mark does not prove another wrote it, however old, and the mark stays", () => {
    const { file } = Session.create("/work/held-uncertain")
    const mark = `${file}.print-${process.ppid}`
    // An earlier version's mark, one cut short, one from another platform and one in no known form.
    for (const birth of ["", stranger.trimEnd(), foreign, "unknown\n"]) {
      other(file, "print", process.ppid, birth)
      utimesSync(mark, 0, 0)
      expect(Session.hold(file, "print")).toEqual({ pid: process.ppid })
      expect(beside(file)).toEqual([basename(mark)])
      expect(readFileSync(mark, "utf8")).toBe(birth)
    }
  })

  it.skipIf(!tellsBirths)(
    "opens past a crashed owner's mark whose id a later live process has, and leaves that mark",
    async () => {
      const { file } = Session.create("/work/held-reused")
      const child = await liveTerminal(file)
      const mark = `${file}.terminal-${child.pid}`
      try {
        const birth = readFileSync(mark, "utf8")
        // The mark as a crashed owner with the same id would have left it.
        writeFileSync(mark, stranger)
        const held = Session.hold(file, "terminal")
        if ("pid" in held) throw new Error("refused for a process that never had it open")
        expect(beside(file)).toEqual([basename(mark), `${basename(file)}.terminal-${process.pid}`].sort())
        held.release()
        expect(beside(file)).toEqual([basename(mark)])
        expect(readFileSync(mark, "utf8")).toBe(stranger)
        // Once the live process has written its own birth there, the mark counts.
        writeFileSync(mark, birth)
        expect(Session.hold(file, "terminal")).toEqual({ pid: child.pid })
      } finally {
        child.kill("SIGKILL")
      }
    },
    30_000
  )

  it.skipIf(process.platform !== "linux" || !tellsBirths)(
    "is marked with the kernel's start ticks when the program's name has spaces and parentheses",
    async () => {
      const { file } = Session.create("/work/held-named")
      const program = join(mkdtempSync(join(tmpdir(), "tui-named-")), "a) S 1 (b")
      symlinkSync(process.execPath, program)
      const child = await liveTerminal(file, program)
      try {
        const stat = readFileSync(`/proc/${child.pid}/stat`, "utf8")
        const ticks = /^.*\) (?:\S+ ){19}(\d+) /s.exec(stat)![1]!
        expect(readFileSync(`${file}.terminal-${child.pid}`, "utf8")).toBe(`linux ${ticks}\n`)
      } finally {
        child.kill("SIGKILL")
      }
    },
    30_000
  )

  it("is held by a process that takes over a crashed owner's mark with its own id", () => {
    const { file } = Session.create("/work/held-restamped")
    other(file, "terminal", process.pid, stranger)
    utimesSync(`${file}.terminal-${process.pid}`, 0, 0)
    const held = Session.hold(file, "terminal")
    if ("pid" in held) throw new Error("refused its own conversation")
    expect(resumeElsewhere(file)).toEqual({ pid: process.pid })
    held.release()
    expect(beside(file)).toEqual([])
  }, 30_000)

  it("ignores and clears the mark of a process that is gone", () => {
    const { file } = Session.create("/work/held-by-none")
    const release = Session.hold(file, "print")
    if ("pid" in release) throw new Error("refused")
    release.release()
    other(file, "print", spawnSync(process.execPath, ["--version"]).pid)
    const held = Session.hold(file, "print")
    expect(beside(file)).toEqual([`${basename(file)}.print-${process.pid}`])
    if ("release" in held) held.release()
    expect(beside(file)).toEqual([])
  })
})
