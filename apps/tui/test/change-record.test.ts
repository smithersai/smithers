import * as ChangeRecord from "@smthrs/agent/ChangeRecord"
import * as AgentEvent from "@smthrs/harness/AgentEvent"
import * as ModelRequest from "@smthrs/model/ModelRequest"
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
  expect(Change.commandName("ls")).toBe("ls")
  for (const source of ["ls private", "ls -la", "ls; private", "lsof", "./ls"]) {
    expect(Change.commandName(source)).toBe("shell script")
  }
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

/** The verdict of a turn whose last check came before its last edit. */
const uncovered: ChangeRecord.Verdict = { status: "not-run", reason: "No check since the last edit" }

test("a successful plain inspection cannot hide an earlier failed check", () => {
  const calls = [edited, ran("npm test", 3, 1), ran("git status", 4, 0), ran("jj diff", 5, 0)]
  const turn = turnOf(calls)
  expect(turn.commands.map((entry) => entry.command)).toEqual(["npm test", "git …", "jj …"])
  const origins = turn.commands.map((entry) => calls.findIndex((origin) => Change.belongsTo(entry, origin)))
  expect(origins).toEqual([1, 2, 3])
  expect(Change.headline(turn)).toBe("npm test exit 1 · historical · inputs unverified")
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
    // An inspection before the edit was no check either.
    expect(turnOf([ran(subject, 1, 0), edited]).checks).toEqual(ChangeRecord.evaluate(undefined, undefined))
  }
  const earlier = turnOf([ran("npm test", 1, 0), edited, ran("git diff", 3, 0)])
  expect(earlier.checks.status).toBe("not-run")
  expect(earlier.checks).toEqual(uncovered)
  // Without any command, edited or not, there is still no attempt.
  for (const calls of [[], [edited]]) {
    expect(turnOf(calls).checks).toEqual(ChangeRecord.evaluate(undefined, undefined))
  }
  expect(Change.headline(earlier))
    .toBe("no check since edit · npm test exit 0 · historical · math.js edited after command started")
})

test("real checks and commands with uncertain syntax still decide checks", () => {
  for (
    const [subject, name] of [
      ["git diff --check", "git …"],
      ["git diff --exit-code", "git …"],
      ["git diff --no-index expected.txt actual.txt", "git …"],
      ["git status | grep math", "shell script"],
      ["git status > status.txt", "shell script"],
      ["git diff \"a;b\"", "shell script"],
      ["git log --format='%h %s'", "git …"],
      ["git show $REV", "shell script"],
      ["git status && npm test", "shell script"]
    ] as const
  ) {
    const turn = turnOf([edited, ran("npm test", 3, 1), ran(subject, 4, 0)])
    expect(Change.headline(turn)).toBe(`${name} exit 0 · historical · inputs unverified`)
    expect(turn.checks).toEqual(ChangeRecord.evaluate({ exitCode: 0 }, undefined))
  }
  expect(Change.headline(turnOf([edited, ran("npm test", 3, 0), ran("git diff --check", 4, 2)])))
    .toBe("git … exit 2 · historical · inputs unverified")
})

test("a single trailing ; still ends a plain inspection, so it cannot hide an earlier failed check", () => {
  for (const subject of ["git status;", "git status ;", "git log -3; git show HEAD;", "git diff && jj st;"]) {
    const turn = turnOf([edited, ran("npm test", 3, 1), ran(subject, 4, 0)])
    expect(Change.headline(turn)).toBe("npm test exit 1 · historical · inputs unverified")
    expect(turn.checks).toEqual(ChangeRecord.evaluate({ exitCode: 1 }, undefined))
  }
  for (const subject of ["git status;;", "git status; ;", "; git status", "git diff --check;", "git show $REV;"]) {
    const turn = turnOf([edited, ran("npm test", 3, 1), ran(subject, 4, 0)])
    expect(Change.headline(turn)).toBe("shell script exit 0 · historical · inputs unverified")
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
  expect(Change.headline(denied)).toBe("npm test exit 1 · historical · inputs unverified")
  expect(denied.checks).toEqual(ChangeRecord.evaluate({ exitCode: 1 }, undefined))
  for (const [status, outcome] of [["running", "unfinished"], ["stopped", "stopped"], ["failed", "failed"]] as const) {
    const turn = turnOf([edited, failed, { flow: "bash", subject: "git status", startedAt: 4, status }])
    expect(turn.commands.map((entry) => entry.outcome)).toEqual(["exited", outcome])
    expect(Change.headline(turn)).toBe(`${outcome} · no confirmed exit`)
    expect(turn.checks).toEqual(ChangeRecord.evaluate({ exitCode: undefined }, undefined))
  }
  expect(Change.headline(turnOf([edited, failed, ran("git status", 4, 128)])))
    .toBe("git … exit 128 · historical · inputs unverified")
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
  expect(during.checks).toEqual(uncovered)
  expect(Change.headline(during)).toBe("no check since edit · npm test exit 0 · stale · math.js changed during command")
  const after = turnOf([{ ...long, endedAt: 3 }, { ...edited, startedAt: 3, endedAt: 4 }])
  expect(after.commands[0]!.staleInput).toEqual({ path: "math.js", turn: 1, when: "after" })
  expect(after.checks.status).toBe("not-run")
  const before = turnOf([{ ...edited, startedAt: 1, endedAt: 2 }, long])
  expect(before.commands[0]).not.toHaveProperty("editedAfter")
  expect(before.checks).toEqual(ChangeRecord.evaluate({ exitCode: 0 }, undefined))
  expect(Change.headline(before)).toBe("npm test exit 0 · historical · inputs unverified")
  const again = turnOf([ran("npm test", 1, 1), edited, ran("npm test", 3, 0)])
  expect(again.checks).toEqual(ChangeRecord.evaluate({ exitCode: 0 }, undefined))
  const formatted = turnOf([edited, { ...ran("npm run fmt", 3, 0), patches: [patch] }])
  expect(formatted.checks.status).toBe("not-run")
  expect(Change.headline(formatted))
    .toBe("no check since edit · npm run fmt exit 0 · historical · math.js edited after command started")
})

test("a stopped, running or denied command with a spurious exit 0 has no confirmed exit", () => {
  for (const [status, outcome] of [["stopped", "stopped"], ["running", "unfinished"]] as const) {
    const turn = turnOf([edited, { ...ran("npm test", 3, 0), status }])
    expect(turn.commands[0]).toMatchObject({ outcome })
    expect(turn.commands[0]).not.toHaveProperty("exitCode")
    expect(turn.checks).toEqual(ChangeRecord.evaluate({ exitCode: undefined }, undefined))
    expect(Change.headline(turn)).toBe(`${outcome} · no confirmed exit`)
  }
  const stopped = turnOf([{ ...ran("npm test", 1, 0), status: "stopped" }, edited])
  expect(Change.headline(stopped)).toBe("checks not run · stopped · no confirmed exit")
  expect(stopped.checks).toEqual(uncovered)
  const denied = turnOf([edited, { ...ran("npm test", 3, 0), status: "failed", denied: true }])
  expect(denied.commands[0]).not.toHaveProperty("exitCode")
  expect(Change.headline(denied)).toBe("checks not run · denied")
  expect(denied.checks).toEqual(ChangeRecord.evaluate(undefined, undefined))
  const deniedFirst = turnOf([{ ...ran("npm test", 1, 0), status: "failed", denied: true }, edited])
  expect(deniedFirst.checks).toEqual(ChangeRecord.evaluate(undefined, undefined))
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
  expect(Change.headline(parsed)).toBe("npm test exit 1 · historical · inputs unverified")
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
    expect(Change.headline(turn))
      .toBe("no check since edit · npm test exit 0 · historical · math.js edited after command started")
  }
})

