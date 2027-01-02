/** A read-only projection of one journal prefix, shared by Summary and --record. */
import * as ChangeRecord from "@smthrs/agent/ChangeRecord"
import * as Redaction from "@smthrs/journal/Redaction"
import { isAbsolute, relative } from "node:path"
import * as Changes from "./changes.ts"
import type * as Transcript from "./transcript.ts"
import * as Undo from "./undo.ts"
import * as Inspection from "./vcs-inspection.ts"

interface Edit {
  readonly path: string
  readonly turn: number
}

export interface Command extends ChangeRecord.Verdict {
  readonly command: string
  readonly exitCode?: number
  readonly outcome: "exited" | "unfinished" | "stopped" | "denied" | "failed" | "unknown"
  readonly observedInputs?: ReadonlyArray<string>
  /** A successful plain VCS inspection: on record, but it did not check the work. */
  readonly inspection?: true
  /** The first observed edit that finished after the command started, even if its dependencies are unknown. */
  readonly editedAfter?: Edit
  /** Only a measured, named input can be identified as stale. */
  readonly staleInput?: Edit & { readonly when: "during" | "after" }
}

export interface Turn {
  readonly worker?: string
  readonly turn: number
  readonly files: ReadonlyArray<Omit<Undo.Change, "patches">>
  readonly commands: ReadonlyArray<Command>
  readonly checks: ChangeRecord.Verdict
}

const safe = (value: string): string =>
  String(Redaction.redactDiagnostic(value)).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "�")

