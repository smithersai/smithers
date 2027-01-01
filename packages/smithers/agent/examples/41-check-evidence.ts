/**
 * Checks that each named file holds one JSON object, reusing results from the production step cache.
 * Run with node examples/41-check-evidence.ts <private-scratch-dir> a.json b.json
 * or with --demo alone for a guided tour in a new folder under the current directory.
 */
import type * as ChangeRecord from "@smthrs/agent/ChangeRecord"
import { Effect, Exit, Layer, Schema } from "effect"
import * as References from "effect/References"
import { createHash, randomUUID } from "node:crypto"
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs"
import { basename, dirname, join, relative, resolve, sep } from "node:path"

// In a source checkout Smithers resolves to TypeScript that imports .vibe files, so the command registers their
// loader before it loads Smithers. Published packages are plain JavaScript and never reach this import.
if (import.meta.main && import.meta.resolve("@smthrs/flow").endsWith(".ts")) {
  await import(import.meta.resolve("vibelang/register"))
}
const { assess } = await import("@smthrs/agent/ChangeRecord")
const { Action, Flow, Interpreter } = await import("@smthrs/flow")
const { NodeRuntime } = await import("@smthrs/platform-node")

/** The whole rule, a pure function of the payload bytes. Its source text is its version. */
const validate = (content: string) => {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(content, "base64"))
    const value: unknown = JSON.parse(text)
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? { valid: true, reason: "Top-level JSON object" }
      : { valid: false, reason: "Top-level value is not a JSON object" }
  } catch (cause) {
    return { valid: false, reason: cause instanceof SyntaxError ? "Not valid JSON" : "Not UTF-8 text" }
  }
}

const sha256 = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex")
const VERSION = sha256(validate.toString())
const IMPLEMENTATION = `check-evidence/json-object@${VERSION}`
/** What validate depends on beyond its source and payload, for the step cache and the record. */
const LAYERS = [`node/${process.versions.node}`, `os/${process.platform}-${process.arch}`]
const ENVIRONMENT = LAYERS.join(" ")

type Input = { readonly path: string; readonly digest: string; readonly content: string }
const input = { path: Schema.String, digest: Schema.String, content: Schema.String }
const Finding = Schema.Struct({ valid: Schema.Boolean, reason: Schema.String })

/** Sealed, keyed and reading no file, so the engine may serve it from the step cache. */
const Validate = Action.make("check-evidence/json-object", {
  payload: input,
  success: Finding,
  implementationVersion: VERSION,
  fileBoundary: { readSet: [], writeSet: [], boundaryMode: "hard" },
  idempotencyKey: ({ path, digest }: Input) => JSON.stringify([IMPLEMENTATION, ENVIRONMENT, path, digest])
})

const Check = Flow.make("check-evidence/check", {
  payload: input,
  success: Finding,
  body: (payload) => Validate.call(payload)
})

/** Bodies entered by one run of main. Only this counter says whether a check ran. */
type Counter = { bodies: number }

/** A fresh counter and Interpreter layer per run, so concurrent runs never count each other's bodies. */
const makeFlows = () => {
  const counter: Counter = { bodies: 0 }
  const flows = Interpreter.layer(Check).pipe(
    Layer.provideMerge(Validate.toLayer(({ content }: Input) =>
      Effect.sync(() => {
        counter.bodies += 1
        return validate(content)
      }), { implementationVersion: VERSION })),
    Layer.provideMerge(Action.layerImplementations)
  )
  return { counter, flows }
}

const read = (path: string) => {
  try {
    return readFileSync(path)
  } catch {
    return undefined
  }
}

const identity = (path: string, bytes: Uint8Array | undefined): ChangeRecord.Identity | undefined =>
  bytes === undefined
    ? undefined
    : { implementation: IMPLEMENTATION, environment: ENVIRONMENT, inputs: { [path]: sha256(bytes) } }

/** NodeDatabase picks PostgreSQL from the environment even for a local filename, and this example stays local. */
const selectsPostgres = () =>
  process.env.SMITHERS_BACKEND === "postgres" ||
  (process.env.SMITHERS_BACKEND !== "sqlite" && (process.env.SMITHERS_POSTGRES_URL ?? "").trim() !== "")
const LOCAL_ONLY = "This example is local-only. Set SMITHERS_BACKEND=sqlite explicitly to run it"

const APART = "Pass a scratch directory, then input files outside it, and run from outside it"