const recheck = "To check again, type ! and your command in Chat."
const replayed = (entries: ReadonlyArray<Session.Record>) => {
  const writer = Session.create(mkdtempSync(join(tmpdir(), "summary-header-")), "worker")
  for (const entry of entries) writer.append(entry)
  return Session.restore(Session.load(writer.file)).transcript
}
const asked = (text: string, at: number): Session.Record => ({ type: "user", at, text })
const answered = (prompt: string, answer: string, at: number): ReadonlyArray<Session.Record> => [
  {
    type: "event",
    at,
    event: new AgentEvent.Resolved({
      eventType: "flows.harness.resolved.v1",
      message: ModelRequest.Message.assistant(answer)
    })
  },
  { type: "outcome", at, prompt, outcome: { _tag: "done", answer } }
]
const shelled = (command: string, at: number, exitCode: number | null, cancelled = false): Session.Record => ({
  type: "shell",
  at,
  excluded: false,
  result: { command, exitCode, output: "", cancelled }
})
// The user asks for a fix, the edit lands, and the answer claims checks that never ran.
const claimed: ReadonlyArray<Session.Record> = [
  asked("fix add", 1),
  { ...cell, at: 2 },
  { ...edit.started, at: 3 },
  { type: "patch", receipt: { call: edit.id, patches: [patch] } },
  { ...edit.settled, at: 4 },
  ...answered("fix add", "All tests passed.", 5)
]
const chat = (transcript: Transcript.Transcript) => Summary.panel(transcript, "summary", "Summary", { workspace: true })

test("after an edit, the summary leads with the turn's evidence instead of an answer claiming checks passed", () => {
  const transcript = replayed(claimed)
  expect(Summary.panel(transcript).summary).toBe("1 file · checks not run")
  const { summary, rows } = chat(transcript)
  expect(summary).toBe(`1 file · checks not run. ${recheck}`)
  // The claim and the turn's expandable details stay on record.
  expect(rows[0]!.label).toBe("1 file · checks not run · fix add")
  expect(rows[0]!.details).toHaveLength(2)
  expect(rows.some((row) => row.label === "All tests passed.")).toBe(true)
})

test("a later prompt-only request keeps its own answer, not an earlier turn's evidence", () => {
  const transcript = replayed([
    ...claimed,
    asked("what does add do?", 6),
    ...answered("what does add do?", "It sums two numbers.", 7)
  ])
  expect(chat(transcript).summary).toBe("It sums two numbers.")
  expect(chat(transcript).rows[0]!.label).toBe("1 file · checks not run · fix add")
})

test("a cancelled !cmd reads as stopped with no exit, whatever code it reported", () => {
  for (const exitCode of [0, 130]) {
    const panel = chat(replayed([...claimed, shelled("npm test", 6, exitCode, true)]))
    expect(panel.summary).toBe("Ran npm test (stopped)")
    expect(panel.rows.at(-1)).toMatchObject({ label: "Ran npm test (stopped)", status: "cancelled" })
    expect(panel.rows[0]!.label).toBe("1 file · stopped · no confirmed exit · fix add")
  }
})

test("a !cmd's confirmed exit 0 leads the summary; a failed one or a plain inspection implies no success", () => {
  expect(chat(replayed([...claimed, shelled("npm test", 6, 0)])).summary)
    .toBe(`1 file · npm test exit 0 · historical · inputs unverified. ${recheck}`)
  expect(chat(replayed([shelled("npm test", 1, 0)])).summary).toBe(
    `npm test exit 0 · historical · inputs unverified. ${recheck}`
  )
  expect(chat(replayed([...claimed, shelled("npm test", 6, 1)])).summary)
    .toBe("failed: Ran npm test (exit 1) · historical · inputs unverified")
  expect(chat(replayed([...claimed, shelled("git status", 6, 0)])).summary).toBe(`1 file · checks not run. ${recheck}`)
})

test("a confirmed exit names its command, so an ls after an edit cannot pass for a check, and arguments stay private", () => {
  for (
    const [command, name] of [
      ["ls", "ls"],
      ["ls private-dir", "shell script"],
      ["npm test -- --token private", "npm test …"],
      ["login --password private", "shell script"]
    ] as const
  ) {
    const { summary, rows } = chat(replayed([...claimed, shelled(command, 6, 0)]))
    expect(summary).toBe(`1 file · ${name} exit 0 · historical · inputs unverified. ${recheck}`)
    expect(rows[0]!.label).toBe(`1 file · ${name} exit 0 · historical · inputs unverified · fix add`)
    // After an earlier failure, the latest command keeps the same short name and neither command's arguments show.
    expect(chat(replayed([shelled("npm test -- --token private", 1, 1), shelled(command, 2, 0)])).summary)
      .toBe(`Earlier exit 1 on row 1 · latest ${name} exit 0 · historical · inputs unverified. ${recheck}`)
  }
  // Naming a command changes no verdict, and an earlier failure keeps its own flag.
  expect(turnOf([edited, ran("ls", 3, 0)]).checks).toEqual(ChangeRecord.evaluate({ exitCode: 0 }, undefined))
  const failed = chat(replayed([shelled("npm test", 1, 1), shelled("ls", 2, 0)]))
  expect(failed.summary)
    .toBe(`Earlier exit 1 on row 1 · latest ls exit 0 · historical · inputs unverified. ${recheck}`)
  expect(failed.rows.map((row) => row.label)).toEqual(["Ran npm test (exit 1)", "Ran ls (exit 0)"])
})

