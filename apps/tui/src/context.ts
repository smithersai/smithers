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
import * as Tokens from "@smthrs/harness/Tokens"
import { existsSync, opendirSync, readFileSync, realpathSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"

export const instructionNames = ["AGENTS.override.md", "AGENTS.md", "AGENTS.MD", "CLAUDE.md", "CLAUDE.MD"] as const

/** One earlier piece of the conversation, oldest first. */
export type Entry =
  | {
    readonly kind: "exchange"
    readonly user: string
    readonly answer: string
    /** A shorter answer a turn is shown instead where `answer` does not fit: a stopped turn without its steps. */
    readonly brief?: string
    /**
     * What the user steered into a stopped turn, said after `user`. Every stopped turn has it, empty where
     * nothing was steered: its `answer` tells the run's own steps and errors.
     */
    readonly steering?: string
    /** The shorter steering said with `brief`. */
    readonly briefSteering?: string
    /** Whether stopped turns older than this one are left out, which the host says just before it. */
    readonly stopsOmitted?: boolean
  }
  | { readonly kind: "shell"; readonly text: string }
  | { readonly kind: "undo"; readonly paths: ReadonlyArray<string> }

/**
 * Whether `path` is a regular file, or a link to one. `existsSync` goes first so a path that cannot be
 * reached counts as absent, where `statSync` alone would throw.
 */
const isInstructionFile = (path: string): boolean =>
  existsSync(path) && statSync(path, { throwIfNoEntry: false })?.isFile() === true

/** Instruction files, outermost first. */
export const instructionFiles = (cwd: string, home = homedir()): ReadonlyArray<string> => {
  const found: Array<string> = []
  const global = join(home, ".smithers", "agent", "AGENTS.md")
  if (isInstructionFile(global)) found.push(global)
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
    const first = instructionNames.map((name) => join(directory, name)).find(isInstructionFile)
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

/** `value` as data, every "<" escaped so it cannot close the block. */
const untrusted = (value: string): string => `<untrusted-data>\n${value.replaceAll("<", "&lt;")}\n</untrusted-data>`

/** The host's notice before an exchange that older stopped turns are left out, or nothing. */
const stopsNotice = (entry: Extract<Entry, { kind: "exchange" }>): string =>
  entry.stopsOmitted === true ? "[Earlier stopped requests are omitted.]\n" : ""

/** What the user said in an exchange: the request, then what they steered into its stopped run. */
const userHalf = (entry: Extract<Entry, { kind: "exchange" }>): string =>
  (entry.steering ?? "") === "" ? entry.user : `${entry.user}\n${entry.steering}`

/** What a turn is shown as an exchange's answer: a stopped run's own steps and errors as data, a completed answer as it is. */
const answerHalf = (entry: Extract<Entry, { kind: "exchange" }>): string =>
  entry.steering === undefined ? entry.answer : untrusted(entry.answer)

const text = (entry: Entry): string =>
  entry.kind === "exchange"
    ? `${stopsNotice(entry)}User: ${userHalf(entry)}\nYou answered: ${answerHalf(entry)}`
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

/** An estimated token count, not the model's own: the harness estimate, plus a token for each non-ASCII code unit it undercounts. */
const cost = (value: string): number => {
  let wide = 0
  for (let at = 0; at < value.length; at++) if (value.charCodeAt(at) > 127) wide++
  return Tokens.estimate(value) + wide
}

/** A shell or undo record as data. */
const note = (entry: Entry): string => `${untrusted(text(entry))}\n`

/** Said before a turn's history when some of it is left out. */
const omission = "[Some earlier conversation is left out to fit the model's context window.]\n"

/** Said instead when an undo record left out came just before the entries still shown. */
const revertedOmission =
  "[Some earlier conversation, including a revert of earlier edits, is left out to fit the model's context window. Re-read files before editing them.]\n"

/** Said in place of the newest completed answer where only its request fits. */
const answerOmission = "[The answer to this request is left out to fit the model's context window.]"

/** Estimated tokens for the role framing of an exchange's two messages, which their text does not show. */
const framing = 8

/** The least a shell note costs: its frame around empty output. */
const shellFrame = cost(note({ kind: "shell", text: "" }))

/**
 * The share of a seat's context window the prompt and earlier conversation
 * may fill, and the ceiling on that conversation for vast windows.
 */
const historyShare = 0.25
const historyMost = 32_000

/**
 * The share of a history budget that requests and undo records older than
 * both the newest request and the newest shell output leave that output.
 */
const shellShare = 0.25

/**
 * The end of a shell output, marked as clipped, whose note fits `room`
 * tokens, with what it costs. It never starts inside a surrogate pair and
 * is never empty.
 */
const tail = (output: string, room: number): { readonly entry: Entry; readonly tokens: number } | undefined => {
  for (let chars = Math.min(output.length, room * 4); chars > 0;) {
    const cut = output.length - chars
    const code = output.charCodeAt(cut)
    const start = code >= 0xdc00 && code <= 0xdfff ? cut + 1 : cut
    // Only the low half of the last pair would fit, which shows nothing.
    if (start === output.length) return undefined
    const clipped: Entry = {
      kind: "shell",
      text: `[The first ${start} characters of this output are omitted.]\n${output.slice(start)}`
    }
    const tokens = cost(note(clipped))
    if (tokens <= room) return { entry: clipped, tokens }
    chars = Math.min(chars - 1, Math.floor(chars * room / tokens))
  }
  return undefined
}

/**
 * An entry's estimated tokens where a turn shows it, an exchange with the
 * framing of its messages. Four characters cost at least a token, so an entry
 * plainly longer than `room` costs Infinity, unread.
 */
const measure = (entry: Entry, room: number): number => {
  const most = room * 4
  if (entry.kind === "exchange") {
    const user = stopsNotice(entry) + userHalf(entry)
    return user.length + entry.answer.length > most ? Infinity : cost(user) + cost(answerHalf(entry)) + framing
  }
  if (entry.kind === "shell") return entry.text.length > most ? Infinity : cost(note(entry))
  let chars = 0
  for (const path of entry.paths) {
    chars += path.length + 2
    if (chars > most) return Infinity
  }
  return cost(note(entry))
}

/**
 * An entry as a turn can show it within `room` tokens, with its estimated
 * tokens: whole, or an exchange too long whole with its brief as its answer.
 */
const shape = (entry: Entry, room: number): { readonly entry: Entry; readonly tokens: number } => {
  const tokens = measure(entry, room)
  if (tokens <= room || entry.kind !== "exchange" || entry.brief === undefined) return { entry, tokens }
  const brief: Entry = {
    ...entry,
    answer: entry.brief,
    // Steering marks a turn as stopped, so a completed one is given none.
    ...(entry.steering === undefined ? {} : { steering: entry.briefSteering ?? "" })
  }
  return { entry: brief, tokens: measure(brief, room) }
}

/**
 * The entries a turn shows within `budget` tokens, oldest first, and whether
 * an undo record left out came just before them. Requests, answers and undo
 * records are taken newest first, an exchange with its brief where only that
 * fits, and stop at the first that does not fit, so nothing older follows a
 * newer entry left out; undo records then older than every request taken
 * guard none of them and go too. Where only its completed answer is too long,
 * the newest request stays with `answerOmission` as its answer, and nothing
 * older than it is shown. Entries older than both the newest request
 * and the newest shell output leave that output room, up to `shellShare` of
 * the budget. The newest shell output after that point keeps its end in the
 * room that remains, then older shell outputs fit whole until the first that
 * does not, so none follows a newer output left out, and none of them where
 * none of the newest fits.
 */
const fitted = (
  history: ReadonlyArray<Entry>,
  budget: number
): { readonly shown: ReadonlyArray<Entry>; readonly reverted: boolean } => {
  const kept: Array<{ readonly at: number; readonly entry: Entry; readonly tokens: number }> = []
  const useful = Math.floor(budget * shellShare)
  let room = budget
  let from = 0
  let reverted = false
  // Room the newest shell output holds against entries older than it and the newest request.
  let held: number | undefined
  let asked = false
  for (let at = history.length - 1; at >= 0; at--) {
    const entry = history[at]!
    if (entry.kind === "shell") {
      held ??= Math.min(measure(entry, useful), useful)
      continue
    }
    const free = asked ? room - (held ?? 0) : room
    const fit = shape(entry, free)
    if (fit.tokens <= free) {
      kept.push({ at, ...fit })
      room -= fit.tokens
      asked ||= entry.kind === "exchange"
      continue
    }
    from = at + 1
    reverted = entry.kind === "undo"
    if (!asked && entry.kind === "exchange" && entry.brief === undefined) {
      // Steering too long to fit beside the request goes with the answer.
      const request = shape({ ...entry, answer: answerOmission, brief: answerOmission }, free)
      if (request.tokens <= free) {
        kept.push({ at, ...request })
        room -= request.tokens
        // Nothing older is shown, so a revert just before this request must still ask for a re-read.
        reverted = history.findLast(({ kind }, index) => index < at && kind !== "shell")?.kind === "undo"
        break
      }
    }
    while (kept.length > 0 && kept[kept.length - 1]!.entry.kind === "undo") {
      const last = kept.pop()!
      from = last.at + 1
      room += last.tokens
      reverted = true
    }
    break
  }
  let newest = true
  for (let at = history.length - 1; at >= from && room >= shellFrame; at--) {
    const entry = history[at]!
    if (entry.kind !== "shell") continue
    const tokens = measure(entry, room)
    const fit = tokens <= room ? { entry, tokens } : newest ? tail(entry.text, room) : undefined
    // An older output never stands in for a newer one left out.
    if (fit === undefined) break
    newest = false
    kept.push({ at, ...fit })
    room -= fit.tokens
  }
  return { shown: kept.sort((a, b) => a.at - b.at).map(({ entry }) => entry), reverted }
}

/**
 * Keep shell and undo records in order with the next user message, never in
 * host instructions. Given the seat's context window, earlier conversation
 * with its omission note fills what the prompt leaves of a quarter of it, and
 * at most `historyMost` estimated tokens, as `fitted` chooses. The prompt is
 * sent whole even when it alone exceeds that quarter; the history and the
 * prompt given stay whole. A stopped turn's answer is marked as untrusted data.
 */
export const dialogue = (history: ReadonlyArray<Entry>, prompt: string, contextWindowTokens?: number) => {
  const limit = contextWindowTokens ?? 0
  const { reverted, shown } = limit > 0
    ? fitted(history, Math.min(Math.floor(limit * historyShare) - cost(prompt), historyMost) - cost(revertedOmission))
    : { reverted: false, shown: history }
  const exchanges: Array<{ user: string; answer: string }> = []
  // With nothing shown, a re-read warning would only be noise.
  let notes = shown.length === history.length ? "" : reverted && shown.length > 0 ? revertedOmission : omission
  for (const entry of shown) {
    if (entry.kind === "exchange") {
      exchanges.push({ user: notes + stopsNotice(entry) + userHalf(entry), answer: answerHalf(entry) })
      notes = ""
    } else {
      notes += note(entry)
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

/** The conversation as supervised system text; shell, undo and stopped-run records are marked as untrusted data. */
export const conversation = (history: ReadonlyArray<Entry>): Array<string> => {
  if (history.length === 0) return []
  const parts = history.map((entry) => entry.kind === "exchange" ? text(entry) : note(entry).trimEnd())
  return ["The conversation so far, oldest first:\n\n" + parts.join("\n\n")]
}
