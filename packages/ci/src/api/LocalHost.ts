/**
 * The local factory (`Factory.open({ kind: "local", cwd })`): one line of the repository at `cwd`, kept entirely in
 * Smithers' own state directory, with the real adapters behind the command core.
 *
 * Attaching writes nothing into the checkout. The host fetches the checkout's history into a private bare
 * repository (reading the checkout, never writing it), folds it through `DeriveFlow` into the SQLite Layer 1
 * journal, and keeps Layer 2 (settings, requests, operations and events) in the `l2_*` tables beside it. The state
 * directory defaults to `$XDG_STATE_HOME/smithers-ci/factory/<checkout digest>` and is refused inside the checkout.
 *
 * Writes answer at once with an accepted operation; the work they leave runs in the background of the process, in
 * order, and `drain` (or `close`) waits for it.
 *
 * @since 1.0.0
 */

import * as Effect from "effect/Effect"
import { createHash } from "node:crypto"
import * as Fs from "node:fs"
import * as Os from "node:os"
import * as Path from "node:path"
import { git } from "../adapters/Git.ts"
import { openState } from "../adapters/State.ts"
import type { Decision as CoreDecision, Issuer, LineInit, State } from "../chain/index.ts"
import { initialState, lineageOf } from "../chain/index.ts"
import { applyEvent, loadLine } from "../execution/Line.ts"
import { DEFAULT_HISTORY } from "../factory/Attach.ts"
import { unsilence } from "../factory/CacheControl.ts"
import {
  type Dispatch,
  execute,
  type LineStore,
  type Principal,
  project,
  settleOperation
} from "../factory/Commands.ts"
import { Journal } from "../ports/index.ts"
import { connect, type FactoryClient, type Reply } from "./Client.ts"
import { noteIncident, noteSignals, noteSilences, silenceMetas } from "./LocalRecords.ts"
import { signingKeyOf } from "./LocalSigning.ts"
import { type LineRecord, type LocalStore, openLocalStore } from "./LocalStore.ts"
import { type DecisionRecord, viewOf } from "./LocalView.ts"
import type { JobContext, Progress } from "./LocalWork.ts"
import { type Method, method, type Scope, SCOPES } from "./Schema.ts"
import type { ErrorBody, Inputs, Issue, Operation } from "./Wire.ts"

/**
 * Options of a local factory.
 *
 * @category models
 * @since 1.0.0
 */
export interface LocalOptions {
  readonly kind: "local"
  /** A directory inside the checkout. */
  readonly cwd: string
  /** Where the line's records live; outside the checkout. */
  readonly stateDir?: string
  /** The repository and line identifiers; the checkout's directory name and branch by default. */
  readonly repo?: string
  readonly line?: string
  /** The grants this session holds; every grant by default (a person on their own machine). */
  readonly scopes?: ReadonlyArray<Scope>
  readonly principal?: string
  readonly clock?: () => number
  /** Where Smithers build is resolved from; this package's directory by default. */
  readonly buildFrom?: string
  /** The environment the state directory is resolved from and checks run with. */
  readonly environment?: Readonly<Record<string, string | undefined>>
}

/**
 * A local factory client.
 *
 * @category models
 * @since 1.0.0
 */
export type LocalClient = FactoryClient & {
  /** Wait for every background job this client started. */
  readonly drain: () => Promise<void>
  readonly stateDir: string
  readonly checkout: string
}

/**
 * The issuer the local host answers as.
 *
 * @category constants
 * @since 1.0.0
 */
export const LOCAL_ISSUER = "local-host"

const ISSUER: Issuer = {
  id: LOCAL_ISSUER,
  capabilities: [
    "inspect",
    "proposeTools",
    "analyze",
    "measure",
    "probe",
    "quarantineCache",
    "proposeCacheFix",
    "judgeBenignRecurrence",
    "acquire",
    "replace",
    "release",
    "proof"
  ]
}

const TERMINAL: ReadonlySet<Operation["state"]> = new Set(["done", "failed", "blocked", "unknown"])

