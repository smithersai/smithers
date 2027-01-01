/**
 * The live OS guard: admission of one observed execution.
 *
 * The host runs a step under `smthrs-observe` (seccomp user notification on
 * Linux 5.19+) as `smthrs-observe <trace file> -- <command>...`, exactly as
 * `@smthrs/build-cli` does (`ObservedReads.commandFor`). The recorder writes
 * the file-system calls of the step and every process it starts to the trace
 * file, in the form `strace -f -y` writes them (`<pid> openat(AT_FDCWD,
 * "/abs/path", O_RDONLY) = 3</abs/path>`), after the command and everything
 * it left have ended. A path is resolved as the kernel resolved it: a relative
 * path against its directory descriptor (`openat(3</dir>, "rel", …)`) or the
 * calling process's working directory (followed through `chdir`, `fchdir`
 * and process creation), and a descriptor the call returns is also read for
 * the file it really opened (`= 3</real/path>`), so a symlink inside the
 * closure that points outside it is an undeclared access. The trace starts with `<pid> +++ smthrs-observe 1 +++`
 * and ends with `<pid> +++ complete +++`; a trace without the last line was
 * cut short, and a run the recorder cannot see whole carries
 * `<pid> +++ unrecorded: <reason> +++`. It exits 126 when it cannot record
 * and 125 when it cannot start the command (`native/observe.c`).
 *
 * An execution's evidence may be reused, and its optimistic assumptions
 * pruned against, only when the full sensor ran, the trace ends in its
 * marker, nothing went unrecorded, every process closed, the VM guard was
 * armed and every access stayed inside the declared closure. A degraded
 * sensor (strace, or none) or partial evidence disables reuse and pruning
 * with an explicit reason; it never fails the check, which the isolated
 * original execution still proves.
 *
 * @since 1.0.0
 */

import * as Effect from "effect/Effect"
import { randomUUID } from "node:crypto"
import * as Fs from "node:fs"
import * as Os from "node:os"
import * as Path from "node:path"
import { run } from "./Process.ts"

/**
 * The sensor that recorded an execution.
 *
 * @category models
 * @since 1.0.0
 */
export type Sensor = "smthrs-observe" | "strace" | "none"

/**
 * One recorded file access.
 *
 * @category models
 * @since 1.0.0
 */
export interface Access {
  readonly op: "read" | "write" | "stat" | "list" | "missing" | "exec"
  readonly path: string
}

/**
 * An observed execution.
 *
 * @category models
 * @since 1.0.0
 */
export interface Recording {
  readonly sensor: Sensor
  readonly why: string | null
  readonly vm: boolean
  readonly terminal: boolean
  readonly malformed: boolean
  /** Why the recorder could not see the run whole (`+++ unrecorded: … +++`). */
  readonly unrecorded: ReadonlyArray<string>
  /** Every process but the root; each closed when the trace is complete. */
  readonly children: ReadonlyArray<{ readonly pid: number; readonly closed: boolean }>
  readonly accesses: ReadonlyArray<Access>
}

const READS = new Set(["stat", "lstat", "newfstatat", "fstatat64", "statx", "access", "faccessat", "faccessat2"])
const LINKS = new Set(["readlink", "readlinkat", "chdir"])
const OPENS = new Set(["open", "openat", "openat2", "creat"])
const EXECS = new Set(["execve", "execveat"])
const LISTS = new Set(["getdents", "getdents64"])

const unquote = (text: string): string =>
  text.replace(/\\(x[0-9a-fA-F]{2}|[0-7]{1,3}|.)/g, (_, escape: string) =>
    escape.startsWith("x")
      ? String.fromCharCode(Number.parseInt(escape.slice(1), 16))
      : /^[0-7]+$/.test(escape)
      ? String.fromCharCode(Number.parseInt(escape, 8))
      : escape === "n"
      ? "\n"
      : escape === "t"
      ? "\t"
      : escape)

const firstPath = (args: string): string | null => {
  const match = /"((?:[^"\\]|\\.)*)"/.exec(args)
  return match === null ? null : unquote(match[1]!)
}

