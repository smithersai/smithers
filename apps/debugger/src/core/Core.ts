/**
 * The debugger's commands. Every surface (MCP, the command line, HTTP and the
 * UI) calls these through the same catalog, so the UI adds no behavior.
 */
import { randomUUID } from "node:crypto"
import * as Engine from "./Engine.ts"
import * as Source from "./Source.ts"
import * as Store from "./Store.ts"
import * as Trace from "./Trace.ts"

export class CommandError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

const refuse = (code: string, message: string): never => {
  throw new CommandError(code, message)
}

const skillName = /^[a-z][a-z0-9-]{0,39}$/

const skillDocument = (name: string, description: string, instructions: string, scriptId: string, revision: number | null): string =>
  [
    "---",
    `name: ${name}`,
    `description: ${JSON.stringify(description)}`,
    `script: ${scriptId}${revision === null ? "" : `@${revision}`}`,
    "---",
    "",
    instructions.trim(),
    "",
    `Run it: \`script skill run --name ${name} --input '<json>'\`.`,
    ""
  ].join("\n")

/** The longest a call holds for a run. MCP clients give up at 60 seconds by default, and then never learn the run's id. */
export const waitLimitMs = 50_000

/** The commands that change nothing, and so run beside whatever process holds the data directory. */
export const reads: ReadonlySet<string> = new Set([
  "script/guide", "script/open", "script/list", "run/list", "run/show", "script/skill/list", "script/skill/open", "doctor"
])

export interface Options {
  readonly dataDir: string
  readonly hostId: string
  /** Opens the data directory without taking it. Only `reads` may be called. */
  readonly readOnly?: boolean
  /** Who holds the data directory, for the process that finds it in use. */
  readonly holder?: string
  /** Called when the UI switch changes; resolves to the UI's URL, or `null` when it is off. */
  readonly onUi?: (enabled: boolean) => Promise<string | null>
  readonly url?: () => string | null
}

export interface Core {
  readonly store: Store.Store
  readonly engine: Engine.Engine
  readonly commands: Readonly<Record<string, (input: any) => Promise<unknown>>>
  /** Registers the revisions of runs a previous process left unfinished, and resumes them. Answers how many. */
  readonly recover: () => Promise<number>
  readonly close: () => Promise<void>
}