test("a !cmd row says exit 0 only when it exited 0, and long rows stay within 240 characters and whole characters", () => {
  const row = (record: Session.Record) => chat(replayed([...claimed, record])).rows.at(-1)
  expect(row(shelled("npm test", 6, 0))).toMatchObject({ label: "Ran npm test (exit 0)", status: "done" })
  // No reported code is no exit, and never a success.
  const ended = row(shelled("npm test", 6, null))
  expect(ended).toMatchObject({ label: "Shell ended · outcome unknown: npm test" })
  expect(ended?.status).toBeUndefined()
  expect(row(shelled("npm test", 6, null, true))).toMatchObject({
    label: "Ran npm test (stopped)",
    status: "cancelled"
  })
  const wide = "😀".repeat(150)
  const shell = row(shelled(`cat ${wide}`, 6, 0))!.label
  const evidence = chat(replayed([asked(wide, 1), ...claimed.slice(1, 5), ...answered(wide, "All tests passed.", 5)]))
    .rows[0]!.label
  expect(shell.endsWith("… (exit 0)")).toBe(true)
  expect(evidence.startsWith("1 file · checks not run · 😀")).toBe(true)
  for (const label of [shell, evidence]) {
    expect(label.length).toBeLessThanOrEqual(240)
    expect(label).not.toMatch(/\p{Cs}/u)
  }
})

test("only the workspace's own Chat Summary says how to check again, in one bounded line", () => {
  const transcript = replayed([...claimed, shelled("npm test", 6, 0)])
  for (const panel of [Summary.panel(transcript), Summary.panel(transcript, "tab:fix", "Fix")]) {
    expect(panel.summary).toBe("1 file · npm test exit 0 · historical · inputs unverified")
  }
  expect(JSON.stringify(chat(transcript).rows)).not.toContain(recheck)
  expect(JSON.stringify(Change.record(transcript.items))).not.toContain(recheck)
  expect(chat(replayed([asked("hello", 1), ...answered("hello", "Hi there.", 2)])).summary).toBe("Hi there.")
  const deep = `${"deep/".repeat(60)}math.js`
  const wide = chat({
    ...Transcript.empty,
    items: [{
      kind: "cell",
      id: "c",
      index: 1,
      source: "",
      printed: "",
      prose: "",
      status: "done",
      startedAt: 1,
      calls: [ran("npm test", 1, 0), { ...edited, patches: [Changes.patch(deep, "a\n", "b\n")!] }]
    }]
  }).summary
  expect(wide.length).toBeLessThanOrEqual(240)
  expect(wide).toMatch(/^[^\r\n]+$/)
  expect(wide.startsWith("1 file · no check since edit · npm test exit 0 · historical · deep/deep/")).toBe(true)
  expect(wide.endsWith(`… ${recheck}`)).toBe(true)
})

const cellOf = (id: string, calls: ReadonlyArray<Transcript.Call>): Transcript.Item => ({
  kind: "cell",
  id,
  index: 1,
  source: "",
  printed: "",
  prose: "",
  status: "done",
  startedAt: 1,
  calls: [...calls]
})
const plain = `npm test exit 0 · historical · inputs unverified. ${recheck}`
const flag = (row: number, exit = 1, files = "", latest = "npm test") =>
  `${files}Earlier exit ${exit} on row ${row} · latest ${latest} exit 0 · historical · inputs unverified. ${recheck}`

test("a later exit 0 flags the latest turn's earlier nonzero exit by its row, never by its command", () => {
  const transcript = replayed([
    shelled("REVISION=1 node --test import.test.mjs", 1, 1),
    shelled("node --test import.test.mjs", 2, 0),
    shelled("node --test import.test.mjs", 3, 0)
  ])
  const { summary, rows } = chat(transcript)
  expect(summary).toBe(flag(1, 1, "", "node …"))
  // Only the latest command's short name shows: nothing of the earlier command, and no arguments.
  expect(summary).not.toMatch(/REVISION|shell script|--test|import/)
  expect(Summary.panel(transcript).summary)
    .toBe("Earlier exit 1 on row 1 · latest node … exit 0 · historical · inputs unverified")
  expect(rows.map((row) => row.label)).toEqual([
    "Ran REVISION=1 node --test import.test.mjs (exit 1)",
    "Ran node --test import.test.mjs (exit 0)",
    "Ran node --test import.test.mjs (exit 0)"
  ])
  // The record, its headline and details stay as they were, and the row locator is never serialized.
  const turn = Change.record(transcript.items).turns[0]!
  expect(Change.headline(turn)).toBe("node … exit 0 · historical · inputs unverified")
  expect(Change.details(turn).split("\n")).toEqual([
    "shell script exit 1 · historical · inputs unverified",
    "node … exit 0 · historical · inputs unverified",
    "node … exit 0 · historical · inputs unverified"
  ])
  expect(Change.itemOf(Change.earlierExit(turn)!)).toBe(rows[0]!.id)
  const parsed: Change.Turn = JSON.parse(JSON.stringify(turn))
  expect(Change.earlierExit(parsed)).toEqual(turn.commands[0]!)
  expect(Change.itemOf(Change.earlierExit(parsed)!)).toBeUndefined()
  for (const row of rows) expect(JSON.stringify(turn)).not.toContain(JSON.stringify(row.id))
})

test("the flagged row counts every rendered row and is the shell or cell holding that exit, not a duplicate", () => {
  const shells = chat(replayed([
    ...claimed,
    shelled("npm test", 6, 0),
    shelled("npm test", 7, 2),
    shelled("npm test", 8, 0)
  ]))
  expect(shells.rows.at(-2)).toMatchObject({ label: "Ran npm test (exit 2)", status: "failed" })
  expect(shells.summary).toBe(flag(shells.rows.length - 1, 2, "1 file · "))
  expect(shells.rows[0]!.label).toBe("1 file · npm test exit 0 · historical · inputs unverified · fix add")
  // Calls sharing one timestamp keep journal order, and the row is the cell holding the exit.
  const base = replayed(claimed)
  const before = Summary.panel(base).rows.length
  const cells = chat({
    ...base,
    items: [
      ...base.items,
      cellOf("later-a", [ran("npm test", 10, 0)]),
      cellOf("later-b", [ran("npm test", 10, 0), ran("npm test", 10, 1)]),
      cellOf("later-c", [ran("npm test", 10, 0), ran("git status", 10, 0)])
    ]
  })
  expect(cells.rows[before + 1]).toMatchObject({ id: "later-b", label: "Ran npm test (exit 1)" })
  expect(cells.summary).toBe(flag(before + 2, 1, "1 file · "))
})

