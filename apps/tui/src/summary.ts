/** Evidence-first summary, projected onto exactly the same panel contract agents publish. */
import * as Change from "./change-record.ts"
import type * as Panels from "./panels.ts"
import * as Runtime from "./runtime.ts"
import * as Transcript from "./transcript.ts"
import * as Undo from "./undo.ts"
import * as Inspection from "./vcs-inspection.ts"

/** At most `end` UTF-16 units of `text`, never half a surrogate pair. */
const head = (text: string, end: number): string =>
  text.slice(0, /[\uD800-\uDBFF]/.test(text.charAt(end - 1)) ? end - 1 : end)
export const sentence = (value: string): string => {
  const line =
    value.replace(/```[\s\S]*?```/g, "").replace(/[*#`]/g, "").trim().split(/\n/).find((line) => line.trim() !== "")
      ?.trim() ?? ""
  const first = line.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? line
  return first.length > 220 ? `${head(first, 217).trimEnd()}…` : first
}
const verbs: Record<string, string> = {
  read: "Read",
  ls: "Listed",
  glob: "Found files matching",
  grep: "Searched for",
  edit: "Updated",
  write: "Wrote",
  apply_patch: "Patched files",
  "ui.publish": "Updated a view",
  "agent.delegate": "Requested background work",
  "tab.read": "Checked background work"
}
/** A request the user asked for that nobody took, in the ledger's words. */
const refusedRequest = (call: Transcript.Call): string | undefined => {
  const verdict = Runtime.requestFlows[call.flow]
  return verdict === undefined || call.status !== "failed"
    ? undefined
    : `${verdict}: ${sentence(call.subject)} (${Runtime.failureReason(call.message)})`
}
/**
 * The requests in these cells whose last attempt failed. A request retried
 * into success is taken; one that never succeeded is reported whatever any
 * answer says about it.
 */
const refusedRequests = (cells: ReadonlyArray<Transcript.Call>): ReadonlyArray<Transcript.Call> =>
  cells.filter((call, index) =>
    refusedRequest(call) !== undefined &&
    !cells.slice(index + 1).some((later) =>
      later.flow === call.flow && later.subject === call.subject && later.status === "ok"
    )
  )
/** A call in one line. `named` gives a command its sanitized name, so its arguments stay in its row and details. */
const callLabel = (call: Transcript.Call, named = false): string => {
  const refused = refusedRequest(call)
  if (refused !== undefined) return refused
  const subject = named && Inspection.runsCommand(call.flow)
    ? Change.commandName(call.subject)
    : sentence(call.subject)
  if (call.status === "failed") {
    const failure = call.verb?.failure ?? `failed to call ${call.flow}`
    return `${failure.charAt(0).toUpperCase()}${failure.slice(1)}: ${subject}`
  }
  if (call.status === "stopped") return `Stopped ${call.flow}: ${subject}`
  if (call.status === "running") {
    return `${call.verb?.pending ?? `Running ${call.flow}`}: ${subject}`
  }
  if (call.flow === "bash") {
    const exit = Change.confirmed(call.exit) && call.exit !== 0 ? ` (exit ${call.exit})` : ""
    return `Ran ${subject}${exit}`
  }
  return `${verbs[call.flow] ?? call.verb?.success ?? `Called ${call.flow}`} ${subject}`.trim()
}
/**
 * A cell in one line. `named` is for the heading of a cell that ran commands: it uses their sanitized names and never
 * the cell's error, which can quote their arguments.
 */
const cellLabel = (cell: Extract<Transcript.Item, { kind: "cell" }>, named = false): string => {
  if (cell.status === "rejected") return `Rejected: ${named ? "cell" : cell.error ?? "cell"}`
  if (cell.status === "failed" && !named) return sentence(cell.error ?? "The cell failed.")
  if (cell.calls.length > 0) {
    const changed = cell.calls.filter((call) =>
      (call.patches?.length ?? 0) > 0 || Change.requestedChange(call) !== undefined
    )
    const failed = cell.calls.filter((call) => call.status === "failed" || (call.exit ?? 0) !== 0)
    // A failed cell gets here only for its heading, which leads with the calls that failed.
    const important = [...new Set(cell.status === "failed" ? [...failed, ...changed] : [...changed, ...failed])]
    const chosen = important.length > 0 ? important : cell.calls
    if (chosen.every((call) => call.flow === "read" && call.status === "ok") && chosen.length > 2) {
      return `Read ${chosen.length} files`
    }
    const label = chosen.slice(0, 2).map((call) => callLabel(call, named)).join("; ")
    return clip(cell.status === "failed" && failed.length === 0 ? `The cell failed. ${label}` : label, 220)
  }
  if (cell.prose.trim() !== "") return sentence(cell.prose)
  if (cell.status === "writing") return "Preparing the next step"
  if (cell.status === "running") return "Running the next step"
  if (cell.status === "stopped") return "Stopped"
  if (/ctx\.(done|resolve)\(/.test(cell.source)) return "Returned the answer"
  return cell.printed.trim() === "" ? "Finished the calculation" : "Collected the results"
}
/** A turn's edited file count and check headline, as its row leads with them. */
const recorded = (turn: Change.Turn, earlier?: Parameters<typeof Change.headline>[1]): string => {
  const count = turn.files.length === 0 ? "" : `${turn.files.length} ${turn.files.length === 1 ? "file" : "files"} · `
  return `${count}${Change.headline(turn, earlier)}`
}
const clip = (text: string, max: number): string => text.length > max ? `${head(text, max - 1).trimEnd()}…` : text
/**
 * A `!cmd`'s line under the given name. A stopped command has no confirmed exit, whatever code it reported, nor has
 * one without a code from 0 to 255, whose line says its outcome is unknown. A launch that saved no result may never
 * have run, so its line claims neither.
 */
const shellLabel = (item: Extract<Transcript.Item, { kind: "shell" }>, name: string): string => {
  if (item.unconfirmed === true) {
    return clip(`Launch recorded · outcome unknown${item.command === "" ? "" : `: ${name}`}`, 240)
  }
  if (name === "" && item.result?.cancelled === true) return "Shell stopped · effects unknown"
  const code = item.result?.exitCode
  if (item.result !== undefined && !item.result.cancelled && !Change.confirmed(code)) {
    return clip(`Shell ended · outcome unknown${name === "" ? "" : `: ${name}`}`, 240)
  }
  const ending = item.result?.cancelled ? " (stopped)" : Change.confirmed(code) ? ` (exit ${code})` : ""
  return clip(`Ran ${name}${ending}`, 240)
}
/**
 * A `!cmd` row's status. An unconfirmed launch has none: its synthesized result is not evidence of an outcome. Nor has
 * a command that settled without a confirmed exit, which shows neither success nor failure.
 */
const shellStatus = (item: Extract<Transcript.Item, { kind: "shell" }>): Pick<Panels.Row, "status"> => {
  if (item.unconfirmed === true) return {}
  if (item.result === undefined) return { status: "running" }
  if (item.result.cancelled) return { status: "cancelled" }
  if (!Change.confirmed(item.result.exitCode)) return {}
  return { status: item.result.exitCode === 0 ? "done" : "failed" }
}
/**
 * The header's words for the last row. A `!cmd` leads by its sanitized name, so its arguments stay in its row, and a
 * confirmed nonzero exit is history rather than a standing failure. An agent's commands lead by the same names.
 */
const heading = (row: Panels.Row, item: Transcript.Item | undefined): string => {
  if (item?.kind === "cell" && item.calls.some((call) => Inspection.runsCommand(call.flow))) {
    const label = cellLabel(item, true)
    return Undo.undone([item]) ? clip(`Undone: ${label}`, 240) : label
  }
  if (item?.kind !== "shell") return row.label
  const label = shellLabel(item, Change.commandName(item.command))
  return row.status === "failed" && Change.confirmed(item.result?.exitCode)
    ? `${label} · historical · inputs unverified`
    : label
}
/**
 * Static text, never an action or a command: the user checks again with their
 * own `!cmd`, under their authority. Only the workspace's own Chat Summary says it.
 */
const recheck = "To check again, type ! and your command in Chat."
/**
 * A turn's record, flagging its most recent earlier confirmed nonzero exit when the deciding command then exited 0,
 * with the one rendered row holding it. The row is a locator, never a claim of the same check or a standing failure.
 * The headline composes it before the deciding command's exit 0, after any counts and `no check since edit`.
 */
const flagged = (turn: Change.Turn, rows: ReadonlyArray<Panels.Row>): string => {
  const earlier = Change.earlierExit(turn)
  const item = earlier === undefined ? undefined : Change.itemOf(earlier)
  const at = item === undefined ? -1 : rows.findIndex((row) => row.id === item)
  // An earlier exit is flagged only when exactly one rendered row holds it.
  return earlier?.exitCode === undefined || at < 0 || at !== rows.findLastIndex((row) => row.id === item)
    ? recorded(turn)
    : recorded(turn, { exitCode: earlier.exitCode, row: at + 1 })
}
/** A header leading with a turn's evidence: one line within the panel's 240 characters. */
const lead = (turn: Change.Turn, rows: ReadonlyArray<Panels.Row>, workspace: boolean): string => {
  const text = flagged(turn, rows)
  if (!workspace) return clip(text, 240)
  const line = clip(text, 238 - recheck.length)
  return `${line}${line.endsWith("…") ? " " : ". "}${recheck}`
}
export interface Options {
  /** The workspace's own Chat Summary, whose user can check again with `!cmd`. */
  readonly workspace?: boolean
}
export const panel = (
  transcript: Transcript.Transcript,
  id = "summary",
  title = "Summary",
  options: Options = {}
): Panels.Panel => {
  const rows: Array<Panels.Row> = []
  const reviewed = Change.turns(transcript.items)
  const turns = new Map(reviewed.map((turn) => [turn.anchor, turn]))
  for (const item of transcript.items) {
    if (item.kind === "cell") {
      const diffs = item.calls.flatMap((call): Array<Panels.Block> => {
        const change = Change.requestedChange(call)
        return change !== undefined
          ? [{ kind: "diff", path: change.path, patch: Transcript.unified(change) }]
          : call.patches === undefined
          ? []
          : call.patches.map((patch) => ({ kind: "diff", ...patch }))
      })
      const undone = Undo.undone([item])
      rows.push({
        id: item.id,
        label: undone ? clip(`Undone: ${cellLabel(item)}`, 240) : cellLabel(item),
        status: undone
          ? "cancelled"
          : item.status === "rejected" || refusedRequests(item.calls).length > 0
          ? "failed"
          : item.status === "writing"
          ? "running"
          : item.status === "stopped"
          ? "cancelled"
          : item.status,
        details: [
          ...(item.source === "" ? [] : [{ kind: "code" as const, code: item.source, language: "javascript" }]),
          ...item.calls.map((call): Panels.Block => ({
            kind: "text",
            text: `${callLabel(call)}${call.message === undefined ? "" : `\n${call.message}`}`
          })),
          ...(item.printed === "" ? [] : [{ kind: "text" as const, text: item.printed }]),
          ...(item.error === undefined ? [] : [{ kind: "text" as const, text: item.error }]),
          ...diffs
        ]
      })
    } else if (item.kind === "card") {
      rows.push({
        id: item.id,
        label: item.panel.title,
        details: [
          { kind: "text", text: item.panel.summary },
          ...item.panel.rows.flatMap((row) => row.details).slice(0, 8)
        ]
      })
    } else if (item.kind === "user") {
      const turn = turns.get(item.id)
      const show = turn !== undefined && (turn.files.length > 0 || turn.commands.length > 0)
      rows.push({
        id: item.id,
        label: clip(show ? `${recorded(turn)} · ${sentence(item.text)}` : `Asked: ${sentence(item.text)}`, 240),
        details: [
          ...(show ? [{ kind: "text" as const, text: Change.details(turn) }] : []),
          { kind: "text", text: item.text }
        ]
      })
    } else if (item.kind === "answer") {
      rows.push({
        id: item.id,
        label: sentence(item.text) || "Returned the answer",
        status: "done",
        details: [{ kind: "text", text: item.text }]
      })
    } else if (item.kind === "error") {
      rows.push({
        id: item.id,
        label: item.stopped === true ? "stopped" : sentence(item.text),
        status: item.stopped === true ? "cancelled" : "failed",
        details: [{ kind: "text", text: item.text }]
      })
    } else if (item.kind === "shell") {
      rows.push({
        id: item.id,
        label: shellLabel(item, sentence(item.command)),
        ...shellStatus(item),
        details: [{ kind: "code", code: item.command, language: "bash" }, { kind: "text", text: item.output }]
      })
    }
  }
  const background = new Set(
    transcript.items.flatMap((item) => item.kind === "error" && item.background === true ? [item.id] : [])
  )
  const last = rows.findLast((row) => !background.has(row.id))
  const lastItem = transcript.items.findLast((item) => item.id === last?.id)
  // The latest turn's requests nobody took lead the summary, whatever its
  // answer says: the answer can be a sentence written before the request failed.
  // A steer sent during the turn, queued or delivered, is part of it rather than a new request.
  const turn = transcript.items.slice(
    transcript.items.findLastIndex((item) => item.kind === "user" && item.queued === undefined) + 1
  )
  // Only the latest turn's own answer speaks for it. An earlier turn's answer keeps its row.
  const answer = turn.findLast((item) => item.kind === "answer")
  const refused = refusedRequests(turn.flatMap((item) => item.kind === "cell" ? item.calls : []))
  // After recorded edits or commands, the latest turn's evidence leads instead of its answer, which can claim
  // checks nobody ran. Only that turn speaks: a later request starts its own turn, with evidence or without.
  const latest = reviewed.at(-1)
  const evidence = latest === undefined || (latest.files.length === 0 && latest.commands.length === 0) ?
    undefined :
    lead(latest, rows, options.workspace === true)
  const summary = transcript.items.at(-1)?.kind === "user"
    ? `Requested: ${sentence((transcript.items.at(-1) as Extract<Transcript.Item, { kind: "user" }>).text)}`
    : last?.status === "failed"
    ? `failed: ${heading(last, lastItem)}`
    : last?.status === "cancelled"
    ? heading(last, lastItem)
    : last?.status === "running"
    ? heading(last, lastItem)
    : last !== undefined && last.status === undefined && lastItem?.kind === "shell"
    ? heading(last, lastItem)
    : refused.length > 0
    ? refused.map((call) => refusedRequest(call)!).join("; ")
    : evidence !== undefined
    ? evidence
    : answer?.kind === "answer"
    ? sentence(answer.text)
    : last?.label ?? "No turns yet."
  return { id, title, summary, rows }
}
