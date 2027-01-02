/**
 * Print mode: the prompt runs as one top-level worker, for at most 40 frames.
 * In Code Mode and with the workspace plugin it works alone: it has no
 * `agent.delegate`. With the supervised plugin it can split work, wait for its
 * children, fail over and park on capacity, and a delegate model this machine
 * cannot reach is refused before any child starts.
 * Nobody is at the terminal, so an ask that reaches the person fails at once
 * with {@link unattended}. Once the root settles, unfinished children stop.
 * A failure prints in full, setup instructions included: there is no card.
 *
 * Every run is a turn of a saved conversation, so `--continue` picks it up
 * again here or in the terminal, a run that was killed included.
 */
import * as FailureCopy from "@smthrs/model/FailureCopy"
import * as Approvals from "./approvals.ts"
import * as Asks from "./asks.ts"
import type * as Context from "./context.ts"
import * as Failures from "./failures.ts"
import type * as Host from "./host.ts"
import * as Lifecycle from "./lifecycle.ts"
import * as Log from "./log.ts"
import type { DelegateModel } from "./models.ts"
import * as Session from "./session.ts"
import { type Tab, tail, unfinished, Workspace } from "./workspace.ts"

/** The first turn's root worker; its children are `print/<id>`, and turn two's root is `print-2`. */
export const rootId = "print"
/** Why an ask that reached the person fails in print mode. */
export const unattended = "No person can answer in print mode; decide, and state the assumption in your answer"

export type Outcome =
  | { readonly _tag: "done"; readonly answer: string }
  | {
    readonly _tag: "failed"
    readonly headline: string
    readonly line: string
    /** The log that holds the full cause, when the copy above cannot name one. */
    readonly log?: string
  }
  | { readonly _tag: "cancelled" }

/** The saved conversation a print turn belongs to. */
export interface Conversation {
  readonly writer: Session.Writer
  /** Its earlier turns, oldest first. */
  readonly history: ReadonlyArray<Context.Entry>
  /** This turn's root worker. */
  readonly root: string
  /** Drops this process's mark on it; `run` does so once the turn ends. */
  readonly release?: () => void
}

/** Print mode's root workers, among a conversation's tabs. */
const isRoot = (tab: Tab): boolean => /^print(?:-\d+)?$/.test(tab.id)

/** How many turns that never answered are told to the next one; the latest say where the work stands. */
const retold = 3

/** Where a turn kept its steps, given its records in the conversation. */
type Steps = (turn: ReadonlyArray<Session.Record>) => ReadonlyArray<Session.Record>

/** A prompt that starts a turn, or a run of a worker: not a steer. */
const isPrompt = (record: Session.Record): boolean => record.type === "user" && record.steered !== true

/**
 * The records of a print worker's `file`, for the conversation that starts with `header`. The file is opened only
 * where conversations of that directory keep their workers, and must be saved for the same directory: a matching
 * prompt elsewhere proves nothing. Throws otherwise, as it does for a missing file.
 */
const workerRecords = (header: Session.Record | undefined, file: string): ReadonlyArray<Session.Record> => {
  if (header?.type !== "session") throw new Error("A conversation without a header owns no print worker")
  const path = Session.workerPath(header.cwd, file)
  if (path === undefined) throw new Error(`Print worker ${file} is outside its conversation's folders`)
  Session.requireRegular(path)
  const records = Session.load(path)
  if (!Session.isHeaderFor(records[0], header.cwd)) throw new Session.Corrupt(path, 1)
  return records
}

/** Filesystem codes that say no regular file is at a path, so reading it again cannot help. */
const absent: ReadonlySet<unknown> = new Set(["ENOENT", "ENOTDIR", "EISDIR", "ELOOP", "ENAMETOOLONG"])

/**
 * Whether `error` is the filesystem failing to read a file that may be whole, as EIO, EMFILE and EACCES are.
 * Node's own `ERR_` codes name a bad argument, not a failed read.
 */
const isUnread = (error: unknown): boolean => {
  const code = (error as { readonly code?: unknown } | null | undefined)?.code
  return typeof code === "string" && /^E[A-Z0-9]+$/.test(code) && !absent.has(code)
}

/**
 * The run a print turn made of its own worker: `run`, that run's records, and `steps`, the same after any
 * its file was seeded with. The worker is the root first saved in the turn, as last saved before its outcome.
 * A person can continue it later in the same file, even with the same prompt, so the run ends at its own
 * outcome, at the next prompt, or where the conversation says a later run of that file began.
 * Undefined for an interactive turn, and for a worker whose file is missing, malformed or not this conversation's.
 * Throws when the file could not be read this time: taken as missing, an answered turn would be saved as stopped.
 */
