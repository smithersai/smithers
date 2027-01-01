/** Inspect persisted evidence without opening a writer, recovering runs or starting the host. */
import { lstatSync, realpathSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { confirmed, record } from "./change-record.ts"
import * as Session from "./session.ts"

const restore = (file: string, cwd: string) => {
  if (!lstatSync(file).isFile()) throw new Session.Corrupt(file, 1)
  const records = Session.load(file)
  const header = records[0]
  if (
    header?.type !== "session" || header.version !== 1 || header.cwd !== cwd ||
    typeof header.id !== "string" || !header.id || !Number.isFinite(header.createdAt) || records.length < 2
  ) throw new Session.Corrupt(file, 1)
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
    const workers = resolve(dirname(file), "workers")
    let workersWithoutHistory = 0
    for (const tab of workspace.tabs) {
      const path = resolve(cwd, tab.file)
      if (
        dirname(path) !== workers || !path.endsWith(".jsonl") ||
        lstatSync(workers, { throwIfNoEntry: false })?.isSymbolicLink()
      ) return { error: "Invalid worker session path." }
      // A request is durable before the worker writes its first event.
      const pending = tab.status === "queued" || tab.status === "requested" || tab.status === "cancelled"
      // A launch or a continuation of saved records proves that a file existed, whatever the status is now.
      const started = tab.launchedAt !== undefined || (tab.continuedFrom ?? 0) > 0
      if (lstatSync(path, { throwIfNoEntry: false }) === undefined) {
        if (started || tab.status === "failed") {
          workersWithoutHistory++
          continue
        }
        if (pending) continue
      }
      // Keep each worker's turns intact. The shared projection orders calls by time.
      for (const item of restore(path, cwd).transcript.items) {
        owners.set(item, tab.id)
        items.push(item)
      }
    }
    if (items.length === 0 && workspace.tabs.length === 0) return { error: "The latest session has no transcript." }
    const review = record(items, cwd, owners)
    return { json: JSON.stringify(workersWithoutHistory > 0 ? { ...review, workersWithoutHistory } : review) }
  } catch (error) {
    return {
      error: error instanceof Session.Corrupt
        ? `The latest session is damaged at line ${error.line}.`
        : "Could not read the latest session."
    }
  }
}
