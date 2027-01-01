/**
 * The synchronous runtime guard for Node (the VM guard).
 *
 * A trusted launcher starts Node with a guard module imported before the
 * program is evaluated. The guard arms, in order: synchronous module hooks
 * (`module.registerHooks`) that trap a module resolved outside the planned
 * closure and scan every newly loaded module for dynamic code; producer-entry
 * probes, written into the source of each tentatively unreachable function as
 * it loads; a guard on each file read outside the closure; and a `process.env`
 * proxy that traps a variable outside the declared set. Node's own internals
 * are not the program, so accesses whose caller is internal pass. The
 * environment proxy traps every read, membership test and descriptor lookup
 * of an undeclared variable, and lists only declared ones. Every Node process
 * the program starts imports the same guard (`NODE_OPTIONS`) and reports on
 * its own stream; starting a worker thread, which no guard covers, is a trap.
 *
 * Every trap is written synchronously, before the program continues, to an
 * ordered side channel separate from standard output, and sets a monotone
 * invalid bit. The child closes with a handshake at exit. The supervisor
 * accepts a result only from a channel that armed, stayed contiguous, closed
 * with a valid handshake and trapped nothing: a zero exit status never masks
 * a trap, and a child killed before its handshake is refused.
 *
 * Exit-only coverage (`NODE_V8_COVERAGE`, the profiler) is written after the
 * process has ended and its result exists; it cannot veto that result and is
 * never a guard here.
 *
 * @since 1.0.0
 */

import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as ChildProcess from "effect/process/ChildProcess"
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner"
import { createHash, randomUUID } from "node:crypto"
import * as Fs from "node:fs"
import * as Path from "node:path"
import { pathToFileURL } from "node:url"
import type { Evidence } from "../chain/index.ts"
import { endOf, onHost, textOf } from "./ChildIO.ts"

/**
 * Why the guard would not launch, or how the host lost the run it launched.
 *
 * @category errors
 * @since 1.0.0
 */
export class VmError extends Data.TaggedError("VmError")<{ readonly reason: string }> {}

/**
 * The guards a launch can ask for. Only the synchronous guard is one.
 *
 * @category models
 * @since 1.0.0
 */
export type GuardKind = "synchronous" | "exit_coverage"

/**
 * Refuse every guard that cannot veto a result before it is accepted.
 *
 * @category guards
 * @since 1.0.0
 * @throws {never}
 */
export const requireSynchronous = (kind: GuardKind): Effect.Effect<void, VmError> =>
  kind === "synchronous"
    ? Effect.void
    : Effect.fail(new VmError({ reason: "exit-only coverage is written after the result exists; it is not a guard" }))

/**
 * What a run is planned to touch: modules, file reads and variables, and the functions assumed unreachable.
 *
 * @category models
 * @since 1.0.0
 */
export interface Closure {
  readonly modules: ReadonlyArray<string>
  readonly reads: ReadonlyArray<string>
  readonly env: ReadonlyArray<string>
  readonly probes: ReadonlyArray<{ readonly file: string; readonly name: string; readonly assumption: string }>
}

/**
 * One trap.
 *
 * @category models
 * @since 1.0.0
 */
export interface Trap {
  readonly seq: number
  readonly kind: "load" | "dynamic_code" | "entry" | "read" | "env" | "worker"
  /** The guarded process that trapped: the root or one of its Node descendants. */
  readonly pid?: number | undefined
  readonly detail: string
}

/**
 * The supervisor's verdict on one guarded run.
 *
 * @category models
 * @since 1.0.0
 */
export interface Guarded {
  readonly accepted: boolean
  readonly guard: "clean" | "trapped" | "not_armed" | "no_handshake" | "side_channel"
  readonly traps: ReadonlyArray<Trap>
  /** Sequence numbers of the program's writes to standard output, on the same ordered channel as traps. */
  readonly outputs: ReadonlyArray<number>
  readonly code: number | null
  readonly signal: string | null
  readonly stdout: string
  readonly stderr: string
}