test("stopped, denied, unfinished, missing and malformed exits, or a row id two rows share, are never flagged", () => {
  expect(chat(replayed([shelled("npm test", 1, 1, true), shelled("npm test", 2, 0)])).summary).toBe(plain)
  expect(chat(replayed([shelled("npm test", 1, null), shelled("npm test", 2, 0)])).summary).toBe(plain)
  const quiet = turnOf([
    { ...ran("npm test", 1, 1), status: "stopped" },
    { ...ran("npm test", 2, 1), status: "running" },
    { ...ran("npm test", 3, 1), status: "failed", denied: true },
    { flow: "bash", subject: "npm test", startedAt: 4, status: "failed" },
    ran("npm test", 5, Number.NaN),
    ran("npm test", 6, 1.5),
    ran("npm test", 7, -1),
    ran("npm test", 8, 256),
    ran("npm test", 9, Number.MAX_SAFE_INTEGER + 1),
    ran("npm test", 10, 0)
  ])
  expect(Change.headline(quiet)).toBe("npm test exit 0 · historical · inputs unverified")
  expect(Change.earlierExit(quiet)).toBeUndefined()
  const odd = [cellOf("odd", [ran("npm test", 1, Number.NaN), ran("npm test", 2, 0)])]
  expect(chat({ ...Transcript.empty, items: odd }).summary).toBe(plain)
  const twins = [cellOf("twin", [ran("npm test", 1, 1)]), cellOf("twin", [ran("npm test", 2, 0)])]
  expect(chat({ ...Transcript.empty, items: twins }).summary).toBe(plain)
  expect(chat({ ...Transcript.empty, items: [cellOf("first", [ran("npm test", 1, 1)]), twins[1]!] }).summary)
    .toBe(flag(1))
})

test("only the latest turn's most recent earlier nonzero exit is flagged, under the existing precedence", () => {
  const calls = [ran("npm test", 1, 3), ran("npm test", 2, 0), ran("npm test", 3, 2), ran("npm test", 4, 0)]
  const recent = Change.earlierExit(turnOf(calls))!
  expect(recent.exitCode).toBe(2)
  expect(calls.findIndex((origin) => Change.belongsTo(recent, origin))).toBe(2)
  expect(Change.itemOf(recent)).toBe("c")
  expect(Change.earlierExit(turnOf([...calls, ran("npm test", 5, 1)]))).toBeUndefined()
  const unrelated = chat(replayed([
    asked("first", 1),
    shelled("npm test", 2, 1),
    asked("second", 3),
    shelled("npm test", 4, 0)
  ]))
  expect(unrelated.summary).toBe(plain)
  expect(unrelated.rows[0]!.label).toBe("npm test exit 1 · historical · inputs unverified · first")
  const flipped = [shelled("npm test", 1, 1), shelled("npm test", 2, 0)]
  expect(chat(replayed([...flipped, asked("why?", 3), ...answered("why?", "It was flaky.", 4)])).summary)
    .toBe("It was flaky.")
  expect(chat(replayed([...flipped, shelled("npm test", 3, 1)])).summary)
    .toBe("failed: Ran npm test (exit 1) · historical · inputs unverified")
  expect(chat(replayed([...flipped, shelled("npm test", 3, 1, true)])).summary).toBe("Ran npm test (stopped)")
  // A successful plain inspection neither flags nor hides the failure before it.
  expect(chat(replayed([shelled("npm test", 1, 1), shelled("git status", 2, 0)])).summary)
    .toBe(`npm test exit 1 · historical · inputs unverified. ${recheck}`)
  expect(chat(replayed([...flipped, shelled("git status", 3, 0)])).summary).toBe(flag(1))
  // Counts and no check since edit still lead.
  const unchecked = [cellOf("work", [ran("npm test", 1, 1), ran("npm test", 3, 0), { ...edited, startedAt: 4 }])]
  const line = "1 file · no check since edit · Earlier exit 1 on row 1 · latest npm test exit 0 · historical"
  expect(chat({ ...Transcript.empty, items: unchecked }).summary)
    .toBe(`${line} · math.js edited after command started. ${recheck}`)
})

const requested: Transcript.Call = {
  flow: "edit",
  subject: "math.js",
  startedAt: 3,
  endedAt: 4,
  status: "ok",
  change: { path: "math.js", removed: "private before\n", added: "private after\n" }
}
const checked: Transcript.Call = { ...ran("npm test", 1, 0), endedAt: 2, inputs: [{ path: "math.js", changed: false }] }
const diffsOf = (calls: ReadonlyArray<Transcript.Call>) =>
  chat({ ...Transcript.empty, items: [cellOf("old", calls)] }).rows[0]!.details
    .flatMap((block) => block.kind === "diff" ? [block.path] : [])

test("an old journal's change-only edit moves the edit clock and draws its diff, without counts or undo", () => {
  const turn = turnOf([checked, requested])
  expect(turn.files).toEqual([])
  expect(turn.commands[0]).toMatchObject({
    editedAfter: { path: "math.js", turn: 1 },
    staleInput: { path: "math.js", turn: 1, when: "after" }
  })
  expect(turn.checks.status).toBe("not-run")
  expect(Change.headline(turn)).toBe("no check since edit · npm test exit 0 · stale · math.js changed after command")
  expect(JSON.stringify(turn)).not.toMatch(/private/)
  const { summary, rows } = chat({ ...Transcript.empty, items: [cellOf("old", [checked, requested])] })
  expect(summary).toBe(`no check since edit · npm test exit 0 · stale · math.js changed after command. ${recheck}`)
  expect(rows[0]).toMatchObject({ label: "Updated math.js", status: "done" })
  expect(diffsOf([checked, requested])).toEqual(["math.js"])
  // A failed, running, denied or no-op call moves nothing, and an empty receipt is authoritative.
  const guards: ReadonlyArray<Transcript.Call> = [
    { ...requested, status: "failed" },
    { ...requested, status: "running" },
    { ...requested, status: "failed", denied: true },
    { ...requested, denied: true },
    { ...requested, patches: [] }
  ]
  for (const guard of guards) {
    const unmoved = turnOf([checked, guard])
    expect(unmoved.commands[0]).not.toHaveProperty("editedAfter")
    expect(unmoved.commands[0]).not.toHaveProperty("staleInput")
    expect(unmoved.checks).toEqual(ChangeRecord.evaluate({ exitCode: 0 }, undefined))
    expect(diffsOf([checked, guard])).toEqual([])
  }
  // A real receipt stays authoritative over the requested change.
  const receipt = { ...requested, patches: [Changes.patch("lib/math.js", "a\n", "b\n")!] }
  const patched = turnOf([checked, receipt])
  expect(patched.files.map((file) => file.path)).toEqual(["lib/math.js"])
  expect(patched.commands[0]).toMatchObject({ editedAfter: { path: "lib/math.js", turn: 1 } })
  expect(patched.commands[0]).not.toHaveProperty("staleInput")
  expect(diffsOf([checked, receipt])).toEqual(["lib/math.js"])
})