// The directory descriptor an `*at` call names before its path: `AT_FDCWD`, `AT_FDCWD</cwd>`, `3` or `3</dir>`.
const DIRFD = /^(AT_FDCWD|\d+)(?:<([^>]*)>)?,\s*"/
// The file a returned descriptor really names: `3</real/path>`.
const OPENED = /^\d+<([^>]*)>$/
const SPAWNS = new Set(["clone", "clone3", "fork", "vfork"])

const descriptorPath = (args: string): string | null => {
  const match = /^\d+<([^>]*)>/.exec(args)
  return match === null ? null : match[1]!
}

const MARKER = /^(\d+) \+\+\+ (.*) \+\+\+$/
const CALL = /^(\d+) ([a-z_0-9]+)\((.*)\) += (.*)$/

// A path as the kernel resolved it: absolute, against the directory descriptor, else the working directory. A
// relative path with no known base stays relative, and admission refuses it.
const resolvedPath = (args: string, path: string, cwd: string | null): string => {
  if (Path.posix.isAbsolute(path)) return Path.posix.normalize(path)
  const dirfd = DIRFD.exec(args)
  const base = dirfd === null ? cwd : dirfd[2] ?? (dirfd[1] === "AT_FDCWD" ? cwd : null)
  return base === null ? path : Path.posix.resolve(base, path)
}

const accessesOf = (call: string, args: string, result: string, cwd: string | null): ReadonlyArray<Access> => {
  const failed = /^-1 ENOENT\b/.test(result)
  if (LISTS.has(call)) {
    const path = descriptorPath(args)
    return path === null ? [] : [{ op: "list", path }]
  }
  const named = firstPath(args)
  if (named === null) return []
  const path = resolvedPath(args, named, cwd)
  if (failed) return [{ op: "missing", path }]
  if (EXECS.has(call)) return [{ op: "exec", path }]
  if (OPENS.has(call)) {
    const op = /O_WRONLY|O_RDWR|O_CREAT|O_TRUNC/.test(args) ? "write" : "read"
    // The descriptor names the file really opened: a symlink's target is an access of its own.
    const opened = OPENED.exec(result)?.[1]
    return opened === undefined || opened === path ? [{ op, path }] : [{ op, path }, { op, path: opened }]
  }
  if (READS.has(call) || LINKS.has(call)) return [{ op: "stat", path }]
  // Any other call that names a path (rename, unlink, mkdir, a socket path) changes or reaches it.
  return [{ op: "write", path }]
}

/**
 * Read a trace `smthrs-observe` (or strace, `strace -f -y`) wrote.
 *
 * @category recordings
 * @since 1.0.0
 * @throws {never}
 */
export const parseRecording = (
  text: string,
  options: { readonly vm?: boolean; readonly cwd?: string } = {}
): Recording => {
  let sensor: Sensor = "none"
  let why: string | null = "no sensor record"
  let root: number | null = null
  let terminal = false
  let malformed = false
  const unrecorded: Array<string> = []
  const pids = new Set<number>()
  const exited = new Set<number>()
  const accesses: Array<Access> = []
  // Each process's working directory, as far as the trace shows it.
  const cwds = new Map<number, string | null>()
  const cwdOf = (pid: number): string | null => cwds.has(pid) ? cwds.get(pid)! : options.cwd ?? null
  let first = true
  for (const line of text.split("\n").filter((candidate) => candidate.length > 0)) {
    // Anything after the terminal marker means the trace was spliced: it is not the recorder's.
    if (terminal) {
      malformed = true
      continue
    }
    const marker = MARKER.exec(line)
    if (marker !== null) {
      const pid = Number(marker[1])
      const body = marker[2]!
      if (first && body === "smthrs-observe 1") {
        sensor = "smthrs-observe"
        why = null
        root = pid
      } else if (body === "complete" && pid === root) terminal = true
      else if (body.startsWith("unrecorded: ")) unrecorded.push(body.slice("unrecorded: ".length))
      else if (body.startsWith("rights: ")) unrecorded.push(`rights ${body.slice("rights: ".length)}`)
      else if (/^exited with \d+$|^killed by SIG[A-Z0-9]+/.test(body)) exited.add(pid)
      else if (!/^signal stops: \d+$/.test(body)) malformed = true
      first = false
      continue
    }
    const call = CALL.exec(line)
    if (call === null) {
      malformed = true
      first = false
      continue
    }
    if (first) {
      sensor = "strace"
      why = "the trace has no smthrs-observe header"
      root = Number(call[1])
    }
    first = false
    const pid = Number(call[1])
    const [name, args, result] = [call[2]!, call[3]!, call[4]!]
    pids.add(pid)
    accesses.push(...accessesOf(name, args, result, cwdOf(pid)))
    if (name === "chdir" && result.startsWith("0")) {
      const named = firstPath(args)
      if (named !== null) cwds.set(pid, resolvedPath(args, named, cwdOf(pid)))
    } else if (name === "fchdir" && result.startsWith("0")) cwds.set(pid, descriptorPath(args))
    else if (SPAWNS.has(name) && /^\d+/.test(result)) cwds.set(Number(/^\d+/.exec(result)![0]), cwdOf(pid))
  }
  const children = [...pids].filter((pid) => pid !== root).sort((a, b) => a - b).map((pid) => ({
    pid,
    closed: sensor === "smthrs-observe" ? terminal : exited.has(pid)
  }))
  return { sensor, why, vm: options.vm === true, terminal, malformed, unrecorded, children, accesses }
}

