/**
 * Sessions on disk: one JSONL file per conversation, under
 * `~/.smithers/tui/sessions/<cwd slug>/` (or `$SMITHERS_TUI_SESSION_DIR`).
 *
 * The file is the transcript's own input: prompts, every harness event but
 * the model's token deltas, shell results and turn outcomes. Folding it
 * again rebuilds the screen and the conversation the next turn is told.
 * Credential shapes in that text are redacted before a line reaches the disk.
 */
import * as Redaction from "@smthrs/journal/Redaction"
import type * as FailureCopy from "@smthrs/model/FailureCopy"
import * as PromptQueue from "@smthrs/rpc/PromptQueue"
import { Data } from "effect"
import { spawnSync } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import {
  appendFileSync,
  chmodSync,
  closeSync,
  existsSync,
  fstatSync,
  ftruncateSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync
} from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, join, resolve } from "node:path"
import { StringDecoder } from "node:string_decoder"
import type * as Activity from "./activity.ts"
import * as Change from "./change-record.ts"
import type * as Changes from "./changes.ts"
import type * as Context from "./context.ts"
import * as Debug from "./debug.ts"
import type * as Extension from "./extension.ts"
import * as Failures from "./failures.ts"
import type * as Flows from "./flows.ts"
import type * as Monitors from "./monitors.ts"
import * as Panels from "./panels.ts"
import * as Shell from "./shell.ts"
import * as Transcript from "./transcript.ts"
import type * as Workspace from "./workspace.ts"

/** A direct call retained while discovery decides between a flow and an agent. */
export interface FlowCommand {
  readonly id: string
  readonly flow: string
  readonly argument: string
  readonly request: string
  readonly at: number
}

/**
 * Who sent a prompt: a person from the composer, or a button, key or view whose
 * words no person typed. Absent only in files from before both were recorded.
 */
export type By = "user" | "action"

/** A waiting follow-up. */
export interface Queued extends PromptQueue.Prompt {
  readonly by?: By
}

export type Record =
  | { readonly type: "caption"; readonly prose: string }
  /** A worker's card is placed here and drawn in its own file's `card` record. */
  | { readonly type: "panel"; readonly panel: Panels.Panel; readonly placement?: "card" }
  /** A panel published as a chat card; its transcript item and its `ui:<id>` view. */
  | { readonly type: "card"; readonly at: number; readonly panel: Panels.Panel }
  /**
   * A cell's status item or key (`runtime:<source>`); repo and plugin items are never persisted.
   * `redacted`: the journal replaced a credential in a key's action, so the key is not restored.
   */
  | {
    readonly type: "contribution"
    readonly owner: string
    readonly contribution: Extract<Extension.Contribution, { kind: "status" | "key" }>
    readonly redacted?: true
  }
  /** `redacted`: the journal replaced a credential in what a relaunch would send. */
  | { readonly type: "tab"; readonly tab: Workspace.Tab; readonly redacted?: true }
  | { readonly type: "flow"; readonly run: Flows.Run; readonly redacted?: true }
  | { readonly type: "flow-command"; readonly command: FlowCommand; readonly redacted?: true }
  | { readonly type: "flow-command-dispatched"; readonly id: string }
  /** A run a person started, placed in the chat: its card follows the `flow` records. */
  | {
    readonly type: "run"
    readonly at: number
    readonly surface: string
    readonly title: string
    readonly request?: string
  }
  | { readonly type: "monitor"; readonly monitor: Monitors.Monitor; readonly redacted?: true }
  /** A delivered monitor update, or its failure. */
  | {
    readonly type: "monitor-update"
    readonly at: number
    readonly id: string
    readonly title: string
    readonly text: string
    readonly failed?: true
  }
  | { readonly type: "patch"; readonly receipt: Changes.Receipt }
  | {
    readonly type: "session"
    readonly version: 1
    readonly id: string
    readonly cwd: string
    readonly createdAt: number
    /** The session this one was forked from (pi's `parentSession`). */
    readonly parent?: string
  }
  | { readonly type: "name"; readonly name: string }
  /** `/save-flow` offers a `user` prompt, never an `action`'s, and marks one without `by` as unconfirmed. */
  | {
    readonly type: "user"
    readonly at: number
    readonly text: string
    readonly steered?: boolean
    readonly by?: By
  }
  /** A row drawn as it happened: a wrapped harness's own `⏺`/`•` rows. */
  | { readonly type: "note"; readonly at: number; readonly text: string }
  /** The ledger selected a stand-in before execution; no provider failure occurred in this run. */
  | {
    readonly type: "credit-substitution"
    readonly at: number
    readonly from: string
    readonly to: string
    /** The existing ledger copy, retained with its model labels for replay. */
    readonly text: string
  }
  | { readonly type: "event"; readonly at: number; readonly event: Activity.Observed }
  | {
    readonly type: "outcome"
    readonly at: number
    readonly prompt: string
    /** The steers joined into a stopped or failed terminal turn's `prompt`, in order; absent in older files. */
    readonly steered?: ReadonlyArray<string>
    readonly outcome: {
      readonly _tag: string
      readonly answer?: string
      /** A done run no judge could check. */
      readonly unchecked?: true
      readonly message?: string
      readonly headline?: string
      /** The typed failure copy, so a restored session never re-reads the message. */
      readonly failure?: FailureCopy.Description
    }
  }
  /**
   * A `!cmd` launched: its row's place, time and turn, with no command or output.
   * The `shell` record naming `id` settles it; a launch with none lost its process.
   */
  | {
    readonly type: "shell-start"
    readonly at: number
    readonly id: string
    readonly excluded: boolean
    /** `Change.commandName` of an included command, shown only while no result settles it; never its arguments. */
    readonly label?: string
  }
  | {
    readonly type: "shell"
    readonly at: number
    readonly result: Shell.Result
    readonly excluded: boolean
    /** The launch this settles; absent in files from before launches were saved. */
    readonly id?: string
  }
  /** An Alt+Enter follow-up admitted to this conversation's FIFO queue. */
  | { readonly type: "queued"; readonly at: number; readonly prompt: Queued }
  /** A follow-up left the queue: its turn started, or it went back to the editor. */
  | { readonly type: "dequeued"; readonly at: number; readonly id: string; readonly reason: "started" | "restored" }
  /** `/compact`: the model no longer receives the oldest `dropped` context entries. */
  | { readonly type: "compact"; readonly at: number; readonly dropped: number }
  /** The user reversed these calls' captured changes (call identities, `Changes.identity`). */
  | {
    readonly type: "undo"
    readonly at: number
    readonly calls: ReadonlyArray<string>
    readonly paths: ReadonlyArray<string>
    /** A worker tab's calls: that tab's file marks them; this record only tells the context. */
    readonly tab?: string
  }

export interface Summary {
  readonly file: string
  readonly name: string | undefined
  /** The first message, else the first `/flow` line, else `Untitled conversation`. */
  readonly firstPrompt: string
  readonly modified: number
  /** Set on a fork: the session file it was forked from. */
  readonly parent?: string
}

export const root = (): string =>
  process.env.SMITHERS_TUI_SESSION_DIR ?? join(homedir(), ".smithers", "tui", "sessions")

const slug = (cwd: string): string => cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")

/** Keep the slug and its 16-byte fence/hash within the 255-byte filename limit. */
const boundedSlug = (cwd: string): string => {
  let value = ""
  let bytes = 0
  for (const character of slug(cwd)) {
    bytes += Buffer.byteLength(character)
    if (bytes > 239) break
    value += character
  }
  return value
}

/** A bounded directory slug plus the exact path's hash; truncated or colliding slugs never share a folder. */
export const directory = (cwd: string): string =>
  join(root(), `--${boundedSlug(cwd)}--${createHash("sha256").update(cwd).digest("hex").slice(0, 12)}`)

/** The folder before the hash; shared by colliding paths, so its files are filtered by their header's cwd. */
const legacyDirectory = (cwd: string): string => join(root(), `--${slug(cwd)}--`)