test("a saved journal from before patch receipts still leaves its edit's checks not run", () => {
  const legacy = replayed([
    asked("fix add", 1),
    shelled("npm test", 2, 0),
    { ...cell, at: 3 },
    { ...edit.started, at: 4 },
    { ...edit.settled, at: 5 },
    ...answered("fix add", "All tests passed.", 6)
  ])
  const turn = Change.record(legacy.items).turns[0]!
  expect(turn.files).toEqual([])
  expect(turn.checks.status).toBe("not-run")
  expect(turn.commands).toEqual([
    expect.objectContaining({ exitCode: 0, editedAfter: expect.objectContaining({ turn: 1 }) })
  ])
  const { summary, rows } = chat(legacy)
  expect(summary.startsWith("no check since edit · npm test exit 0 · historical · ")).toBe(true)
  expect(rows[0]!.label.startsWith("no check since edit · npm test exit 0 · historical · ")).toBe(true)
  expect(rows.some((row) => row.details.some((block) => block.kind === "diff"))).toBe(true)
  expect(rows.some((row) => row.label.startsWith("Undone"))).toBe(false)
})

test("an unconfirmed launch stays unknown whatever result it carries, and only a cancelled one reads stopped", () => {
  const launched = Transcript.shellStart(Transcript.empty, "npm test", false, 1)
  const id = launched.items[0]!.id
  for (const cancelled of [true, false]) {
    for (const exitCode of [null, 0, 1, 256]) {
      const result = { command: "npm test", output: "", exitCode, cancelled }
      const turn = Change.record(Transcript.shellUnconfirmed(launched, id, result).items).turns[0]!
      expect(turn.commands[0]).toMatchObject({ outcome: "unknown", status: "unknown" })
      expect(turn.commands[0]).not.toHaveProperty("exitCode")
      expect(turn.checks).toEqual(ChangeRecord.evaluate({ exitCode: undefined }, undefined))
      expect(Change.headline(turn)).toBe("unknown · no confirmed exit")
    }
  }
  const cancelled = { command: "npm test", output: "", exitCode: null, cancelled: true }
  const stopped = Change.record(Transcript.shellDone(launched, id, cancelled).items).turns[0]!
  expect(stopped.commands[0]).toMatchObject({ outcome: "stopped" })
  expect(Change.headline(stopped)).toBe("stopped · no confirmed exit")
})

test("an unconfirmed launch's row claims no status or exit, and its label and summary stay unknown", () => {
  const launched = Transcript.shellStart(Transcript.empty, "npm test", false, 1)
  const id = launched.items[0]!.id
  const unknown = "Launch recorded · outcome unknown: npm test"
  for (const cancelled of [true, false]) {
    for (const exitCode of [null, 0, 1, 256]) {
      const result = { command: "npm test", output: "", exitCode, cancelled }
      const { summary, rows } = chat(Transcript.shellUnconfirmed(launched, id, result))
      expect(rows[0]!.label).toBe(unknown)
      expect(rows[0]).not.toHaveProperty("status")
      expect(summary).toBe(unknown)
    }
  }
})

type Journal = readonly [worker: string | undefined, calls: ReadonlyArray<Transcript.Call>]
const raced: Transcript.Call = { ...ran("npm test", 5, 0), endedAt: 6, inputs: [{ path: "math.js", changed: false }] }
const editAt = (at: number, path = "math.js"): Transcript.Call => ({
  ...edited,
  startedAt: at,
  endedAt: at,
  patches: [Changes.patch(path, "a\n", "b\n")!]
})
/** The only command's claims in both concatenation orders. Edits are named by journal, since turn numbers move. */
const claims = (journals: ReadonlyArray<Journal>) =>
  [journals, [...journals].reverse()].map((order) => {
    const owners = new Map<Transcript.Item, string>()
    const items = order.map(([worker, calls]) => {
      const item = cellOf(worker ?? "chat", calls)
      if (worker !== undefined) owners.set(item, worker)
      return item
    })
    const { turns } = Change.record(items, undefined, owners)
    const by = (edit?: { readonly path: string; readonly turn: number }) =>
      edit && `${turns[edit.turn - 1]!.worker ?? "chat"}:${edit.path}`
    const entry = turns.flatMap((turn) => turn.commands)[0]!
    return { edited: by(entry.editedAfter), stale: by(entry.staleInput), evidence: Change.evidence(entry) }
  })
const unclaimed = { edited: undefined, stale: undefined, evidence: "historical · inputs unverified" }

test("an unresolved .. never names a stale input, while plain spellings of one path still do", () => {
  const entryOf = (cwd: string, input: string, path: string) => {
    const calls = [{ ...raced, inputs: [{ path: input, changed: false }] }, editAt(7, path)]
    return Change.review([cellOf("c", calls)], cwd)[0]!.commands[0]!
  }
  // `/repo/link` can point to `/repo/real/sub`, which makes `/repo/link/../spec` the file `/repo/real/spec`.
  for (
    const [cwd, input, path] of [
      ["/repo", "/repo/link/../spec", "/repo/spec"],
      ["/repo", "link/../spec", "/repo/spec"],
      ["/repo", "/repo/spec", "/repo/link/../spec"],
      ["/repo/link", "../spec", "/repo/spec"],
      ["/repo/link/..", "spec", "/repo/spec"]
    ] as const
  ) {
    const entry = entryOf(cwd, input, path)
    expect(entry).not.toHaveProperty("staleInput")
    expect(Change.evidence(entry)).toContain("edited after command started")
    expect(JSON.stringify(entry)).not.toContain("/repo")
  }
  for (const input of ["spec", "./spec", ".//spec", "/repo/spec", "/repo/./spec", "/repo//spec"]) {
    const entry = entryOf("/repo/", input, "/repo/spec")
    expect(entry.staleInput).toEqual({ path: "spec", turn: 1, when: "after" })
    expect(JSON.stringify(entry)).not.toContain("/repo")
  }
})