const slug = (text: string, fallback: string): string => {
  const cleaned = text.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^[^A-Za-z0-9]+/, "").slice(0, 96)
  return cleaned.length > 0 ? cleaned : fallback
}

const errorBody = (code: ErrorBody["code"], message: string, remedy: string, request: string): ErrorBody => ({
  code,
  message,
  remedy,
  retryable: code === "unavailable",
  request,
  currentRev: null
})

/**
 * The default state directory of a checkout.
 *
 * @category state
 * @since 1.0.0
 * @throws {never}
 */
export const defaultStateDir = (
  checkout: string,
  environment: Readonly<Record<string, string | undefined>>
): string => {
  const base = environment["XDG_STATE_HOME"] ?? Path.join(environment["HOME"] ?? Os.homedir(), ".local", "state")
  const digest = createHash("sha256").update(checkout).digest("hex").slice(0, 16)
  return Path.join(base, "smithers-ci", "factory", digest)
}

/**
 * Whether `inner` is `outer` or inside it.
 *
 * @category state
 * @since 1.0.0
 * @throws {never}
 */
export const isInside = (outer: string, inner: string): boolean => {
  const relative = Path.relative(outer, inner)
  return relative === "" || (relative.split(Path.sep)[0] !== ".." && !Path.isAbsolute(relative))
}

/** The real path of `path`, resolving the symbolic links of its nearest existing ancestor; `path` need not exist. */
const realOf = (path: string): string => {
  const missing: Array<string> = []
  let current = Path.resolve(path)
  while (!Fs.existsSync(current)) {
    const parent = Path.dirname(current)
    if (parent === current) break
    missing.unshift(Path.basename(current))
    current = parent
  }
  return Path.join(Fs.realpathSync(current), ...missing)
}

const alive = (pid: number): boolean => {
  if (pid === process.pid) return true
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as { readonly code?: string }).code === "EPERM"
  }
}

const toStore = (record: LineRecord, view: LineStore["view"]): LineStore => ({
  settings: record.settings,
  view,
  log: record.log,
  requests: record.requests.map((r) => ({
    principal: r.principal,
    key: r.key,
    body: r.body,
    operation: r.operation.id,
    at: r.at
  })),
  operations: record.requests.map((r) => r.operation)
})

const fromStore = (record: LineRecord, store: LineStore): LineRecord => ({
  ...record,
  settings: store.settings,
  log: store.log,
  requests: store.requests.map((r) => ({
    principal: r.principal,
    key: r.key,
    body: r.body,
    at: r.at,
    operation: store.operations.find((o) => o.id === r.operation)!
  }))
})

/**
 * Open the local factory of the checkout at `options.cwd`.
 *
 * @category constructors
 * @since 1.0.0
 * @throws {Error} when `cwd` is not in a Git checkout or the state directory is inside it.
 */