/**
 * What an execution's evidence may be used for.
 *
 * @category models
 * @since 1.0.0
 */
export interface Admission {
  readonly reuse: boolean
  readonly prune: boolean
  readonly reasons: ReadonlyArray<string>
}

/**
 * Admit a recording against its declared closure (absolute path prefixes).
 *
 * @category recordings
 * @since 1.0.0
 * @throws {never}
 */
export const admit = (recording: Recording, closure: ReadonlyArray<string>): Admission => {
  const reasons: Array<string> = []
  if (recording.sensor !== "smthrs-observe") reasons.push(`degraded:${recording.sensor}:${recording.why ?? "unstated"}`)
  if (recording.malformed) reasons.push("malformed_transcript")
  if (!recording.terminal) reasons.push("missing_terminal_marker")
  for (const reason of recording.unrecorded) reasons.push(`unrecorded:${reason}`)
  for (const child of recording.children) if (!child.closed) reasons.push(`incomplete_child:${child.pid}`)
  if (!recording.vm) reasons.push("vm_guard_disabled")
  // A relative path the trace could not resolve is never inside: it is not resolved against the supervisor.
  const inside = (file: string) =>
    Path.posix.isAbsolute(file) &&
    closure.some((prefix) => file === prefix || file.startsWith(`${prefix}/`))
  for (const access of recording.accesses) {
    if (!inside(Path.posix.normalize(access.path))) reasons.push(`undeclared_${access.op}:${access.path}`)
  }
  return { reuse: reasons.length === 0, prune: reasons.length === 0, reasons }
}

/**
 * Run `argv` under `smthrs-observe` at `observer` (`observer <trace file> -- argv`) and read the trace it wrote. An
 * observer that cannot start, or cannot record (exit 126), is reported as no sensor, so the execution is admitted for
 * nothing. `vm` says whether the VM guard (`Vm.ts`) was armed for the run.
 *
 * @category recordings
 * @since 1.0.0
 * @throws {never}
 */
export const observe = (options: {
  readonly observer: string
  readonly argv: ReadonlyArray<string>
  readonly cwd: string
  readonly env: Readonly<Record<string, string>>
  readonly vm?: boolean
}): Effect.Effect<Recording & { readonly code: number | null }> =>
  Effect.gen(function*() {
    const directory = Fs.mkdtempSync(Path.join(Os.tmpdir(), "smthrs-observe-"))
    const trace = Path.join(directory, `${randomUUID()}.trace`)
    const none = (reason: string, code: number | null) => ({
      ...parseRecording(""),
      why: reason,
      code
    })
    const ran = yield* Effect.result(
      run(options.observer, [trace, "--", ...options.argv], { cwd: options.cwd, env: options.env })
    )
    const text = Fs.existsSync(trace) ? Fs.readFileSync(trace, "utf8") : null
    Fs.rmSync(directory, { recursive: true, force: true })
    if (ran._tag === "Failure") return none(`the observer did not start: ${ran.failure.detail}`, null)
    const code = ran.success.code
    if (code === 126) return none(`the observer cannot record here: ${ran.success.stderr.split("\n")[0] ?? ""}`, code)
    if (text === null) return none("the observer wrote no trace", code)
    return { ...parseRecording(text, { vm: options.vm === true, cwd: options.cwd }), code }
  })