// The guard module. It runs before the program, reads its configuration once and removes it from the environment.
// The root writes its side channel to descriptor 3; a guarded descendant appends its own stream, tagged with its pid,
// to the launch's children file.
const GUARD = String.raw`
import { registerHooks, syncBuiltinESMExports } from "node:module"
import childProcess from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import workerThreads from "node:worker_threads"
import { fileURLToPath } from "node:url"
const configText = process.env.SMITHERS_VM_GUARD
const config = JSON.parse(configText)
delete process.env.SMITHERS_VM_GUARD
const self = import.meta.url
const writeSync = fs.writeSync
const channel = config.child === true ? fs.openSync(config.children, "a") : 3
let seq = 0
let invalid = false
const emit = (record) => { writeSync(channel, JSON.stringify({ seq: seq++, pid: process.pid, ...record }) + "\n") }
const trap = (kind, detail) => { invalid = true; emit({ type: "trap", kind, detail: String(detail) }) }
Object.defineProperty(globalThis, Symbol.for("smithers.vm.trap"), {
  value: (name) => trap("entry", name), writable: false, configurable: false, enumerable: false
})
// The caller is the first frame outside this module: the program's, or Node's own internals.
const external = () => {
  const frames = (new Error().stack ?? "").split("\n").slice(1)
  const frame = frames.find((line) => !line.includes(self)) ?? ""
  return !/\(node:|at node:/.test(frame)
}
const modules = new Set(config.modules)
const reads = config.reads
const env = new Set(config.env)
const dynamic = (source) => {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "")
    .replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g, '""')
  return /\[\s*[A-Za-z_$][\w$]*\s*\]|\bimport\s*\(\s*[^'"\s)]|\beval\s*\(|\bnew\s+Function\b|\bProxy\b|process\.env\s*\[/
    .test(code)
}
const escape = (name) => name.replace(/[.*+?^$${"{"}}()|[\]\\]/g, "\\$&")
const PARAMS = "\\((?:[^()]|\\([^()]*\\))*\\)"
// Write the probe into every form a function named name takes; answer whether any was found.
const probe = (source, name, assumption) => {
  const call = "globalThis[Symbol.for(\"smithers.vm.trap\")](" + JSON.stringify(assumption) + ")"
  const id = escape(name)
  let found = false
  const mark = (pattern, rewrite) => {
    source = source.replace(new RegExp(pattern, "g"), (...match) => { found = true; return rewrite(...match) })
  }
  // A function, method, getter or async method with a block body.
  mark("((?<![\\w$])" + id + "\\s*" + PARAMS + "\\s*\\{)", (whole) => whole + call + ";")
  // An arrow function with a block body.
  mark("((?<![\\w$])" + id + "\\s*=(?![=>])\\s*(?:async\\s*)?(?:" + PARAMS + "|[A-Za-z_$][\\w$]*)\\s*=>\\s*\\{)",
    (whole) => whole + call + ";")
  // An arrow function with an expression body: the probe is a trailing default parameter.
  mark("((?<![\\w$])" + id + "\\s*=(?![=>])\\s*(?:async\\s*)?)(" + PARAMS + "|[A-Za-z_$][\\w$]*)(\\s*=>)(?!\\s*\\{)",
    (_whole, head, params, arrow) => {
      const list = params.startsWith("(") ? params.slice(1, -1) : params
      if (/\.\.\./.test(list)) { trap("entry", assumption); return head + params + arrow }
      const extra = "__smithersProbe = " + call
      return head + "(" + (list.trim().length === 0 ? extra : list + ", " + extra) + ")" + arrow
    })
  return { source, found }
}
registerHooks({
  resolve(specifier, context, nextResolve) {
    const result = nextResolve(specifier, context)
    if (result.url.startsWith("file:") && !modules.has(fileURLToPath(result.url))) {
      trap("load", fileURLToPath(result.url))
    }
    return result
  },
  load(url, context, nextLoad) {
    const result = nextLoad(url, context)
    if (!url.startsWith("file:") || result.source == null) return result
    const file = fileURLToPath(url)
    let source = String(result.source)
    // Planned modules are scanned too: a planned module that computes what it reaches is not statically known.
    if (dynamic(source)) trap("dynamic_code", file)
    for (const planned of config.probes) {
      if (planned.file !== file) continue
      const probed = probe(source, planned.name, planned.assumption)
      // A function the guard cannot find cannot be guarded: its assumption is treated as reached.
      if (!probed.found) trap("entry", planned.assumption)
      source = probed.source
    }
    return { ...result, source }
  }
})
const inside = (target) => {
  if (typeof target === "number") return true
  const file = path.resolve(String(target instanceof URL ? fileURLToPath(target) : target))
  return reads.some((prefix) => file === prefix || file.startsWith(prefix + path.sep)) || modules.has(file)
}
const guard = (owner, name) => {
  const original = owner[name]
  if (typeof original !== "function") return
  const wrapped = function(target, ...rest) {
    if (external() && !inside(target)) trap("read", target)
    return original.call(this, target, ...rest)
  }
  if (typeof original.native === "function") {
    const native = original.native
    wrapped.native = function(target, ...rest) {
      if (external() && !inside(target)) trap("read", target)
      return native.call(this, target, ...rest)
    }
  }
  owner[name] = wrapped
}
for (const name of ["readFileSync", "readFile", "openSync", "open", "existsSync", "exists", "statSync", "stat",
  "lstatSync", "lstat", "readdirSync", "readdir", "accessSync", "access", "realpathSync", "realpath",
  "readlinkSync", "readlink", "copyFileSync", "copyFile", "cpSync", "cp", "opendirSync", "opendir",
  "createReadStream"]) guard(fs, name)
for (const name of ["readFile", "open", "stat", "lstat", "readdir", "access", "realpath", "readlink", "copyFile",
  "cp", "opendir"]) guard(fs.promises, name)
const real = process.env
const visible = () => Reflect.ownKeys(real).filter((key) => typeof key !== "string" || env.has(key))
// A guarded descendant: Node is told to import this guard, and appends its stream to the children file.
const descendant = (given) => {
  const base = given ?? Object.fromEntries(visible().map((key) => [key, real[key]]))
  const options = [base.NODE_OPTIONS ?? "", "--import", self].join(" ").trim()
  return { ...base, NODE_OPTIONS: options, SMITHERS_VM_GUARD: JSON.stringify({ ...config, child: true }) }
}
const spawner = (name) => {
  const original = childProcess[name]
  childProcess[name] = function(...args) {
    let index = 1
    if (Array.isArray(args[index]) || (args[index] == null && index + 1 < args.length)) index++
    const given = args[index]
    const plain = given !== null && typeof given === "object" && !Array.isArray(given)
    if (!plain && given != null && typeof given !== "function") return original.apply(this, args)
    const options = plain ? { ...given } : {}
    options.env = descendant(options.env)
    if (plain) args[index] = options
    else if (index >= args.length) args[index] = options
    else args.splice(index, 0, options)
    return original.apply(this, args)
  }
}
for (const name of ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"]) spawner(name)
const Worker = workerThreads.Worker
// A worker thread has no guard of its own: starting one is a trap.
workerThreads.Worker = class extends Worker {
  constructor(file, ...rest) {
    trap("worker", file)
    super(file, ...rest)
  }
}
syncBuiltinESMExports()
const undeclared = (key) => typeof key === "string" && !env.has(key) && external()
process.env = new Proxy(real, {
  get(target, key) {
    if (undeclared(key)) trap("env", key)
    return Reflect.get(target, key)
  },
  has(target, key) {
    if (undeclared(key)) trap("env", key)
    return Reflect.has(target, key)
  },
  getOwnPropertyDescriptor(target, key) {
    if (undeclared(key)) trap("env", key)
    return Reflect.getOwnPropertyDescriptor(target, key)
  },
  ownKeys() {
    return visible()
  }
})
const write = process.stdout.write
process.stdout.write = function(...args) {
  emit({ type: "output" })
  return write.apply(this, args)
}
process.on("exit", (code) => { emit({ type: "close", code, invalid }) })
emit({ type: "armed" })
`

