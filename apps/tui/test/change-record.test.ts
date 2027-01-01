import * as ChangeRecord from "@smthrs/agent/ChangeRecord"
import { expect, test } from "bun:test"
import { mkdtempSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as Change from "../src/change-record.ts"
import * as Changes from "../src/changes.ts"
import * as Inputs from "../src/declared-inputs.ts"
import * as RunCard from "../src/run-card.ts"
import * as Session from "../src/session.ts"
import * as Subagents from "../src/subagents.ts"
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

const edited: Transcript.Call = { flow: "edit", subject: "math.js", startedAt: 2, status: "ok", patches: [patch] }
const ran = (subject: string, startedAt: number, exit: number): Transcript.Call => ({
  flow: "bash",
  subject,
  startedAt,
  status: "ok",
  exit
})
const turnOf = (calls: ReadonlyArray<Transcript.Call>) =>
  Change.record([{
    kind: "cell",
    id: "c",
    index: 1,
    source: "",
    printed: "",
    prose: "",
    status: "stopped",
    startedAt: 1,
    calls: [...calls]
  }]).turns[0]!

test("a successful plain inspection cannot hide an earlier failed check", () => {
  const calls = [edited, ran("npm test", 3, 1), ran("git status", 4, 0), ran("jj diff", 5, 0)]
  const turn = turnOf(calls)
  expect(turn.commands.map((entry) => entry.command)).toEqual(["npm test", "git …", "jj …"])
  const origins = turn.commands.map((entry) => calls.findIndex((origin) => Change.belongsTo(entry, origin)))
  expect(origins).toEqual([1, 2, 3])
  expect(Change.headline(turn)).toBe("exit 1 · historical · inputs unverified")
  expect(turn.checks).toEqual(ChangeRecord.evaluate({ exitCode: 1 }, undefined))
  expect(Change.details(turn).split("\n").slice(-3)).toEqual([
    "npm test exit 1 · historical · inputs unverified",
    "git … exit 0 · historical · inputs unverified",
    "jj … exit 0 · historical · inputs unverified"
  ])
})

test("an edit followed only by plain inspections still has checks not run", () => {
  for (const subject of ["git status", "jj diff", "git diff src/math.js && jj st", "git log -3; git show HEAD"]) {
    const turn = turnOf([edited, ran(subject, 3, 0)])
    expect(turn.commands.map((entry) => entry.outcome)).toEqual(["exited"])
    expect(turn.checks).toEqual(ChangeRecord.evaluate(undefined, undefined))
    expect(turn.checks.status).toBe("not-run")
    expect(Change.headline(turn)).toBe("checks not run")
  }
  const earlier = turnOf([ran("npm test", 1, 0), edited, ran("git diff", 3, 0)])
  expect(earlier.checks.status).toBe("not-run")
  expect(Change.headline(earlier)).toBe("checks not run · exit 0 · historical · math.js edited after command started")
})

test("real checks and commands with uncertain syntax still decide checks", () => {
  for (
    const subject of [
      "git diff --check",
      "git diff --exit-code",
      "git status | grep math",
      "git status > status.txt",
      "git diff \"a;b\"",
      "git log --format='%h %s'",
      "git show $REV",
      "git status && npm test"
    ]
  ) {
    const turn = turnOf([edited, ran("npm test", 3, 1), ran(subject, 4, 0)])
    expect(Change.headline(turn)).toBe("exit 0 · historical · inputs unverified")
    expect(turn.checks).toEqual(ChangeRecord.evaluate({ exitCode: 0 }, undefined))
  }
  expect(Change.headline(turnOf([edited, ran("npm test", 3, 0), ran("git diff --check", 4, 2)])))
    .toBe("exit 2 · historical · inputs unverified")
})

test("a single trailing ; still ends a plain inspection, so it cannot hide an earlier failed check", () => {
  for (const subject of ["git status;", "git status ;", "git log -3; git show HEAD;", "git diff && jj st;"]) {
    const turn = turnOf([edited, ran("npm test", 3, 1), ran(subject, 4, 0)])
    expect(Change.headline(turn)).toBe("exit 1 · historical · inputs unverified")
    expect(turn.checks).toEqual(ChangeRecord.evaluate({ exitCode: 1 }, undefined))
  }
  for (const subject of ["git status;;", "git status; ;", "; git status", "git diff --check;", "git show $REV;"]) {
    const turn = turnOf([edited, ran("npm test", 3, 1), ran(subject, 4, 0)])
    expect(Change.headline(turn)).toBe("exit 0 · historical · inputs unverified")
    expect(turn.checks).toEqual(ChangeRecord.evaluate({ exitCode: 0 }, undefined))
  }
})

test("denied, unfinished, stopped and failed inspections stay distinct", () => {
  const failed = ran("npm test", 3, 1)
  const denied = turnOf([
    edited,
    failed,
    { flow: "bash", subject: "git status", startedAt: 4, status: "failed", denied: true }
  ])
  expect(denied.commands.map((entry) => entry.outcome)).toEqual(["exited", "denied"])
  expect(Change.headline(denied)).toBe("exit 1 · historical · inputs unverified")
  expect(denied.checks).toEqual(ChangeRecord.evaluate({ exitCode: 1 }, undefined))
  for (const [status, outcome] of [["running", "unfinished"], ["stopped", "stopped"], ["failed", "failed"]] as const) {
    const turn = turnOf([edited, failed, { flow: "bash", subject: "git status", startedAt: 4, status }])
    expect(turn.commands.map((entry) => entry.outcome)).toEqual(["exited", outcome])
    expect(Change.headline(turn)).toBe(`${outcome} · no confirmed exit`)
    expect(turn.checks).toEqual(ChangeRecord.evaluate({ exitCode: undefined }, undefined))
  }
  expect(Change.headline(turnOf([edited, failed, ran("git status", 4, 128)])))
    .toBe("exit 128 · historical · inputs unverified")
  const refused = turnOf([
    edited,
    { flow: "bash", subject: "npm test", startedAt: 3, status: "failed", denied: true },
    ran("git status", 4, 0)
  ])
  expect(refused.checks.status).toBe("not-run")
  expect(Change.headline(refused)).toBe("checks not run · denied")
})

test("a check that starts before an edit ends cannot check it, and ties keep journal order", () => {
  const long: Transcript.Call = { ...ran("npm test", 2, 0), endedAt: 6, inputs: [{ path: "math.js", changed: false }] }
  const during = turnOf([long, { ...edited, startedAt: 3, endedAt: 4 }])
  expect(during.commands[0]).toMatchObject({
    editedAfter: { path: "math.js", turn: 1 },
    staleInput: { path: "math.js", turn: 1, when: "during" }
  })
  expect(during.checks).toEqual(ChangeRecord.evaluate(undefined, undefined))
  expect(Change.headline(during)).toBe("checks not run · exit 0 · stale · math.js changed during command")
  const after = turnOf([{ ...long, endedAt: 3 }, { ...edited, startedAt: 3, endedAt: 4 }])
  expect(after.commands[0]!.staleInput).toEqual({ path: "math.js", turn: 1, when: "after" })
  expect(after.checks.status).toBe("not-run")
  const before = turnOf([{ ...edited, startedAt: 1, endedAt: 2 }, long])
  expect(before.commands[0]).not.toHaveProperty("editedAfter")
  expect(before.checks).toEqual(ChangeRecord.evaluate({ exitCode: 0 }, undefined))
  expect(Change.headline(before)).toBe("exit 0 · historical · inputs unverified")
  const formatted = turnOf([edited, { ...ran("npm run fmt", 3, 0), patches: [patch] }])
  expect(formatted.checks.status).toBe("not-run")
  expect(Change.headline(formatted)).toBe("checks not run · exit 0 · historical · math.js edited after command started")
})

test("a stopped, running or denied command with a spurious exit 0 has no confirmed exit", () => {
  for (const [status, outcome] of [["stopped", "stopped"], ["running", "unfinished"]] as const) {
    const turn = turnOf([edited, { ...ran("npm test", 3, 0), status }])
    expect(turn.commands[0]).toMatchObject({ outcome })
    expect(turn.commands[0]).not.toHaveProperty("exitCode")
    expect(turn.checks).toEqual(ChangeRecord.evaluate({ exitCode: undefined }, undefined))
    expect(Change.headline(turn)).toBe(`${outcome} · no confirmed exit`)
  }
  const denied = turnOf([edited, { ...ran("npm test", 3, 0), status: "failed", denied: true }])
  expect(denied.commands[0]).not.toHaveProperty("exitCode")
  expect(Change.headline(denied)).toBe("checks not run · denied")
  const transcript: Transcript.Transcript = {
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
      calls: [edited, { ...ran("npm test", 3, 0), status: "stopped" }, ran("git status", 4, 0)]
    }]
  }
  expect(Subagents.result(transcript)).not.toHaveProperty("check")
  const card = RunCard.worker(
    {
      id: "fix",
      title: "Fix",
      seat: "test",
      depth: 0,
      prompt: "",
      file: "worker",
      status: "done",
      startedAt: 1
    },
    transcript,
    10
  )
  expect(card.receipts.filter((line) => line.includes("exit"))).toEqual([])
})