/** The identity of the file or directory at a path, the same under every alias of it, or undefined when none is there. */
const fileId = (path: string) => {
  try {
    const { dev, ino } = statSync(path, { bigint: true })
    return `${dev}:${ino}`
  } catch {
    return undefined
  }
}

/**
 * True when the last ".." in a path leads the system somewhere other than resolve, or nowhere at all.
 * The system follows a symlink before climbing out of it, while resolve only drops its name.
 */
const strays = (path: string): boolean => {
  if (basename(path) === "..") {
    const id = fileId(path)
    return id === undefined || id !== fileId(resolve(path))
  }
  const parent = dirname(path)
  return parent !== path && strays(parent)
}

/** The path with its symlinks resolved as far as it exists, so a missing input still has a real place. */
const real = (path: string): string => {
  try {
    return realpathSync(path)
  } catch {
    const parent = dirname(path)
    return parent === path ? path : join(real(parent), basename(path))
  }
}

/** True when a real path is the directory with identity home or lies below it. */
const under = (home: string, path: string): boolean => {
  const parent = dirname(path)
  return fileId(path) === home || (parent !== path && under(home, parent))
}

/**
 * Engine state lives in a private scratch directory apart from the inputs and the current directory.
 * Paths count by where they really lead, so a symlink or other alias is the same path.
 * This assumes a trusted private work folder and is not a sandbox.
 */
const prepare = (scratch: string, files: ReadonlyArray<string>) =>
  Effect.try({
    try: () => {
      const root = resolve(scratch)
      const paths = files.map((file) => resolve(file))
      const astray = [scratch, ...files].find((path) => strays(path))
      if (astray !== undefined) {
        throw new Error(`Pass the real path instead of ${astray}, whose ".." leaves a symlink or missing folder`)
      }
      const within = (path: string) => path === root || path.startsWith(root + sep)
      if (paths.length === 0 || [process.cwd(), ...paths].some(within)) {
        throw new Error(APART)
      }
      const keys = paths.map((path) => fileId(path) ?? real(path))
      const repeat = keys.findIndex((key, index) => keys.indexOf(key) !== index)
      if (repeat >= 0) {
        throw new Error(`Pass each input file once, but ${files[repeat]} repeats an earlier input`)
      }
      mkdirSync(root, { recursive: true, mode: 0o700 })
      const stat = lstatSync(root)
      const uid = process.getuid?.()
      if (!stat.isDirectory() || (uid !== undefined && (stat.uid !== uid || (stat.mode & 0o077) !== 0))) {
        throw new Error(`${root} must be a directory you own with mode 0700`)
      }
      // Now that scratch exists, follow each alias to where it leads, so none hands engine state back as input.
      const home = fileId(root)
      if (home === undefined || [process.cwd(), ...paths].some((path) => under(home, real(path)))) {
        throw new Error(APART)
      }
      mkdirSync(join(root, "workspace"), { recursive: true, mode: 0o700 })
      return { root, paths }
    },
    catch: (cause) => cause
  })

/** One flow per file under a fresh execution id, so a success with no body run is a step cache hit. */
const check = (counter: Counter, path: string) =>
  Effect.gen(function*() {
    const bytes = read(path)
    if (bytes === undefined) return { name: path, attempt: undefined, ran: 0, finding: "Unreadable input" }
    const before = counter.bodies
    const exit = yield* Effect.exit(Check.execute(
      { path, digest: sha256(bytes), content: bytes.toString("base64") },
      { executionId: `check-evidence-${randomUUID()}` }
    ))
    const ran = counter.bodies - before
    const finding = Exit.isSuccess(exit) ? exit.value : undefined
    const attempt: ChangeRecord.Attempt = {
      started: identity(path, bytes),
      finished: identity(path, read(path)),
      exitCode: finding === undefined ? undefined : finding.valid ? 0 : 1,
      reused: finding?.valid === true && ran === 0
    }
    return { name: path, attempt, ran, finding: finding?.reason ?? "Check did not settle" }
  })