/** APFS may hold a pre-bound Unicode slug that exceeds Linux's byte limit. */
const readableDirectories = (cwd: string): ReadonlyArray<string> => [
  ...new Set([
    directory(cwd),
    join(root(), `--${slug(cwd)}--${createHash("sha256").update(cwd).digest("hex").slice(0, 12)}`),
    legacyDirectory(cwd)
  ])
]

/** Sessions hold prompts, code, diffs and shell output: owner-only folders and files. */
const privateFolder = (folder: string): void => {
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  chmodSync(folder, 0o700)
}
/** Keep the engine under the same private directory as the conversation. */
export const enginePath = (cwd: string): string => {
  const folder = directory(cwd)
  privateFolder(folder)
  const file = join(folder, "turns.sqlite")
  closeSync(openSync(file, "a", 0o600))
  chmodSync(file, 0o600)
  return file
}

const append = (file: string | number, text: string): void => {
  const began = Debug.enabled ? Debug.startTimer() : 0
  appendFileSync(file, text, { mode: 0o600 })
  if (Debug.enabled) Debug.endSync("session.append", began)
}

/** `value` as a session file holds it: the journal's textual credential rules applied. */
export const text = (value: string): string => String(Redaction.redact(value))

/** `value` as JSON with string values and property names redacted. */
const strings = (value: unknown): string =>
  JSON.stringify(value, (_, each: unknown) => {
    if (typeof each === "string") return text(each)
    if (each === null || typeof each !== "object" || Array.isArray(each)) return each
    return Object.fromEntries(Object.entries(each).map(([key, item]) => [text(key), item]))
  })

/** A tab's or a flow run's result text, redacted; the rest of it is what a retry relaunches. */
const said = <A extends { readonly answer?: string; readonly message?: string }>(value: A): A => ({
  ...value,
  ...(value.answer === undefined ? {} : { answer: text(value.answer) }),
  ...(value.message === undefined ? {} : { message: text(value.message) })
})

/** `value` with string values and property names redacted. */
const redacted = <A>(value: A): A => JSON.parse(strings(value)) as A

/** Whether redaction leaves `value` byte for byte. */
const clean = (value: unknown): boolean => JSON.stringify(value) === strings(value)

/** Marks a record whose re-executable bytes lost a credential to redaction. */
const marked = <A extends object>(record: A, before: unknown, after: unknown): A =>
  JSON.stringify(before) === JSON.stringify(after) ? record : { ...record, redacted: true as const }

/** What a restored row shows in place of an action whose operands lost a credential to redaction. */
export const inertAction = "Action not restored: it held a credential"

/**
 * A row's action as the journal holds it. Its operands (a prompt, a flow's
 * name and nested input, an agent's prompt, a surface) are what choosing it
 * executes: when redaction would change one, the action is not written at
 * all, so a restore can neither read the credential nor run a placeholder.
 */
const rowAction = (action: NonNullable<Panels.Row["action"]>): Panels.Row["action"] => {
  const { label, ...operands } = action
  return clean(operands) ? { ...action, label: text(label) } : undefined
}

/** A view's text, redacted; a row keeps its action only while redaction leaves its operands alone. */
const view = (panel: Panels.Panel): Panels.Panel => ({
  ...panel,
  title: text(panel.title),
  summary: text(panel.summary),
  rows: panel.rows.map((row) => {
    const shown = { ...row, label: text(row.label), details: redacted(row.details) }
    if (row.action === undefined) return shown
    const action = rowAction(row.action)
    return action === undefined ? Panels.inert(shown, inertAction) : { ...shown, action }
  })
})

/**
 * The name a launch may show, cut to a familiar check or program name whoever supplied it. Applied when a
 * launch is written and again when it is read, so neither a caller nor an edited file can put other text there.
 * An excluded launch, one with no label and one whose label is not text have none.
 */
const launchLabel = (record: Extract<Record, { readonly type: "shell-start" }>): string | undefined =>
  record.excluded === false && typeof record.label === "string" ? Change.commandName(record.label) : undefined

type Contributed = Extract<Record, { readonly type: "contribution" }>

/**
 * A status item's or key's record: its shown text redacted, its id and binding
 * kept. An action whose operands redaction would change is not kept runnable:
 * a status item loses it, and a key, which is nothing without one, is marked
 * `redacted` so `restore` drops it.
 */
const contributed = (record: Contributed): Contributed => {
  const { contribution } = record
  if (contribution.kind === "status") {
    const { action, ...status } = contribution.status
    return {
      ...record,
      contribution: {
        ...contribution,
        status: {
          ...status,
          text: text(status.text),
          ...(action === undefined || !clean(action) ? {} : { action })
        }
      }
    }
  }
  const key = { ...contribution.key, label: text(contribution.key.label), action: redacted(contribution.key.action) }
  return marked({ ...record, contribution: { ...contribution, key } }, contribution.key.action, key.action)
}

/**
 * A record as a session file holds it: the journal's textual credential rules
 * applied to its text, so `!printenv` or an agent reading `~/.ssh` leaves
 * `[REDACTED]` on disk, not the secret. Field names are not judged, because a
 * call identity's `session` is not a credential and undo matches on it.
 *
 * What the TUI re-executes is redacted too: a `patch` undo would reverse, a
 * flow run's input, a direct flow command, a worker tab's prompt, a monitor's
 * source, and a queued follow-up. A credential lives only in memory, for the
 * life of the process that saw it. When redaction changes such bytes the
 * record is marked `redacted`, and `restore` keeps it inert: undo refuses the
 * patch, and a run, command, tab or monitor is not relaunched with a
 * placeholder. A view's, a card's, a status item's or a key's action is
 * re-executable too: its prompt and nested flow input are free text an agent
 * wrote. One whose operands redaction would change is not restored as
 * runnable (`rowAction`, `contributed`); every other action keeps its bytes.
 * `session`, `undo` and `shell-start` hold ids and paths, which a rule could
 * mistake for a key (`~/sk-demo-project`); a `shell` result keeps its `id` too.
 * A `shell-start` label is cut to a check name (`launchLabel`).
 */
const line = (record: Record): string => {
  switch (record.type) {
    case "event": {
      if (record.event._tag !== "model-requested") return strings(record) + "\n"
      const { request: _request, ...event } = record.event
      return strings({ ...record, event }) + "\n"
    }
    case "session":
    case "undo":
      return JSON.stringify(record) + "\n"
    case "shell-start": {
      // Written field by field, so no command or output can ride along; the id stays exact for pairing.
      const { at, excluded, id, type } = record
      const label = launchLabel(record)
      return JSON.stringify({ type, at, id, excluded, ...(label === undefined ? {} : { label }) }) + "\n"
    }
    case "shell": {
      // The id pairs a result with its launch: no rule may rewrite one side of the pair.
      const { id, ...rest } = record
      return (id === undefined ? strings(rest) : JSON.stringify({ ...redacted(rest), id })) + "\n"
    }
    case "patch": {
      const patches = record.receipt.patches.map((patch) => {
        const clean = text(patch.patch)
        return clean === patch.patch ? patch : { ...patch, patch: clean, redacted: true as const }
      })
      return JSON.stringify({ ...record, receipt: { ...record.receipt, patches } }) + "\n"
    }
    case "queued":
      return JSON.stringify({ ...record, prompt: { ...record.prompt, text: text(record.prompt.text) } }) + "\n"
    case "flow-command": {
      const command = {
        ...record.command,
        argument: text(record.command.argument),
        request: text(record.command.request)
      }
      return JSON.stringify(marked({ ...record, command }, record.command, command)) + "\n"
    }
    case "panel":
    case "card":
      return JSON.stringify({ ...record, panel: view(record.panel) }) + "\n"
    case "contribution":
      return JSON.stringify(contributed(record)) + "\n"
    case "tab": {
      // Every text field: `history` is the chat's own exchanges, and it, `answered` and
      // `harness.prompt` are what a relaunch sends, so a change to one keeps the tab inert.
      const { answered, description, detail, failure, harness, history } = record.tab
      const tab: Workspace.Tab = {
        ...said(record.tab),
        prompt: text(record.tab.prompt),
        title: text(record.tab.title),
        ...(description === undefined ? {} : { description: text(description) }),
        ...(detail === undefined ? {} : { detail: text(detail) }),
        ...(failure === undefined ? {} : { failure: redacted(failure) }),
        ...(history === undefined ? {} : { history: redacted(history) }),
        ...(answered === undefined
          ? {}
          : { answered: answered.map(([seat, answer]) => [seat, text(answer)] as const) }),
        ...(harness?.prompt === undefined ? {} : { harness: { ...harness, prompt: text(harness.prompt) } })
      }
      return JSON.stringify(
        marked(
          { ...record, tab },
          [record.tab.prompt, history, answered, harness?.prompt],
          [tab.prompt, tab.history, tab.answered, tab.harness?.prompt]
        )
      ) + "\n"
    }
    case "flow": {
      const input = redacted(record.run.input)
      const requested = text(record.run.requested)
      const { failure } = record.run
      const run = {
        ...said(record.run),
        input,
        requested,
        ...(failure === undefined ? {} : { failure: text(failure) })
      }
      return JSON.stringify(
        marked({ ...record, run }, [record.run.input, record.run.requested], [input, requested])
      ) + "\n"
    }
    case "monitor": {
      const monitor = redacted(record.monitor)
      return JSON.stringify(marked({ ...record, monitor }, record.monitor.source, monitor.source)) + "\n"
    }
    default:
      return strings(record) + "\n"
  }
}

