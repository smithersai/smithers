/**
 * The durable engine this program hosts: one `NodeRuntime.layerHost` over
 * SQLite in the data directory. A script revision is registered when a run
 * needs it; the engine's own `RunInspection` is the only reader of runs.
 */
import { RunInspection } from "@smthrs/engine-store"
import { Action, Flow, Interpreter } from "@smthrs/flow"
import { NodeRuntime } from "@smthrs/platform-node"
import * as Cause from "effect/Cause"
import * as Console from "effect/Console"
import type * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Logger from "effect/Logger"
import * as Schema from "effect/Schema"
import * as ManagedRuntime from "effect/ManagedRuntime"
import * as Scope from "effect/Scope"
import { Console as NodeConsole } from "node:console"
import { pathToFileURL } from "node:url"
import { findCompiler, projectBackend } from "vibelang/project"
import * as Source from "./Source.ts"
import type { Store } from "./Store.ts"

export type Inspection = RunInspection.Inspection
export type RunSummary = RunInspection.RunSummary

/** Whether the engine may still move a run: every status but the three it settles in. */
export const isLive = (status: string): boolean => status === "running" || status === "pending" || status === "suspended"

/** The most journal pages one read follows: 10,000 events. */
const maximumPages = 20

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

export class EngineError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

/** The part of a flow this host calls. A script's flows are checked by its own compile, not here. */
interface ScriptFlow {
  readonly _tag: string
  readonly payloadSchema: Schema.Top
  readonly execute: (payload: unknown, options: { readonly executionId: string }) => Effect.Effect<unknown, unknown, never>
  readonly resume: (executionId: string) => Effect.Effect<void, never, never>
  readonly interrupt: (executionId: string) => Effect.Effect<void, unknown, never>
  readonly retryFrom: (source: string, options: { readonly step: string; readonly executionId: string }) => Effect.Effect<string, unknown, never>
}

interface Loaded {
  readonly root: ScriptFlow
  readonly flows: ReadonlyArray<ScriptFlow>
  readonly tags: ReadonlyArray<string>
  readonly implementations: Layer.Layer<never>
}

interface Registered {
  readonly scriptId: string
  readonly revision: number
  readonly root: ScriptFlow
  readonly tags: ReadonlyArray<string>
  readonly scope: Scope.Closeable
  readonly context: Context.Context<never>
}

export interface Engine {
  /** Compiles one staged revision. An empty result means it compiles. */
  readonly compile: (scriptId: string, revision: number) => Promise<ReadonlyArray<Source.Diagnostic>>
  /** Starts a run and returns once the engine has recorded it. */
  readonly start: (scriptId: string, revision: number, runId: string, input: unknown) => Promise<void>
  /** Starts a run with the input `source` was given, read from the engine's own record. */
  readonly startAgain: (scriptId: string, revision: number, source: string, runId: string) => Promise<void>
  /** Registers a revision and resumes a run a previous process left unfinished. */
  readonly recover: (scriptId: string, revision: number, runId: string) => Promise<void>
  readonly cancel: (scriptId: string, revision: number, runId: string) => Promise<void>
  /** Runs a settled run again from one step, under the previously recorded id. */
  readonly retryFrom: (scriptId: string, revision: number, runId: string, step: string, executionId: string) => Promise<void>
  /** One run's lifecycle, or `undefined` when the engine holds no such run. */
  readonly status: (runId: string) => Promise<RunSummary | undefined>
  /** One run with its journal, up to 10,000 events, or `undefined` when the engine holds no such run. */
  readonly inspect: (runId: string) => Promise<Inspection | undefined>
  readonly list: (runIds: ReadonlyArray<string>) => Promise<ReadonlyArray<RunSummary>>
  /** Resolves when a run has settled, waits for an answer nothing here can give, or `deadlineMs` passes. */
  readonly rest: (runId: string, deadlineMs?: number) => Promise<void>
  /** Resolves when every run started here is at rest. */
  readonly idle: () => Promise<void>
  readonly close: () => Promise<void>
}

const isFlow = (value: unknown): value is ScriptFlow =>
  (typeof value === "object" || typeof value === "function") && value !== null && "execute" in value && "poll" in value &&
  "_tag" in value && typeof value._tag === "string"

const messageOf = (cause: Cause.Cause<unknown>): string => {
  const error = Cause.squash(cause)
  return error instanceof Error ? error.message : String(error)
}