/** One process run. The engine closes with the scope, so the next call is a real restart. */
export const main = (scratch: string, files: ReadonlyArray<string>) =>
  Effect.scoped(Effect.gen(function*() {
    if (selectsPostgres()) {
      return yield* Effect.fail(new Error(LOCAL_ONLY))
    }
    const { root, paths } = yield* prepare(scratch, files)
    const { counter, flows } = makeFlows()
    const context = yield* Layer.build(NodeRuntime.layerHost({
      filename: join(root, "engine.sqlite"),
      workspaceRoot: join(root, "workspace"),
      owner: { hostId: "check-evidence" },
      signals: [],
      cacheEnvironment: { layers: LAYERS, capabilities: {} }
    }, flows))
    const runs = yield* Effect.forEach(paths, (path) => check(counter, path).pipe(Effect.provide(context)))
    // Reread every file, so each check is judged against the bytes there now.
    const required = runs.map(({ name, attempt }) => ({ name, attempt, current: identity(name, read(name)) }))
    const record = assess(required)
    const notes = runs.map(({ ran, finding }) => ({ ran, finding }))
    const checks = record.checks.map((verdict, index) => ({ ...verdict, ...notes[index] }))
    return { version: record.version, verified: record.verified, bodies: counter.bodies, checks }
  }))

/** Silence Effect logs for the command and the demo, so stdout carries their output and nothing else. */
const quiet = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.runPromise(Effect.provideService(effect, References.MinimumLogLevel, "None"))

/**
 * Quotes one word so the printed rerun command is safe to paste into a POSIX shell, or PowerShell on Windows.
 * An ordinary Windows path stays bare, so that command also runs in cmd.exe, which has no single quotes.
 */
export const quote = (word: string) => {
  if (process.platform !== "win32") return /^[\w./-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`
  // PowerShell also ends a quoted word at a curly single quote, and doubling any of them keeps it literal.
  return /^[\w.:/\\-]+$/.test(word) ? word : `'${word.replace(/['\u2018-\u201b]/g, "$&$&")}'`
}

/** Four real runs of main in a new private folder here. True only when each run shows what it should. */
const demo = async () => {
  if (selectsPostgres()) throw new Error(LOCAL_ONLY)
  const folder = relative(process.cwd(), mkdtempSync(join(process.cwd(), "check-evidence-demo-")))
  const [scratch, a, b] = [join(folder, "state"), join(folder, "a.json"), join(folder, "b.json")] as const
  writeFileSync(a, "{\"name\":\"a\"}", { flag: "wx" })
  writeFileSync(b, "{\"port\":8080}", { flag: "wx" })
  console.log(`Demo files and SQLite state are in ${folder}`)
  const steps = [
    ["1 cold check of two files", undefined, "2 passed passed true"],
    ["2 engine restart on the same SQLite state", undefined, "0 reused reused true"],
    ["3 after editing b.json", "{\"port\":8081}", "1 reused passed true"],
    ["4 intentional failure, malformed b.json blocks verification", "{\"port\":", "1 reused failed false"]
  ] as const
  let ok = true
  for (const [label, edit, expected] of steps) {
    if (edit !== undefined) writeFileSync(b, edit)
    const { bodies, checks, verified } = await quiet(main(scratch, [a, b]))
    const matches = [bodies, ...checks.map(({ status }) => status), verified].join(" ") === expected
    ok &&= matches
    const results = checks.map(({ finding, status }, index) =>
      `${index === 0 ? "a.json" : "b.json"} ${status}${status === "failed" ? ` (${finding})` : ""}`
    )
    const note = matches ? "" : `, unexpected, wanted ${expected}`
    console.log(`${label}: ${results.join(", ")}, ran ${bodies} of ${checks.length}, verified ${verified}${note}`)
  }
  const script = relative(process.cwd(), import.meta.filename)
  console.log(ok ? `Demo OK. Edit ${a} or ${b} and rerun the same check with` : "Demo FAILED. Rerun the check with")
  console.log(["node", script.startsWith("-") ? `./${script}` : script, scratch, a, b].map(quote).join(" "))
  return ok
}

if (import.meta.main) {
  const [scratch = "", ...files] = process.argv.slice(2)
  const refuse = (error: unknown) => {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 2
  }
  if (scratch === "--demo" && files.length > 0) {
    refuse(new Error("Pass --demo alone, with no other arguments"))
  } else if (scratch === "--demo") {
    await demo().then((ok) => {
      process.exitCode = ok ? 0 : 1
    }, refuse)
  } else {
    await quiet(main(scratch, files)).then((report) => {
      console.log(JSON.stringify(report, null, 2))
      process.exitCode = report.verified ? 0 : 1
    }, refuse)
  }
}