export const open = async (options: LocalOptions): Promise<LocalClient> => {
  const environment = options.environment ?? process.env
  const clock = options.clock ?? Date.now
  const toplevel = await Effect.runPromise(git(["rev-parse", "--show-toplevel"], { cwd: options.cwd }))
  const checkout = Fs.realpathSync(toplevel)
  const branch = await Effect.runPromise(
    Effect.orElseSucceed(git(["symbolic-ref", "--short", "-q", "HEAD"], { cwd: checkout }), () => "")
  )
  const stateDir = Path.resolve(options.stateDir ?? defaultStateDir(checkout, environment))
  // Refused before anything is created: an invalid state directory never writes into the checkout.
  if (isInside(checkout, realOf(stateDir))) throw new Error("The state directory must be outside the checkout.")
  Fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  const repo = slug(options.repo ?? Path.basename(checkout), "repo")
  const line = slug(options.line ?? (branch || "main"), "main")
  const principal: Principal = { id: options.principal ?? "local", scopes: options.scopes ?? SCOPES }
  // A new line records its signing key by id, so the reducer verifies every proof before the safe head moves.
  const signer = await Effect.runPromise(
    Effect.mapError(signingKeyOf({ stateDir, issuer: LOCAL_ISSUER }), (reason) => new Error(reason))
  )
  const init: LineInit = {
    tenant: "local",
    repo,
    line,
    issuers: [ISSUER],
    signing: { required: true, keys: [{ issuer: signer.issuer, keyId: signer.keyId }] }
  }
  const lineage = lineageOf(init.tenant, repo, line)
  const l1 = await Effect.runPromise(openState(Path.join(stateDir, "l1")))
  const l2: LocalStore = openLocalStore(stateDir, repo, line, clock)
  const platform = `${process.platform}-${process.arch}`
  const base = {
    checkout,
    stateDir,
    init,
    lineage,
    l1,
    platform,
    issuer: LOCAL_ISSUER,
    buildFrom: options.buildFrom ?? Path.dirname(new URL(import.meta.url).pathname),
    environment: { PATH: String(environment["PATH"] ?? ""), HOME: stateDir },
    now: clock
  }

  // Status, settings and inspection read the journals without starting the build runtime.
  // Jobs run serially on this client and share one observation cache for its private Git tree.
  const loadWorker = async () => {
    const [{ makeLocalObservation }, { detectHostTools }, jobs] = await Promise.all([
      import("../adapters/Observation.ts"),
      import("../adapters/HostTools.ts"),
      import("./LocalWork.ts")
    ])
    // Keep this client's first successful inventory, including missing tools.
    // A defect must reach this job without preventing a later job from retrying.
    const discoverHostTools = await Effect.runPromise(
      detectHostTools(base.environment).pipe(
        Effect.cachedWithTTL((exit) => exit._tag === "Success" ? "Infinity" : 0)
      )
    )
    const observation = makeLocalObservation({
      gitDir: Path.join(stateDir, "git"),
      issuer: LOCAL_ISSUER,
      platform,
      discoverHostTools
    })
    const context: JobContext = { ...base, observation }
    return { jobs, context, discoverHostTools }
  }
  let worker: Awaited<ReturnType<typeof loadWorker>> | undefined
  const execution = async (runner: boolean) => {
    const { context, discoverHostTools, jobs } = worker ??= await loadWorker()
    if (!runner) return { context, jobs }
    const hostTools = await Effect.runPromise(discoverHostTools)
    return { context: { ...context, hostTools }, jobs }
  }

  const stateOf = (): State =>
    Effect.runSync(Effect.orElseSucceed(l1.journal.load(lineage), () => null)) ?? initialState(init)

  const decisionsOf = (record: LineRecord): ReadonlyMap<string, DecisionRecord> => {
    const times = new Map(record.facts.decided.map((d) => [d.oid, d]))
    const rows = l1.db.prepare("SELECT decision FROM l1_step WHERE lineage = ? AND decision IS NOT NULL ORDER BY seq")
      .all(lineage) as unknown as ReadonlyArray<{ readonly decision: string }>
    const decisions = new Map<string, DecisionRecord>()
    for (const row of rows) {
      const decision = JSON.parse(row.decision) as CoreDecision
      const time = times.get(decision.oid)
      decisions.set(decision.oid, {
        decision,
        at: time?.at ?? record.attachedAt ?? clock(),
        history: time?.history ?? true
      })
    }
    return decisions
  }

  const viewFor = (record: LineRecord, state: State = stateOf()) =>
    viewOf({
      state,
      decisions: decisionsOf(record),
      measurements: l2.measurements(),
      facts: record.facts,
      settings: record.settings,
      attachedAt: record.attachedAt,
      detached: record.detachedAt !== null,
      sync: record.facts.sync,
      blockers: record.facts.blockers,
      updatedAt: record.facts.updatedAt,
      now: clock()
    })

  /** Apply host facts and events to the line, then settle the operation if asked. */
  const advance = (
    change: (record: LineRecord) => LineRecord,
    events: (record: LineRecord, view: LineStore["view"]) => ReadonlyArray<{ type: string; data: object }>,
    settle?: { readonly id: string; readonly update: Parameters<typeof settleOperation>[2] }
  ): void =>
    l2.update((before) => {
      const state = stateOf()
      const now = clock()
      const facts = before.facts
      const changed = change({
        ...before,
        facts: {
          ...facts,
          updatedAt: now,
          incidents: noteIncident(facts, state, now),
          silences: noteSilences(facts, state, now),
          signals: noteSignals(facts, state, now)
        }
      })
      const view = viewFor(changed, state)
      const projected = project(toStore(changed, view), {}, events(changed, view), clock())
      let store = projected.ok ? projected.store : toStore(changed, view)
      if (settle !== undefined) store = settleOperation(store, settle.id, settle.update, clock()) ?? store
      return { record: fromStore(changed, store), result: undefined }
    })

  const progressFor = (operation: string, history: boolean): Progress => ({
    derived: (oid, done, total, boundary) =>
      advance(
        (record) => ({
          ...record,
          facts: {
            ...record.facts,
            sync: { done, total, boundary: boundary ?? record.facts.sync.boundary, gap: total - done },
            decided: [...record.facts.decided.filter((d) => d.oid !== oid), { oid, at: clock(), history }]
          }
        }),
        (_record, view) => {
          const revision = view.revisions.find((r) => r.oid === oid)
          return [
            { type: "sync.progress", data: { done, total, gap: total - done } },
            ...(revision === undefined
              ? []
              : [{ type: "head.unsafe", data: { oid, decision: revision.originalDecision } }])
          ]
        }
      ),
    blockers: (blockers: ReadonlyArray<Issue>) =>
      advance((record) => ({ ...record, facts: { ...record.facts, blockers } }), () => []),
    verified: (proof) => advance((record) => record, () => [{ type: "head.safe", data: proof }]),
    measured: (measurement) => {
      l2.measured(measurement)
      advance((record) => record, () => [])
    },
    settle: (update) =>
      advance(
        (record) =>
          TERMINAL.has(update.state ?? "running")
            ? {
              ...record,
              facts: { ...record.facts, jobs: record.facts.jobs.filter((j) => j.operation !== operation) }
            }
            : record,
        () => [],
        { id: operation, update }
      )
  })

  // A job whose process ended before it settled (a crash, a kill) is unknown, never left accepted or running.
  const orphans = l2.read().facts.jobs.filter((job) => !alive(job.pid))
  for (const orphan of orphans) {
    progressFor(orphan.operation, false).settle({
      state: "unknown",
      issue: {
        code: "interrupted",
        message: "The process running this operation ended before it finished.",
        remedy: "Run it again."
      }
    })
  }

  let work: Promise<void> = Promise.resolve()
  let runs = 0
  const schedule = (dispatch: Dispatch): void => {
    const progress = progressFor(dispatch.operation, dispatch.method === "attach")
    const job = async (): Promise<void> => {
      progress.settle({ state: "running" })
      const input = dispatch.input as Inputs[Method] & {
        readonly history?: "all" | number
        readonly cold?: boolean
        readonly speculative?: boolean
        readonly oid?: string
        readonly silenceId?: string
        readonly reason?: string
        readonly id?: string
      }
      switch (dispatch.method) {
        case "attach":
        case "sync": {
          const { context, jobs } = await execution(false)
          const history = dispatch.method === "attach" ? input.history ?? DEFAULT_HISTORY : "all"
          return Effect.runPromise(jobs.syncLine(context, history, progress))
        }
        case "verify": {
          const { context, jobs } = await execution(true)
          return Effect.runPromise(
            jobs.verifyLine(context, {
              run: ++runs,
              oid: input.oid ?? null,
              cold: input.cold === true,
              speculative: input.speculative === true
            }, progress)
          )
        }
        case "retryRepair": {
          const { context, jobs } = await execution(true)
          return Effect.runPromise(jobs.repairLine(context, input.id ?? "", progress))
        }
        case "unsilenceCache":
          return unsilenceJob(input.silenceId ?? "", input.reason ?? "unsilenced_manual", progress)
        case "detach":
          advance((record) => ({ ...record, detachedAt: clock() }), () => [])
          return progress.settle({ state: "done" })
        default:
          return progress.settle({
            state: "blocked",
            issue: {
              code: "unsupported_locally",
              message: "The local host has no merge queue.",
              remedy: "Use Smithers Cloud."
            }
          })
      }
    }
    // A job that throws still settles: its operation never stays running in a live process.
    work = work.then(job).catch((error: unknown) =>
      progress.settle({
        state: "failed",
        issue: { code: "job_failed", message: String(error).slice(0, 512), remedy: "Retry." }
      })
    )
  }

  const unsilenceJob = async (silenceId: string, reason: string, progress: Progress): Promise<void> => {
    const state = stateOf()
    const record = l2.read()
    const ended = unsilence(principal.scopes, silenceMetas(record.facts, state, clock()), { silenceId, reason })
    if (!ended.ok) {
      return progress.settle({
        state: ended.code === "denied" ? "blocked" : "failed",
        issue: { code: ended.code, message: "No active silence has that id.", remedy: "Run smithers-ci cache." }
      })
    }
    for (const event of ended.ended.events) {
      await Effect.runPromise(
        Effect.provideService(
          Effect.flatMap(loadLine(lineage), (latest) => applyEvent(latest, event)),
          Journal,
          l1.journal
        )
      )
    }
    const metas = new Map(ended.ended.metas.map((meta) => [meta.id, meta]))
    advance((line) => ({
      ...line,
      facts: {
        ...line.facts,
        silences: noteSilences(line.facts, stateOf(), clock()).map((entry) => ({
          ...entry,
          meta: metas.get(entry.meta.id) ?? entry.meta
        }))
      }
    }), () => [])
    progress.settle({ state: "done" })
  }

  let closed = false
  let requests = 0
  let waiters: Array<() => void> = []
  const wake = () => {
    const woken = waiters
    waiters = []
    for (const resolve of woken) resolve()
  }

  const call = async (name: Method, input: unknown): Promise<Reply> => {
    const request = `req_${++requests}`
    if (closed) {
      return { ok: false, error: errorBody("unavailable", "The client is closed.", "Open it again.", request) }
    }
    const dispatched: Array<Dispatch> = []
    const reply = l2.update((record): { record: LineRecord; result: Reply } => {
      const refused = name === "attach"
        ? null
        : record.attachedAt === null
        ? "This repository is not attached."
        : record.detachedAt !== null && method(name).scope !== "read"
        ? "This repository is detached."
        : null
      if (refused !== null) {
        return {
          record,
          result: { ok: false, error: errorBody("missing", refused, "Run smithers-ci attach.", request) }
        }
      }
      const result = execute(toStore(record, viewFor(record)), principal, name, input, clock(), request)
      if (!result.outcome.ok) return { record, result: result.outcome }
      if (result.dispatch !== null) dispatched.push(result.dispatch)
      const reattached = name === "attach" && !result.outcome.replayed
      const jobs = result.dispatch === null
        ? record.facts.jobs
        : [...record.facts.jobs, { operation: result.dispatch.operation, pid: process.pid }]
      const next = fromStore(
        {
          ...(reattached ? { ...record, attachedAt: record.attachedAt ?? clock(), detachedAt: null } : record),
          facts: { ...record.facts, jobs }
        },
        result.store
      )
      return { record: next, result: { ok: true, value: result.outcome.value } }
    })
    for (const dispatch of dispatched) schedule(dispatch)
    wake()
    return reply
  }

  const drain = async (): Promise<void> => {
    let current: Promise<void>
    do {
      current = work
      await current
    } while (current !== work)
    wake()
  }

  const client = connect({
    call,
    wait: (seq) =>
      closed
        ? Promise.resolve(false)
        : l2.read().log.seq > seq
        ? Promise.resolve(true)
        : new Promise<boolean>((resolve) => {
          waiters.push(() => resolve(!closed))
          // Another process may append; look again shortly.
          setTimeout(() => resolve(!closed), 500).unref()
        }),
    close: async () => {
      await drain()
      closed = true
      wake()
      l2.close()
      l1.close()
    }
  })
  return { ...client, drain, stateDir, checkout }
}
