/**
 * An agent's whole process tree, for stopping it.
 *
 * A dead process group proves nothing: agents start their tools in groups and
 * sessions of their own, and a tool can outlive the agent's cancellation. So
 * the runner watches every descendant of the agent while it runs, keyed by pid
 * and start time, and a stop signals each one it saw that still runs as the
 * same process, then checks that none is left.
 *
 * @since 1.0.0
 */

import { Effect } from "effect"
import { execFileSync, spawnSync } from "node:child_process"
import { readdirSync, readFileSync } from "node:fs"
import { basename } from "node:path"

/**
 * One process: its parent, whether it is a zombie, its CPU seconds so far, and its start time as the host gives it.
 *
 * @category models
 * @since 1.0.0
 */
export interface Entry {
  readonly ppid: number
  readonly zombie: boolean
  readonly cpu: number
  readonly started: string
}

/**
 * CPU time as `ps -o time=` prints it, `[[dd-]hh:]mm:ss[.ss]`, in seconds; 0
 * for anything else.
 *
 * @category parsers
 * @since 1.0.0
 */
export const cpuOf = (text: string): number => {
  const [days, clock] = text.includes("-") ? text.split("-", 2) as [string, string] : ["0", text]
  const parts = clock.split(":").map(Number)
  if (parts.some((part) => !Number.isFinite(part)) || !/^\d+$/.test(days)) return 0
  return Number(days) * 86_400 + parts.reduce((total, part) => total * 60 + part, 0)
}

/** Linux counts a process's CPU time and its start in these on every machine Node runs on. */
const TICKS_PER_SECOND = 100

/** Linux cuts a process's name to this many bytes. */
const NAME_BYTES = 15

/**
 * A `/proc/<pid>/stat` line, `pid (name) state ppid ...`: its name, which may hold spaces and parentheses of its own,
 * and the fields after it.
 */
const splitStat = (text: string): { readonly name: string; readonly fields: ReadonlyArray<string> } => ({
  name: text.slice(text.indexOf("(") + 1, text.lastIndexOf(")")),
  fields: text.slice(text.lastIndexOf(")") + 2).split(" ")
})

/**
 * Every process on a Linux host by pid, from `/proc`, which a slim image without `ps` has too. A `proc` that doesn't
 * list this process answers for none.
 *
 * @category constructors
 * @since 1.0.0
 */
export const procTable = (proc = "/proc"): ReadonlyMap<number, Entry> | undefined => {
  const entries = new Map<number, Entry>()
  let names: ReadonlyArray<string>
  try {
    names = readdirSync(proc)
  } catch {
    return undefined
  }
  for (const name of names) {
    if (!/^\d+$/.test(name)) continue
    let text: string
    try {
      text = readFileSync(`${proc}/${name}/stat`, "latin1")
    } catch {
      // It exited since the directory was read.
      continue
    }
    const { fields } = splitStat(text)
    entries.set(Number(name), {
      ppid: Number(fields[1]),
      zombie: fields[0] === "Z",
      cpu: (Number(fields[11]) + Number(fields[12])) / TICKS_PER_SECOND,
      started: fields[19] ?? ""
    })
  }
  return entries.has(process.pid) ? entries : undefined
}

/** Every process on the host by pid, or none when `ps` can't answer: a table it couldn't read proves nothing gone. */
const psTable = (): ReadonlyMap<number, Entry> | undefined => {
  const entries = new Map<number, Entry>()
  let text: string
  try {
    text = execFileSync("/bin/ps", ["-A", "-o", "pid=,ppid=,stat=,time=,lstart="], {
      env: { LC_ALL: "C", TZ: "UTC", PATH: "/usr/bin:/bin" },
      encoding: "utf8",
      timeout: 5000,
      maxBuffer: 16 * 1024 * 1024
    })
  } catch {
    return undefined
  }
  for (const line of text.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(.+?)\s*$/.exec(line)
    if (match !== null) {
      entries.set(Number(match[1]), {
        ppid: Number(match[2]),
        zombie: match[3]!.startsWith("Z"),
        cpu: cpuOf(match[4]!),
        started: match[5]!
      })
    }
  }
  return entries
}