test("an edit in another journal's same millisecond is never called later, in either concatenation order", () => {
  for (const [runner, editor] of [[undefined, "fix"], ["fix", undefined], ["fix", "docs"]] as const) {
    expect(claims([[runner, [raced]], [editor, [editAt(5)]]])).toEqual([unclaimed, unclaimed])
  }
})

test("a tied edit in another journal does not hide a strictly later one", () => {
  const later = { edited: "chat:math.js", stale: "chat:math.js", evidence: "stale · math.js changed after command" }
  for (const path of ["math.js", "lib.js"]) {
    expect(claims([["fix", [raced]], ["docs", [editAt(5, path)]], [undefined, [editAt(7)]]])).toEqual([later, later])
  }
})

test("a journal still orders its own ties when another journal edits in the same millisecond", () => {
  const own = { edited: "fix:math.js", stale: "fix:math.js", evidence: "stale · math.js changed during command" }
  expect(claims([["fix", [raced, editAt(5)]], ["docs", [editAt(5)]]])).toEqual([own, own])
  expect(claims([["fix", [editAt(5), raced]], ["docs", [editAt(5)]]])).toEqual([unclaimed, unclaimed])
})

test("an edit in the millisecond a command ended is after its start, but never called during or after it", () => {
  const evidence = "historical · math.js edited after command started"
  for (const [runner, editor] of [[undefined, "fix"], ["fix", undefined], ["fix", "docs"]] as const) {
    const unordered = { edited: `${editor ?? "chat"}:math.js`, stale: undefined, evidence }
    expect(claims([[runner, [raced]], [editor, [editAt(6)]]])).toEqual([unordered, unordered])
  }
  const own = turnOf([raced, editAt(6)]).commands[0]!
  expect(own).not.toHaveProperty("staleInput")
  expect(Change.evidence(own)).toBe(evidence)
})

test("an edit tied with a command's end hides neither a strictly later edit nor a measured input change", () => {
  const later = { edited: "docs:math.js", stale: "chat:math.js", evidence: "stale · math.js changed after command" }
  expect(claims([["fix", [raced]], ["docs", [editAt(6)]], [undefined, [editAt(7)]]])).toEqual([later, later])
  const measured = { ...raced, inputs: [{ path: "math.js", changed: true }] }
  const during = { edited: "docs:math.js", stale: "fix:math.js", evidence: "stale · math.js changed during command" }
  expect(claims([["fix", [measured]], ["docs", [editAt(6)]]])).toEqual([during, during])
})

test("edits tied with both a command's start and its end do not hide a strictly later one", () => {
  const tied = [editAt(5), editAt(6)]
  const one = { edited: "docs:math.js", stale: "docs:math.js", evidence: "stale · math.js changed after command" }
  expect(claims([["fix", [raced]], ["docs", [...tied, editAt(7)]]])).toEqual([one, one])
  // A third journal's later edit is the one named, so neither tie was.
  const two = { ...one, stale: "chat:math.js" }
  expect(claims([["fix", [raced]], ["docs", tied], [undefined, [editAt(7)]]])).toEqual([two, two])
  // The ties alone still claim no stale input.
  const none = { ...one, stale: undefined, evidence: "historical · math.js edited after command started" }
  expect(claims([["fix", [raced]], ["docs", tied]])).toEqual([none, none])
})

test("an edit during a command is named before one after it, whichever input is declared first", () => {
  const during = { edited: "docs:math.js", stale: "docs:math.js", evidence: "stale · math.js changed during command" }
  for (const paths of [["lib.js", "math.js"], ["math.js", "lib.js"]]) {
    const run: Transcript.Call = { ...raced, endedAt: 8, inputs: paths.map((path) => ({ path, changed: false })) }
    expect(claims([["fix", [run]], ["docs", [editAt(6), editAt(9, "lib.js")]]])).toEqual([during, during])
  }
})

/** One turn per journal, from its cells in journal order. */
const turnsOf = (journals: Readonly<Record<string, ReadonlyArray<ReadonlyArray<Transcript.Call>>>>) => {
  const owners = new Map<Transcript.Item, string>()
  for (const [worker, cells] of Object.entries(journals)) {
    for (const [index, calls] of cells.entries()) owners.set(cellOf(`${worker}-${index}`, calls), worker)
  }
  return Change.record([...owners.keys()], undefined, owners).turns
}
const checkAt = (at: number, endedAt = at + 20): Transcript.Call => ({
  ...ran("npm test", at, 0),
  endedAt,
  inputs: [{ path: "math.js", changed: false }]
})

test("an edit in a later cell leaves checks not run when the clock goes back after the check's cell", () => {
  // The clock goes back between the cells, or already during the check.
  for (const endedAt of [1100, 700]) {
    const turn = turnsOf({ fix: [[checkAt(1000, endedAt)], [editAt(700)]] })[0]!
    expect(turn.checks).toEqual(uncovered)
    expect(turn.checks.status).toBe("not-run")
    expect(turn.commands).toHaveLength(1)
    expect(turn.commands[0]).toMatchObject({
      command: "npm test",
      outcome: "exited",
      exitCode: 0,
      editedAfter: { path: "math.js", turn: 1 },
      // The later cell proves the order, so moving its edit must not turn it into an unordered tie.
      staleInput: { path: "math.js", turn: 1, when: "after" }
    })
    expect(Change.headline(turn)).toBe("no check since edit · npm test exit 0 · stale · math.js changed after command")
  }
})

test("a check in a later cell still covers an earlier edit when the clock goes back, and history keeps cell order", () => {
  const turn = turnsOf({
    fix: [[ran("npm test", 900, 1), editAt(1000)], [ran("npm test", 700, 0)], [ran("git status", 710, 0)]]
  })[0]!
  expect(turn.commands.map((entry) => entry.exitCode)).toEqual([1, 0, 0])
  expect(turn.commands.map((entry) => entry.inspection ?? false)).toEqual([false, false, true])
  expect(turn.commands[1]).not.toHaveProperty("editedAfter")
  expect(turn.checks).toEqual(ChangeRecord.evaluate({ exitCode: 0 }, undefined))
  expect(Change.headline(turn)).toBe("npm test exit 0 · historical · inputs unverified")
})