/** Why a restored run or tab whose input lost a credential to redaction did not relaunch. */
export const notResumed = "Not resumed: its input held a credential"

export interface Writer {
  readonly file: string
  readonly append: (record: Record) => void
  /** Whether this process may change the file now. A writer without a mark omits it and always may. */
  readonly held?: () => boolean
}

/**
 * A new session file, written lazily so an empty session leaves nothing behind.
 * A `seed` (a fork's copied records) is written at once, or not at all. A first
 * record joins its header the same way, and neither touches an existing file.
 */
export const create = (
  cwd: string,
  kind: "chat" | "worker" = "chat",
  options: {
    readonly parent?: string
    readonly seed?: ReadonlyArray<Record>
    /** A persisted worker request whose lazy file has not been written yet. */
    readonly file?: string
  } = {}
): Writer => {
  const id = randomUUID()
  const folder = kind === "worker" ? join(directory(cwd), "workers") : directory(cwd)
  const prepare = () => {
    privateFolder(directory(cwd))
    privateFolder(folder)
  }
  const file = options.file ?? join(folder, `${new Date().toISOString().replace(/[:.]/g, "-")}_${id}.jsonl`)
  const header = (): Record => ({
    type: "session",
    version: 1,
    id,
    cwd,
    createdAt: Date.now(),
    ...(options.parent === undefined ? {} : { parent: options.parent })
  })
  let opened = false
  /** Writes the header and `records` at once to a file it creates, and removes only that file on failure. */
  const begin = (records: ReadonlyArray<Record>): void => {
    const lines = [header(), ...records].map(line).join("")
    prepare()
    const fd = openSync(file, "wx", 0o600)
    try {
      try {
        append(fd, lines)
      } finally {
        closeSync(fd)
      }
    } catch (error) {
      rmSync(file, { force: true })
      throw error
    }
    opened = true
  }
  if (options.seed !== undefined && options.seed.length > 0) begin(options.seed)
  return {
    file,
    append: (record) => opened ? append(file, line(record)) : begin([record])
  }
}

/**
 * Repair only the final JSONL fragment; scan backwards without rereading a long conversation.
 * An unreadable final line that has its newline is damage: it throws `Corrupt` and changes nothing.
 * Returns where the file's whole records end. With `"r"` it only looks, and changes nothing.
 */
const repairTail = (file: string, flags: "r" | "r+" = "r+"): number => {
  const fd = openSync(file, flags)
  try {
    const size = fstatSync(fd).size
    const unchanged = () => {
      if (fstatSync(fd).size !== size) throw new Error("Session changed while repairing its final record")
    }
    const cut = (end: number): number => {
      if (flags === "r") return end
      unchanged()
      ftruncateSync(fd, end)
      return end
    }
    if (size === 0) return 0
    const chunk = Buffer.allocUnsafe(64 * 1024)
    let start = 0
    let content = false
    scan: for (let end = size; end > 0;) {
      const position = Math.max(0, end - chunk.length)
      const count = readSync(fd, chunk, 0, end - position, position)
      for (let index = count - 1; index >= 0; index--) {
        const byte = chunk[index]!
        if (!content && (byte === 10 || byte === 13 || byte === 32 || byte === 9)) continue
        content = true
        if (byte === 10) {
          start = position + index + 1
          break scan
        }
      }
      end = position
    }
    if (!content) return cut(0)
    const tail = Buffer.allocUnsafe(size - start)
    let read = 0
    while (read < tail.length) {
      const count = readSync(fd, tail, read, tail.length - read, start + read)
      if (count === 0) throw new Error("Session changed while repairing its final record")
      read += count
    }
    try {
      JSON.parse(tail.toString("utf8"))
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error
      if (tail.includes(10)) {
        // Its newline was written, so it is damage, not a torn write. `load` throws with its line number.
        load(file)
        throw error
      }
      return cut(start)
    }
    if (flags === "r+" && tail.at(-1) !== 10) {
      unchanged()
      writeSync(fd, "\n", size, "utf8")
    }
    return size
  } finally {
    closeSync(fd)
  }
}

/**
 * Continues an existing file. A process killed while it began a conversation leaves no whole record,
 * not even the header. With `cwd`, the next record of such a file is written after a new header.
 */
export const reopen = (file: string, cwd?: string): Writer => {
  let repaired = false
  return {
    file,
    append: (record) => {
      let header = ""
      if (!repaired && existsSync(file)) {
        chmodSync(file, 0o600)
        if (repairTail(file) === 0 && cwd !== undefined) {
          header = line({ type: "session", version: 1, id: randomUUID(), cwd, createdAt: Date.now() })
        }
      }
      append(file, header + line(record))
      // Set only after the write: when the first record is refused, the next one still needs the header.
      repaired = true
    }
  }
}

const running = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // Another user's process answers EPERM, and it is running.
    return (error as NodeJS.ErrnoException).code !== "ESRCH"
  }
}

/** A whole birth in this platform's form, as in `darwin Fri Jan  1 12:34:56 2027`. One cut short lacks the newline. */
const wholeBirth = process.platform === "linux"
  ? /^linux \d+\n$/
  : /^darwin \w{3} \w{3} [ \d]\d \d\d:\d\d:\d\d \d{4}\n$/

/**
 * The start the kernel recorded for process `pid`, which setting the clock does not change. It is only
 * ever compared with another birth, never with a time. Undefined when it cannot be told: on another
 * platform, or when the probe fails or answers in another form.
 */
const birth = (pid: number): string | undefined => {
  let start = ""
  try {
    if (process.platform === "linux") {
      // A `/proc` from another process namespace describes other processes under these ids.
      if (readlinkSync("/proc/self") !== String(process.pid)) return undefined
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8")
      // Field 22, counted from field 3: field 2 is the program's name, which may hold spaces and parentheses.
      start = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19] ?? ""
    } else if (process.platform === "darwin") {
      const probe = spawnSync("/bin/ps", ["-o", "lstart=", "-p", String(pid)], {
        encoding: "utf8",
        timeout: 2000,
        killSignal: "SIGKILL",
        env: { LC_ALL: "C", TZ: "UTC", PATH: "/usr/bin:/bin" }
      })
      if (probe.status === 0) start = probe.stdout.trim()
    }
  } catch {
    return undefined
  }
  const found = `${process.platform} ${start}\n`
  return wholeBirth.test(found) ? found : undefined
}

/**
 * Whether the live process `pid` is proven not to have written a mark, so it only has a crashed owner's id.
 * Without that proof, as with an earlier version's empty mark, the mark counts as the live process's.
 * Throws when the disk refuses the look at the mark.
 */