/**
 * Where the guard module is written: a file the launcher owns, named by its digest.
 *
 * @category guards
 * @since 1.0.0
 * @throws {never}
 */
export const guardModule = (stateDir: string): string => {
  const file = Path.join(stateDir, `vm-guard-${createHash("sha256").update(GUARD).digest("hex").slice(0, 16)}.mjs`)
  if (!Fs.existsSync(file)) {
    Fs.mkdirSync(stateDir, { recursive: true })
    // A unique temporary name: two launchers starting at once never rename each other's half-written file.
    const temporary = `${file}.${randomUUID()}.tmp`
    Fs.writeFileSync(temporary, GUARD, { mode: 0o444 })
    Fs.renameSync(temporary, file)
  }
  return file
}

interface ChannelRecord {
  readonly seq: number
  readonly pid?: number
  readonly type: string
  readonly kind?: Trap["kind"]
  readonly detail?: string
  readonly invalid?: boolean
}

const parseLines = (text: string): ReadonlyArray<ChannelRecord> | null => {
  try {
    return text.split("\n").filter((line) => line.length > 0).map((line) => JSON.parse(line) as ChannelRecord)
  } catch {
    return null
  }
}

// Each guarded process's stream, in order: each must be contiguous on its own.
const streamsOf = (records: ReadonlyArray<ChannelRecord>): ReadonlyArray<ReadonlyArray<ChannelRecord>> | null => {
  const streams = new Map<number | undefined, Array<ChannelRecord>>()
  for (const record of records) streams.set(record.pid, [...(streams.get(record.pid) ?? []), record])
  const ordered = [...streams.values()]
  return ordered.every((stream) => stream.every((record, index) => record.seq === index)) ? ordered : null
}

const judge = (stream: ReadonlyArray<ChannelRecord>): Guarded["guard"] =>
  stream[0]?.type !== "armed"
    ? "not_armed"
    : stream[stream.length - 1]!.type !== "close"
    ? "no_handshake"
    : stream.some((record) => record.type === "trap") || stream[stream.length - 1]!.invalid !== false
    ? "trapped"
    : "clean"