test("calls in one cell keep their time order after the clock goes back", () => {
  const earlier = [ran("ls", 1000, 0)]
  const during = turnsOf({ fix: [earlier, [editAt(710), checkAt(700)]] })[0]!
  expect(during.checks.status).toBe("not-run")
  expect(during.commands.at(-1)!.staleInput).toEqual({ path: "math.js", turn: 1, when: "during" })
  const before = turnsOf({ fix: [earlier, [checkAt(700), editAt(690)]] })[0]!
  expect(before.checks).toEqual(ChangeRecord.evaluate({ exitCode: 0 }, undefined))
  expect(before.commands.at(-1)).not.toHaveProperty("editedAfter")
})

type Clocked = ReadonlyArray<readonly [record: typeof cell, at: number]>
/** The turn a real journal restores when one cell's recorded call events carry these wall-clock times. */
const clocked = (events: Clocked) => {
  const writer = Session.create(mkdtempSync(join(tmpdir(), "change-clock-")), "worker")
  writer.append({ type: "user", at: 1, text: "fix" })
  writer.append({ ...cell, at: 90 })
  for (const [record, at] of events) {
    if (record === edit.settled) writer.append({ type: "patch", receipt: { call: edit.id, patches: [patch] } })
    if (record === bash.settled) {
      const inputs = [{ path: "math.js", changed: false }]
      writer.append({ type: "patch", receipt: { call: bash.id, inputs, patches: [] } })
    }
    writer.append({ ...record, at })
  }
  return Change.record(Session.restore(Session.load(writer.file)).transcript.items).turns[0]!
}

test("a check journaled after an edit covers it when the clock goes back during their cell", () => {
  // The clock goes back between the calls, or already during the edit.
  const orders: ReadonlyArray<Clocked> = [
    [[edit.started, 100], [edit.settled, 101], [bash.started, 50], [bash.settled, 51]],
    [[edit.started, 100], [edit.settled, 50], [bash.started, 51], [bash.settled, 52]]
  ]
  for (const events of orders) {
    const turn = clocked(events)
    expect(turn.checks).toEqual(ChangeRecord.evaluate({ exitCode: 1 }, undefined))
    expect(turn.commands).toHaveLength(1)
    expect(turn.commands[0]).not.toHaveProperty("editedAfter")
    expect(turn.commands[0]).not.toHaveProperty("staleInput")
  }
})

test("an edit journaled after a check is not hidden when the clock goes back during their cell", () => {
  // The clock goes back between the calls, or already during the check.
  const orders: ReadonlyArray<Clocked> = [
    [[bash.started, 100], [bash.settled, 101], [edit.started, 50], [edit.settled, 51]],
    [[bash.started, 100], [bash.settled, 50], [edit.started, 51], [edit.settled, 52]]
  ]
  for (const events of orders) {
    const turn = clocked(events)
    expect(turn.checks.status).toBe("not-run")
    expect(turn.commands).toHaveLength(1)
    expect(turn.commands[0]!.editedAfter).toEqual({ path: "math.js", turn: 1 })
    expect(turn.commands[0]!.staleInput).toEqual({ path: "math.js", turn: 1, when: "after" })
  }
})

test("a check that overlaps an edit never covers it when the clock goes back during their cell", () => {
  const orders: ReadonlyArray<readonly [when: "during" | "after", events: Clocked]> = [
    ["during", [[edit.started, 100], [bash.started, 50], [edit.settled, 51], [bash.settled, 52]]],
    ["after", [[edit.started, 100], [bash.started, 50], [bash.settled, 51], [edit.settled, 52]]],
    ["during", [[bash.started, 100], [edit.started, 50], [edit.settled, 51], [bash.settled, 52]]],
    ["after", [[bash.started, 100], [edit.started, 50], [bash.settled, 51], [edit.settled, 52]]]
  ]
  for (const [when, events] of orders) {
    const turn = clocked(events)
    expect(turn.checks.status).toBe("not-run")
    expect(turn.commands[0]!.staleInput).toEqual({ path: "math.js", turn: 1, when })
  }
})

test("live call times keep event order when the clock goes back, including a call the turn's end settles", () => {
  const resolved = fixture.find(({ event }) => event._tag === "resolved")!
  const events: Clocked = [
    [cell, 90],
    [bash.started, 100],
    [bash.settled, 50],
    [edit.started, 40],
    [resolved, 30]
  ]
  const live = events.reduce((state, [record, at]) => Transcript.apply(state, record.event, at), Transcript.empty)
  const calls = live.items.flatMap((item) => item.kind === "cell" ? item.calls : [])
  expect(calls.map((entry) => [entry.startedAt, entry.endedAt])).toEqual([[100, 101], [102, 103]])
})

test("a shell launched after the clock goes back keeps its time against the cell it can overlap", () => {
  const statusOf = (at: number) =>
    Change.record([
      cellOf("first", [ran("ls", 1000, 0)]),
      cellOf("second", [editAt(700)]),
      Transcript.shellStart(Transcript.empty, "npm test", false, at).items[0]!
    ]).turns[0]!.checks.status
  expect(statusOf(690)).toBe("not-run")
  expect(statusOf(710)).toBe("unknown")
})

/** An undo of `math.js`, with only the fields a record reads. */
const undoAt = (at: number) => {
  const note: Partial<Transcript.Item> = { kind: "note", id: "undo", at, undoPaths: ["math.js"] }
  return note as Transcript.Item
}

test("an edit or undo after a !cmd or cell check is not hidden when the clock goes back before it", () => {
  const shell = replayed([shelled("npm test", 1000, 0)]).items
  for (const check of [shell, [cellOf("check", [ran("npm test", 1000, 0)])]]) {
    for (const later of [cellOf("edit", [{ ...editAt(600), startedAt: 550 }]), undoAt(550)]) {
      const turn = Change.record([...check, later]).turns[0]!
      expect(turn.checks.status).toBe("not-run")
      expect(turn.commands[0]!.editedAfter).toEqual({ path: "math.js", turn: 1 })
    }
  }
})

/** The stale input of a check measured from 1000 to 1050, first on an unmoved clock, then on one already moved. */
const staleAfter = (...later: ReadonlyArray<Transcript.Item>) =>
  [[], [cellOf("first", [ran("ls", 2000, 0)])]].map((first) =>
    Change.record([...first, cellOf("check", [checkAt(1000, 1050)]), ...later]).turns[0]!.commands.at(-1)!.staleInput
  )
const tiedWithEnd = cellOf("tied", [editAt(1050)])