const reused = (mark: string, pid: number): boolean => {
  const live = birth(pid)
  try {
    // Looked at after the probe, so a mark the live process wrote meanwhile counts.
    const info = statSync(mark)
    // A birth is a short line in a regular file; anything else proves nothing and is not read.
    if (live === undefined || !info.isFile() || info.size > 64) return false
    const written = readFileSync(mark, "utf8")
    return wholeBirth.test(written) && written !== live
  } catch (error) {
    // A mark removed since the scan proves nothing: its live process may be taking it again.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false
    throw error
  }
}

/** How a process has a conversation open: a print run appends one turn, a terminal any number. */
export type Mode = "print" | "terminal"
export type Held = { readonly release: () => void } | {
  /** The process that has it open, so this one may not. */
  readonly pid: number
}
/** This process's birth, looked up once at its first hold; empty when it cannot be told. */
let ownBirth: string | undefined
/** This process's marks, by how often each is held; the first one arranges to clear them at exit. */
const marks = new Map<string, number>()
const clearMarks = () => {
  for (const mark of marks.keys()) rmSync(mark, { force: true })
}

/**
 * Marks a conversation open in this process until released or this process
 * exits. A turn another process is running reads as interrupted, so only one
 * process, a terminal or a print run, has a conversation open at a time.
 *
 * Each process has a mark of its own and writes it before it looks for others,
 * so of two that start together at least one sees the other. A mark whose
 * process is gone, or whose id a later process has now, means nothing, so a
 * crash needs no takeover.
 *
 * Throws, holding nothing new, when the disk refuses the mark or the look for
 * others. Nothing may be written then: once the disk recovers, another process
 * would find a live conversation unmarked.
 */
export const hold = (file: string, mode: Mode): Held => {
  const folder = dirname(file)
  const mark = join(folder, `${basename(file)}.${mode}-${process.pid}`)
  privateFolder(folder)
  writeFileSync(mark, "", { mode: 0o600 })
  if (marks.size === 0) process.once("exit", clearMarks)
  marks.set(mark, (marks.get(mark) ?? 0) + 1)
  let held = true
  const release = () => {
    if (!held) return
    held = false
    const left = marks.get(mark)! - 1
    if (left > 0) return void marks.set(mark, left)
    marks.delete(mark)
    if (marks.size === 0) process.off("exit", clearMarks)
    rmSync(mark, { force: true })
  }
  try {
    // Until its birth is written the mark is empty, which counts as held.
    ownBirth ??= birth(process.pid) ?? ""
    writeFileSync(mark, ownBirth)
    for (const name of readdirSync(folder)) {
      if (!name.startsWith(`${basename(file)}.`)) continue
      // No owner has id 0: signalling it would reach this process's own group and always look alive.
      const other = /^(print|terminal)-([1-9]\d*)$/.exec(name.slice(basename(file).length + 1))
      const pid = Number(other?.[2])
      if (other === null || pid === process.pid) continue
      if (!running(pid)) rmSync(join(folder, name), { force: true })
      // A reused id's mark is passed over, never removed: its live process may be taking it right now.
      else if (!reused(join(folder, name), pid)) {
        release()
        return { pid }
      }
    }
  } catch (error) {
    release()
    throw error
  }
  return { release }
}

/** Why a conversation did not open. */
export const busy = (pid: number): string =>
  `That conversation is open in another Smithers process (pid ${pid}). Wait for it to finish`

/** No later record is saved: a new conversation's first was refused, or this process released its mark. */
export class Unsaved extends Data.TaggedError("SessionUnsaved")<{ readonly cause: unknown }> {}

/** The writer of a conversation this process has open, with its mark. */
export interface Marked extends Writer {
  readonly release: () => void
}

/**
 * `writer`, which saves nothing without the conversation's mark. `taken` is the
 * mark of a saved conversation, taken before its file was read. A new one is
 * marked just before its first record, since until then there is no file to open.
 *
 * When that mark or that first record is refused, every later record is too: a
 * file begun partway would pass for the whole conversation. So is every record
 * after `release`, which never takes the mark again.
 */
export const markedWriter = (writer: Writer, mode: Mode, taken?: () => void): Marked => {
  let release = taken
  let lost: Unsaved | undefined
  return {
    file: writer.file,
    held: () => release !== undefined && lost === undefined,
    append: (record) => {
      if (lost !== undefined) throw lost
      if (release !== undefined) return writer.append(record)
      try {
        const opened = hold(writer.file, mode)
        if ("pid" in opened) throw new Error(`${busy(opened.pid)}.`)
        release = opened.release
        writer.append(record)
      } catch (error) {
        // Set before the cleanup, which the disk may refuse too.
        lost = new Unsaved({ cause: error })
        try {
          release?.()
        } catch {
          // The mark left behind names this process, so it means nothing once this process exits.
        }
        throw lost
      }
    },
    release: () => {
      const held = release
      release = undefined
      lost ??= new Unsaved({ cause: new Error("This conversation is closed.") })
      held?.()
    }
  }
}

/** The disk refused a session record: a full disk, a removed folder, lost permission. */
export interface WriteFailed {
  readonly _tag: "SessionWriteFailed"
  readonly file: string
  readonly message: string
  /** Set when no later record will be saved either, not only this one. */
  readonly lost?: boolean
}

/**
 * Records that decide which entries a reopened context holds. While the file lacks one,
 * a saved `compact` count may drop a different entry there than it drops on screen.
 */
const contextRecordTypes = new Set<Record["type"]>(["user", "outcome", "shell-start", "shell", "undo"])

/** A prompt, launch or compact to save. `start` is where the file's whole records ended just before it was tried. */
interface Attempt {
  readonly record: Record
  start?: number
}

/** Where the next record of `file` starts, without repairing it: its writer may still have to make it writable. */
const nextStart = (file: string): number => existsSync(file) ? repairTail(file, "r") : 0

/**
 * Whether a write that threw left its whole record at the file's end, with or without its newline.
 * Only bytes after `start` count, so an earlier identical record never does. Throws when the file cannot be read.
 */
const landed = (file: string, { record, start }: Attempt): boolean => {
  if (start === undefined) return false
  const expected = line(record).trim()
  const size = statSync(file, { throwIfNoEntry: false })?.size ?? 0
  // One byte more than the record: the newline after it, or the one before it.
  const length = Math.min(size - start, Buffer.byteLength(expected) + 1)
  if (length < Buffer.byteLength(expected)) return false
  const tail = Buffer.alloc(length)
  const fd = openSync(file, "r")
  try {
    if (readSync(fd, tail, 0, length, size - length) !== length) {
      throw new Error("Session changed while reading its final record")
    }
  } finally {
    closeSync(fd)
  }
  return tail.toString("utf8").trim() === expected
}

/**
 * `writer`, whose appends never throw: a turn, shell or undo settles on screen
 * even when its record cannot be saved. `report` hears the first failure of
 * each run of failures; a write that succeeds again ends the run. After
 * `Unsaved` the file is left alone, because this process does not hold it. A
 * failed write's torn record is repaired only while the writer may change the file.
 * `append` returns whether its own record was saved, since `report` hears only the first refusal.
 * `hasGap` stays true once a record the context depends on was refused, even after later writes succeed.
 * A refused prompt is saved once before its turn's next record, so that record never joins the turn before it.
 * The next prompt, or its own turn's refused outcome, drops it instead.
 * A refused `!cmd` launch is saved once before the next record of any type, so it keeps its place and its result is
 * never saved without it. One command runs at a time, so a later refused launch may replace it.
 * A `compact` whose write threw with the whole record on disk counts as saved, because a retry would drop twice.
 * A refused one leaves no gap, because its caller then drops nothing, unless the file cannot be read to tell.
 */
