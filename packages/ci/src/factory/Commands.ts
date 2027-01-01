/**
 * The command core behind all 20 methods, for every client: grant checks, idempotent writes, optimistic
 * concurrency, durable operations, the read model and the event log.
 *
 * A write carries an idempotency `key` and the line revision it read. The same `(principal, line, key)` with the
 * same canonical body replays the original operation for 30 days, checked before the revision, so a retry after
 * the line moved still resolves; the same key with a different body is a conflict; a fresh key against a moved
 * revision is stale and reports the current one. An operation whose transport outcome was lost is recovered with
 * `operation({ key })`.
 *
 * Reads come from a read model that hosts keep current with `project`, which updates the model and appends the
 * matching events in one step, so a read and a watch never disagree.
 *
 * @since 1.0.0
 */

import { type Method, method, type Scope } from "../api/Schema.ts"
import { decodeBody, decodeInput, decodeOutput } from "../api/SemanticDecode.ts"
import type {
  CacheSignal,
  CacheSilence,
  ErrorBody,
  ErrorCode,
  Event,
  Inputs,
  Item,
  Operation,
  Outputs,
  Page,
  Repair,
  Revision,
  Status
} from "../api/Wire.ts"
import { canonicalDigest } from "../chain/Math.ts"
import { after, append, emptyLog, type EventLog, prune } from "./Events.ts"
import { applyPatch, publicSettings, setHint, type SettingsRecord } from "./Preferences.ts"
import { DAY_MS } from "./Time.ts"

/**
 * How long an idempotency key replays its operation.
 *
 * @category constants
 * @since 1.0.0
 */
export const IDEMPOTENCY_TTL_MS = 30 * DAY_MS

/**
 * Who is calling, with the grants their session holds.
 *
 * @category models
 * @since 1.0.0
 */
export interface Principal {
  readonly id: string
  readonly scopes: ReadonlyArray<Scope>
}

/**
 * The read model of a line.
 *
 * @category models
 * @since 1.0.0
 */
export interface View {
  /** The status without the caller-specific `scopes`, `rev` and `seq`. */
  readonly status: Omit<Status, "scopes" | "rev" | "seq">
  readonly revisions: ReadonlyArray<Revision>
  readonly queue: ReadonlyArray<Item>
  readonly repairs: ReadonlyArray<Repair>
  readonly signals: ReadonlyArray<CacheSignal>
  readonly silences: ReadonlyArray<CacheSilence>
}

interface RequestRecord {
  readonly principal: string
  readonly key: string
  readonly body: string
  readonly operation: string
  readonly at: number
}

/**
 * Everything the command core keeps for one line.
 *
 * @category models
 * @since 1.0.0
 */
export interface LineStore {
  readonly settings: SettingsRecord
  readonly view: View
  readonly log: EventLog
  readonly requests: ReadonlyArray<RequestRecord>
  readonly operations: ReadonlyArray<Operation>
}

/**
 * A new store.
 *
 * @category constructors
 * @since 1.0.0
 * @throws {never}
 */
export const openStore = (settings: SettingsRecord, view: View): LineStore => ({
  settings,
  view,
  log: emptyLog(),
  requests: [],
  operations: []
})

/**
 * Work a write leaves for the host: a Layer 1 or execution step to run under the operation's id.
 *
 * @category models
 * @since 1.0.0
 */
export interface Dispatch {
  readonly operation: string
  readonly method: Method
  readonly input: Inputs[Method]
}

/**
 * The result of one call.
 *
 * @category models
 * @since 1.0.0
 */
export type Outcome<M extends Method> =
  | { readonly ok: true; readonly value: Outputs[M]; readonly replayed: boolean }
  | { readonly ok: false; readonly error: ErrorBody }

const REMEDIES: Readonly<Record<ErrorCode, string>> = {
  invalid: "Fix the request and send it again.",
  unauthenticated: "Sign in and retry.",
  denied: "Ask an owner for the grant this needs.",
  missing: "Check the identifier and retry.",
  conflict: "Use a new key for a different request.",
  stale: "Refresh status and retry with a new key.",
  expired: "Read a fresh snapshot and follow events from its sequence.",
  unsupported: "Use a supported option.",
  locked: "Wait for the repair to finish.",
  limited: "Wait and retry.",
  unavailable: "Retry later.",
  incomplete: "Wait for the missing evidence.",
  failed: "Inspect the failure.",
  unknown: "Look the request up by its key."
}

/**
 * A domain error body.
 *
 * @category errors
 * @since 1.0.0
 * @throws {never}
 */
export const failure = (
  code: ErrorCode,
  message: string,
  request: string,
  currentRev: number | null = null
): ErrorBody => ({
  code,
  message,
  remedy: REMEDIES[code],
  retryable: code === "limited" || code === "unavailable" || code === "unknown",
  request,
  currentRev
})

const CURSOR = /^o(\d{1,9})$/