const table = process.platform === "linux" ? procTable : psTable

/** A process running now: its name, and the seconds since it started. */
interface Running {
  readonly name: string
  readonly elapsedSeconds: number
}

/** Process `pid` from `proc`: `undefined` when it ended, `uncertain` when the table can't say. */
const procProcess = (pid: number, proc: string): Running | "uncertain" | undefined => {
  const read = (of: number) => splitStat(readFileSync(`${proc}/${of}/stat`, "latin1"))
  try {
    // Both starts count from the machine's own, so their difference holds whatever uptime a container is shown.
    const own = Number(read(process.pid).fields[19])
    try {
      const { fields, name } = read(pid)
      if (fields[0] === "Z") return undefined
      return { name, elapsedSeconds: process.uptime() + (own - Number(fields[19])) / TICKS_PER_SECOND }
    } catch (error) {
      return ["ENOENT", "ESRCH"].includes((error as NodeJS.ErrnoException).code ?? "") ? undefined : "uncertain"
    }
  } catch {
    return "uncertain"
  }
}

/** Process `pid` as `ps` prints it: `undefined` when it isn't there, `uncertain` when `ps` can't say. */
const psProcess = (pid: number): Running | "uncertain" | undefined => {
  const ran = spawnSync("ps", ["-o", "etime=,comm=", "-p", String(pid)], {
    encoding: "utf8",
    timeout: 5000,
    maxBuffer: 64 * 1024
  })
  const line = (ran.stdout ?? "").trim()
  // `ps` exits 1 and prints nothing for a process that isn't there; anything else says nothing about it.
  if (ran.error !== undefined || ran.status === null || ran.status > 1) return "uncertain"
  if (line === "") return undefined
  const [elapsed, ...command] = line.split(/\s+/)
  return { name: basename(command.join(" ")), elapsedSeconds: cpuOf(elapsed!) }
}

/**
 * A process a runner started: its id, the name of the program it ran, and when, in milliseconds since the epoch.
 *
 * @category models
 * @since 1.0.0
 */
export interface Started {
  readonly pid: number
  readonly command: string
  readonly startedAt: number
}

/**
 * Whether the process with a recorded id is still the recorded one: an id is used again, so its name and its age must
 * agree too. `uncertain` when the host's process table can't be read, which proves nothing gone. `proc` is where that
 * table is, on a host that has one; the others are asked through `ps`.
 *
 * @category predicates
 * @since 1.0.0
 */
export const identify = (
  { command, pid, startedAt }: Started,
  proc = process.platform === "linux" ? "/proc" : undefined
): "same" | "other" | "uncertain" => {
  const found = proc === undefined ? psProcess(pid) : procProcess(pid, proc)
  if (found === "uncertain") return "uncertain"
  const name = proc === undefined ? command : Buffer.from(command).subarray(0, NAME_BYTES).toString("latin1")
  return found?.name === name && Math.abs(found.elapsedSeconds - (Date.now() - startedAt) / 1000) <= 10
    ? "same"
    : "other"
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (cause) {
    return (cause as { readonly code?: string }).code !== "ESRCH"
  }
}

/**
 * A watched tree: `observe` adds the root's descendants it sees now, `signal`
 * sends a signal to every process it saw that still runs as itself, and
 * `gone` answers whether none of them is left.
 *
 * @category models
 * @since 1.0.0
 */
export interface Tree {
  readonly observe: Effect.Effect<void>
  /**
   * The CPU seconds every process seen so far has used, as of the last
   * `observe`: each process counts its most recent time, so one that exited
   * keeps the time it had used.
   */
  readonly cpuSeconds: () => number
  /** Signals every process seen that still runs as itself; answers how many it signalled. */
  readonly signal: (signal: NodeJS.Signals) => Effect.Effect<number>
  readonly gone: Effect.Effect<boolean>
  /** Its root's pid, how many processes it has seen, how many times it looked, and how many table reads failed. */
  readonly stats: Effect.Effect<
    { readonly root: number; readonly seen: number; readonly observed: number; readonly unreadable: number }
  >
}

