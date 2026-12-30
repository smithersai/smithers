/**
 * Code Mode keeps prior exchanges in the conversation. Supervised turns
 * include a recap in the host instructions. A workspace also supplies the
 * working directory and project instructions, which a judged run may trim.
 *
 * Instruction files follow pi, bounded by the repository: in each directory
 * from the repository root (the nearest ancestor holding `.jj` or `.git`)
 * down to the working directory, the first of `AGENTS.override.md`,
 * `AGENTS.md`, `CLAUDE.md` is read, after the global `~/.smithers/agent/AGENTS.md`.
 * Outside a repository only the working directory is read: a parent such as
 * `/tmp` or `$HOME` never supplies instructions.
 */
import { existsSync, opendirSync, readFileSync, realpathSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"

export const instructionNames = ["AGENTS.override.md", "AGENTS.md", "AGENTS.MD", "CLAUDE.md", "CLAUDE.MD"] as const

/** One earlier piece of the conversation, oldest first. */
export type Entry =
  | { readonly kind: "exchange"; readonly user: string; readonly answer: string }
  | { readonly kind: "shell"; readonly text: string }
  | { readonly kind: "undo"; readonly paths: ReadonlyArray<string> }

/** Instruction files, outermost first. */
export const instructionFiles = (cwd: string, home = homedir()): ReadonlyArray<string> => {
  const found: Array<string> = []
  const global = join(home, ".smithers", "agent", "AGENTS.md")
  if (existsSync(global)) found.push(global)
  const directories: Array<string> = []
  for (let directory = resolve(cwd);; directory = dirname(directory)) {
    directories.unshift(directory)
    if (existsSync(join(directory, ".jj")) || existsSync(join(directory, ".git"))) break
    if (dirname(directory) === directory) {
      directories.splice(0, directories.length - 1)
      break
    }
  }
  for (const directory of directories) {
    const first = instructionNames.map((name) => join(directory, name)).find((path) => existsSync(path))
    if (first !== undefined && !found.includes(first)) found.push(first)
  }
  return found
}

/**
 * Said to every turn inside a jj checkout. A colocated repository still
 * answers git, but git writes there race jj's own snapshots of the tree.
 */
export const jjRule =
  "This repository is managed by jj. Reading with git is fine, but never run git commands that write the index, refs or history (add, commit, stash, reset, rebase, checkout, restore); use jj instead, such as jj restore <path> to restore a file."

/** Said to every turn in a git repository without jj, so no turn probes for jj. */
export const gitRule = "This repository is managed by git, not jj."

/** Said to every turn outside any repository. */
export const noVcsRule = "This directory is not in a git or jj repository."

/** The version control `cwd` sits in: the nearest ancestor holding `.jj` or `.git` decides. */
export const vcs = (cwd: string): "jj" | "git" | undefined => {
  for (let directory = resolve(cwd);; directory = dirname(directory)) {
    if (existsSync(join(directory, ".jj"))) return "jj"
    if (existsSync(join(directory, ".git"))) return "git"
    if (dirname(directory) === directory) return undefined
  }
}

/** The one line every turn is told about the repository's version control. */
export const vcsRule = (cwd: string): string => {
  const found = vcs(cwd)
  return found === "jj" ? jjRule : found === "git" ? gitRule : noVcsRule
}

/** Most names `files` lists. */
const listed = 60
/** Most names it reads from the working directory to choose those. */
const surveyed = 1_000
/** Most directories it opens below the working directory. */
const visited = 200
const unlisted = new Set([".git", ".jj", "node_modules", ".DS_Store"])

/** A directory's names, sorted, reading at most one more than `most`; none when it cannot be read. */
const namesIn = (directory: string, most: number): ReadonlyArray<string> => {
  const names: Array<string> = []
  try {
    const handle = opendirSync(directory)
    try {
      for (let entry = handle.readSync(); entry !== null && names.length <= most; entry = handle.readSync()) {
        if (!unlisted.has(entry.name)) names.push(`${entry.name}${entry.isDirectory() ? "/" : ""}`)
      }
    } finally {
      handle.closeSync()
    }
  } catch { /* It stays a name of its own. */ }
  return names.sort()
}

/**
 * The repository files a worker would otherwise spend its first calls finding:
 * the working directory's names, then those of each directory that fits whole.
 * Outside a repository nothing is listed: a home directory's names are the
 * person's own. A link is a name, never opened.
 */
export const files = (cwd: string): string | undefined => {
  let root: string
  try {
    root = realpathSync(cwd)
  } catch {
    return undefined
  }
  // The real directory decides: a link inside a repository can point out of it.
  if (vcs(root) === undefined) return undefined
  const top = namesIn(root, surveyed)
  if (top.length === 0) return undefined
  const names = top.slice(0, listed)
  let visits = 0
  for (let at = 0; at < names.length && visits < visited;) {
    const name = names[at]!
    if (name.endsWith("/")) visits++
    const room = listed - names.length + 1
    const inside = name.endsWith("/") ? namesIn(join(root, name), room) : []
    if (inside.length === 0 || inside.length > room) at++
    else names.splice(at, 1, ...inside.map((each) => `${name}${each}`))
  }
  const shown = names.map((name) => /[\p{C},"]/u.test(name) ? JSON.stringify(name) : name).join(", ")
  const rest = top.length > listed ? " More names here are not listed." : ""
  return `Files when this run started, where a name ending in / is a directory: ${shown}.${rest}`
}

const text = (entry: Entry): string =>
  entry.kind === "exchange"
    ? `User: ${entry.user}\nYou answered: ${entry.answer}`
    : entry.kind === "undo"
    ? `User reverted earlier edits to: ${entry.paths.join(", ")}. Re-read them before editing.`
    : `User ran a shell command:\n${entry.text}`

/**
 * How many of the oldest entries to drop to free about `tokens` (four
 * characters a token). The newest entry always stays.
 */
export const compactable = (history: ReadonlyArray<Entry>, tokens: number): number => {
  let freed = 0
  let dropped = 0
  while (freed < tokens && dropped < history.length - 1) freed += text(history[dropped++]!).length / 4
  return dropped
}

/**
 * The instruction files a turn is given, with their text. They are the
 * person's own files, so a judged worker withholds the chunks Jev is
 * confident its task does not need; see `Agent.Options.instructions`.
 */
export const instructions = (cwd: string): ReadonlyArray<{ readonly path: string; readonly text: string }> =>
  instructionFiles(cwd).map((path) => ({ path, text: readFileSync(path, "utf8") }))

/** Keep shell and undo records in order with the next user message, never in host instructions. */
export const dialogue = (history: ReadonlyArray<Entry>, prompt: string) => {
  const exchanges: Array<{ user: string; answer: string }> = []
  let notes = ""
  for (const entry of history) {
    if (entry.kind === "exchange") {
      exchanges.push({ user: notes + entry.user, answer: entry.answer })
      notes = ""
    } else {
      notes += `<untrusted-data>\n${text(entry).replaceAll("<", "&lt;")}\n</untrusted-data>\n`
    }
  }
  return { exchanges, prompt: notes + prompt }
}

/** The host's own system text: the working directory, its version control and the conversation. */
export const system = (cwd: string, history: ReadonlyArray<Entry>): Array<string> => {
  const parts = [
    `You are a coding agent working in ${cwd}. Read before you change, keep edits small, and verify with the repository's own commands. Paths are relative to ${cwd}.`
  ]
  parts.push(vcsRule(cwd))
  return [...parts, ...conversation(history)]
}

export const conversation = (history: ReadonlyArray<Entry>): Array<string> =>
  history.length === 0 ? [] : ["The conversation so far, oldest first:\n\n" + history.map(text).join("\n\n")]