const paged = <A>(items: ReadonlyArray<A>, cursor: string | undefined, limit: number | undefined, asOf: number) => {
  const match = cursor === undefined ? ["o0", "0"] : CURSOR.exec(cursor)
  if (match === null) return null
  const from = Number(match[1])
  const size = limit ?? 100
  const end = from + size
  return { items: items.slice(from, end), next: end < items.length ? `o${end}` : null, asOf } satisfies Page<A>
}

/**
 * Update the read model and append the events that describe the change, together. Each event is decoded first; a
 * change with any invalid event is refused whole.
 *
 * @category projections
 * @since 1.0.0
 * @throws {never}
 */
export const project = (
  store: LineStore,
  change: Partial<View>,
  events: ReadonlyArray<{ readonly type: string; readonly data: object }>,
  at: number
): { readonly ok: true; readonly store: LineStore; readonly events: ReadonlyArray<Event> } | {
  readonly ok: false
  readonly type: string
} => {
  const view = { ...store.view, ...change }
  let log = prune(store.log, at)
  const appended: Array<Event> = []
  for (const { type, data } of events) {
    const next = append(log, sourceOf(store, view), type, data, at)
    if (!decodeBody("Event", next.event).ok) return { ok: false, type }
    log = next.log
    appended.push(next.event)
  }
  return { ok: true, store: { ...store, view, log }, events: appended }
}

const sourceOf = (store: LineStore, view: View = store.view) => ({
  repo: view.status.repo,
  line: view.status.line,
  rev: store.settings.rev,
  epoch: view.status.epoch
})

/**
 * The id of the next operation of a line: `op_`, the first 8 hex digits of the line's digest, and its count. Lines
 * that share a host and its tables never share an id, and the id stays a pure function of the store.
 */
const operationId = (store: LineStore): string =>
  `op_${canonicalDigest(["operation", store.view.status.repo, store.view.status.line]).slice(0, 8)}_${
    store.operations.length + 1
  }`

const read = (
  store: LineStore,
  principal: Principal,
  name: Method,
  input: Inputs[Method],
  request: string
): unknown => {
  const view = store.view
  const asOf = store.log.seq
  const bad = failure("invalid", "The cursor is not valid.", request)
  const missing = failure("missing", "Not found.", request)
  const page = <A>(items: ReadonlyArray<A>, cursor?: string, limit?: number) => paged(items, cursor, limit, asOf) ?? bad
  const typed = input as { readonly after?: string; readonly limit?: number }
  switch (name) {
    case "status":
      return { ...view.status, scopes: principal.scopes, rev: store.settings.rev, seq: asOf }
    case "settings":
      return publicSettings(store.settings)
    case "inspect": {
      const args = typed as Inputs["inspect"]
      const revision = view.revisions.find((r) => r.oid === args.oid && (args.epoch ?? r.epoch) === r.epoch)
      if (revision === undefined) return missing
      const checks = paged(revision.checks.items, args.after, args.limit, asOf)
      return (checks === null ? bad : { ...revision, checks })
    }
    case "queue":
      return page(view.queue, typed.after, typed.limit)
    case "repairs":
      return page(view.repairs, typed.after, typed.limit)
    case "repair": {
      const args = typed as Inputs["repair"]
      const found = view.repairs.find((r) => r.id === args.id)
      if (found === undefined) return missing
      const probes = paged(found.probes.items, args.probesAfter, args.limit, asOf)
      const moves = paged(found.moves.items, args.movesAfter, args.limit, asOf)
      return (probes === null || moves === null ? bad : { ...found, probes, moves })
    }
    case "cacheSignals": {
      const args = typed as Inputs["cacheSignals"]
      const chosen = view.signals.filter((s) =>
        (args.source ?? s.source) === s.source && (args.severity ?? s.severity) === s.severity
      )
      return page(chosen, args.after, args.limit)
    }
    case "cacheSilences": {
      const args = typed as Inputs["cacheSilences"]
      return page(
        view.silences.filter((s) => args.activeOnly !== true || s.status === "active"),
        args.after,
        args.limit
      )
    }
    case "operation": {
      const args = typed as { readonly id?: string; readonly key?: string }
      const id = args.id ??
        store.requests.find((r) => r.principal === principal.id && r.key === args.key)?.operation
      return store.operations.find((o) => o.id === id) ?? missing
    }
    default: {
      const args = input as Inputs["events"]
      const result = after(store.log, args.after ?? 0, args.limit ?? 100)
      if (!result.ok) {
        return failure("expired", `Events up to ${result.floor} are no longer kept.`, request)
      }
      return { items: result.items, next: result.next, more: result.more }
    }
  }
}

const isError = (value: unknown): value is ErrorBody =>
  value !== null && typeof value === "object" && "remedy" in value && "retryable" in value

type Written = {
  readonly settings: SettingsRecord
  readonly view: View
  readonly state: Operation["state"]
  readonly events: ReadonlyArray<{ readonly type: string; readonly data: object }>
  readonly dispatch: boolean
}