const ownRun = (records: ReadonlyArray<Session.Record>, turn: ReadonlyArray<Session.Record>) => {
  const settled = turn.findIndex((record) => record.type === "outcome")
  const saved = turn.slice(0, settled < 0 ? turn.length : settled).flatMap((record) =>
    record.type === "tab" && isRoot(record.tab) && record.tab.continuationId === undefined ? [record.tab] : []
  )
  const tab = saved.findLast((each) => each.id === saved[0]?.id)
  const first = records.find((record) => record.type === "tab" && record.tab.id === tab?.id)
  // A worker an earlier turn launched can be saved again during this one.
  if (tab === undefined || first === undefined || !turn.includes(first)) return undefined
  try {
    const from = tab.continuedFrom ?? 0
    // Another save of this same run has its continuation id and start, so it is not a later run.
    const later = records.find((record) =>
      record.type === "tab" && record.tab.file === tab.file &&
      (record.tab.continuationId !== tab.continuationId || (record.tab.continuedFrom ?? 0) > from)
    )
    // A later run that began at 0 found no file: nothing in it is this run's.
    const until = later?.type === "tab" ? later.tab.continuedFrom ?? 0 : undefined
    const file = workerRecords(records[0], tab.file).slice(0, until)
    const rest = file.slice(from)
    const asked = rest.findIndex(isPrompt)
    const end = rest.findIndex((record, at) => at > asked && (record.type === "outcome" || isPrompt(record)))
    const run = end < 0 ? rest : rest.slice(0, rest[end]!.type === "outcome" ? end + 1 : end)
    const steps = [...file.slice(0, from), ...run]
    // A malformed record parses, then fails to restore: the worker's damage, not the conversation's.
    Session.restore(steps)
    return { run, steps }
  } catch (error) {
    if (isUnread(error)) throw error
    Log.write("print.history", error)
    return undefined
  }
}

/** A print turn's steps are in its worker's file; an interactive turn's are in the conversation itself. */
const inWorker = (records: ReadonlyArray<Session.Record>): Steps => (turn) => ownRun(records, turn)?.steps ?? turn

/** A stopped turn as the turns after it are told it: before the entry at `at` of their history. */
interface Stopped {
  at: number
  entry: Extract<Context.Entry, { kind: "exchange" }>
  /** What it says once a later turn answers, for a plugin whose old code and output go then. */
  stale: Extract<Context.Entry, { kind: "exchange" }> | undefined
}

/**
 * Whether `Session.restore` makes a context entry of `record`: an answer, a shell run the model
 * sees, or an undo. Counting them places a stopped turn without replaying any turn after it.
 */
const entered = (record: Session.Record): boolean => {
  switch (record.type) {
    case "outcome":
      return record.outcome._tag === "done"
    case "shell":
      return !record.excluded
    case "undo":
      return true
    default:
      return false
  }
}

/**
 * The steers a terminal's stopped turn was given, oldest first. Its outcome's prompt must prove them: it is
 * the turn's own `prompt`, then each steer after a blank line. An outcome from before it listed them is cut
 * only around those that `saved`, so refused neighbours are one message, still whole and in order.
 */
const delivered = (
  prompt: string,
  outcome: Extract<Session.Record, { readonly type: "outcome" }>,
  saved: ReadonlyArray<string>
): Array<string> => {
  if (typeof outcome.prompt !== "string" || !outcome.prompt.startsWith(`${prompt}\n\n`)) return []
  const { steered } = outcome
  if (steered !== undefined && [prompt, ...steered].join("\n\n") === outcome.prompt) return [...steered]
  const steers: Array<string> = []
  // What is left to place, from the blank line before it.
  let rest = outcome.prompt.slice(prompt.length)
  for (const text of saved) {
    const at = `${rest}\n\n`.indexOf(`\n\n${text}\n\n`)
    // Steers are given in order: once one was not, none after it was.
    if (at < 0) break
    steers.push(rest.slice(2, at), text)
    rest = rest.slice(at + 2 + text.length)
  }
  return [...steers, rest.slice(2)]
}

/**
 * A terminal's stopped turn with every steer it was given, in order. One whose own record the disk refused
 * is only in the turn's outcome. Every saved steer stays, whether or not the turn was given it.
 */