test("an edit or undo after a measured check makes it stale when the clock goes back, even behind a true tie", () => {
  const stale = { path: "math.js", turn: 1, when: "after" } as const
  for (const later of [cellOf("edit", [editAt(500)]), undoAt(500)]) {
    expect(staleAfter(later)).toEqual([stale, stale])
    expect(staleAfter(tiedWithEnd, later)).toEqual([stale, stale])
  }
})

test("a later cell's edit in the millisecond a check ended stays unordered when the clock does not go back", () => {
  expect(staleAfter(tiedWithEnd)).toEqual([undefined, undefined])
})

test("a clock that goes back in one journal places nothing in another", () => {
  const apart = turnsOf({ fix: [[checkAt(1000)]], docs: [[editAt(700)]] })[0]!
  expect(apart.checks).toEqual(ChangeRecord.evaluate({ exitCode: 0 }, undefined))
  expect(apart.commands[0]).not.toHaveProperty("editedAfter")
  // The edit moves past its own journal's check, never past the other journal's.
  const [fix, docs] = turnsOf({ fix: [[checkAt(1000)], [editAt(700)]], docs: [[checkAt(800)]] })
  expect(fix!.checks.status).toBe("not-run")
  expect(docs!.checks).toEqual(ChangeRecord.evaluate({ exitCode: 0 }, undefined))
  expect(docs!.commands[0]).not.toHaveProperty("editedAfter")
  expect(docs!.commands[0]).not.toHaveProperty("staleInput")
  // Another journal's strictly later edit is still named.
  const named = turnsOf({ fix: [[checkAt(1000)], [editAt(700)]], docs: [[editAt(1200)]] })[0]!
  expect(named.commands[0]!.staleInput).toEqual({ path: "math.js", turn: 2, when: "after" })
})

test("another journal's tie does not hide an edit the command's own journal moved forward", () => {
  // The other journal's edit ties with the check's start and end, then with its end alone.
  for (const end of [100, 105]) {
    const tied = cellOf("docs", [editAt(end)])
    const items = [cellOf("check", [checkAt(100, end)]), cellOf("edit", [{ ...editAt(11), startedAt: 10 }]), tied]
    const turn = Change.record(items, undefined, new Map([[tied, "docs"]])).turns[0]!
    expect(turn.checks.status).toBe("not-run")
    // Tied with the end alone, the other journal's edit still finished after the start.
    expect(turn.commands[0]!.editedAfter).toEqual({ path: "math.js", turn: end === 100 ? 1 : 2 })
    expect(turn.commands[0]!.staleInput).toEqual({ path: "math.js", turn: 1, when: "after" })
  }
})

test("an edit another journal moved forward stays unordered, even beside that journal's tie", () => {
  const [fix] = turnsOf({
    fix: [[checkAt(100, 100)]],
    docs: [[editAt(100)], [{ ...editAt(11), startedAt: 10 }]]
  })
  expect(fix!.checks).toEqual(ChangeRecord.evaluate({ exitCode: 0 }, undefined))
  expect(fix!.commands[0]).not.toHaveProperty("editedAfter")
  expect(fix!.commands[0]).not.toHaveProperty("staleInput")
})

test("a long cell row is clipped to whole characters", () => {
  const items = [cellOf("long", [ran(`echo ${"a".repeat(210)}😀`, 1, 0)])]
  expect(chat({ ...Transcript.empty, items }).rows[0]!.label).toBe(`Ran echo ${"a".repeat(210)}…`)
})

test("a long undone cell row is clipped to whole characters", () => {
  const { rows } = chat({
    ...Transcript.empty,
    items: [{
      kind: "cell",
      id: "undone",
      index: 1,
      source: "",
      printed: "",
      prose: "",
      status: "rejected",
      error: `${"a".repeat(221)}😀`,
      startedAt: 1,
      calls: [{ ...edited, patches: [{ ...patch, undone: true }] }]
    }]
  })
  expect(rows[0]).toMatchObject({ label: `Undone: Rejected: ${"a".repeat(221)}…`, status: "cancelled" })
})

test("only a safe integer exit from 0 to 255 is confirmed, in cell and !cmd rows and records", () => {
  for (const exit of [0, 255]) expect(Change.confirmed(exit)).toBe(true)
  for (const exit of [-1, 256, Number.NaN, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1, null, undefined, "0"]) {
    expect(Change.confirmed(exit)).toBe(false)
  }
  for (const exit of [256, -1, Number.NaN, 1.5]) {
    const turn = turnOf([edited, ran("npm test", 3, exit)])
    expect(turn.commands[0]).toMatchObject({ outcome: "unknown" })
    expect(turn.commands[0]).not.toHaveProperty("exitCode")
    expect(turn.checks).toEqual(ChangeRecord.evaluate({ exitCode: undefined }, undefined))
    expect(Change.details(turn).split("\n").at(-1)).toBe("npm test · unknown · no confirmed exit")
    const cells = chat({ ...Transcript.empty, items: [cellOf("odd", [edited, ran("npm test", 3, exit)])] })
    expect(cells.rows[0]!.label).toBe("Updated math.js; Ran npm test")
    expect(cells.summary).toBe(`1 file · unknown · no confirmed exit. ${recheck}`)
  }
  for (const exit of [256, -1, 1.5]) {
    const panel = chat(replayed([...claimed, shelled("npm test", 6, exit)]))
    expect(panel.summary).toBe("Shell ended · outcome unknown: npm test")
    expect(panel.rows.at(-1)).toMatchObject({ label: "Shell ended · outcome unknown: npm test" })
    expect(panel.rows.at(-1)?.status).toBeUndefined()
    expect(panel.rows[0]!.label).toBe("1 file · unknown · no confirmed exit · fix add")
  }
  const top = chat(replayed([...claimed, shelled("npm test", 6, 255)]))
  expect(top.rows.at(-1)).toMatchObject({ label: "Ran npm test (exit 255)", status: "failed" })
  expect(top.rows[0]!.label).toBe("1 file · npm test exit 255 · historical · inputs unverified · fix add")
  expect(chat({ ...Transcript.empty, items: [cellOf("top", [ran("npm test", 1, 255)])] }).rows[0]!.label)
    .toBe("Ran npm test (exit 255)")
  const flipped = turnOf([ran("npm test", 1, 255), ran("npm test", 2, 0)])
  expect(Change.earlierExit(flipped)?.exitCode).toBe(255)
  const [failed, passed] = flipped.commands
  const parsed: Change.Turn = { ...flipped, commands: [{ ...failed!, exitCode: 256 }, passed!] }
  expect(Change.earlierExit(parsed)).toBeUndefined()
})