/**
 * Watches the tree under `root`, the root included.
 *
 * @category constructors
 * @since 1.0.0
 */
export const watch = (root: number): Tree => {
  const seen = new Map<number, string>()
  let unreadable = 0
  let observed = 0
  const read = () => {
    const entries = table()
    if (entries === undefined) unreadable++
    return entries
  }
  // Each process's CPU time, keyed by pid and start time so a reused pid counts as a new process.
  const cpu = new Map<string, number>()
  const observe = Effect.sync(() => {
    const entries = read()
    if (entries === undefined) return
    observed++
    // The root keeps the identity it had when first seen: a process that later took its pid is not the root.
    const rootEntry = entries.get(root)
    if (rootEntry !== undefined && !seen.has(root)) seen.set(root, rootEntry.started)
    // The whole tree every time, from every process seen that still runs as itself: one seen before may have
    // started children since, at any depth, even after its parent exited and it left the root's tree.
    const roots = [...seen].filter(([pid, started]) => entries.get(pid)?.started === started).map(([pid]) => pid)
    const visited = new Set(roots)
    let frontier = roots
    while (frontier.length > 0) {
      const parents = new Set(frontier)
      frontier = []
      for (const [pid, entry] of entries) {
        if (parents.has(entry.ppid) && !visited.has(pid)) {
          visited.add(pid)
          frontier.push(pid)
          if (!seen.has(pid)) seen.set(pid, entry.started)
        }
      }
    }
    for (const [pid, started] of seen) {
      const entry = entries.get(pid)
      if (entry !== undefined && entry.started === started) cpu.set(`${pid}@${started}`, entry.cpu)
    }
  })
  /** The processes seen that still run as themselves: same pid, same start time, not a zombie; none when unknown. */
  const living = () => {
    const entries = read()
    if (entries === undefined) return undefined
    return [...seen].filter(([pid, started]) => {
      const entry = entries.get(pid)
      return entry !== undefined && entry.started === started && !entry.zombie && alive(pid)
    }).map(([pid]) => pid)
  }
  return {
    observe,
    cpuSeconds: () => [...cpu.values()].reduce((total, seconds) => total + seconds, 0),
    signal: (signal) =>
      Effect.sync(() => {
        // A table it couldn't read can't tell a process from another that took its pid: signal none.
        const pids = living() ?? []
        for (const pid of pids) {
          try {
            process.kill(pid, signal)
          } catch {
            // Gone between the read and the signal.
          }
        }
        return pids.length
      }),
    gone: Effect.sync(() => living()?.length === 0),
    stats: Effect.sync(() => ({ root, seen: seen.size, observed, unreadable }))
  }
}

/**
 * Stops a watched tree: `SIGINT` to every process in it, `SIGKILL` to what is
 * left after `graceMs`, and whether nothing was left after `settleMs` more.
 *
 * @category constructors
 * @since 1.0.0
 */
export const stop = (tree: Tree, options: { readonly graceMs: number; readonly settleMs: number }) =>
  Effect.gen(function*() {
    const startedAt = Date.now()
    yield* tree.observe
    const interrupted = yield* tree.signal("SIGINT")
    const until = (ms: number) =>
      Effect.gen(function*() {
        const deadline = Date.now() + ms
        while (Date.now() < deadline) {
          if (yield* tree.gone) return true
          yield* Effect.sleep(100)
        }
        return yield* tree.gone
      })
    const quick = yield* until(options.graceMs)
    const killed = quick ? 0 : yield* tree.signal("SIGKILL")
    const gone = quick || (yield* until(options.settleMs))
    // Counts only: what it saw, what it signalled, and whether anything was left, never a command or a path.
    yield* Effect.logInfo("runner.tree").pipe(Effect.annotateLogs({
      ...(yield* tree.stats),
      interrupted,
      killed,
      gone,
      durationMs: Date.now() - startedAt
    }))
    return gone
  })