export const make = (store: Store, hostId: string): Engine => {
  const host = NodeRuntime.layerHost(
    // No capability rules: a script's actions reach no file, process or network through the guarded host.
    { filename: store.engineFile, workspaceRoot: store.workspace, owner: { hostId }, rules: [], signals: [] },
    Layer.empty
  )
  const runtime = ManagedRuntime.make(
    RunInspection.layerWith({ unknownFlows: "asStored" }).pipe(
      Layer.provideMerge(host),
      // Standard output belongs to the command's answer and to MCP's stdio frames.
      Layer.provideMerge(Layer.succeed(Logger.LogToStderr, true)),
      // The engine's own progress lines stay out of the terminal; a script's logs still reach its run's journal.
      Layer.provideMerge(Logger.layer([])),
      // A script's `Console.log` must not reach standard output either: it would break MCP's stdio frames.
      Layer.provideMerge(Layer.succeed(Console.Console, new NodeConsole(process.stderr, process.stderr)))
    ) as Layer.Layer<RunInspection.RunInspection, unknown, never>
  )
  const registered = new Map<string, Registered>()
  /** The revision each run started or resumed here belongs to. */
  const owners = new Map<string, string>()
  /** Runs whose effect has not answered yet, so the engine may not have recorded them. */
  const unanswered = new Set<string>()
  /** Runs whose effect failed. One of them that is still live is not being driven here. */
  const failed = new Set<string>()
  const keyOf = (scriptId: string, revision: number) => `${scriptId}@${revision}`

  const running = async (key: string): Promise<boolean> => {
    for (const [runId, owner] of owners) {
      if (owner !== key) continue
      const run = await status(runId)
      if (run === undefined) {
        // Not recorded yet, but still being admitted: its revision must stay registered.
        if (unanswered.has(runId)) return true
        continue
      }
      if (isLive(run.status)) return true
      // A settled run never runs again under this id; stop asking about it.
      owners.delete(runId)
    }
    return false
  }

  // One registration at a time: two first runs of different revisions must not both pass the
  // collision check before either has registered.
  let queue: Promise<unknown> = Promise.resolve()
  const register = (scriptId: string, revision: number): Promise<Registered> => {
    const next = queue.then(() => registerNow(scriptId, revision))
    queue = next.catch(() => undefined)
    return next
  }

  /** Imports one revision and checks what it declares. Nothing reaches the engine yet. */
  const load = async (scriptId: string, revision: number): Promise<Loaded> => {
    let module: Record<string, unknown>
    try {
      module = await import(pathToFileURL(store.scriptFile(scriptId, revision)).href)
    } catch (error) {
      throw new EngineError("load_failed", error instanceof Error ? error.message.split("\n").slice(0, 12).join("\n") : String(error))
    }
    const root = module.default
    if (!isFlow(root)) throw new EngineError("load_failed", "The script's default export is not a flow")
    const flows = Object.values(module).filter(isFlow)
    const tags = flows.map((flow) => flow._tag)
    // The source check reads tags from text; this reads the tags the module really declared.
    const outside = tags.find((tag) => !Source.inScope(scriptId, tag))
    if (root._tag !== scriptId || outside !== undefined) {
      throw new EngineError("tag_refused", `Flow "${outside ?? root._tag}" is outside script "${scriptId}"`)
    }
    return { root, flows, tags, implementations: (Layer.isLayer(module.layer) ? module.layer : Layer.empty) as Layer.Layer<never> }
  }

  const registerNow = async (scriptId: string, revision: number): Promise<Registered> => {
    const key = keyOf(scriptId, revision)
    const existing = registered.get(key)
    if (existing !== undefined) return existing
    const { flows, implementations, root, tags } = await load(scriptId, revision)
    // One body per tag: a newer revision replaces an older one only when the older has nothing running.
    for (const [otherKey, other] of registered) {
      if (!other.tags.some((tag) => tags.includes(tag))) continue
      if (await running(otherKey)) {
        throw new EngineError("revision_busy", `Revision ${other.revision} of "${other.scriptId}" still has a run in flight; wait for it or cancel it`)
      }
      await runtime.runPromise(Scope.close(other.scope, Exit.void))
      registered.delete(otherKey)
    }
    const interpreters = flows.map((flow) => Interpreter.layer(flow as unknown as Flow.Flow<string, Flow.AnyStructSchema, Schema.Top, Schema.Top, never>)) as unknown as [
      Layer.Layer<never>
    ]
    const registration = Layer.mergeAll(...interpreters).pipe(
      Layer.provideMerge(implementations),
      Layer.provideMerge(Action.layerImplementations)
    ) as unknown as Layer.Layer<never>
    const scope = Scope.makeUnsafe()
    const built = await runtime.runPromiseExit(Layer.buildWithScope(registration, scope))
    if (Exit.isFailure(built)) {
      await runtime.runPromise(Scope.close(scope, Exit.void))
      throw new EngineError("register_failed", messageOf(built.cause))
    }
    const entry: Registered = { scriptId, revision, root, tags, scope, context: built.value }
    registered.set(key, entry)
    return entry
  }

  /** One page of a run. Only an absent run is `undefined`: a failed read must not pass for one. */
  const read = async (runId: string, page: { readonly afterSeq?: number; readonly limit: number }): Promise<Inspection | undefined> => {
    const exit = await runtime.runPromiseExit(Effect.gen(function*() {
      const service = yield* RunInspection.RunInspection
      return yield* service.inspect(runId, page)
    }).pipe(Effect.catchTag("@smthrs/engine-store/RunNotFound", () => Effect.succeed(undefined))))
    if (Exit.isSuccess(exit)) return exit.value
    process.stderr.write(`smithers-debugger: ${messageOf(exit.cause)}\n`)
    throw new EngineError("engine_unreadable", "The engine's records could not be read. Try again")
  }

  const status: Engine["status"] = async (runId) => (await read(runId, { limit: 1 }))?.run

  const inspect: Engine["inspect"] = async (runId) => {
    let view = await read(runId, { limit: RunInspection.maximumJournalPage })
    if (view === undefined) return undefined
    const events = [...view.journal.events]
    for (let page = 1; view.journal.hasMore && page < maximumPages; page++) {
      const next = await read(runId, { afterSeq: view.journal.nextSeq, limit: RunInspection.maximumJournalPage })
      if (next === undefined) break
      // The later read's steps are the ones its events describe.
      view = next
      events.push(...view.journal.events)
    }
    return { ...view, journal: { ...view.journal, events } }
  }

  /** Runs an effect for one run. Its revision counts as busy until the engine answers for it. */
  const drive = (entry: Registered, runId: string, effect: Effect.Effect<unknown, unknown, never>): Promise<Exit.Exit<unknown, unknown>> => {
    owners.set(runId, keyOf(entry.scriptId, entry.revision))
    unanswered.add(runId)
    return runtime.runPromiseExit(Effect.provide(effect, entry.context)).then((exit) => {
      unanswered.delete(runId)
      if (Exit.isFailure(exit)) failed.add(runId)
      return exit
    })
  }

  const admit = async (entry: Registered, runId: string, input: unknown): Promise<void> => {
    const answer = drive(entry, runId, entry.root.execute(input, { executionId: runId }))
    // The engine writes the run before its first step; wait for that record, never for the result.
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await status(runId) !== undefined) return
      if (!unanswered.has(runId)) break
      await pause(20)
    }
    if (await status(runId) === undefined) {
      // Nothing was recorded: the payload did not decode, or the engine refused the run.
      const exit = await answer
      throw new EngineError("start_failed", Exit.isFailure(exit) ? messageOf(exit.cause).split("\n").slice(0, 4).map((line) => line.trim()).join(" ").slice(0, 300) : "The engine did not record the run")
    }
  }

  /**
   * Whether a run can still move by itself. A suspended run moves when its timer
   * fires or a child it waits for moves; one that waits for a signal, an approval
   * or a person does not, and no command here answers those.
   */
  const motion = async (runId: string): Promise<"absent" | "settled" | "moving" | "parked"> => {
    const view = await read(runId, { limit: 1 })
    if (view === undefined) return "absent"
    if (!isLive(view.run.status)) return "settled"
    if (view.run.status !== "suspended" || view.run.waiting === null || view.run.waiting.wakeAtMs !== null) return "moving"
    for (const child of view.children) if (isLive(child.status) && await motion(child.runId) === "moving") return "moving"
    return "parked"
  }

  const rest: Engine["rest"] = async (runId, deadlineMs = Infinity) => {
    let unread = 0
    let parked = 0
    while (Date.now() < deadlineMs) {
      // Asked before the read: a run recorded in between is looked at again.
      const answered = !unanswered.has(runId)
      try {
        const now = await motion(runId)
        unread = 0
        // A parent wakes a moment after its child settles, so parked counts once it has held for a second.
        parked = now === "parked" ? parked + 1 : 0
        if (now === "settled" || parked === 10 || (now === "absent" && answered) || failed.has(runId)) return
      } catch {
        // One failed read is not an answer; five seconds of them are.
        if ((unread += 1) === 50) return
      }
      await pause(100)
    }
  }

  let backend: ReturnType<typeof projectBackend> | undefined

  return {
    compile: async (scriptId, revision) => {
      const file = store.scriptFile(scriptId, revision)
      // The compiler runs in its own process, so a save never holds up another command.
      backend ??= projectBackend({ root: store.root, compiler: findCompiler(store.root) })
      const result = await backend.compile(file.replace(/flow\.vibe$/, "tsconfig.json"))
      return result.errors.map((error) => ({
        line: error.line ?? 1,
        column: error.column ?? 1,
        code: error.code,
        message: error.text.split(store.root).join("<data>")
      }))
    },
    start: async (scriptId, revision, runId, input) => admit(await register(scriptId, revision), runId, input),
    startAgain: async (scriptId, revision, source, runId) => {
      const entry = await register(scriptId, revision)
      const exit = await runtime.runPromiseExit(Effect.gen(function*() {
        const service = yield* RunInspection.RunInspection
        // The payload stays inside the engine: what a reader sees of it is redacted and cut.
        const { payload } = yield* service.payload(source)
        return yield* Schema.decodeUnknownEffect(Schema.toCodecJson(entry.root.payloadSchema))(payload) as Effect.Effect<unknown, Schema.SchemaError>
      }))
      if (Exit.isFailure(exit)) throw new EngineError("start_failed", "The run's recorded input could not be read")
      await admit(entry, runId, exit.value)
    },
    recover: async (scriptId, revision, runId) => {
      const entry = await register(scriptId, revision)
      void drive(entry, runId, entry.root.resume(runId))
    },
    cancel: async (scriptId, revision, runId) => {
      const run = await status(runId)
      if (run === undefined || !isLive(run.status)) throw new EngineError("not_running", "That run is not in flight")
      const entry = registered.get(keyOf(scriptId, revision))
      // With nothing registered the request is recorded first: registering wakes the script's unfinished
      // runs, and this one must wake to its cancellation, not to its next step.
      const { root } = entry ?? await load(scriptId, revision)
      const exit = await runtime.runPromiseExit(entry === undefined ? root.interrupt(runId) : Effect.provide(root.interrupt(runId), entry.context))
      if (Exit.isFailure(exit)) throw new EngineError("cancel_refused", messageOf(exit.cause))
      if (entry === undefined) {
        const late = await register(scriptId, revision)
        void drive(late, runId, late.root.resume(runId))
      }
    },
    retryFrom: async (scriptId, revision, runId, step, executionId) => {
      const entry = await register(scriptId, revision)
      const exit = await drive(entry, executionId, entry.root.retryFrom(runId, { step, executionId }))
      if (Exit.isFailure(exit)) throw new EngineError("retry_refused", messageOf(exit.cause))
    },
    status,
    inspect,
    list: async (runIds) => {
      const runs: Array<RunSummary> = []
      // The engine lists at most `maximumListPage` ids at a time.
      for (let from = 0; from < runIds.length; from += RunInspection.maximumListPage) {
        const page = runIds.slice(from, from + RunInspection.maximumListPage)
        const listed = await runtime.runPromise(
          Effect.gen(function*() {
            const service = yield* RunInspection.RunInspection
            return yield* service.list({ runIds: page, roots: false, limit: RunInspection.maximumListPage })
          })
        )
        runs.push(...listed.runs)
      }
      return runs
    },
    rest,
    idle: async () => {
      await Promise.all([...owners.keys()].map((runId) => rest(runId)))
    },
    close: async () => {
      await backend?.close()
      for (const entry of registered.values()) await runtime.runPromise(Scope.close(entry.scope, Exit.void))
      await runtime.dispose()
    }
  }
}