export const make = (options: Options): Core => {
  const store = Store.open(options.dataDir, {
    ...(options.readOnly === undefined ? {} : { readOnly: options.readOnly }),
    ...(options.holder === undefined ? {} : { holder: options.holder })
  })
  const engine = Engine.make(store, options.hostId)
  const trace = Trace.make(store, engine)

  const latest = (id: string): Store.RevisionRecord => {
    const record = store.script(id)?.revisions.at(-1)
    return record ?? refuse("script_not_found", `No script "${id}" is saved`)
  }
  const revisionOf = (id: string, revision: number | undefined): Store.RevisionRecord => {
    if (revision === undefined) return latest(id)
    const record = store.script(id)?.revisions.find((entry) => entry.revision === revision)
    return record ?? refuse("revision_not_found", `Script "${id}" has no revision ${revision}`)
  }
  const parseInput = (input: string | undefined): unknown => {
    if (input === undefined || input.trim() === "") return {}
    try {
      return JSON.parse(input)
    } catch {
      return refuse("invalid_input", "input is the script's payload as JSON text")
    }
  }

  const summaries = async (records: ReadonlyArray<Store.RunRecord>) => {
    const listed = new Map((await engine.list(records.map((record) => record.runId))).map((run) => [run.runId, run]))
    return records.flatMap((record) => {
      const run = listed.get(record.runId)
      return run === undefined ? [] : [{
        runId: record.runId,
        scriptId: record.scriptId,
        revision: record.revision,
        skill: record.skill,
        status: run.status as string,
        createdAtMs: run.createdAtMs,
        finishedAtMs: run.finishedAtMs
      }]
    })
  }

  /** Turns the engine's refusals into command errors a caller can read. */
  const guarded = async <A>(work: () => Promise<A>): Promise<A> => {
    try {
      return await work()
    } catch (error) {
      if (error instanceof Engine.EngineError) return refuse(error.code, error.message)
      throw error
    }
  }

  // Recovery must be able to find a run even if admission succeeds but its response is lost.
  const admit = async (record: Store.RunRecord, start: () => Promise<void>) => {
    store.recordRun(record)
    try {
      await guarded(start)
    } catch (error) {
      // Unlike inspect, list propagates read errors. Remove an intent only on confirmed absence.
      if ((await engine.list([record.runId])).length === 0) store.removeRun(record.runId)
      throw error
    }
  }

  const recovered = new Map<string, Promise<number>>()
  /**
   * Resumes the runs of one script a previous process left unfinished, once.
   * Every command that registers one of its revisions waits for this first:
   * registering wakes the script's unfinished runs, and they must wake on the
   * revision they started with.
   */
  const recoverScript = (scriptId: string): Promise<number> => {
    const known = recovered.get(scriptId)
    if (known !== undefined) return known
    const resuming = (async () => {
      const open = (await summaries(store.runs().filter((record) => record.scriptId === scriptId))).filter((run) => Engine.isLive(run.status))
      let resumed = 0
      for (const run of open) {
        try {
          await engine.recover(run.scriptId, run.revision, run.runId)
          resumed += 1
        } catch {
          // A revision that no longer loads leaves its run as the engine recorded it.
        }
      }
      return resumed
    })()
    recovered.set(scriptId, resuming)
    // A failed read decides nothing: the next command asks again.
    resuming.catch(() => recovered.delete(scriptId))
    return resuming
  }

  const launch = async (id: string, revision: number, skill: string | null, wait: boolean, start: (runId: string) => Promise<void>) => {
    await recoverScript(id)
    const runId = `${id}-${randomUUID().slice(0, 8)}`
    await admit({ runId, scriptId: id, revision, startedAt: new Date().toISOString(), skill, retryOf: null }, () => start(runId))
    if (wait) await engine.rest(runId, Date.now() + waitLimitMs)
    const view = await trace.view(runId)
    return { runId, scriptId: id, revision, status: view?.status ?? "pending", result: view?.result ?? null, failure: view?.failure ?? null }
  }

  const startRun = (id: string, revision: number, input: unknown, wait: boolean, skill: string | null) =>
    launch(id, revision, skill, wait, (runId) => engine.start(id, revision, runId, input))

  const saveScript = async (id: string, source: string, note: string | undefined) => {
    const digest = Store.digestOf(source)
    const previous = store.script(id)?.revisions.at(-1)
    if (previous?.digest === digest) return { id, saved: true, revision: previous.revision, digest, diagnostics: [] }
    const revision = store.stageRevision(id, source)
    let kept = false
    try {
      const diagnostics = await engine.compile(id, revision)
      if (diagnostics.length > 0) return { id, saved: false, revision: null, digest: null, diagnostics }
      store.commitRevision(id, {
        revision,
        digest,
        savedAt: new Date().toISOString(),
        note: note ?? null,
        description: Source.outline(source).description
      })
      kept = true
      return { id, saved: true, revision, digest, diagnostics: [] }
    } finally {
      if (!kept) store.discardRevision(id, revision)
    }
  }

  // One save at a time: a compile takes a moment, and two saves of a script must be recorded in the order they came.
  let saves: Promise<unknown> = Promise.resolve()

  const commands: Core["commands"] = {
    "script/guide": async () => ({ guide: Source.guide }),

    "script/save": async ({ id, source, note }: { id: string; source: string; note?: string }) => {
      const policy = Source.check(id, source)
      if (policy.length > 0) return { id, saved: false, revision: null, digest: null, diagnostics: policy }
      const saved = saves.then(() => saveScript(id, source, note))
      saves = saved.catch(() => undefined)
      return saved
    },

    "script/open": async ({ id, revision }: { id: string; revision?: number }) => {
      const record = revisionOf(id, revision)
      return {
        id,
        revision: record.revision,
        digest: record.digest,
        savedAt: record.savedAt,
        note: record.note,
        source: store.source(id, record.revision) ?? refuse("revision_not_found", "The revision's source file is missing"),
        revisions: store.script(id)!.revisions.map(({ revision: number, digest, savedAt, note }) => ({ revision: number, digest, savedAt, note }))
      }
    },

    "script/list": async () => {
      const runs = await summaries(store.runs())
      return {
        scripts: store.scripts().map((script) => {
          const head = script.revisions.at(-1)!
          const own = runs.filter((run) => run.scriptId === script.id)
          return {
            id: script.id,
            description: head.description,
            revision: head.revision,
            savedAt: head.savedAt,
            runs: own.length,
            running: own.filter((run) => Engine.isLive(run.status)).length
          }
        })
      }
    },

    "script/run": async ({ id, revision, input, wait }: { id: string; revision?: number; input?: string; wait?: boolean }) =>
      startRun(id, revisionOf(id, revision).revision, parseInput(input), wait ?? false, null),

    "run/list": async ({ script, limit }: { script?: string; limit?: number }) => {
      const bounded = limit === undefined || !Number.isFinite(limit) ? 50 : Math.max(0, Math.min(500, Math.trunc(limit)))
      const records = store.runs().filter((record) => script === undefined || record.scriptId === script)
      // An interrupted admission can leave an intent without an engine run.
      // Limit visible runs, reading older records only when a page has gaps.
      const runs: Awaited<ReturnType<typeof summaries>> = []
      for (let offset = 0; offset < records.length && runs.length < bounded; offset += bounded) {
        runs.push(...await summaries(records.slice(offset, offset + bounded)))
      }
      return { runs: runs.slice(0, bounded) }
    },

    "run/show": async ({ run }: { run: string }) => await trace.view(run) ?? refuse("run_not_found", `No run "${run}" was started here`),

    "run/again": async ({ run }: { run: string }) => {
      const found = await trace.rootOf(run) ?? refuse("run_not_found", `No run "${run}" was started here`)
      if (found.chain.length !== 1) refuse("not_a_root_run", "Run a script's root run again; its child runs start with it")
      const { revision, scriptId, skill } = found.record
      return launch(scriptId, revision, skill, false, (runId) => engine.startAgain(scriptId, revision, run, runId))
    },

    "run/cancel": async ({ run }: { run: string }) => {
      const found = await trace.rootOf(run) ?? refuse("run_not_found", `No run "${run}" was started here`)
      // Cancelling the root cancels its children; the engine owns that policy.
      await guarded(() => engine.cancel(found.record.scriptId, found.record.revision, found.record.runId))
      return { runId: found.record.runId, cancelRequested: true }
    },

    "run/retry": async ({ run, step }: { run: string; step: string }) => {
      const found = await trace.rootOf(run) ?? refuse("run_not_found", `No run "${run}" was started here`)
      if (found.chain.length !== 1) refuse("not_a_root_run", "Retry a script's root run; its child runs replay with it")
      const view = await trace.view(run)
      const target = view?.steps.find((entry) => entry.tag === step || entry.nodeId === step) ?? refuse("step_not_found", `Run "${run}" has no step "${step}"`)
      await recoverScript(found.record.scriptId)
      const runId = randomUUID()
      await admit(
        { ...found.record, runId, startedAt: new Date().toISOString(), retryOf: run },
        () => engine.retryFrom(found.record.scriptId, found.record.revision, run, target.nodeId, runId)
      )
      return { runId, retryOf: run, step: target.tag }
    },

    "script/skill/save": async (
      { name, description, instructions, script, revision }: { name: string; description: string; instructions: string; script: string; revision?: number }
    ) => {
      if (!skillName.test(name)) refuse("invalid_name", "A skill name is lower case letters, digits and dashes, starting with a letter")
      if (description.trim() === "") refuse("invalid_description", "A skill needs a description")
      const pinned = revision === undefined ? null : revisionOf(script, revision).revision
      latest(script)
      const saved = store.saveSkill(name, skillDocument(name, description, instructions, script, pinned), {
        description,
        scriptId: script,
        scriptRevision: pinned
      })
      return { name, revision: saved.revision, script, scriptRevision: pinned }
    },

    "script/skill/list": async () => ({
      skills: store.skills().map((skill) => {
        const head = skill.revisions.at(-1)!
        return { name: skill.name, description: head.description, revision: head.revision, script: head.scriptId, scriptRevision: head.scriptRevision }
      })
    }),

    "script/skill/open": async ({ name, revision }: { name: string; revision?: number }) => {
      const skill = store.skill(name) ?? refuse("skill_not_found", `No skill "${name}" is saved`)
      const head = revision === undefined ? skill.revisions.at(-1)! : skill.revisions.find((entry) => entry.revision === revision) ?? refuse("revision_not_found", `Skill "${name}" has no revision ${revision}`)
      return {
        name,
        revision: head.revision,
        description: head.description,
        script: head.scriptId,
        scriptRevision: head.scriptRevision,
        document: store.skillText(name, head.revision) ?? "",
        revisions: skill.revisions.map((entry) => ({ revision: entry.revision, savedAt: entry.savedAt, script: entry.scriptId, scriptRevision: entry.scriptRevision }))
      }
    },

    "script/skill/run": async ({ name, input, wait }: { name: string; input?: string; wait?: boolean }) => {
      const head = (store.skill(name) ?? refuse("skill_not_found", `No skill "${name}" is saved`)).revisions.at(-1)!
      return startRun(head.scriptId, revisionOf(head.scriptId, head.scriptRevision ?? undefined).revision, parseInput(input), wait ?? false, name)
    },

    "script/skill/remove": async ({ name }: { name: string }) => ({ name, removed: store.removeSkill(name) }),

    "ui/set": async ({ enabled }: { enabled: boolean }) => {
      const url = options.onUi === undefined ? null : await options.onUi(enabled)
      // Saved only once the switch took effect: a failed build keeps the previous setting.
      store.setConfig({ ...store.config(), ui: enabled })
      return { enabled, url }
    },

    doctor: async () => {
      const runs = await summaries(store.runs())
      const count = (status: string) => runs.filter((run) => run.status === status).length
      return {
        url: options.url?.() ?? null,
        dataDir: store.root,
        ui: store.config().ui,
        node: process.version,
        engine: "@smthrs/platform-node NodeRuntime.layerHost over SQLite",
        hostId: options.hostId,
        scripts: store.scripts().length,
        skills: store.skills().length,
        runs: { total: runs.length, running: runs.filter((run) => Engine.isLive(run.status)).length, completed: count("completed"), failed: count("failed"), cancelled: count("cancelled") },
        capabilityRules: 0,
        scriptImports: [...Source.allowedImports],
        isolation: "Scripts run in this process. Source checks and the host's capability guard narrow them; neither is a sandbox."
      }
    }
  }

  return {
    store,
    engine,
    commands,
    recover: async () => {
      let resumed = 0
      for (const scriptId of new Set(store.runs().map((record) => record.scriptId))) resumed += await recoverScript(scriptId)
      return resumed
    },
    close: async () => {
      try {
        await engine.close()
      } finally {
        store.close()
      }
    }
  }
}
