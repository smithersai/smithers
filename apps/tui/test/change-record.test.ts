import { expect, test } from "bun:test"
import { mkdtempSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as Change from "../src/change-record.ts"
import * as Changes from "../src/changes.ts"
import * as Inputs from "../src/declared-inputs.ts"
import * as RunCard from "../src/run-card.ts"
import * as Session from "../src/session.ts"
import * as Summary from "../src/summary.ts"
import * as Transcript from "../src/transcript.ts"

const fixture = readFileSync(join(import.meta.dir, "fixtures/fix-add.jsonl"), "utf8").trim().split("\n")
  .map((line): Extract<Session.Record, { type: "event" }> => ({ ...JSON.parse(line), type: "event" }))
const cell = fixture.find(({ event }) => event._tag === "cell-produced")!
const call = (name: string) => {
  const start = fixture.findIndex(({ event }) => event._tag === "cell-call-started" && event.call.flowName === name)
  const started = fixture[start]!
  const settled = fixture[start + 1]!
  if (settled.event._tag !== "cell-call-settled") throw new Error("Expected a recorded settlement")
  return { started, settled, id: Changes.identity(settled.event.identity) }
}
const edit = call("edit")
const bash = call("bash")
const patch = Changes.patch("math.js", "private before\n", "private after\n")!

test("resume retains measured input changes, ordinary historical exits and the earlier timeline", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "change-record-"))
  writeFileSync(join(cwd, "math.js"), "1")
  const finish = await Inputs.begin(cwd, {
    mode: "hermetic",
    command: "node check.mjs",
    reads: ["math.js"],
    writes: []
  })
  const inputs = await finish!()
  expect(inputs).toEqual([{ path: "math.js", changed: false }])
  const writer = Session.create(cwd, "worker")
  writer.append({ type: "user", at: 1, text: "private prompt" })
  writer.append({
    type: "shell",
    at: 2,
    excluded: false,
    result: {
      command: "node check.mjs",
      exitCode: 0,
      output: "private output",
      cancelled: false
    }
  })
  writer.append({ ...cell, at: 3 })
  writer.append({ ...bash.started, at: 4 })
  writer.append({ type: "patch", receipt: { call: bash.id, inputs, patches: [] } })
  writer.append({ ...bash.settled, at: 5 })
  const load = () => Session.restore(Session.load(writer.file)).transcript
  const initial = load()
  const early = Change.record(initial.items)
  expect(early.turns[0]!.commands.map((entry) => entry.status)).toEqual(["unknown", "unknown"])
  expect(early.turns[0]!.commands[0]).toMatchObject({ exitCode: 0, outcome: "exited" })
  const interrupted = Change.record(Transcript.inspect(initial, 2).items)
  expect(interrupted.turns[0]!.commands.at(-1)).toMatchObject({ outcome: "unfinished", status: "unknown" })
  expect(interrupted.turns[0]!.commands.at(-1)).not.toHaveProperty("exitCode")

  const resumed = Session.reopen(writer.file)
  resumed.append({ type: "user", at: 6, text: "follow up" })
  resumed.append({ ...cell, at: 7 })
  resumed.append({ ...edit.started, at: 8 })
  resumed.append({ type: "patch", receipt: { call: edit.id, patches: [patch] } })
  resumed.append({ ...edit.settled, at: 9 })
  const restored = load()
  const result = Change.record(restored.items)
  expect(result.turns).toHaveLength(2)
  const [historical, stale] = result.turns[0]!.commands
  expect(historical).toMatchObject({ status: "unknown", exitCode: 0, editedAfter: { path: "math.js", turn: 2 } })
  expect(historical).not.toHaveProperty("staleInput")
  expect(stale).toMatchObject({ exitCode: 1, staleInput: { when: "after", path: "math.js", turn: 2 } })
  expect(result.turns[1]).toMatchObject({
    files: [{ path: "math.js", added: 1, removed: 1, undone: false }],
    checks: { status: "not-run" }
  })
  expect(JSON.stringify(result)).not.toMatch(/private|ctx\.call|patch|stdout|stderr/)
  expect(Change.record(Transcript.inspect(restored, 2).items).turns[0]).toEqual(early.turns[0]!)
  expect(Summary.panel(restored).rows[0]!.label).toContain("exit 1 · stale · math.js changed after command")
  expect(Summary.panel(restored).rows.some((row) => row.label.includes("1 file · checks not run"))).toBe(true)
  const card = RunCard.worker(
    {
      id: "fix",
      title: "Fix",
      seat: "test",
      depth: 0,
      prompt: "",
      file: writer.file,
      status: "done",
      startedAt: 1
    },
    restored,
    10
  )
  expect(card.evidence).toContain("stale · math.js changed after command")
})