/** Publish familiar check and tool names, and a bare `ls`. Arguments can contain programs or private values. */
export const commandName = (source: string): string => {
  const text = source.trim()
  if (text === "ls") return text
  if (!text || /[\r\n;&|<>`$]/.test(text)) return "shell script"
  if (/^(?:node|bun|deno) (?:[./\w-]+\/)?(?:check|test|verify|lint)\.[cm]?[jt]s$/.test(text)) {
    return text.replace(/ [^ ]*\//, " ")
  }
  const check = /^(?:npm|pnpm|yarn|bun|cargo|go|deno|make) (?:run )?(?:test|build|check|typecheck|lint|fmt)(?=\s|$)/
    .exec(text)
  if (check) return check[0] + (check[0] === text ? "" : " …")
  const tool = /^(?:node|bun|deno|npm|pnpm|yarn|cargo|go|make|check|pytest|vitest|git|jj|python3?)(?=\s|$)/.exec(text)
  return tool ? tool[0] + (tool[0] === text ? "" : " …") : "shell script"
}

// Link a displayed check to its exact call and the id of the cell or shell holding it, without serializing either.
// Lookup only: whether a command counted is recorded on the entry, so a parsed record keeps it.
const origins = new WeakMap<Command, { readonly call: Transcript.Call; readonly item: string }>()
export const belongsTo = (entry: Command, call: Transcript.Call): boolean => origins.get(entry)?.call === call
/** The id of the cell or shell that ran a command, shared by its Summary row. A parsed record has none. */
export const itemOf = (entry: Command): string | undefined => origins.get(entry)?.item

/** A confirmed CLI exit, as `ChangeRecord.evaluate` takes one: a safe integer from 0 to 255. */
export const confirmed = Inspection.confirmed

/**
 * A successful, permitted edit or write saved before patch receipts: what it asked to change. It moves the edit clock
 * and draws a diff, never counts or an undo record. Any `patches` field, even `[]`, is the authoritative receipt.
 */
export const requestedChange = (call: Transcript.Call): Transcript.Change | undefined =>
  call.patches === undefined && call.status === "ok" && call.denied !== true ? call.change : undefined

/**
 * Whether a command can decide its turn's checks, by the worker cards' predicate: a denied command never ran,
 * and a successful plain VCS inspection stays on record without checking the work. Unfinished, stopped and
 * failed commands have no confirmed exit, so they remain uncertain attempts.
 */
const decides = (entry: Command): boolean => entry.outcome !== "denied" && entry.inspection !== true

interface Group {
  readonly worker: string | undefined
  readonly turn: number
  readonly anchor: string
  readonly journal: Journal
  readonly cells: Array<Undo.Cell>
  readonly commands: Array<Command>
  lastEdit: number
  lastAttempt: number
}

interface Hit {
  readonly edit: Edit
  readonly at: number
}

/** The nearest later edits. Journals share a clock but no order, so edits in one millisecond are kept by journal. */
interface Later {
  readonly first: Hit
  /** Each journal's first edit in the same millisecond as `first`. */
  readonly tied: Map<string | undefined, Hit>
  /** The first edit after that millisecond, which is later for every journal. */
  readonly beyond: Hit | undefined
  /** The first edit after `beyond`'s millisecond: a command's start and end can tie with the two before it. */
  readonly further: Hit | undefined
}

/** Later edits keyed by path, with `undefined` for an edit to any path. */
type Edits = Map<string | undefined, Later>

/** One journal's clock. A later cell or undo never comes before an earlier cell, shell start or undo. */
interface Journal {
  /** The latest time so far in its cells, shell starts and undos. */
  latest: number
  /** Added to every time after its clock goes back before a cell or undo, so those times stay later. */
  behind: number
  /** Edits with a moved time, which orders this journal only. */
  readonly moved: Edits
}

/**
 * Commands are ordered by when they started and edits by when they ended, so a check that began before an edit
 * finished cannot cover it. When they share a millisecond, one journal supplies causal order. Two journals supply
 * none, so a tie between them claims neither a later edit nor a stale input. An edit in the millisecond a command
 * ended came after its start, but nothing proves it came during or after the command.
 *
 * A cell or undo comes after every cell, shell start and undo before it in its journal. When the clock goes back before
 * one, the rest of that journal moves forward, strictly past what came before, so the calls and shells after it keep
 * their own order. Moved times place nothing in another journal.
 */
export const review = (
  items: ReadonlyArray<Transcript.Item>,
  cwd?: string,
  workers?: ReadonlyMap<Transcript.Item, string>
) => {
  const groups: Array<Group> = []
  const events: Array<{ at: number; apply: (index: number) => void }> = []
  const local = (path: string) => cwd !== undefined && isAbsolute(path) ? relative(cwd, path) : path
  const pathOf = (path: string) => safe(local(path))
  // Lexical identity for matching only: `./a`, `a//` and `a/.` name `a`. `..` stays, since a link decides it,
  // so a relative path is joined to `cwd` and nothing is resolved.
  const same = (path: string) => {
    const name = cwd === undefined || isAbsolute(path) ? path : `${cwd}/${path}`
    return (name.startsWith("/") ? "/" : "") + name.split("/").filter((part) => part !== "" && part !== ".").join("/")
  }
  const journals = new Map<string | undefined, Journal>()
  const later: Edits = new Map()
  const mark = (edits: Edits, hit: Hit, worker: string | undefined, path?: string) => {
    const known = edits.get(path)
    edits.set(
      path,
      known?.first.at === hit.at
        ? { ...known, first: hit, tied: known.tied.set(worker, hit) }
        : { first: hit, tied: new Map([[worker, hit]]), beyond: known?.first, further: known?.beyond }
    )
  }
  // In a shared millisecond only the command's own journal proves an edit came later, so a foreign one is skipped.
  const firstAfter = (known: Later | undefined, at: number, worker: string | undefined): Hit | undefined =>
    known?.first.at === at ? known.tied.get(worker) ?? known.beyond : known?.first
  const edit = (group: Group, path: string, ended: number) => {
    const { behind, moved } = group.journal
    const at = ended + behind
    events.push({
      at,
      apply: (index) => {
        group.lastEdit = Math.max(index, group.lastEdit)
        const hit = { edit: { turn: group.turn, path: pathOf(path) }, at }
        const edits = behind > 0 ? moved : later
        mark(edits, hit, group.worker)
        mark(edits, hit, group.worker, same(path))
      }
    })
  }
  // Ordered by its start: a command cannot have checked an edit that finished after it began.
  const command = (group: Group, call: Transcript.Call, item: string) => {
    const { behind, moved } = group.journal
    const at = call.startedAt + behind
    events.push({
      at,
      apply: (index) => {
        const outcome = call.denied === true ?
          "denied"
          : call.status === "stopped" ?
          "stopped"
          : call.status === "running" ?
          "unfinished"
          : confirmed(call.exit) ?
          "exited"
          : call.status === "failed" ?
          "failed"
          : "unknown"
        // Only a permitted, settled command has a confirmed exit, whatever a stopped one reported.
        const exitCode = outcome === "exited" ? call.exit : undefined
        // A shell's declared reads are a lexical pre-check. They cannot identify
        // its toolchain, inherited environment or dependencies opened at runtime.
        const verdict = ChangeRecord.evaluate(outcome === "denied" ? undefined : { exitCode }, undefined)
        const during = call.inputs?.find((input) => input.changed)
        // A clock that went back during the command cannot put its end before its start.
        const end = Math.max(at, (call.endedAt ?? call.startedAt) + behind)
        // A moved command is ordered only against its own journal's moved edits.
        const clock = behind > 0 ? moved : later
        // A journaled edit to an input that finished before the command did changed it during the run. One that finished
        // in the same millisecond is skipped as unordered, without hiding a known later one. An edit during the run to
        // any input is named before one after it.
        // Each map is filtered on its own, so an unordered tie in one cannot hide a proven edit in the other. An edit
        // moved past an unmoved command came from a later cell, so its time can only mark it as after, never during.
        const hitsIn = (edits: Edits) =>
          call.inputs?.flatMap((input) => {
            const known = edits.get(same(input.path))
            return [firstAfter(known, at, group.worker), known?.beyond, known?.further]
          })
        const hits = hitsIn(clock)
        const after = hits?.find((hit) => hit !== undefined && hit.at < end) ??
          hits?.find((hit) => hit !== undefined && hit.at > end) ??
          hitsIn(moved)?.find((hit) => hit !== undefined && hit.at > end)
        const firstIn = (edits: Edits) => firstAfter(edits.get(undefined), at, group.worker)
        const editedAfter = (firstIn(clock) ?? firstIn(moved))?.edit
        const staleInput = during !== undefined
          ? { path: pathOf(during.path), turn: group.turn, when: "during" as const }
          : after !== undefined
          ? { ...after.edit, when: after.at < end ? "during" as const : "after" as const }
          : undefined
        const entry: Command = {
          command: commandName(call.subject),
          outcome,
          ...verdict,
          ...(call.inputs === undefined ? {} : { observedInputs: call.inputs.map((input) => pathOf(input.path)) }),
          ...(exitCode === undefined ? {} : { exitCode }),
          ...(outcome === "exited" && !Inspection.checksWork(call) ? { inspection: true as const } : {}),
          ...(outcome === "exited" && editedAfter !== undefined ? { editedAfter } : {}),
          ...(outcome === "exited" && staleInput !== undefined ? { staleInput } : {})
        }
        origins.set(entry, { call, item })
        if (decides(entry)) group.lastAttempt = Math.max(index, group.lastAttempt)
        group.commands.push(entry)
      }
    })
  }
  const reach = (journal: Journal, times: ReadonlyArray<number>) => {
    journal.latest = Math.max(journal.latest, Math.max(...times) + journal.behind)
  }
  // A cell or undo that reads earlier than what its journal already holds proves the clock went back. It moves one
  // millisecond past, because a tie made by the move would read as unordered. A true tie does not move.
  const follow = (journal: Journal, times: ReadonlyArray<number>) => {
    const gap = journal.latest - Math.min(...times)
    if (gap > journal.behind) journal.behind = gap + 1
    reach(journal, times)
  }
  let group: Group | undefined
  for (const item of items) {
    const prompt = item.kind === "user" && item.queued === undefined
    if (!prompt && item.kind !== "cell" && item.kind !== "shell" && !(item.kind === "note" && item.undoPaths)) continue
    const worker = workers?.get(item)
    if (prompt || group === undefined || group.worker !== worker) {
      const journal: Journal = journals.get(worker) ?? { latest: -Infinity, behind: 0, moved: new Map() }
      journals.set(worker, journal)
      group = {
        worker,
        journal,
        turn: groups.length + 1,
        anchor: item.id,
        cells: [],
        commands: [],
        lastEdit: -1,
        lastAttempt: -1
      }
      groups.push(group)
    }
    if (item.kind === "cell") {
      group.cells.push(item)
      follow(group.journal, item.calls.flatMap((call) => [call.startedAt, call.endedAt ?? call.startedAt]))
      for (const call of item.calls) {
        // The journal decides a tie: a command starts before the patches it produced.
        if (Inspection.runsCommand(call.flow)) command(group, call, item.id)
        for (const patch of call.denied ? [] : call.patches ?? []) {
          for (const path of Changes.ends(patch)) edit(group, path, call.endedAt ?? call.startedAt)
        }
        // A journal from before patch receipts still records when its requested change ended.
        const requested = requestedChange(call)
        if (requested !== undefined) edit(group, requested.path, call.endedAt ?? call.startedAt)
      }
    } else if (item.kind === "shell") {
      const startedAt = item.at ?? 0
      // A shell can overlap the cell before it, so it does not follow that cell, but it starts before the next one.
      reach(group.journal, [startedAt])
      command(group, {
        flow: "bash",
        subject: item.command,
        // An unconfirmed launch carries a synthesized result: neither its cancellation nor its exit is evidence.
        status: item.result === undefined ? "running" : item.result.cancelled && !item.unconfirmed ? "stopped" : "ok",
        exit: item.unconfirmed ? undefined : item.result?.exitCode ?? undefined,
        startedAt
      }, item.id)
    } else if (item.kind === "note") {
      const at = item.at ?? 0
      follow(group.journal, [at])
      for (const path of item.undoPaths ?? []) edit(group, path, at)
    }
  }
  events.sort((a, b) => a.at - b.at)
  for (let index = events.length - 1; index >= 0; index--) events[index]!.apply(index)
  return groups.map(({ worker, turn, cells, anchor, commands, lastEdit, lastAttempt }) => {
    const files = Undo.changes(cells).map(({ path, added, removed, state, undone }) => ({
      path: pathOf(path),
      added,
      removed,
      undone,
      ...(state === undefined ? {} : { state })
    }))
    commands.reverse()
    const last = commands.findLast(decides)
    const verdict = ChangeRecord.evaluate(lastAttempt > lastEdit ? { exitCode: last?.exitCode } : undefined, undefined)
    // A deciding command is a recorded attempt: a later edit means it no longer counts, not that nothing ran.
    const checks = verdict.status === "not-run" && last !== undefined
      ? { ...verdict, reason: "No check since the last edit" }
      : verdict
    return { anchor, turn, files, commands, checks, ...(worker === undefined ? {} : { worker: safe(worker) }) }
  })
}

/** A settled card can be drawn on every clock tick. Keep one projection per immutable item list. */
const cached = new WeakMap<ReadonlyArray<Transcript.Item>, ReturnType<typeof review>>()
export const turns = (items: ReadonlyArray<Transcript.Item>) => {
  const previous = cached.get(items)
  if (previous !== undefined) return previous
  const current = review(items)
  cached.set(items, current)
  return current
}

export const record = (
  items: ReadonlyArray<Transcript.Item>,
  cwd?: string,
  workers?: ReadonlyMap<Transcript.Item, string>
) => ({
  version: 1 as const,
  turns: review(items, cwd, workers).map(({ anchor: _anchor, ...turn }): Turn => turn)
})

export const evidence = (command: Command): string => {
  if (command.outcome === "denied") return "denied"
  if (command.outcome !== "exited") return `${command.outcome} · no confirmed exit`
  if (command.staleInput !== undefined) {
    return `stale · ${command.staleInput.path} changed ${command.staleInput.when} command`
  }
  if (command.editedAfter !== undefined) return `historical · ${command.editedAfter.path} edited after command started`
  return "historical · inputs unverified"
}

/**
 * The latest command that decides checks, else the latest denied one. Every command stays in `details`. A confirmed
 * exit follows its command's sanitized name. An `earlier` exit, with its 1-based rendered row, leads a deciding exit 0
 * and that command's name, as history only.
 */
export const headline = (turn: Turn, earlier?: { readonly exitCode: number; readonly row: number }): string => {
  const latest = turn.commands.findLast(decides) ?? turn.commands.findLast((entry) => entry.outcome === "denied")
  if (latest === undefined) return "checks not run"
  const lead = earlier === undefined || latest.exitCode !== 0
    ? latest.command
    : `Earlier exit ${earlier.exitCode} on row ${earlier.row} · latest ${latest.command}`
  const line = latest.exitCode === undefined
    ? evidence(latest)
    : `${lead} exit ${latest.exitCode} · ${evidence(latest)}`
  if (turn.checks.status !== "not-run") return line
  // A command with a confirmed exit did run, but it does not cover the latest edit.
  return `${latest.exitCode === undefined ? "checks not run" : "no check since edit"} · ${line}`
}

/**
 * When the command deciding a turn's checks exited 0, the turn's most recent earlier confirmed exit 1 to 255. It is
 * history only: nothing says it ran the same check, covered the same work or still applies.
 */
export const earlierExit = (turn: Turn): Command | undefined => {
  const index = turn.commands.findLastIndex(decides)
  if (turn.commands[index]?.exitCode !== 0) return undefined
  for (let at = index - 1; at >= 0; at--) {
    const entry = turn.commands[at]!
    if (entry.outcome === "exited" && confirmed(entry.exitCode) && entry.exitCode !== 0) return entry
  }
  return undefined
}

export const details = (turn: Turn): string =>
  [
    ...turn.files.map((file) => `${file.path} ${file.undone ? "undone" : Undo.counts(file)}`.trimEnd()),
    ...turn.commands.map((entry) =>
      `${entry.command}${entry.exitCode === undefined ? "" : ` exit ${entry.exitCode}`} · ${evidence(entry)}`
    )
  ].join("\n")