const resteered = (turn: ReadonlyArray<Session.Record>): ReadonlyArray<Session.Record> => {
  const prompt = turn[0]
  const end = turn.findIndex((record) => record.type === "outcome")
  const outcome = turn[end]
  if (prompt?.type !== "user" || outcome?.type !== "outcome") return turn
  const ran = turn.slice(0, end)
  const saved = ran.flatMap((record) => record.type === "user" && record.steered === true ? [record.text] : [])
  const waiting = delivered(prompt.text, outcome, saved)
  /** Takes the next `count` waiting steers, as the records the disk refused. */
  const refused = (count: number) =>
    waiting.splice(0, count).flatMap((text): Array<Session.Record> =>
      text.trim() === "" ? [] : [{ type: "user", at: outcome.at, text, steered: true }]
    )
  const whole = ran.flatMap((record): Array<Session.Record> => {
    if (record.type !== "user" || record.steered !== true) return [record]
    const at = waiting.indexOf(record.text)
    // One not waiting was never given to the turn, so all that were came before it.
    const before = refused(at < 0 ? waiting.length : at)
    // Now this steer is first in line, or the line is empty.
    waiting.shift()
    return [...before, record]
  })
  return [...whole, ...refused(waiting.length), ...turn.slice(end)]
}

/** What a stopped turn says in place of its steps where they do not fit a model's context window. */
const stepsLeftOut = "This run stopped before it finished. Its steps are left out to fit the model's context window."

/**
 * A stopped turn as the turns after it are told it, from its records (its prompt's `text` first) and
 * its outcome's `message`, placed `at`. Once an answer followed it (`outdated`), a code or workspace
 * turn keeps its task, steering and errors; until then, that is its `stale` telling. Either has a
 * brief for a context window it does not fit: its task and the ends of its steering and last error.
 */
const stop = (
  turn: ReadonlyArray<Session.Record>,
  text: string,
  message: string | undefined,
  at: number,
  outdated: boolean,
  plugin: Host.Host["plugin"]
): Stopped => {
  // Keep steering and errors, but don't replay old code or output after a later answer.
  const trims = plugin === "code" || plugin === "workspace"
  const transcript = Session.restore(turn).transcript
  const stepless = { ...transcript, items: transcript.items.filter((item) => item.kind !== "cell") }
  // Where its steps or errors do not fit, it still says what was asked and steered, and how it failed.
  const steered = { ...transcript, items: transcript.items.filter((item) => item.kind === "user") }
  const failure = message ?? transcript.items.flatMap((item) => item.kind === "error" ? [item.text] : []).at(-1)
  // The end of it, never from inside a surrogate pair.
  const ending = failure === undefined ? undefined : tail(failure, 200)
  // Steering keeps what that leaves of 300 code units: with a short task, both fit a 2048-token
  // seat's history even when every character is wide.
  const steeringMost = 300 - (ending?.length ?? 0)
  const say = (steps: typeof transcript, lead: string, briefLead: string) => {
    const brief = unfinished(text, steered, briefLead, ending, plugin, steeringMost)
    return {
      ...unfinished(text, steps, lead, message, plugin),
      brief: brief.answer,
      briefSteering: brief.steering ?? ""
    }
  }
  const stopped = "This run stopped before it finished."
  const stale = say(stepless, stopped, stopped)
  const entry = say(
    transcript,
    `${stopped} Its steps so far:`,
    stepless.items.length === transcript.items.length ? stopped : stepsLeftOut
  )
  return { at, entry: trims && outdated ? stale : entry, stale: trims && !outdated ? stale : undefined }
}

/**
 * The last turns that were stopped, killed or failed, latest first, each told with its steps and
 * placed `at` the number of the `answered` entries `Session.restore` made of `records` before it.
 * Places count from the end: `/compact` drops the oldest entries, and a stopped turn older than
 * what it dropped goes with them. Only the turns told are replayed, each on its own;
 * `omitted` is the place of the latest one not told, if any, whose steps stay unread.
 */
