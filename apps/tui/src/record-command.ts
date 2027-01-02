/** Inspect persisted evidence without opening a writer, recovering runs or starting the host. */
import { readFileSync, realpathSync } from "node:fs"
import { dirname } from "node:path"
import { confirmed, record } from "./change-record.ts"
import * as Session from "./session.ts"

/** The whole records of a regular file, or none when its header or first request was cut short. */
const load = (file: string, cwd: string) => {
  Session.requireRegular(file)
  const records = Session.load(file)
  if (records.length > 1) return records
  const text = readFileSync(file, "utf8").trimStart()
  // Text after the last newline, below a lone header, is a first request cut short. A bare header has no such text.
  const end = text.lastIndexOf("\n")
  const torn = end >= 0 && text.slice(end + 1).trim() !== ""
  return torn && Session.isHeaderFor(records[0], cwd) ? [] : records
}

const restore = (file: string, cwd: string, records = load(file, cwd)) => {
  if (!Session.isHeaderFor(records[0], cwd) || records.length < 2) throw new Session.Corrupt(file, 1)
  // A `!cmd` result names its launch: each launch once, settled at most once, alike in exclusion. One naming
  // no open launch would otherwise be placed at its completion, after edits the command may not cover.
  const unpaired = Session.unpaired(records)
  for (const [index, entry] of records.entries()) {
    if (index === 0) continue
    if (
      typeof entry?.type !== "string" || entry.type === "session" || unpaired.has(entry) ||
      ("at" in entry && !Number.isFinite(entry.at)) ||
      (entry.type === "user" && typeof entry.text !== "string") ||
      (entry.type === "shell-start" && (!Number.isFinite(entry.at) || typeof entry.id !== "string" ||
        !entry.id || typeof entry.excluded !== "boolean")) ||
      (entry.type === "shell" && (typeof entry.result?.command !== "string" ||
        (entry.result.exitCode !== null && !confirmed(entry.result.exitCode)))) ||
      (entry.type === "event" && typeof entry.event?._tag !== "string")
    ) throw new Session.Corrupt(file, index + 1)
  }
  return Session.restore(records)
}

export const inspect = (cwd: string): { readonly json: string } | { readonly error: string } => {
  // The worker being read, which a failure names by its place among the saved workers, never by saved text.
  let worker: number | undefined
  try {
    // Prefer the stored spelling. A user can also point an alias at a physical checkout.
    let file = Session.latest(cwd)
    if (file === undefined) {
      const physical = realpathSync(cwd)
      if (physical !== cwd) {
        cwd = physical
        file = Session.latest(cwd)
      }
    }
    if (file === undefined) return { error: "No saved session in this directory." }
    const { transcript, workspace } = restore(file, cwd)
    const items = [...transcript.items]
    const owners = new Map<(typeof items)[number], string>()
    // Edits and checks live in the workers referenced by this conversation.
    let workersWithoutHistory = 0
    for (const [index, tab] of workspace.tabs.entries()) {
      worker = index + 1
      const path = Session.workerPath(cwd, tab.file, dirname(file))
      if (path === undefined) return { error: "Invalid worker session path." }
      // A request is durable before the worker writes its first event.
      const pending = tab.status === "queued" || tab.status === "requested" || tab.status === "cancelled"
      // A launch or a continuation of saved records proves that a file existed, whatever the status is now.
      const least = Session.leastRecords(tab)
      // A file whose first write was cut short holds no more history than a missing one.
      const records = Session.ifPresent(() => load(path, cwd))
      const count = records?.length ?? 0
      if (count === 0) {
        // A failed or done worker is past its first event, even in an older save that holds no launch.
        if (least > 0 || tab.status === "failed" || tab.status === "done") {
          workersWithoutHistory++
          continue
        }
        if (pending) continue
      }
      const saved = restore(path, cwd, records).transcript.items
      // A shorter file holds at most the records before this run, none of the run's own work.
      // A finished run's file without its receipt was cut short, so its work is incomplete.
      if (count < least || Session.receiptLost(tab, records ?? [])) {
        workersWithoutHistory++
        continue
      }
      // Keep each worker's turns intact. The shared projection orders calls by time.
      for (const item of saved) {
        owners.set(item, tab.id)
        items.push(item)
      }
    }
    worker = undefined
    if (items.length === 0 && workspace.tabs.length === 0) return { error: "The latest session has no transcript." }
    const review = record(items, cwd, owners)
    return { json: JSON.stringify(workersWithoutHistory > 0 ? { ...review, workersWithoutHistory } : review) }
  } catch (error) {
    if (worker !== undefined) {
      return {
        error: error instanceof Session.Corrupt
          ? `Worker ${worker} of the latest session is damaged at line ${error.line}.`
          : `Could not read worker ${worker} of the latest session.`
      }
    }
    return {
      error: error instanceof Session.Corrupt
        ? `The latest session is damaged at line ${error.line}.`
        : "Could not read the latest session."
    }
  }
}