test("bounded observations skip globs, directories, symlinks, missing and large files", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "change-inputs-"))
  const path = join(cwd, "entry")
  writeFileSync(path, "original")
  writeFileSync(join(cwd, "large"), Buffer.alloc(130 * 1024))
  symlinkSync(path, join(cwd, "link"))
  const finish = await Inputs.begin(cwd, {
    mode: "hermetic",
    command: "check",
    reads: ["*", ".", "missing", "entry", "link", "large"],
    writes: []
  })
  writeFileSync(path, "modified")
  expect(await finish!()).toEqual([{ path: "entry", changed: true }])
  expect(await Inputs.begin(cwd, { mode: "unhermetic", command: "check" })).toBeUndefined()
})

test("a stopped command, denied write and script cannot manufacture a check or disclose secrets", () => {
  const transcript = Transcript.shellStart(Transcript.empty, "check --token private-value", false)
  const result = Change.record([...transcript.items, {
    kind: "cell",
    id: "c",
    index: 1,
    source: "private program",
    printed: "",
    prose: "",
    status: "stopped",
    startedAt: 1,
    calls: [
      { flow: "bash", subject: "cat <<EOF\nprivate body\nEOF", startedAt: 2, status: "stopped" },
      { flow: "bash", subject: "check", startedAt: 3, status: "failed", denied: true, patches: [patch] }
    ]
  }])
  expect(result.turns[0]!.files).toEqual([])
  expect(result.turns[0]!.commands.map((entry) => entry.outcome)).toEqual(["unfinished", "stopped", "denied"])
  expect(JSON.stringify(result)).not.toMatch(/private|exitCode|passed/)
})

test("command summaries omit opaque arguments and inline programs", () => {
  for (
    const source of [
      "node -e \"console.log(123)\"",
      "echo private | login --password-stdin",
      "TOKEN=private check",
      "python -c private",
      "curl -u user:private",
      "pnpm test -- private",
      "node private/check.mjs"
    ]
  ) {
    expect(Change.commandName(source)).not.toMatch(/private|console|123/)
  }
  expect(Change.commandName("pnpm test")).toBe("pnpm test")
  expect(Change.commandName("node check.mjs")).toBe("node check.mjs")
})

test("worker check receipts refer to the actual multiline call", () => {
  const card = RunCard.worker({
    id: "fix",
    title: "Fix",
    seat: "test",
    depth: 0,
    prompt: "",
    file: "worker",
    status: "done",
    startedAt: 1
  }, {
    ...Transcript.empty,
    items: [{
      kind: "cell",
      id: "c",
      index: 1,
      source: "",
      printed: "",
      prose: "",
      status: "stopped",
      startedAt: 1,
      calls: [
        { flow: "bash", subject: "test\necho ok", startedAt: 2, status: "ok", exit: 0 },
        {
          flow: "bash",
          subject: "test\necho ok",
          startedAt: 3,
          status: "ok",
          exit: 0,
          inputs: [{ path: "entry", changed: true }]
        },
        { flow: "bash", subject: "git push", startedAt: 4, status: "failed", denied: true }
      ]
    }]
  }, 10)
  expect(card.evidence).toBe("stale · entry changed during command")
})

test("a removed declared input invalidates its previous observation", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "change-inputs-"))
  const file = join(cwd, "entry")
  writeFileSync(file, "original")
  const finish = await Inputs.begin(cwd, { mode: "hermetic", command: "check", reads: ["entry"], writes: [] })
  unlinkSync(file)
  expect(await finish!()).toEqual([{ path: "entry", changed: true }])
})
