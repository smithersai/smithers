/**
 * The records a local line shows beside its revisions, projected from Layer 1 and the host's facts: each check's
 * outcome and attempts from the measurement that ran it, every incident as a repair, every cache signal with its
 * disposition, and every silence Layer 1 made with its wall-clock record.
 *
 * @since 1.0.0
 */

import type { CacheSignalEvent, Incident, Obligation, State } from "../chain/index.ts"
import { canonicalDigest, silenceFor } from "../chain/index.ts"
import { type SilenceMeta, silenceView, track } from "../factory/CacheControl.ts"
import { isoTime } from "../factory/Time.ts"
import type { HostFacts, MeasuredRow, Measurement } from "./LocalStore.ts"
import type { Attempt, CacheSignal, CacheSilence, Check, Probe, Repair, RepairPhase } from "./WireRecords.ts"

const clip = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max - 1)}…`)

const HASH = /^[0-9a-f]{64}$/
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/

/** A wire hash: the value itself when it is one, else its digest. */
const hashOf = (value: string): string => (HASH.test(value) ? value : canonicalDigest(["hash", value]))

/** A wire id: the value itself when it is one, else a digest-derived id. */
const idOf = (value: string): string => (ID.test(value) ? value : `i${canonicalDigest(["id", value]).slice(0, 63)}`)

const attemptsOf = (measurement: Measurement, row: MeasuredRow): ReadonlyArray<Attempt> =>
  row.tries.slice(0, 32).map((status, index) => ({
    id: `a${canonicalDigest(["attempt", measurement.proof.id, row.unit, row.attempt, index]).slice(0, 40)}`,
    at: measurement.proof.verifiedAt,
    cold: measurement.proof.cold,
    status,
    durationMs: 0,
    evidence: row.status === "reused" ? "observed" : "fresh",
    output: null,
    failure: status === "fail" && row.failure !== null ? clip(row.failure, 512) : null
  }))

const statusOf = (rows: ReadonlyArray<MeasuredRow>): Check["status"] =>
  rows.some((row) => row.status === "failed")
    ? "failed"
    : rows.some((row) => row.status === "cancelled")
    ? "cancelled"
    : rows.some((row) => row.status === "skipped")
    ? "skipped"
    : rows.every((row) => row.status === "passed_fresh")
    ? "passed_fresh"
    : "reused"

const REASON: Readonly<Record<Check["status"], string>> = {
  pending: "Not run yet",
  running: "Running",
  passed_fresh: "Passed fresh",
  reused: "Reused a recorded pass",
  failed: "Failed",
  skipped: "Skipped",
  cancelled: "Cancelled",
  blocked: "Blocked",
  flaky: "Flaky"
}

/**
 * One check of a revision: the outcome of the units its obligation ran in the latest measurement, or pending.
 *
 * @category projections
 * @since 1.0.0
 * @throws {never}
 */
export const checkOf = (obligation: Obligation, measurement: Measurement | null): Check => {
  const base = {
    id: obligation.id,
    job: clip(obligation.origin.job, 256),
    matrix: {},
    unit: clip(obligation.units.join(", ") || obligation.id, 256),
    durationMs: null,
    output: null,
    source: clip(obligation.origin.source, 256)
  }
  const rows = measurement === null
    ? []
    : measurement.rows.filter((row) => obligation.units.includes(row.unit))
  if (measurement === null || rows.length === 0 || rows.length < obligation.units.length) {
    const blocked = obligation.blocker !== null
    return {
      ...base,
      status: blocked ? "blocked" : "pending",
      reason: obligation.blocker ?? REASON.pending,
      evidence: "none",
      attempts: []
    }
  }
  const status = statusOf(rows)
  const attempts = rows.flatMap((row) => attemptsOf(measurement, row)).slice(0, 32)
  // A row that claims a fresh pass without a passing try is not shown as one.
  const honest = status === "passed_fresh" && !attempts.some((attempt) => attempt.status === "pass")
    ? "reused"
    : status
  return {
    ...base,
    status: honest,
    reason: REASON[honest],
    evidence: honest === "passed_fresh" ? "fresh" : honest === "reused" ? "observed" : "none",
    attempts
  }
}

const PHASE: Readonly<Record<Incident["phase"], RepairPhase>> = {
  probing: "probing",
  auditing: "probing",
  confirming: "checking",
  awaiting_lock: "locking",
  locked: "locked",
  releasing: "rewriting",
  conflict: "blocked",
  blocked: "blocked"
}

const PROBE: Readonly<Record<Incident["probes"][number]["outcome"], Probe["outcome"]>> = {
  pass: "good",
  fail: "bad",
  flaky: "inconclusive",
  infra: "inconclusive"
}

const repairOf = (
  snapshot: HostFacts["incidents"][number],
  state: State,
  outcome: string | null
): Repair => {
  const { incident } = snapshot
  const open = state.incident?.id === incident.id
  const halted = outcome === "conflict" || outcome === "textual_conflict"
  const phase: RepairPhase = open ? PHASE[incident.phase] : halted ? "blocked" : "resolved"
  const probes = incident.probes.slice(-100).map((probe): Probe => ({
    oid: probe.oid,
    at: isoTime(snapshot.at),
    originallyUnrun: false,
    outcome: PROBE[probe.outcome],
    failure: probe.fingerprint === null ? null : hashOf(probe.fingerprint)
  }))
  return {
    id: idOf(incident.id),
    epoch: snapshot.epoch,
    trigger: incident.trigger,
    phase,
    base: incident.spine[0] ?? null,
    oldTip: incident.captured,
    newTip: null,
    firstBad: incident.blamed[0] ?? null,
    retained: incident.holding,
    held: open ? state.held.length : 0,
    trap: null,
    reason: clip(
      open
        ? `${incident.trigger} incident ${incident.phase}${
          incident.awaiting === null ? "" : ` · probing ${incident.awaiting.role}`
        }`
        : `${incident.trigger} incident closed ${outcome ?? "unknown"}`,
      512
    ),
    probes: { items: probes, next: null, asOf: 0 },
    moves: { items: [], next: null, asOf: 0 }
  }
}

/**
 * Every incident the host has seen, newest first, with the open one in its current phase.
 *
 * @category projections
 * @since 1.0.0
 * @throws {never}
 */
export const repairsOf = (state: State, facts: HostFacts): ReadonlyArray<Repair> => {
  const outcomes = new Map(state.closed.map((closed) => [closed.id, closed.outcome]))
  const seen = new Set(facts.incidents.map((snapshot) => snapshot.incident.id))
  const snapshots = state.incident === null || seen.has(state.incident.id)
    ? facts.incidents.map((snapshot) =>
      snapshot.incident.id === state.incident?.id ? { ...snapshot, incident: state.incident } : snapshot
    )
    : [...facts.incidents, { incident: state.incident, epoch: state.epoch, at: facts.updatedAt }]
  return snapshots.map((snapshot) => repairOf(snapshot, state, outcomes.get(snapshot.incident.id) ?? null)).reverse()
}

/**
 * The host facts after noting the line's open incident.
 *
 * @category projections
 * @since 1.0.0
 * @throws {never}
 */
export const noteIncident = (facts: HostFacts, state: State, now: number): HostFacts["incidents"] => {
  const open = state.incident
  if (open === null) return facts.incidents
  const kept = facts.incidents.filter((snapshot) => snapshot.incident.id !== open.id)
  return [...kept, { incident: open, epoch: state.epoch, at: now }].slice(-100)
}

/**
 * The host facts after following Layer 1's silences at `now`: new rules start their record and dropped ones end.
 *
 * @category projections
 * @since 1.0.0
 * @throws {never}
 */
export const noteSilences = (facts: HostFacts, state: State, now: number): HostFacts["silences"] => {
  const metas = track(state, facts.silences.map((entry) => entry.meta), now)
  const rules = new Map(facts.silences.map((entry) => [entry.rule.id, entry.rule]))
  for (const rule of state.cache.silences) rules.set(rule.id, rule)
  return metas.flatMap((meta) => {
    const rule = rules.get(meta.id)
    return rule === undefined ? [] : [{ rule, meta }]
  })
}

/**
 * The host facts after noting when each cache signal was first seen.
 *
 * @category projections
 * @since 1.0.0
 * @throws {never}
 */
export const noteSignals = (facts: HostFacts, state: State, now: number): HostFacts["signals"] => {
  const known = new Set(facts.signals.map((signal) => signal.id))
  const added = state.cache.ledger.filter((entry) => entry.record.signal !== undefined && !known.has(entry.id))
    .map((entry) => ({ id: entry.id, at: now }))
  return [...facts.signals, ...added].slice(-1000)
}

/**
 * Every silence on the wire.
 *
 * @category projections
 * @since 1.0.0
 * @throws {never}
 */
export const silencesOf = (facts: HostFacts, state: State, now: number): ReadonlyArray<CacheSilence> =>
  noteSilences(facts, state, now).map(({ meta, rule }) => silenceView(rule, meta))

/**
 * The silence metas a manual unsilence works over.
 *
 * @category projections
 * @since 1.0.0
 * @throws {never}
 */
export const silenceMetas = (facts: HostFacts, state: State, now: number): ReadonlyArray<SilenceMeta> =>
  noteSilences(facts, state, now).map((entry) => entry.meta)

const dispositionOf = (
  state: State,
  signal: Extract<CacheSignalEvent, { readonly severity: "non_catastrophic" }>
): Pick<
  Extract<CacheSignal, { readonly severity: "non_catastrophic" }>,
  "disposition" | "silenceId" | "fixSummary"
> => {
  const silence = silenceFor(state, signal)
  if (silence !== undefined) return { disposition: "silenced_by_model", silenceId: idOf(silence.id), fixSummary: null }
  const found = state.cache.cases.findLast((c) =>
    c.source === signal.source && c.kind === signal.kind && c.target === signal.target &&
    c.causeFingerprint === signal.causeFingerprint
  )
  if (found?.status === "accepted") {
    return { disposition: "agent_fix_applied", silenceId: null, fixSummary: "Accepted a validated cache key fix" }
  }
  if (found?.status === "rejected" || found?.status === "no_fix") {
    return { disposition: "agent_fix_rejected", silenceId: null, fixSummary: null }
  }
  return { disposition: "pending_investigation", silenceId: null, fixSummary: null }
}

/**
 * Every cache signal Layer 1 recorded, newest first.
 *
 * @category projections
 * @since 1.0.0
 * @throws {never}
 */
export const signalsOf = (state: State, facts: HostFacts, now: number): ReadonlyArray<CacheSignal> => {
  const times = new Map(facts.signals.map((signal) => [signal.id, signal.at]))
  const repairs = [
    ...state.closed.filter((closed) => closed.trigger === "cache_catastrophic").map((closed) => closed.id),
    ...(state.incident?.trigger === "cache_catastrophic" ? [state.incident.id] : [])
  ]
  return state.cache.ledger.flatMap(({ id, record }): ReadonlyArray<CacheSignal> => {
    const signal = record.signal
    if (signal === undefined) return []
    const base = {
      id: idOf(id),
      at: isoTime(times.get(id) ?? now),
      epoch: signal.epoch,
      oid: signal.oid,
      decisionId: idOf(signal.decisionId),
      source: signal.source,
      target: clip(signal.target, 256),
      causeFingerprint: hashOf(signal.causeFingerprint),
      detail: clip(signal.detail, 512)
    }
    if (signal.severity === "catastrophic") {
      return [{
        ...base,
        severity: "catastrophic",
        kind: signal.kind,
        repairId: idOf(repairs.at(-1) ?? `quarantine-${id}`),
        quarantinedKeys: signal.quarantinedKeys.slice(0, 32).map(hashOf)
      }]
    }
    return [{
      ...base,
      severity: "non_catastrophic",
      kind: signal.kind,
      notReusedReason: signal.notReusedReason === undefined ? null : clip(signal.notReusedReason, 512),
      ...dispositionOf(state, signal)
    }]
  }).reverse()
}