const write = (store: LineStore, name: Method, input: Inputs[Method], request: string): ErrorBody | Written => {
  const args = input as { readonly [key: string]: unknown } & { readonly rev: number }
  const settled = (settings: SettingsRecord): Written => ({
    settings,
    view: store.view,
    state: "done",
    events: [{ type: "settings.changed", data: publicSettings(settings) }],
    dispatch: false
  })
  if (name === "configure" || name === "hint") {
    const result = name === "configure"
      ? applyPatch(store.settings, args["patch"], args.rev)
      : setHint(store.settings, args["text"] as string | null, args.rev)
    return result.ok ? settled(result.record) : failure("invalid", "The request is not valid.", request)
  }
  if (name === "unsilenceCache") {
    const id = args["silenceId"]
    const silence = store.view.silences.find((s) => s.id === id && s.status === "active")
    if (silence === undefined) return failure("missing", "No active silence has that id.", request)
    return {
      settings: store.settings,
      view: {
        ...store.view,
        silences: store.view.silences.map((s) => (s === silence ? { ...s, status: "unsilenced_manual" as const } : s))
      },
      state: "done",
      events: [{ type: "cache.silence.invalidated", data: { silenceId: silence.id, reason: "unsilenced_manual" } }],
      dispatch: true
    }
  }
  return { settings: store.settings, view: store.view, state: "accepted", events: [], dispatch: true }
}

/**
 * Run one method for `principal` at `at`. Returns the new store, the outcome and any work left for the host.
 *
 * @category commands
 * @since 1.0.0
 * @throws {never}
 */
export const execute = <M extends Method>(
  store: LineStore,
  principal: Principal,
  name: M,
  raw: unknown,
  at: number,
  request: string
): { readonly store: LineStore; readonly outcome: Outcome<M>; readonly dispatch: Dispatch | null } => {
  const refuse = (error: ErrorBody) => ({ store, outcome: { ok: false as const, error }, dispatch: null })
  const decoded = decodeInput(name, raw)
  if (!decoded.ok) return refuse(failure("invalid", `Invalid ${decoded.issues[0]!.path}`, request))
  const spec = method(name)
  if (!principal.scopes.includes(spec.scope)) {
    return refuse(failure("denied", `This needs the ${spec.scope} grant.`, request))
  }
  if (spec.scope === "read") {
    const value = read(store, principal, name, decoded.value, request)
    if (isError(value)) return refuse(value)
    const checked = decodeOutput(name, value)
    if (!checked.ok) return refuse(failure("unknown", "The line could not be shown.", request))
    return { store, outcome: { ok: true, value: checked.value, replayed: false }, dispatch: null }
  }
  const input = decoded.value as Inputs[M] & { readonly key: string; readonly rev: number }
  const body = canonicalDigest([name, input])
  const live = store.requests.filter((r) => at - r.at < IDEMPOTENCY_TTL_MS)
  const prior = live.find((r) => r.principal === principal.id && r.key === input.key)
  if (prior !== undefined) {
    if (prior.body !== body) return refuse(failure("conflict", "This key was used for a different request.", request))
    const operation = store.operations.find((o) => o.id === prior.operation)!
    return { store, outcome: { ok: true, value: operation as Outputs[M], replayed: true }, dispatch: null }
  }
  if (input.rev !== store.settings.rev) {
    return refuse(
      failure("stale", `The line advanced to revision ${store.settings.rev}.`, request, store.settings.rev)
    )
  }
  const fields = input as { readonly oid?: string; readonly id?: string }
  const done = write(store, name, input, request)
  if (isError(done)) return refuse(done)
  const id = operationId(store)
  const draft: Operation = {
    id,
    key: input.key,
    rev: done.settings.rev,
    seq: 0,
    oid: fields.oid ?? null,
    state: done.state,
    issue: null,
    proof: null,
    repair: name === "retryRepair" ? String(fields.id) : null
  }
  const operation: Operation = { ...draft, seq: store.log.seq + done.events.length + 1 }
  const base: LineStore = {
    ...store,
    settings: done.settings,
    requests: [...live, { principal: principal.id, key: input.key, body, operation: id, at }],
    operations: [...store.operations, operation]
  }
  const projected = project(
    base,
    { ...done.view },
    [...done.events, { type: "operation.changed", data: operation }],
    at
  )
  if (!projected.ok) return refuse(failure("unknown", "The change could not be recorded.", request))
  return {
    store: projected.store,
    outcome: { ok: true, value: operation as Outputs[M], replayed: false },
    dispatch: done.dispatch ? { operation: id, method: name, input } : null
  }
}

/**
 * Record the progress or end of an operation and announce it.
 *
 * @category commands
 * @since 1.0.0
 * @throws {never}
 */
export const settleOperation = (
  store: LineStore,
  id: string,
  update: Partial<Pick<Operation, "state" | "issue" | "proof" | "repair" | "oid">>,
  at: number
): LineStore | null => {
  const current = store.operations.find((o) => o.id === id)
  if (current === undefined) return null
  const operation: Operation = { ...current, ...update, seq: store.log.seq + 1 }
  const projected = project(
    { ...store, operations: store.operations.map((o) => (o.id === id ? operation : o)) },
    {},
    [{ type: "operation.changed", data: operation }],
    at
  )
  return projected.ok ? projected.store : null
}