/**
 * Judge a side channel: armed first, contiguous, closed last, and no trap. `children` holds the streams of the
 * guarded Node processes the run started; each must arm, stay contiguous and close as the root does, so a descendant
 * killed before its handshake or one that trapped refuses the result.
 *
 * @category guards
 * @since 1.0.0
 * @throws {never}
 */
export const verdictOf = (
  channel: string,
  exited: {
    readonly code: number | null
    readonly signal: string | null
    readonly stdout: string
    readonly stderr: string
  },
  children = ""
): Guarded => {
  const root = parseLines(channel)
  const rooted = root === null ? null : root.every((record, index) => record.seq === index) ? root : null
  const descendants = parseLines(children)
  const streams = descendants === null ? null : streamsOf(descendants)
  const all = [...(rooted ?? []), ...(descendants ?? [])]
  const traps: ReadonlyArray<Trap> = all.filter((record) => record.type === "trap").map((record) => ({
    seq: record.seq,
    kind: record.kind!,
    detail: record.detail!,
    ...(record.pid === undefined ? {} : { pid: record.pid })
  }))
  const outputs = (rooted ?? []).filter((record) => record.type === "output").map((record) => record.seq)
  const verdicts = rooted === null || streams === null ? [] : [judge(rooted), ...streams.map(judge)]
  const guard: Guarded["guard"] = rooted === null || streams === null
    ? "side_channel"
    : (["not_armed", "no_handshake", "trapped"] as const).find((bad) => verdicts.includes(bad)) ?? "clean"
  return { accepted: guard === "clean" && exited.code === 0, guard, traps, outputs, ...exited }
}

/**
 * Run `entry` under the synchronous guard and judge its side channel. The host's spawner starts it, so the host's
 * kill policy holds: an interrupted launch stops the program and every process in its group.
 *
 * @category guards
 * @since 1.0.0
 * @throws {never}
 */
export const launch = (options: {
  readonly stateDir: string
  readonly entry: string
  readonly args?: ReadonlyArray<string>
  readonly cwd: string
  readonly env: Readonly<Record<string, string>>
  readonly closure: Closure
}): Effect.Effect<Guarded, VmError> =>
  Effect.gen(function*() {
    const spawner = yield* ChildProcessSpawner
    const guard = guardModule(options.stateDir)
    // Guarded descendants append their streams here; the launcher reads it once the root has closed, and removes it
    // however the run ends.
    const children = Path.join(options.stateDir, `vm-children-${randomUUID()}.jsonl`)
    yield* Effect.acquireRelease(
      Effect.sync(() => Fs.writeFileSync(children, "", { mode: 0o600 })),
      () => Effect.sync(() => Fs.rmSync(children, { force: true }))
    )
    const config = JSON.stringify({
      children,
      modules: [Path.resolve(options.entry), ...options.closure.modules.map((file) => Path.resolve(file))],
      reads: options.closure.reads.map((file) => Path.resolve(file)),
      env: options.closure.env,
      probes: options.closure.probes.map((probe) => ({ ...probe, file: Path.resolve(probe.file) }))
    })
    const child = yield* spawner.spawn(ChildProcess.make(
      process.execPath,
      ["--import", pathToFileURL(guard).href, options.entry, ...(options.args ?? [])],
      {
        cwd: options.cwd,
        // The program's whole environment: no variable of the launcher's own reaches it.
        env: { ...options.env, SMITHERS_VM_GUARD: config },
        extendEnv: false,
        stdin: "ignore",
        // The guard's side channel. A host that cannot open it reads as never armed, which is refused.
        additionalFds: { fd3: { type: "output" } },
        forceKillAfter: "5 seconds"
      }
    ))
    const [exited, stdout, stderr, channel] = yield* Effect.all(
      [endOf(child), textOf(child.stdout), textOf(child.stderr), textOf(child.getOutputFd(3))],
      { concurrency: "unbounded" }
    )
    return verdictOf(channel, { ...exited, stdout, stderr }, Fs.readFileSync(children, "utf8"))
  }).pipe(
    Effect.scoped,
    onHost,
    // The failure's own message holds the whole command, arguments included, so only its kind is told.
    Effect.mapError((error) => new VmError({ reason: `the guarded program could not be run: ${error.reason._tag}` }))
  )

/**
 * The Layer 1 invalidation a trap raises for the assumption it breaks.
 *
 * @category guards
 * @since 1.0.0
 * @throws {never}
 */
export const trapEvidence = (
  trap: Trap,
  oid: string,
  assumptionOf: (trap: Trap) => string | null
): Evidence => ({
  kind: "trap",
  oid,
  assumption: assumptionOf(trap),
  proof: null,
  keys: []
})
