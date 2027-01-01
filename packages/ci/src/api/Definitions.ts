/**
 * The named definitions of the Layer 2 wire contract and the builders that write them. Tagged unions make every known
 * schema-valid lie unrepresentable: a cold proof with reused results, an unrun decision without an approved group, a
 * held group on `commit.unrun`, an unfinished `verification.finished`, a soundness break labelled non-catastrophic and
 * a silence rule naming a catastrophic kind.
 *
 * @since 1.0.0
 */

/**
 * A JSON Schema fragment.
 *
 * @category schemas
 * @since 1.0.0
 */
export type JsonSchema = { readonly [key: string]: unknown }

/**
 * A closed JSON Schema object.
 *
 * @category schemas
 * @since 1.0.0
 */
export type ObjectSchema = {
  readonly type: "object"
  readonly additionalProperties: false
  readonly properties: Readonly<Record<string, JsonSchema>>
  readonly required: ReadonlyArray<string>
  readonly minProperties?: number
  readonly maxProperties?: number
}

const ref = (name: string): JsonSchema => ({ $ref: `#/$defs/${name}` })

const obj = (props: Readonly<Record<string, JsonSchema>>): ObjectSchema => ({
  type: "object",
  additionalProperties: false,
  properties: Object.fromEntries(Object.entries(props).map(([key, value]) => [key.replace(/\?$/, ""), value])),
  required: Object.keys(props).filter((key) => !key.endsWith("?"))
})

const str = (maxLength: number, pattern?: string): JsonSchema => ({
  type: "string",
  minLength: 1,
  maxLength,
  ...(pattern === undefined ? {} : { pattern })
})
const int = (minimum = 0, maximum = Number.MAX_SAFE_INTEGER): JsonSchema => ({ type: "integer", minimum, maximum })
const one = (...values: ReadonlyArray<string | number | boolean>): JsonSchema => ({ enum: values })
const array = (items: JsonSchema, maxItems = 100): JsonSchema => ({ type: "array", items, maxItems })
const union = (...oneOf: ReadonlyArray<JsonSchema>): JsonSchema => ({ oneOf })
const maybe = (schema: JsonSchema): JsonSchema => union(schema, { type: "null" })

const bool: JsonSchema = { type: "boolean" }
const n = int()
const pos = int(1)
const txt = str(512)
const id = str(96, "^[A-Za-z0-9][A-Za-z0-9_-]*$")
const oid = str(64, "^(?:[0-9a-f]{40}|[0-9a-f]{64})$")
const hash = str(64, "^[0-9a-f]{64}$")
const time: JsonSchema = { ...str(24, "^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]{12}Z$"), format: "date-time" }
const cursor = str(256, "^[A-Za-z0-9_-]+$")
const empty = obj({})
const page = obj({ "after?": cursor, "limit?": int(1, 100) })
const paged = (item: JsonSchema): ObjectSchema => obj({ items: array(item), next: maybe(cursor), asOf: n })
const write = { key: id, rev: n }
const terminalResult = one("verified", "failed", "blocked", "cancelled", "superseded")
const result = one("not_requested", "pending", "running", "verified", "failed", "blocked", "cancelled", "superseded")
const issue = obj({ code: id, message: txt, remedy: txt })
const cacheSource = one("classifier", "strict_bazel")
const nonCatastrophicKind = one(
  "unexpected_cache_miss",
  "over_invalidation",
  "classifier_over_execution",
  "unnecessary_recompute",
  "recurring_benign_hit",
  "recurring_benign_miss"
)
const repairPhase = one("probing", "locking", "locked", "rewriting", "checking", "blocked", "resolved")

/**
 * The six grants, from least to most authority over a line.
 *
 * @category grants
 * @since 1.0.0
 */
export const SCOPES = ["read", "attach", "run", "queue", "manage", "repair"] as const

/**
 * One grant.
 *
 * @category grants
 * @since 1.0.0
 */
export type Scope = (typeof SCOPES)[number]