const unanswered = (
  records: ReadonlyArray<Session.Record>,
  answered: number,
  plugin: Host.Host["plugin"],
  stepsOf: Steps
): { readonly told: Array<Stopped>; readonly omitted: number | undefined } => {
  const told: Array<Stopped> = []
  let later = 0
  let outdated = false
  let outcome: Extract<Session.Record, { readonly type: "outcome" }>["outcome"] | undefined
  let end = records.length
  // As in `Session.restore`, a `!cmd` result it refuses makes no entry.
  const refused = Session.unpaired(records)
  for (let start = records.length - 1; start >= 0; start--) {
    const record = records[start]!
    if (entered(record) && !refused.has(record)) later++
    if (record.type === "outcome") {
      outcome = record.outcome
      if (outcome._tag === "done") outdated = true
    }
    if (record.type !== "user" || record.steered === true) continue
    if (outcome !== undefined && outcome._tag !== "done") {
      if (later > answered) break
      if (told.length === retold) return { told, omitted: answered - later }
      const turn = stepsOf(resteered(records.slice(start, end)))
      told.push(stop(turn, record.text, outcome.message, answered - later, outdated, plugin))
    }
    outcome = undefined
    end = start
  }
  return { told, omitted: undefined }
}

/**
 * How a conversation's turns are told its stopped ones, given `Session.restore` made `answered`
 * entries of `records`. `tell(entries)` puts each in its place: before the entry that followed it,
 * or after every restored entry, ahead of anything added since. Once an answer follows a code or
 * workspace turn, it keeps its task, steering and errors, not its old code and output.
 * `compacted(dropped)` follows a `/compact` that removed the `dropped` oldest entries: each turn
 * moves with them, and one goes with the entry that followed it. Only the turns told are kept,
 * and the place of the latest one before them: until `/compact` drops it, the oldest told is marked
 * `stopsOmitted`.
 */
const retelling = (
  records: ReadonlyArray<Session.Record>,
  answered: number,
  plugin: Host.Host["plugin"],
  stepsOf: Steps
) => {
  let { told: turns, omitted } = unanswered(records, answered, plugin, stepsOf)
  const tell = (entries: Array<Context.Entry>): Array<Context.Entry> => {
    if (turns.length === 0) return entries
    const answer = entries.findLastIndex((entry) => entry.kind === "exchange")
    const history = [...entries]
    // Latest first, so an insertion never moves the place of an earlier one.
    for (const turn of turns) {
      if (turn.stale !== undefined && turn.at <= answer) {
        turn.entry = turn.stale
        turn.stale = undefined
      }
      // Marked on a copy, so the mark goes once `/compact` drops the omitted turn's place.
      const marked = omitted !== undefined && turn === turns.at(-1)
      history.splice(turn.at, 0, marked ? { ...turn.entry, stopsOmitted: true } : turn.entry)
    }
    return history
  }
  const compacted = (dropped: number) => {
    turns = turns.filter((turn) => turn.at >= dropped)
    for (const turn of turns) turn.at -= dropped
    if (omitted !== undefined) omitted = omitted < dropped ? undefined : omitted - dropped
  }
  /**
   * A live turn that just stopped or failed, told from now on as a restart tells it: from its saved
   * `turn`, its prompt first and its outcome the only one and last, before the entry `at`, the number
   * of entries when it began. It is told as saved when it stopped; a restart also tells with it what
   * was saved after its outcome, before the next prompt. Records of any other shape tell nothing.
   */
  const stopped = (turn: ReadonlyArray<Session.Record>, at: number): void => {
    const prompt = turn[0]
    const outcome = turn.find((record) => record.type === "outcome")
    if (prompt?.type !== "user" || prompt.steered === true || outcome?.type !== "outcome") return
    if (outcome !== turn.at(-1) || outcome.outcome._tag === "done") return
    const stops = [stop(stepsOf(resteered(turn)), prompt.text, outcome.outcome.message, at, false, plugin), ...turns]
    omitted = stops[retold]?.at ?? omitted
    turns = stops.slice(0, retold)
  }
  return { tell, compacted, stopped }
}

/**
 * The outcome of the last turn, whose process ended before it saved one: the answer that turn's own
 * worker had already saved, so its work is not done again, or else `receipt`, which says it was interrupted.
 */
const finished = (
  records: ReadonlyArray<Session.Record>,
  receipt: Extract<Session.Record, { readonly type: "outcome" }>
): Extract<Session.Record, { readonly type: "outcome" }> => {
  const last = ownRun(records, records.slice(records.findLastIndex(isPrompt)))?.run.at(-1)
  if (last?.type !== "outcome" || last.prompt !== receipt.prompt) return receipt
  const { _tag, answer, unchecked } = last.outcome
  if (_tag !== "done" || typeof answer !== "string") return receipt
  return { ...receipt, at: last.at, outcome: { _tag, answer, ...(unchecked === true ? { unchecked } : {}) } }
}