export const guarded = (
  writer: Writer,
  report: (failure: WriteFailed) => void
): {
  readonly file: string
  readonly append: (record: Record) => boolean
  readonly hasGap: () => boolean
} => {
  let failing = false
  /** The last write threw, so the file may end partway through a record or without its newline. */
  let torn = false
  /** What is refused and still to save, in order: at most the open turn's prompt and the last `!cmd`'s launch. */
  let refused: ReadonlyArray<Attempt> = []
  let lost = false
  let gap = false
  /** Whether a compact whose write threw was saved all the same. Not knowing leaves a gap. */
  const saved = (compact: Attempt): boolean => {
    try {
      return landed(writer.file, compact)
    } catch {
      gap = true
      return false
    }
  }
  return {
    file: writer.file,
    hasGap: () => gap,
    append: (record) => {
      if (lost) return false
      const tried: Attempt = { record }
      const opensTurn = record.type === "user" && record.steered !== true
      /** Whether a refusal keeps this record, to save it before the next one. */
      const waits = opensTurn || record.type === "shell-start"
      try {
        // Without its mark the file is not this process's to read or repair.
        if (writer.held?.() !== false) {
          if (torn && existsSync(writer.file)) repairTail(writer.file)
          if (opensTurn) refused = refused.filter((earlier) => earlier.record.type !== "user")
          for (const earlier of refused) {
            if (!landed(writer.file, earlier)) {
              earlier.start = nextStart(writer.file)
              writer.append(earlier.record)
            }
            refused = refused.slice(1)
          }
          if (waits || record.type === "compact") tried.start = nextStart(writer.file)
        }
        writer.append(record)
        failing = false
        torn = false
        return true
      } catch (thrown) {
        torn = true
        lost = thrown instanceof Unsaved
        // A refused outcome still ends its turn: its prompt, saved later without it, would look interrupted.
        if (waits) refused = [...refused.filter((earlier) => earlier.record.type !== record.type), tried]
        else if (record.type === "outcome") refused = refused.filter((earlier) => earlier.record.type !== "user")
        if (record.type === "compact" && !lost && saved(tried)) {
          failing = false
          return true
        }
        gap ||= lost || contextRecordTypes.has(record.type)
        const error = thrown instanceof Unsaved ? thrown.cause : thrown
        if (!failing) {
          report({
            _tag: "SessionWriteFailed",
            file: writer.file,
            message: error instanceof Error ? error.message : String(error),
            ...(lost ? { lost } : {})
          })
        }
        failing = true
        return false
      }
    }
  }
}

/** Thrown for an unreadable line that has its newline. One without it, torn by a crash mid-append, is dropped. */
export class Corrupt extends Data.TaggedError("SessionCorrupt")<{
  readonly file: string
  readonly line: number
  readonly message: string
}> {
  constructor(file: string, line: number) {
    super({ file, line, message: `Conversation ${basename(file)} is damaged at line ${line}` })
  }
}

const parse = (file: string, text: string): ReadonlyArray<Record> => {
  const lines = text.split("\n")
  // Each record is written with its newline, so only the text after the last newline can be torn.
  const last = lines.length - 1
  const records: Array<Record> = []
  for (const [index, line] of lines.entries()) {
    if (line.trim() === "") continue
    try {
      records.push(JSON.parse(line) as Record)
    } catch {
      if (index !== last) throw new Corrupt(file, index + 1)
    }
  }
  return records
}

export const load = (file: string): ReadonlyArray<Record> => {
  const began = Debug.enabled ? Debug.startTimer() : 0
  const records = parse(file, readFileSync(file, "utf8"))
  if (Debug.enabled) Debug.endSync("session.load", began)
  return records
}

/** Whether `record` is the whole header of a session file saved for `cwd`. */
export const isHeaderFor = (record: Record | undefined, cwd: string): boolean =>
  record?.type === "session" && record.version === 1 && record.cwd === cwd &&
  typeof record.id === "string" && record.id !== "" && Number.isFinite(record.createdAt)

/** Throws `Corrupt` for a link, a folder or a pipe, so that nothing reads through it. */
export const requireRegular = (file: string): void => {
  if (!lstatSync(file).isFile()) throw new Corrupt(file, 1)
}

/** The result of `read`, or undefined when its file is missing. Only ENOENT means missing: any other failure is thrown. */
export const ifPresent = <A>(read: () => A): A | undefined => {
  try {
    return read()
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined
    throw error
  }
}

const isSymlink = (path: string): boolean => ifPresent(() => lstatSync(path))?.isSymbolicLink() ?? false

/**
 * The path of a worker's saved `file`, or undefined where no conversation of `cwd` keeps its workers. It must be
 * a `.jsonl` file directly in an unlinked `workers` folder: the one in `beside`, the folder the conversation was
 * read from, or in the current folder, where a continued legacy conversation starts its new workers.
 * A caller that does not know `beside` accepts every unlinked folder `cwd` reads conversations from.
 * This opens nothing: the file must still pass `requireRegular`, and its first record `isHeaderFor`.
 */
export const workerPath = (cwd: string, file: string, beside?: string): string | undefined => {
  const path = resolve(cwd, file)
  const workers = dirname(path)
  const folders = beside === undefined ? readableDirectories(cwd) : [directory(cwd)]
  const known = (beside !== undefined && workers === resolve(beside, "workers")) ||
    folders.some((folder) => workers === resolve(folder, "workers") && !isSymlink(folder))
  return known && path.endsWith(".jsonl") && !isSymlink(workers) ? path : undefined
}

/**
 * The fewest records the file of `tab` holds while its history is intact. A continuation counts the records
 * before it. Every launch then adds its request, after those records or after the header of a new file.
 * Zero means the save proves no earlier work.
 */
export const leastRecords = (tab: Pick<Workspace.Tab, "continuedFrom" | "launchedAt">): number => {
  const seed = tab.continuedFrom ?? 0
  return tab.launchedAt === undefined ? seed : Math.max(seed, 1) + 1
}

/**
 * Whether `records` lack the receipt of a worker saved as done after its launch. The receipt is written before that
 * save, so without it the file was cut short. Receipts before `continuedFrom` belong to earlier runs.
 */
export const receiptLost = (
  tab: Pick<Workspace.Tab, "continuedFrom" | "launchedAt" | "status">,
  records: ReadonlyArray<Record>
): boolean =>
  tab.status === "done" && tab.launchedAt !== undefined &&
  !records.slice(tab.continuedFrom ?? 0).some((record) => record.type === "outcome" && record.outcome._tag === "done")

/**
 * The records from the file's last prompt (a `user` record that is not a steer) to its end, as `load`
 * parses them, or undefined when it holds none. It reads back from the end in spans that double, so a
 * long conversation's earlier turns are never read; a span's first line, likely cut, is not parsed.
 */
export const lastTurn = (file: string): ReadonlyArray<Record> | undefined => {
  const fd = openSync(file, "r")
  try {
    const size = fstatSync(fd).size
    for (let span = 64 * 1024;; span *= 2) {
      const start = Math.max(0, size - span)
      const bytes = Buffer.allocUnsafe(size - start)
      for (let read = 0; read < bytes.length;) {
        const count = readSync(fd, bytes, read, bytes.length - read, start + read)
        if (count === 0) throw new Error("Session changed while reading its last turn")
        read += count
      }
      // No UTF-8 character holds a newline byte, so the lines after the first one decode whole.
      const from = start === 0 ? 0 : bytes.indexOf(10) + 1
      if (from === 0 && start > 0) continue
      let records: ReadonlyArray<Record>
      try {
        records = parse(file, bytes.toString("utf8", from))
      } catch (error) {
        // The span counts lines from its own start; `load` throws with the line in the whole file.
        load(file)
        throw error
      }
      const prompt = records.findLastIndex((record) => record.type === "user" && record.steered !== true)
      if (prompt >= 0) return records.slice(prompt)
      if (start === 0) return undefined
    }
  } finally {
    closeSync(fd)
  }
}

/** The field a record of each type cannot be read without. A type not named here is never called malformed. */
const required: ReadonlyMap<string, string> = new Map([
  ["panel", "panel"],
  ["card", "panel"],
  ["contribution", "contribution"],
  ["tab", "tab"],
  ["flow", "run"],
  ["flow-command", "command"],
  ["monitor", "monitor"],
  ["patch", "receipt"],
  ["user", "text"],
  ["event", "event"],
  ["outcome", "outcome"],
  ["shell", "result"],
  ["queued", "prompt"]
])