const scope = one(...SCOPES)

const settings = {
  confidenceBps: int(9000, 10000),
  budgetMinutes: maybe(int(1, 100000)),
  throughput: one("individual", "balanced", "throughput"),
  ultra: one("auto", "off"),
  coldHours: int(1, 168),
  settlement: one("safe", "paused"),
  context: bool
}

const defs: Record<string, JsonSchema> = {}

defs["Settings"] = obj({ ...settings, hasHint: bool, rev: n })
defs["Patch"] = {
  ...obj(Object.fromEntries(Object.entries(settings).map(([key, value]) => [`${key}?`, value]))),
  minProperties: 1
}
defs["Counts"] = obj({ required: n, passedFresh: n, reused: n, failed: n, incomplete: n })
defs["ColdCounts"] = obj({ required: pos, passedFresh: pos, reused: one(0), failed: one(0), incomplete: one(0) })
defs["WarmCounts"] = obj({ required: pos, passedFresh: n, reused: n, failed: one(0), incomplete: one(0) })
defs["Proof"] = union(
  obj({ id, oid, epoch: n, plan: hash, verifiedAt: time, cold: one(true), counts: ref("ColdCounts") }),
  obj({ id, oid, epoch: n, plan: hash, verifiedAt: time, cold: one(false), counts: ref("WarmCounts") })
)
defs["Provider"] = obj({
  state: one("local", "observing", "waiting", "sending", "settled", "paused", "unknown", "contested"),
  actual: maybe(oid),
  target: maybe(oid),
  observedAt: maybe(time),
  reason: maybe(txt)
})
defs["Pace"] = obj({
  state: one("off", "idle", "active", "ineligible", "unavailable"),
  reason: txt,
  usedMs: n,
  reservedMs: n,
  budgetMinutes: maybe(pos),
  ready: n,
  confidenceBps: int(9000, 10000),
  effectiveBps: int(9000, 10000),
  support: n,
  supportRequired: n,
  model: maybe(hash),
  nextAudit: maybe(time)
})
defs["CacheHealth"] = obj({
  bazelHitRateBps: maybe(int(0, 10000)),
  catastrophic24h: n,
  agentFixes24h: n,
  activeSilences: n,
  pendingInvestigations: n
})
defs["Status"] = obj({
  version: one(1),
  repo: id,
  line: id,
  rev: n,
  seq: n,
  epoch: n,
  scopes: array(scope, 6),
  phase: one("empty", "syncing", "live", "offline", "repairing", "blocked", "detached"),
  sync: obj({ done: n, total: maybe(n), boundary: maybe(oid), gap: n }),
  unsafeHead: maybe(oid),
  safeHead: maybe(ref("Proof")),
  github: ref("Provider"),
  lock: maybe(obj({ repair: id, held: n, since: time })),
  pace: ref("Pace"),
  cacheHealth: ref("CacheHealth"),
  blockers: array(issue),
  updatedAt: time
})
defs["ApprovedGroup"] = obj({
  id,
  tip: oid,
  at: time,
  width: int(2, 8),
  depth: pos,
  upperRiskPpm: int(0, 1000000),
  review: one("allow"),
  reason: txt,
  estimatedMs: n,
  model: hash
})
const decisionBase = { id, stepId: id, epoch: n, at: time }
defs["Decision"] = union(
  obj({ ...decisionBase, kind: one("unrun_ultra"), group: ref("ApprovedGroup"), model: hash, why: txt }),
  obj({ ...decisionBase, kind: one("early_dispatched"), selected: pos, total: pos, model: hash, why: txt }),
  obj({
    ...decisionBase,
    kind: one("full_only"),
    reason: one("ordinary", "protected", "calibration_learning", "drift_fail_open", "unavailable", "history", "held"),
    model: maybe(hash),
    why: txt
  }),
  obj({
    ...decisionBase,
    kind: one("abstained"),
    reason: one("missing_diff", "missing_signals", "corrupt_model", "blocked"),
    model: maybe(hash),
    why: txt
  })
)
defs["Item"] = obj({
  pr: pos,
  source: oid,
  commits: array(oid, 100),
  tip: maybe(oid),
  position: pos,
  state: one("ready", "held", "integrated", "withdrawn", "replaced", "settled", "conflict"),
  decision: maybe(ref("Decision")),
  verification: result,
  replacement: maybe(oid)
})
const evidence = one("fresh", "confined", "observed", "none")
defs["Attempt"] = obj({
  id,
  at: time,
  cold: bool,
  status: one("pass", "fail", "infra", "cancelled", "trapped"),
  durationMs: n,
  evidence,
  output: maybe(hash),
  failure: maybe(txt)
})
defs["Check"] = obj({
  id,
  job: str(256),
  matrix: {
    type: "object",
    maxProperties: 32,
    additionalProperties: union(str(256), { type: "number" }, bool, { type: "null" })
  },
  unit: str(256),
  status: one("pending", "running", "passed_fresh", "reused", "failed", "skipped", "cancelled", "blocked", "flaky"),
  reason: txt,
  durationMs: maybe(n),
  output: maybe(hash),
  source: maybe(str(256)),
  evidence,
  attempts: array(ref("Attempt"), 32)
})
defs["Revision"] = obj({
  oid,
  epoch: n,
  stepId: id,
  parents: array(oid, 64),
  originalDecision: ref("Decision"),
  verification: result,
  proof: maybe(ref("Proof")),
  includedIn: maybe(oid),
  counts: ref("Counts"),
  checks: paged(ref("Check")),
  blockers: array(issue),
  repair: maybe(id),
  replacement: maybe(oid),
  reproduceCmd: txt
})
defs["Probe"] = obj({
  oid,
  at: time,
  originallyUnrun: bool,
  outcome: one("good", "bad", "inconclusive", "conflict"),
  failure: maybe(hash)
})
defs["Move"] = obj({ old: oid, new: maybe(oid), action: one("keep", "drop", "rebase", "hold", "duplicate") })
defs["Trap"] = obj({ assumption: id, oid, attempt: id, location: str(256), kind: id, invalidated: n, at: time })
defs["Repair"] = obj({
  id,
  epoch: n,
  trigger: one("guard", "failure", "audit", "cache_catastrophic", "sync", "queue"),
  phase: repairPhase,
  base: maybe(oid),
  oldTip: oid,
  newTip: maybe(oid),
  firstBad: maybe(oid),
  retained: bool,
  held: n,
  trap: maybe(ref("Trap")),
  reason: txt,
  probes: paged(ref("Probe")),
  moves: paged(ref("Move"))
})
const signalBase = { id, at: time, epoch: n, oid, decisionId: id, source: cacheSource }
defs["CacheSignal"] = union(
  obj({
    ...signalBase,
    severity: one("catastrophic"),
    kind: one("false_hit_soundness_break", "false_omission_soundness_break", "cas_integrity_mismatch"),
    target: str(256),
    causeFingerprint: hash,
    detail: txt,
    repairId: id,
    quarantinedKeys: array(hash, 32)
  }),
  obj({
    ...signalBase,
    severity: one("non_catastrophic"),
    kind: nonCatastrophicKind,
    target: str(256),
    causeFingerprint: hash,
    detail: txt,
    notReusedReason: maybe(txt),
    disposition: one(
      "pending_investigation",
      "agent_fix_applied",
      "agent_fix_rejected",
      "silenced_by_model",
      "open_blocker"
    ),
    silenceId: maybe(id),
    fixSummary: maybe(txt)
  })
)
defs["CacheSilence"] = obj({
  id,
  source: cacheSource,
  allowedSeverity: one("non_catastrophic"),
  kind: nonCatastrophicKind,
  targetPattern: str(256),
  causeFingerprint: hash,
  obligationScope: hash,
  rationale: txt,
  model: hash,
  distinctCommitsAtSilence: int(2, 100000),
  suppressedInvestigations: n,
  silencedAtOid: oid,
  silencedAt: time,
  lastSeenAt: time,
  scopeDigest: hash,
  expiresAt: maybe(time),
  status: one("active", "invalidated_scope_change", "expired", "unsilenced_manual")
})
defs["Operation"] = obj({
  id,
  key: id,
  rev: n,
  seq: n,
  oid: maybe(oid),
  state: one("accepted", "running", "done", "failed", "blocked", "unknown"),
  issue: maybe(issue),
  proof: maybe(ref("Proof")),
  repair: maybe(id)
})