/**
 * `records` with the last turn settled, as a terminal and print mode both open a conversation, and the
 * `receipt` the caller appends when that turn had no outcome saved. Only then is another file opened:
 * that of the turn's own print worker, if it has one. An outcome already saved stands.
 */
const settledView = (records: ReadonlyArray<Session.Record>): ReturnType<typeof Session.recover> => {
  const recovered = Session.recover(records)
  if (recovered.receipt === undefined) return recovered
  const receipt = finished(records, recovered.receipt)
  // The receipt `Session.recover` adds is its last record.
  return { records: recovered.records.with(-1, receipt), receipt }
}

/**
 * A conversation as a terminal reopens it: `Session.restore` of its `settledView`, with the
 * `receipt` the caller appends; `tell`, the history a turn gets:
 * `entries`, which stay the answered turns alone that `/compact` counts, with the last stopped
 * turns in their places; and `compacted`, which the caller tells how many entries each `/compact`
 * removed, at the same splice. One stays before the entry that followed it, and goes once that is
 * dropped; one after every restored entry stays ahead of anything added since. A terminal's turn
 * kept its steps in the conversation, so a stopped print turn is told without its worker's.
 */
export const reopened = (records: ReadonlyArray<Session.Record>, plugin: Host.Host["plugin"]) => {
  const { records: settled, receipt } = settledView(records)
  const state = Session.restore(settled)
  return {
    ...state,
    receipt,
    ...retelling(settled, state.entries.length, plugin, (turn) => turn)
  }
}

/** `reopened`'s `tell`, `compacted` and `stopped` for a new conversation, with no turn to tell yet. */
export const emptyRetelling = (plugin: Host.Host["plugin"]) => retelling([], 0, plugin, (turn) => turn)

/**
 * What a print turn continues from, with the `receipt` the caller appends. Unlike `reopened`, it
 * reads a stopped print turn's steps from its worker's file. Throws when a record is malformed.
 */
const continuation = (records: ReadonlyArray<Session.Record>, plugin: Host.Host["plugin"]) => {
  const { records: settled, receipt } = settledView(records)
  const { entries, workspace } = Session.restore(settled)
  const turns = workspace.tabs.filter(isRoot).length
  return {
    history: retelling(settled, entries.length, plugin, inWorker(settled)).tell(entries),
    root: turns === 0 ? rootId : `${rootId}-${turns + 1}`,
    receipt
  }
}

/** A new conversation, or with `continued` the latest one in `cwd`. */
export const conversation = (
  cwd: string,
  continued: boolean,
  /** Told once when the disk refuses the conversation; the turn still runs. */
  unsaved: (failure: Session.WriteFailed) => void = () => {},
  plugin?: Host.Host["plugin"]
): Conversation | { readonly error: string } => {
  const file = continued ? Session.latest(cwd) : undefined
  if (continued && file === undefined) return { error: "No conversation to continue in this directory" }
  if (file === undefined) {
    const fresh = Session.markedWriter(Session.create(cwd), "print")
    return { writer: Session.guarded(fresh, unsaved), history: [], root: rootId, release: fresh.release }
  }
  let opened: Session.Held
  try {
    opened = Session.hold(file, "print")
  } catch (error) {
    // One that cannot be marked is not safe to add to.
    return { error: Failures.line("resume", error, `Details: ${Log.path()}`) }
  }
  if ("pid" in opened) return { error: `${Session.busy(opened.pid)}, or run without --continue to start another.` }
  let saved: ReturnType<typeof continuation>
  try {
    saved = continuation(Session.load(file), plugin)
  } catch (error) {
    const damaged = Session.quarantine(file, error)
    opened.release()
    return { error: damaged }
  }
  const marked = Session.markedWriter(Session.reopen(file, cwd), "print", opened.release)
  const writer = Session.guarded(marked, unsaved)
  if (saved.receipt !== undefined) writer.append(saved.receipt)
  return { writer, history: saved.history, root: saved.root, release: marked.release }
}