/** Whether a parsed line is no record at all, or lacks the field its type requires. */
const isMalformed = (record: unknown): boolean => {
  if (typeof record !== "object" || record === null) return true
  const field = required.get((record as Record).type)
  if (field === undefined) return false
  const value: unknown = Reflect.get(record, field)
  return value === undefined || value === null
}

/**
 * Whether `file` itself is damaged: `error` names an unreadable line of it, or one of its records is malformed.
 * A failed read, another file's damage, or intact records that do not restore are no proof of that: a reducer
 * defect or a record from a later version must never hide a conversation.
 */
const provesDamage = (file: string, error: unknown): boolean => {
  if (error instanceof Corrupt) return error.file === file
  try {
    return load(file).some(isMalformed)
  } catch {
    return false
  }
}

/**
 * Moves a conversation proven damaged out of the listing, beside it as `.damaged`, and says so. Any other
 * failure leaves it in place. A file set aside before is never replaced.
 */
export const quarantine = (file: string, error: unknown): string => {
  const reason = Failures.present("resume", error).sentence
  const kept = `${reason} ${Failures.inTerminal}`
  if (!provesDamage(file, error)) return kept
  const plain = `${file}.damaged`
  const aside = existsSync(plain) ? `${file}.${randomUUID()}.damaged` : plain
  try {
    renameSync(file, aside)
    return `${reason} Moved to ${basename(aside)}.`
  } catch {
    return kept
  }
}

