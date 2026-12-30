/**
 * Print mode: the prompt runs as one top-level worker, the same worker an
 * interactive session delegates. It can split work with `agent.delegate`,
 * wait for its children, fail over and park on capacity, and a delegate
 * model this machine cannot reach is refused before any child starts.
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
import { type Tab, unfinished, Workspace } from "./workspace.ts"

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
}

/** Print mode's root workers, among a conversation's tabs. */
const isRoot = (tab: Tab): boolean => /^print(?:-\d+)?$/.test(tab.id)

/** How many turns that never answered are told to the next one; the latest say where the work stands. */
const retold = 3

/**
 * The conversation so far, oldest first: its answered turns, and in their
 * places the last turns that were stopped, killed or failed, with their steps.
 */
const told = (
  records: ReadonlyArray<Session.Record>,
  tabs: ReadonlyArray<Tab>,
  plugin: Host.Host["plugin"]
): ReadonlyArray<Context.Entry> => {
  const history = [...Session.restore(records).entries]
  const roots = tabs.filter(isRoot)
  const starts = records.flatMap((record, index) => record.type === "user" && record.steered !== true ? [index] : [])
  const stopped = starts.flatMap((start, turn) => {
    const asked = records[start]!
    const steps = records.slice(start, starts[turn + 1])
    const outcome = steps.find((record) => record.type === "outcome")
    return asked.type !== "user" || outcome?.type !== "outcome" || outcome.outcome._tag === "done"
      ? []
      : [{ start, asked, steps, message: outcome.outcome.message }]
  }).slice(-retold)
  // Places count from the end: `/compact` drops the oldest entries, and a stopped turn older than what
  // it dropped goes with them. Latest first, so an insertion never moves the place of an earlier one.
  const answered = history.length
  const lastAnswer = records.findLastIndex((record) => record.type === "outcome" && record.outcome._tag === "done")
  for (const { start, asked, steps, message } of stopped.reverse()) {
    const later = Session.restore(records.slice(start).filter((record) => record.type !== "compact")).entries.length
    if (later > answered) continue
    // A print turn's steps are in its worker's file; an interactive turn's are in the conversation itself.
    const ids = new Set(steps.flatMap((record) => record.type === "tab" ? [record.tab.id] : []))
    const worker = roots.findLast((tab) => ids.has(tab.id))
    let own: ReadonlyArray<Session.Record> = steps
    if (worker !== undefined) {
      try {
        own = Session.load(worker.file)
      } catch (error) {
        Log.write("print.history", error)
      }
    }
    // Keep steering and errors, but don't replay old code or output after a later answer.
    const stale = start < lastAnswer && (plugin === "code" || plugin === "workspace")
    const transcript = Session.restore(own).transcript
    history.splice(
      answered - later,
      0,
      unfinished(
        asked.text,
        stale ? { ...transcript, items: transcript.items.filter((item) => item.kind !== "cell") } : transcript,
        stale ? "This run stopped before it finished." : "This run stopped before it finished. Its steps so far:",
        message,
        plugin
      )
    )
  }
  return history
}

/** A new conversation, or with `continued` the latest one in `cwd`. */
export const conversation = (
  cwd: string,
  continued: boolean,
  /** Told once when the disk refuses the conversation; the turn still runs. */
  unsaved: (failure: Session.WriteFailed) => void = () => {},
  plugin?: Host.Host["plugin"]
): Conversation | { readonly error: string } => {
  const guarded = (writer: Session.Writer) => Session.guarded(writer, unsaved)
  const file = continued ? Session.latest(cwd) : undefined
  if (continued && file === undefined) return { error: "No conversation to continue in this directory" }
  const writer = guarded(file === undefined ? Session.create(cwd) : Session.reopen(file))
  try {
    const opened = Session.hold(writer.file, "print")
    if ("pid" in opened) return { error: `${Session.busy(opened.pid)}, or run without --continue to start another.` }
  } catch (error) {
    // Nobody else can write a new conversation. One that cannot be marked is not safe to add to.
    if (file !== undefined) return { error: Failures.line("resume", error, `Details: ${Log.path()}`) }
    Log.write("print.hold", error)
  }
  if (file === undefined) return { writer, history: [], root: rootId }
  let records: ReadonlyArray<Session.Record>
  try {
    records = Session.load(file)
  } catch (error) {
    return { error: Session.quarantine(file, error) }
  }
  const recovered = Session.recover(records)
  const { workspace } = Session.restore(recovered.records)
  if (recovered.receipt !== undefined) writer.append(recovered.receipt)
  const turns = workspace.tabs.filter(isRoot).length
  return {
    writer,
    history: told(recovered.records, workspace.tabs, plugin),
    root: turns === 0 ? rootId : `${rootId}-${turns + 1}`
  }
}

export const run = (options: {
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
  save({ type: "user", at: Date.now(), text: options.prompt, by: "user" })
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
  return new Promise((resolve) => {
    let finished = false
    const check = () => {
      if (finished) return
      for (const ask of workspace.asks.list()) {
        if (ask.holder === Asks.person) workspace.asks.refuse(ask.id, unattended)
      }
      const tab = workspace.snapshot().tabs.find((each) => each.id === root)
      if (finished || tab === undefined || !Lifecycle.settled(tab.status)) return
      finished = true
      unsubscribe()
      workspace.dispose()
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
    const unsubscribe = workspace.subscribe(check)
    workspace.request({ id: root, title: "Print", prompt: options.prompt, by: "user" })
    check()
  })
}