const runTurn = (options: {
  readonly host: Host.Host
  readonly prompt: string
  /** The seat of a worker nobody chose one for; routed instead when the host routes. */
  readonly workerSeat: string
  /** The person's `--model`: every worker nobody chose a seat for runs on it, unrouted. */
  readonly model?: string | undefined
  /** Delegate models a request may name. */
  readonly delegable: ReadonlyArray<DelegateModel>
  /** One line per flow the approval mode denied, the first time only. */
  readonly onNotice?: (line: string) => void
  /** Where this turn is saved, with what came before it; unsaved when absent. */
  readonly conversation?: Conversation
}): Promise<Outcome> => {
  const notice = Approvals.notices()
  const root = options.conversation?.root ?? rootId
  const save = (record: Session.Record) => options.conversation?.writer.append(record)
  let resolved: Extract<Session.Record, { readonly type: "event" }> | undefined
  // A worker reads as stopped until it settles: a terminal that opens this conversation relaunches
  // unsettled workers, and a print run that was killed must not start again on its own. Each update
  // is saved, so resuming the worker by hand keeps its model and the answers it already has.
  const persist = (record: Session.Record) => {
    if (record.type !== "tab") return
    save(
      Lifecycle.settled(record.tab.status) ? record : { type: "tab", tab: { ...record.tab, status: "cancelled" } }
    )
  }
  const host: Host.Host = {
    ...options.host,
    ...(options.model === undefined ? {} : { routes: false }),
    run: (input) =>
      options.host.run({
        ...input,
        onEvent: (event) => {
          if (event._tag === "cell-call-settled" && Approvals.denied(event.result)) {
            const line = notice(event.flowName)
            if (line !== undefined) options.onNotice?.(line)
          }
          if (event._tag === "resolved" && input.source === root) resolved = { type: "event", at: Date.now(), event }
          return input.onEvent(event)
        }
      })
  }
  const workspace = new Workspace({
    host,
    workerSeat: options.model ?? options.workerSeat,
    history: () => options.conversation?.history ?? [],
    persist,
    delegable: options.delegable,
    cards: false
  })
  /** The turn's outcome, and the answer a terminal shows when it opens this conversation. */
  const settle = (tab: Tab) => {
    const at = Date.now()
    if (tab.status === "done") {
      if (tab.unchecked !== true && resolved !== undefined) save(resolved)
      const unchecked = tab.unchecked === true ? { unchecked: true as const } : {}
      save({
        type: "outcome",
        at,
        prompt: options.prompt,
        outcome: { _tag: "done", answer: tab.answer ?? "", ...unchecked }
      })
    } else if (tab.status === "cancelled") {
      save({ type: "outcome", at, prompt: options.prompt, outcome: { _tag: "cancelled" } })
    } else {
      const failure = tab.failure ?? FailureCopy.describe(tab.message)
      save({
        type: "outcome",
        at,
        prompt: options.prompt,
        outcome: { _tag: "failed", message: tab.message ?? failure.line, headline: failure.headline, failure }
      })
    }
  }
  return new Promise((resolve, reject) => {
    let closed = false
    /** Stops the turn's workers, once: before its outcome is saved, or when the turn throws. */
    const close = () => {
      if (closed) return
      closed = true
      try {
        unsubscribe()
      } finally {
        workspace.dispose()
      }
    }
    const fail = (error: unknown) => {
      // Rejects first, so the turn's own error stands even if closing throws too.
      reject(error)
      close()
    }
    const check = () => {
      if (closed) return
      for (const ask of workspace.asks.list()) {
        if (ask.holder === Asks.person) workspace.asks.refuse(ask.id, unattended)
      }
      const tab = workspace.snapshot().tabs.find((each) => each.id === root)
      if (closed || tab === undefined || !Lifecycle.settled(tab.status)) return
      close()
      settle(tab)
      if (tab.status === "done") return resolve({ _tag: "done", answer: tab.answer ?? "" })
      if (tab.status === "cancelled") return resolve({ _tag: "cancelled" })
      const failure = tab.failure ?? FailureCopy.describe(tab.message)
      resolve({
        _tag: "failed",
        headline: failure.headline,
        line: failure.line,
        ...(failure.fault === "bug" ? { log: Log.path() } : {})
      })
    }
    const unsubscribe = workspace.subscribe(() => {
      try {
        check()
      } catch (error) {
        // Thrown into the workspace instead, it would leave the run and its mark open for good.
        fail(error)
      }
    })
    try {
      save({ type: "user", at: Date.now(), text: options.prompt, by: "user" })
      workspace.request({ id: root, title: "Print", prompt: options.prompt, by: "user" })
      check()
    } catch (error) {
      fail(error)
    }
  })
}

/** Runs one print turn, then frees its conversation for other processes, even when the turn throws. */
export const run = async (options: Parameters<typeof runTurn>[0]): Promise<Outcome> => {
  try {
    return await runTurn(options)
  } finally {
    options.conversation?.release?.()
  }
}