/**
 * Every domain error code, in HTTP status order.
 *
 * @category errors
 * @since 1.0.0
 */
export const ERROR_CODES = [
  "invalid",
  "unauthenticated",
  "denied",
  "missing",
  "conflict",
  "stale",
  "expired",
  "unsupported",
  "locked",
  "limited",
  "unavailable",
  "incomplete",
  "failed",
  "unknown"
] as const

defs["Error"] = obj({
  code: one(...ERROR_CODES),
  message: txt,
  remedy: txt,
  retryable: bool,
  request: id,
  currentRev: maybe(n)
})

const events: Readonly<Record<string, JsonSchema>> = {
  "sync.progress": obj({ done: n, total: maybe(n), gap: n }),
  "head.unsafe": obj({ oid, decision: ref("Decision") }),
  "queue.changed": ref("Item"),
  "commit.unrun": obj({ oid, pr: pos, decisionId: id, group: ref("ApprovedGroup") }),
  "verification.progress": obj({ oid, counts: ref("Counts") }),
  "verification.finished": obj({ oid, state: terminalResult, counts: ref("Counts"), issue: maybe(issue) }),
  "guard.trapped": ref("Trap"),
  "cache.catastrophic.reorg": obj({ signalId: id, source: cacheSource, repairId: id, oid }),
  "cache.miss.agent_triggered": obj({
    signalId: id,
    source: cacheSource,
    target: str(256),
    disposition: one("pending_investigation", "agent_fix_applied", "agent_fix_rejected")
  }),
  "cache.pattern.silenced": ref("CacheSilence"),
  "cache.silence.invalidated": obj({
    silenceId: id,
    reason: one("scope_changed", "expired", "unsilenced_manual", "catastrophic_override")
  }),
  "repair.probe": obj({ repair: id, probe: ref("Probe") }),
  "head.locked": obj({ repair: id, expected: oid, held: n }),
  "head.reorganized": obj({ repair: id, oldTip: oid, newTip: oid, removed: n, rebased: n }),
  "head.unlocked": obj({ repair: id, held: n }),
  "repair.changed": obj({ repair: id, phase: repairPhase, reason: txt }),
  "head.safe": ref("Proof"),
  "proof.revoked": obj({ proof: id, oid, reason: txt }),
  "settlement.changed": ref("Provider"),
  "settings.changed": ref("Settings"),
  "pace.changed": ref("Pace"),
  "operation.changed": ref("Operation")
}

/**
 * The 22 event types, in contract order.
 *
 * @category events
 * @since 1.0.0
 */
export const EVENT_TYPES = Object.keys(events)

defs["Event"] = union(
  ...Object.entries(events).map(([type, data]) =>
    obj({ v: one(1), id, repo: id, line: id, seq: pos, rev: n, epoch: n, at: time, type: one(type), data })
  )
)

/**
 * Every named definition, keyed by name.
 *
 * @category schemas
 * @since 1.0.0
 */
export const D: Readonly<Record<string, JsonSchema>> = defs

/**
 * The schema builders the method table in `Schema.ts` is written with.
 *
 * @category builders
 * @since 1.0.0
 */
export const Build = {
  ref,
  obj,
  str,
  int,
  one,
  array,
  union,
  maybe,
  bool,
  n,
  pos,
  txt,
  id,
  oid,
  cursor,
  empty,
  page,
  paged,
  write,
  cacheSource
} as const