test("a parsed record still ignores the successful inspections its headline ignored", () => {
  const turn = turnOf([edited, ran("npm test", 3, 1), ran("git status", 4, 0)])
  const parsed: Change.Turn = JSON.parse(JSON.stringify(turn))
  expect(parsed.commands.map((entry) => entry.inspection ?? false)).toEqual([false, true])
  expect(Change.headline(parsed)).toBe("exit 1 · historical · inputs unverified")
  expect(Change.details(parsed)).toBe(Change.details(turn))
  expect(JSON.stringify(parsed)).not.toMatch(/git status/)
})

test("./a and a are one input path, without joining unrelated paths or claiming a check", () => {
  const read = (path: string) => turnOf([{ ...ran("npm test", 1, 0), inputs: [{ path, changed: false }] }, edited])
  for (const path of ["./math.js", ".//math.js", "././math.js"]) {
    const turn = read(path)
    expect(turn.commands[0]!.observedInputs).toEqual([path])
    expect(turn.commands[0]!.staleInput).toEqual({ path: "math.js", turn: 1, when: "after" })
    expect(turn.checks.status).toBe("not-run")
  }
  for (const path of ["lib/math.js", "/math.js", "../math.js", "math.js.map"]) {
    const turn = read(path)
    expect(turn.commands[0]).not.toHaveProperty("staleInput")
    expect(Change.headline(turn)).toBe("checks not run · exit 0 · historical · math.js edited after command started")
  }
})