/** The records a listing reads. */
const listed = /^\{"type":"(session|user|name|flow-command)"/

/** Stream metadata lines only; event payloads never accumulate in memory. */
function* metadata(file: string): Generator<string> {
  const fd = openSync(file, "r")
  const bytes = Buffer.allocUnsafe(64 * 1024)
  const decoder = new StringDecoder("utf8")
  let line = ""
  let skip = false
  try {
    while (true) {
      const size = readSync(fd, bytes, 0, bytes.length, null)
      if (size === 0) break
      const parts = decoder.write(bytes.subarray(0, size)).split("\n")
      for (let i = 0; i < parts.length; i++) {
        if (!skip) {
          line += parts[i]!
          if (line.length >= 32 && !listed.test(line)) {
            skip = true
            line = ""
          }
        }
        if (i < parts.length - 1) {
          if (!skip) yield line
          line = ""
          skip = false
        }
      }
    }
    if (!skip && line !== "") yield line + decoder.end()
  } finally {
    closeSync(fd)
  }
}

/**
 * A listing parses only the header, the first prompt, the first `/flow` line and names, and skips a damaged file
 * instead of failing the list. What it shows is redacted again: an older build may have saved a credential.
 */
const summary = (file: string): (Summary & { readonly cwd?: string }) | undefined => {
  let header: Record | undefined
  let first: Record | undefined
  let flow: Record | undefined
  let named: Record | undefined
  try {
    for (const line of metadata(file)) {
      const type = listed.exec(line)?.[1]
      if (
        type === undefined || (type === "user" && first !== undefined) ||
        (type === "flow-command" && flow !== undefined)
      ) continue
      let record: Record
      try {
        record = JSON.parse(line) as Record
      } catch {
        continue
      }
      if (record.type === "session") header ??= record
      else if (record.type === "user") first = record
      else if (record.type === "flow-command") flow = record
      else named = record
    }
    return {
      file,
      ...(header?.type === "session" && header.parent !== undefined ? { parent: header.parent } : {}),
      name: named?.type === "name" ? text(named.name) : undefined,
      firstPrompt: first?.type === "user"
        ? text(first.text)
        : flow?.type === "flow-command"
        ? text(flow.command.request)
        : "Untitled conversation",
      modified: statSync(file).mtimeMs,
      ...(header?.type === "session" ? { cwd: header.cwd } : {})
    }
  } catch {
    return undefined
  }
}

const summaries = (folder: string): ReadonlyArray<Summary & { readonly cwd?: string }> =>
  existsSync(folder)
    ? readdirSync(folder).filter((name) => name.endsWith(".jsonl")).flatMap((name) => summary(join(folder, name)) ?? [])
    : []

/** Sessions for `cwd`, newest first. */
export const list = (cwd: string): ReadonlyArray<Summary> =>
  readableDirectories(cwd).flatMap((folder) =>
    summaries(folder).filter((row) => folder !== legacyDirectory(cwd) || row.cwd === cwd)
  )
    .map(({ cwd: _cwd, ...row }) => row)
    .sort((a, b) => b.modified - a.modified)

/** Startup needs only modification times; legacy folders also require their cwd header. */
export const latest = (cwd: string): string | undefined => {
  const candidates: Array<{ file: string; modified: number }> = []
  for (const folder of readableDirectories(cwd)) {
    if (!existsSync(folder)) continue
    for (const name of readdirSync(folder)) {
      if (!name.endsWith(".jsonl")) continue
      const file = join(folder, name)
      try {
        const info = statSync(file)
        if (!info.isFile()) continue
        if (folder === legacyDirectory(cwd)) {
          const records = metadata(file)
          try {
            const first = records.next().value
            if (first === undefined || (JSON.parse(first) as { cwd?: string }).cwd !== cwd) continue
          } finally {
            records.return(undefined)
          }
        }
        candidates.push({ file, modified: info.mtimeMs })
      } catch { /* A concurrent removal must not block startup. */ }
    }
  }
  return candidates.sort((a, b) => b.modified - a.modified)[0]?.file
}

/** A user turn a fork can start before. `index` is its position in the file's records. */
export interface Turn {
  readonly index: number
  readonly at: number
  readonly text: string
}

/** pi's fork points: prompts that started a turn, newest first. A steer belongs to its turn; `!cmd` is not a turn. */
export const turns = (records: ReadonlyArray<Record>): ReadonlyArray<Turn> =>
  records
    .flatMap((record, index) =>
      record.type === "user" && record.steered !== true ? [{ index, at: record.at, text: record.text }] : []
    )
    .reverse()

export type Fork =
  | {
    readonly _tag: "Forked"
    readonly writer: Writer
    readonly records: ReadonlyArray<Record>
    readonly text: string
  }
  | { readonly _tag: "Stale" }

/**
 * The records a fork copies from `file`, saved by a tab of the conversation in `source` under `header`.
 * A worker's request is saved before its file, so a missing or cut-short file holds none.
 * `later` is the first run that continued the file after the fork point: only the records before it are copied.
 * A file that conversation does not own, or that `later` cannot have continued, throws `Corrupt`.
 */
const forkedWorkerRecords = (
  source: string,
  header: Record | undefined,
  file: string,
  later?: Workspace.Tab
): ReadonlyArray<Record> => {
  const beside = dirname(source)
  const cwd = header?.type === "session" ? header.cwd : beside
  const saved = resolve(cwd, file)
  if (ifPresent(() => lstatSync(saved)) === undefined) return []
  const path = isHeaderFor(header, cwd) ? workerPath(cwd, file, beside) : undefined
  if (path === undefined) throw new Corrupt(saved, 1)
  requireRegular(path)
  const records = load(path)
  if (records.length > 0 && !isHeaderFor(records[0], cwd)) throw new Corrupt(path, 1)
  // `continuedFrom` counts the header, so the cut comes before the header is dropped.
  const end = later === undefined ? records.length : later.continuedFrom ?? -1
  if (!Number.isInteger(end) || end < 0 || end > records.length) throw new Corrupt(path, 1)
  return records.slice(0, end).filter((record) => record.type !== "session")
}

/**
 * Whether `tab` was saved by a run that continued the run `scoped` was saved by.
 * Saves from before continuation ids tell runs apart by where they began, which a first run leaves out.
 * A run that stopped before its first record began where the next one did, so only their prompts differ.
 */
const continuesRun = (tab: Workspace.Tab, scoped: Workspace.Tab): boolean => {
  if (tab.continuationId !== scoped.continuationId) return true
  const start = tab.continuedFrom ?? -1
  const scopedStart = scoped.continuedFrom ?? -1
  if (start !== scopedStart) return start > scopedStart
  return tab.continuationId === undefined && start >= 0 && tab.prompt !== scoped.prompt
}

/**
 * pi's /fork: a new session holding `source`'s records before `turn`. `source` is only read.
 * Throws `Corrupt` when a tab names a saved worker that `source` does not own,
 * or one continued after `turn` from a position its file does not have.
 */
export const fork = (source: string, cwd: string, turn: Turn): Fork => {
  const records = load(source)
  const at = records[turn.index]
  if (at?.type !== "user" || at.steered === true || at.at !== turn.at || at.text !== turn.text) return { _tag: "Stale" }
  // Queued follow-ups belong to the source conversation; a fork never inherits them.
  const before: ReadonlyArray<Record> = records.slice(0, turn.index).filter((record) =>
    record.type !== "session" && record.type !== "queued" && record.type !== "dequeued"
  )
  // A worker started before the fork point may have settled after it: carry that run's last record, not a stale
  // `requested`. A run that continued the worker after the fork point stays behind.
  type TabRecord = Extract<Record, { readonly type: "tab" }>
  const key = (tab: Workspace.Tab) => `${tab.id}\0${tab.file}`
  const last = new Map<string, TabRecord>()
  for (const record of before) if (record.type === "tab") last.set(key(record.tab), record)
  /** By file, the first save of a run that continued it after the fork point. */
  const later = new Map<string, Workspace.Tab>()
  for (const record of records.slice(turn.index)) {
    if (record.type !== "tab") continue
    const scoped = last.get(key(record.tab))?.tab
    if (scoped === undefined) continue
    if (!continuesRun(record.tab, scoped)) last.set(key(record.tab), record)
    else if (!later.has(record.tab.file)) later.set(record.tab.file, record.tab)
  }
  const settled = new Set(last.values())
  // Every worker is checked before any copy is written, so a refused fork leaves nothing behind.
  const seeds = new Map(
    [...new Set([...settled].map(({ tab }) => tab.file))].map((file) =>
      [file, forkedWorkerRecords(source, records[0], file, later.get(file))] as const
    )
  )
  const copies = new Map<string, string>()
  try {
    const kept = [...before, ...[...settled].filter((record) => !before.includes(record))].map((record): Record => {
      if (record.type !== "tab") return record
      const original = record.tab.file
      if (!copies.has(original)) {
        const worker = create(cwd, "worker", {
          parent: original,
          seed: seeds.get(original)!
        })
        copies.set(original, worker.file)
      }
      return { ...record, tab: { ...record.tab, file: copies.get(original)! } }
    })
    const writer = create(cwd, "chat", { parent: source, seed: kept })
    return { _tag: "Forked", writer, records: kept, text: at.text }
  } catch (error) {
    for (const file of copies.values()) rmSync(file, { force: true })
    throw error
  }
}

type Outcome = Extract<Record, { readonly type: "outcome" }>

const settledTab: ReadonlySet<Workspace.Tab["status"]> = new Set(["done", "failed", "cancelled"])
const settledRun: ReadonlySet<Flows.Run["status"]> = new Set(["done", "failed", "cancelled"])

/** The outcome of a chat turn whose process ended before the turn settled. */
export const interrupted = { _tag: "interrupted", headline: "Interrupted" } as const

/**
 * Whether `record`, an outcome with no open prompt, stopped a turn whose `user` record never saved. A `done`
 * one already restores as an answer. One that repeats the prompt an `interrupted` receipt just settled is
 * that turn's own late outcome, from a process that was still running it.
 */
const lostPrompt = (record: Outcome, previous: Outcome | undefined): boolean =>
  (record.outcome?._tag === "failed" || record.outcome?._tag === "cancelled") &&
  typeof record.prompt === "string" && record.prompt.trim() !== "" &&
  !(previous?.outcome?._tag === "interrupted" && previous.prompt === record.prompt)

/**
 * A chat session as it reads after a restart. A foreground turn is a prompt
 * (a `user` record that is not a steer) and its `outcome`; a prompt with no
 * outcome lost the process running it, and nothing runs it now. One followed
 * by a later prompt (a file from before these receipts) settles in place;
 * the last one's `receipt` is returned for the caller to append, so the file
 * says so too. Worker files never pass through here: a worker relaunches.
 *
 * A failed or cancelled outcome whose prompt never saved gets it back from the
 * outcome, in memory only and just before it: whose steps the records ahead of
 * it are is not known, so the turn is told without any.
 */
export const recover = (records: ReadonlyArray<Record>, at = Date.now()): {
  readonly records: ReadonlyArray<Record>
  readonly receipt?: Outcome
} => {
  const recovered: Array<Record> = []
  let open: Extract<Record, { readonly type: "user" }> | undefined
  let last: Outcome | undefined
  const settle = (when: number): Outcome => ({ type: "outcome", at: when, prompt: open!.text, outcome: interrupted })
  for (const record of records) {
    if (record.type === "user" && record.steered !== true) {
      if (open !== undefined) recovered.push(settle(record.at))
      open = record
    } else if (record.type === "outcome") {
      // No `by`: who sent the prompt was lost with its record.
      if (open === undefined && lostPrompt(record, last)) {
        recovered.push({ type: "user", at: record.at, text: record.prompt })
      }
      open = undefined
      last = record
    }
    recovered.push(record)
  }
  if (open === undefined) return { records: recovered }
  const receipt = settle(Math.max(at, open.at))
  return { records: [...recovered, receipt], receipt }
}

/**
 * The `!cmd` records every reader refuses, read without throwing from any parsed file: a launch that
 * repeats an id, and a result naming a launch it cannot settle, as the one launch of its id, still open
 * and alike in exclusion. That launch was lost, repeated or already settled, so the result has no known
 * place and its output is never replayed. A result with no `id` predates launches and is kept.
 */
export const unpaired = (records: ReadonlyArray<Record>): ReadonlySet<Record> => {
  /** Each launch's exclusion while it is open; `null` once a result names it or it repeats. */
  const launches = new Map<string, boolean | null>()
  const refused = new Set<Record>()
  for (const record of records) {
    if (record?.type === "shell-start") {
      const repeated = launches.has(record.id)
      if (repeated) refused.add(record)
      launches.set(record.id, repeated ? null : record.excluded)
    } else if (record?.type === "shell" && record.id !== undefined) {
      // Exclusion must be a real boolean: a missing one equals an unknown launch, `null` a settled one.
      if (typeof record.excluded !== "boolean" || launches.get(record.id) !== record.excluded) refused.add(record)
      launches.set(record.id, null)
    }
  }
  return refused
}

/** What a session file rebuilds: the screen, the agent's context, and the prompt history. */
export const restore = (records: ReadonlyArray<Record>): {
  readonly transcript: Transcript.Transcript
  readonly workspace: Workspace.Snapshot
  readonly flows: ReadonlyArray<Flows.Run>
  readonly flowCommands: ReadonlyArray<FlowCommand>
  readonly monitors: ReadonlyArray<Monitors.Monitor>
  /** Runtime status items and keys, latest per owner and id. */
  readonly contributions: ReadonlyArray<{ readonly owner: string; readonly contribution: Extension.Contribution }>
  readonly entries: Array<Context.Entry>
  readonly prompts: Array<string>
  /** Follow-ups still waiting for a turn, oldest first. */
  readonly queued: ReadonlyArray<Queued>
  readonly name: string | undefined
} => {
  const panels = new Map<string, Panels.Panel>()
  const cards = new Set<string>()
  const contributions = new Map<string, { readonly owner: string; readonly contribution: Extension.Contribution }>()
  const tabs = new Map<string, Workspace.Tab>()
  const flows = new Map<string, Flows.Run>()
  const flowCommands = new Map<string, FlowCommand>()
  const monitors = new Map<string, Monitors.Monitor>()
  let transcript = Transcript.empty
  /** `transcript.items` while nothing else holds that array, so a run of shell records copies it once. */
  let owned: Array<Transcript.Item> | undefined
  /** Folds the shell row at `at`, or a new last one, with a live reducer that is given no other row. */
  const foldShell = (at: number, fold: (one: Transcript.Transcript) => Transcript.Transcript): void => {
    const items = owned ?? [...transcript.items]
    const next = fold({ ...transcript, items: items.slice(at, at + 1) })
    const row = next.items[0]
    if (row !== undefined) items[at] = row
    owned = items
    transcript = { ...next, items }
  }
  /** Each launched `!cmd`'s row and the index it was placed at, by the id its result names. */
  const launches = new Map<string, { readonly row: Transcript.Item; readonly at: number }>()
  /** Launches that repeat an id, and results that name a launch they cannot settle. */
  const refused = unpaired(records)
  const entries: Array<Context.Entry> = []
  const prompts: Array<string> = []
  let queued: ReadonlyArray<Queued> = []
  let name: string | undefined
  for (const record of records) {
    // Every other reducer may keep the rows it is given, as the snapshots behind `Transcript.inspect` do.
    if (record.type !== "shell-start" && record.type !== "shell") owned = undefined
    switch (record.type) {
      case "caption":
        transcript = Transcript.caption(transcript, record.prose)
        break
      case "note":
        transcript = Transcript.note(transcript, record.text, record.at)
        break
      case "credit-substitution":
        transcript = Transcript.creditSubstitution(transcript, record.text, record.at)
        break
      case "panel":
        if (
          (record.placement === "card" && record.panel.id.startsWith("flow:")) || Panels.unboundStatus(record.panel)
        ) break
        Panels.keep(panels, record.panel)
        if (record.placement === "card") cards.add(record.panel.id)
        else cards.delete(record.panel.id)
        break
      case "card":
        if (record.panel.id.startsWith("flow:") || Panels.unboundStatus(record.panel)) break
        Panels.keep(panels, record.panel)
        cards.add(record.panel.id)
        transcript = Transcript.card(transcript, record.panel, record.at)
        break
      case "contribution": {
        const id = record.contribution.kind === "status" ? record.contribution.status.id : record.contribution.key.id
        const slot = `${record.owner}\0${record.contribution.kind}\0${id}`
        // A key whose action lost a credential never runs with the placeholder, nor does the key it replaced.
        if (record.redacted === true) contributions.delete(slot)
        else contributions.set(slot, { owner: record.owner, contribution: record.contribution })
        break
      }
      case "tab":
        tabs.set(
          record.tab.id,
          record.redacted === true && !settledTab.has(record.tab.status)
            ? { ...record.tab, status: "failed", message: notResumed }
            : record.tab
        )
        break
      case "flow":
        flows.set(
          record.run.id,
          record.redacted !== true
            ? record.run
            : settledRun.has(record.run.status)
            ? { ...record.run, redacted: true }
            : { ...record.run, status: "failed", message: notResumed, redacted: true }
        )
        break
      case "flow-command":
        // A command whose argument lost a credential never dispatches with the placeholder.
        if (record.redacted !== true) flowCommands.set(record.command.id, record.command)
        transcript = Transcript.run(transcript, {
          surface: `flow:${record.command.id}`,
          title: record.command.flow,
          request: record.command.request
        }, record.command.at)
        break
      case "flow-command-dispatched":
        flowCommands.delete(record.id)
        if (flows.get(record.id)?.pendingCommand && flows.get(record.id)?.status === "requested") {
          flows.delete(record.id)
        }
        break
      case "run":
        transcript = Transcript.run(transcript, {
          surface: record.surface,
          title: record.title,
          ...(record.request === undefined ? {} : { request: record.request })
        }, record.at)
        break
      case "monitor":
        monitors.set(
          record.monitor.id,
          record.redacted === true && record.monitor.status === "active"
            ? { ...record.monitor, status: "stopped", endedAt: record.monitor.endedAt ?? Date.now() }
            : record.monitor
        )
        break
      case "monitor-update":
        transcript = record.failed === true
          ? Transcript.alert(transcript, `${record.title}: ${record.text}`, record.at)
          : Transcript.note(transcript, `${record.title}: ${record.text}`, record.at)
        break
      case "patch":
        transcript = Transcript.patched(transcript, record.receipt)
        break
      case "name":
        name = record.name
        break
      case "user":
        transcript = Transcript.user(transcript, record.text, record.steered === true, record.at)
        prompts.push(record.text)
        break
      case "event":
        transcript = Transcript.apply(transcript, record.event, record.at)
        break
      case "shell-start": {
        const at = transcript.items.length
        // A display name only: a result replaces it with its own command, and it is never a prompt or context.
        foldShell(at, (one) => Transcript.shellStart(one, launchLabel(record) ?? "", record.excluded, record.at))
        // A repeated launch keeps its own row but never takes the first one's slot. Which of them a later result
        // belongs to is unknown, so `unpaired` refuses it and each row still open reads unconfirmed.
        if (!refused.has(record)) launches.set(record.id, { row: transcript.items[at]!, at })
        break
      }
      case "shell": {
        // One naming a launch it cannot settle is neither shown nor told: placed at its completion, it would
        // read as covering edits its launch may precede. That launch's row, if any, reads unconfirmed.
        if (refused.has(record)) break
        // A result settles the row its launch placed, so the row keeps its launch time and turn.
        const started = record.id === undefined ? undefined : launches.get(record.id)
        if (started === undefined) {
          foldShell(transcript.items.length, (one) => Transcript.shell(one, record.result, record.excluded, record.at))
        } else {
          launches.delete(record.id!)
          const command = record.result.command
          // A removed cell moves later rows up and nothing moves them down, so search back from the launch's index.
          foldShell(transcript.items.lastIndexOf(started.row, started.at), (one) => {
            const items = one.items.map((item) => item.kind === "shell" ? { ...item, command } : item)
            return Transcript.shellDone({ ...one, items }, started.row.id, record.result)
          })
        }
        prompts.push(`${record.excluded ? "!!" : "!"}${record.result.command}`)
        if (!record.excluded) entries.push({ kind: "shell", text: Shell.contextText(record.result) })
        break
      }
      case "outcome":
        if (record.outcome._tag === "done") {
          entries.push({ kind: "exchange", user: record.prompt, answer: record.outcome.answer ?? "" })
          if (record.outcome.unchecked === true) {
            transcript = Transcript.unchecked(transcript, record.outcome.answer ?? "", record.at)
          }
        } else if (record.outcome._tag === "cancelled") transcript = Transcript.stopped(transcript, record.at)
        else {
          transcript = Transcript.failure(
            transcript,
            record.outcome.headline ?? record.outcome.message ?? "Failed",
            record.at
          )
        }
        break
      case "undo":
        if (record.tab === undefined) transcript = Transcript.undone(transcript, record.calls, record.paths, record.at)
        entries.push({ kind: "undo", paths: record.paths })
        break
      case "compact":
        entries.splice(0, record.dropped)
        break
      case "queued":
        queued = PromptQueue.enqueue(queued, record.prompt)
        break
      case "dequeued":
        queued = PromptQueue.remove(queued, record.id)
        break
      case "session":
        break
    }
  }
  // A launch with no result lost its process, perhaps before its command ran: its outcome reads unknown, never as
  // running, and nothing reruns it.
  for (const [at, item] of transcript.items.entries()) {
    if (item.kind !== "shell" || item.result !== undefined) continue
    const stopped: Shell.Result = { command: item.command, output: "", exitCode: null, cancelled: true }
    foldShell(at, (one) => Transcript.shellUnconfirmed(one, item.id, stopped))
  }
  return {
    transcript,
    entries,
    prompts,
    queued,
    name,
    workspace: {
      tabs: [...tabs.values()],
      panels: [...panels.values()],
      cards: [...cards].filter((id) => panels.has(id))
    },
    flows: [...flows.values()],
    flowCommands: [...flowCommands.values()],
    monitors: [...monitors.values()],
    contributions: [...contributions.values()]
  }
}
