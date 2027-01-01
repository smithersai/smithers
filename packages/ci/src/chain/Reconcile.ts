/**
 * Universal reconciliation for all six triggers (`guard`, `failure`, `audit`,
 * `cache_catastrophic`, `sync`, `queue`) and the fenced lock on the internal
 * managed head.
 *
 * Bisection uses `mid = floor((lo + hi) / 2)` as search order only. Before a
 * suspect `C_b` is dropped the game audits every unknown prefix commit,
 * reproduces the red on `C_b`, passes a fresh control at `C_{b-1}`, passes the
 * tip without `C_b` and fails `C_b` alone on the anchor. An ambiguous result
 * halts visibly as `conflict` and blames no one; a red that does not reproduce
 * clears as a flake only after two fresh passes. Guard and cache incidents
 * first run cold truth at the same oid; a pass fences the line with a new
 * epoch and generation and asks for a fresh complete proof of that oid, and
 * only that proof closes the incident without dropping a commit.
 *
 * The lock validates `(expected oid, fence, generation, incident, epoch)` so a
 * stale owner, an expired lease or an `A -> B -> A` tip cannot write, and an
 * intent is replaced at most once. After the first arrival invalidates the
 * captured tip, later arrivals wait in the held queue until the incident ends.
 *
 * @since 1.0.0
 */

import { spineIndex } from "./Commit.ts"
import { keyOf, rejectReply } from "./Evidence.ts"
import { measure } from "./Heads.ts"
import { canonicalDigest, sortedUnique } from "./Math.ts"
import type { Commit, Lock } from "./ModelCore.ts"
import { decodeStrict } from "./ModelCore.ts"
import type { Answer, CoreEvent, Counterfactual, Requested } from "./ModelEvents.ts"
import { ProbeReply, ReplaceConflict } from "./ModelEvents.ts"
import type { Incident, IncidentOutcome, Probe, ProbeRole, State, Trigger } from "./ModelState.ts"

/**
 * The result of one reconciliation step.
 *
 * @category reconcile
 * @since 1.0.0
 */
export interface Step {
  readonly state: State
  readonly requests: ReadonlyArray<Requested>
  readonly facts: ReadonlyArray<string>
}

/**
 * Non-decisive (flaky or infrastructure) results tolerated per probe before the incident halts as a conflict.
 *
 * @category reconcile
 * @since 1.0.0
 */
export const MAX_INDETERMINATE = 3

/**
 * The fingerprint of a red run: the digest of its sorted, distinct failing unit ids. A verification's incident and
 * every reconciliation probe name a failure by this one function, so the same failing set reproduces the same
 * fingerprint wherever it is measured.
 *
 * @category reconcile
 * @since 1.0.0
 * @throws {never}
 */
export const failureFingerprint = (units: ReadonlyArray<string>): string =>
  canonicalDigest(["red", ...sortedUnique(units)])

/**
 * The commits a replacement of `incident` drops: its blamed culprit, or a `queue` incident's withdrawn commits.
 *
 * @category reconcile
 * @since 1.0.0
 * @throws {never}
 */
export const dropsOf = (incident: Incident): ReadonlyArray<string> =>
  incident.trigger === "queue" ? incident.withdrawn : incident.blamed

const ACTIVE_PHASES: ReadonlyArray<Incident["phase"]> = ["probing", "auditing", "confirming"]

const decodeProbe = decodeStrict(ProbeReply)
const decodeConflict = decodeStrict(ReplaceConflict)

const put = (state: State, incident: Incident): State => ({ ...state, incident })

const bracketOf = (incident: Incident): string => canonicalDigest(["bracket", incident.id, incident.lo, incident.hi])

const decisive = (probe: Probe): boolean => probe.outcome === "pass" || probe.outcome === "fail"

const resultsOf = (incident: Incident, index: number, roles: ReadonlyArray<ProbeRole>) =>
  incident.probes.filter((probe) => probe.index === index && roles.includes(probe.role))

// The tree a counterfactual role runs: the tip without the suspect, or the suspect alone on the anchor.
const counterfactualOf = (
  incident: Incident,
  role: ProbeRole,
  oid: string,
  suspect: string | null
): Counterfactual | null =>
  suspect === null
    ? null
    : role === "minus_suspect"
    ? { base: oid, apply: [], revert: [suspect] }
    : role === "suspect_only"
    ? { base: incident.spine[0]!, apply: [suspect], revert: [] }
    : null

const probe = (state: State, incident: Incident, index: number, role: ProbeRole, oid: string): Step => {
  const bracket = bracketOf(incident)
  const suspect = incident.candidate === null ? null : incident.spine[incident.candidate]!
  const counterfactual = counterfactualOf(incident, role, oid, suspect)
  const predicate = canonicalDigest(["predicate", role, suspect, counterfactual])
  const key = keyOf(state, oid, bracket, predicate, "probe", incident.probes.length)
  return {
    state: put(state, { ...incident, awaiting: { key, index, oid, role, predicate } }),
    requests: [{
      key,
      demand: { kind: "probe", bracket, oid, predicate, ...(counterfactual === null ? {} : { counterfactual }) }
    }],
    facts: []
  }
}

// Roles that run a spine commit as-is, so their result answers for that commit.
const AS_IS: ReadonlyArray<ProbeRole> = ["midpoint", "audit", "reproduce", "control", "flake"]

// A midpoint answers the search only when it fails with this incident's failure; a pass, or a red of another
// fingerprint (an earlier failure that was later repaired), is not this failure and moves `lo` up.
const narrow = (incident: Incident, result: Probe): Incident =>
  result.outcome === "fail" && (incident.fingerprint === null || result.fingerprint === incident.fingerprint)
    ? { ...incident, hi: result.index }
    : { ...incident, lo: result.index }

/**
 * Record an incident's end and clear it.
 *
 * @category reconcile
 * @since 1.0.0
 * @throws {never}
 */
export const close = (state: State, incident: Incident, outcome: IncidentOutcome): State => ({
  ...state,
  incident: null,
  closed: [...state.closed, { id: incident.id, trigger: incident.trigger, outcome, blamed: [...incident.blamed] }]
})

const halt = (state: State, incident: Incident, why: string): Step => ({
  state: put(state, { ...incident, phase: "conflict", outcome: "conflict", awaiting: null }),
  requests: [],
  facts: [`conflict:${why}`]
})

const requestLock = (state: State, incident: Incident, facts: ReadonlyArray<string>): Step => {
  const fence = state.lastFence + 1
  const tip = state.unsafeHead!
  const intent = canonicalDigest([
    "intent",
    state.lineage,
    incident.id,
    tip,
    fence,
    state.generation,
    state.epoch,
    dropsOf(incident)
  ])
  const key = keyOf(state, tip, incident.id, intent, "acquire", fence)
  return {
    state: put(state, { ...incident, phase: "awaiting_lock", intent, awaiting: null }),
    requests: [{ key, demand: { kind: "acquire", intent } }],
    facts
  }
}

const confirm = (state: State, incident: Incident): Step => {
  const b = incident.candidate!
  const suspect = incident.spine[b]!
  const reproduced = resultsOf(incident, b, ["reproduce", "flake"]).filter(decisive)
  if (reproduced.length === 0) return probe(state, incident, b, "reproduce", suspect)
  if (reproduced[0]!.outcome === "pass") {
    if (reproduced.some((result) => result.outcome === "fail")) return halt(state, incident, "unstable")
    if (reproduced.length >= 2) {
      return { state: close(state, incident, "flake_cleared"), requests: [], facts: [`flake_cleared:${suspect}`] }
    }
    return probe(state, incident, b, "flake", suspect)
  }
  if (incident.fingerprint !== null && reproduced[0]!.fingerprint !== incident.fingerprint) {
    return halt(state, incident, "fingerprint")
  }
  if (b > 1) {
    const control = resultsOf(incident, b - 1, ["control"]).filter(decisive)
    if (control.length === 0) return probe(state, incident, b - 1, "control", incident.spine[b - 1]!)
    if (control[0]!.outcome === "fail") return halt(state, incident, "control")
  }
  const tip = state.cursor!
  if (tip !== suspect) {
    const minus = resultsOf(incident, b, ["minus_suspect"]).filter(decisive)
    if (minus.length === 0) return probe(state, incident, b, "minus_suspect", tip)
    if (minus[0]!.outcome === "fail" && minus[0]!.fingerprint === incident.fingerprint) {
      // The tip still fails without the suspect. With no captured commit above the suspect, the red comes from an
      // arrival outside the bracket interacting with it: nothing in the bracket can be blamed alone.
      if (b >= incident.spine.length - 1) return halt(state, incident, "interaction")
      // Otherwise its red was repaired and the failure returned later in the bracket. Search the rest of the
      // bracket above it for the persistent introduction.
      return rescan(state, incident, b)
    }
  }
  if (b > 1) {
    const alone = resultsOf(incident, b, ["suspect_only"]).filter(decisive)
    if (alone.length === 0) return probe(state, incident, b, "suspect_only", suspect)
    if (alone[0]!.outcome === "pass") return halt(state, incident, "interaction")
  }
  return requestLock(state, { ...incident, blamed: [suspect] }, [`blame:${suspect}`])
}

const rescan = (state: State, incident: Incident, from: number): Step => {
  const step = advance(state, {
    ...incident,
    phase: "probing",
    lo: from,
    hi: incident.spine.length - 1,
    candidate: null
  })
  return { ...step, facts: [`rescan:${incident.spine[from]!}`, ...step.facts] }
}

const advance = (state: State, incident: Incident): Step => {
  if (incident.phase === "probing") {
    let search = incident
    while (search.hi - search.lo > 1) {
      const mid = Math.floor((search.lo + search.hi) / 2)
      // A commit already measured as-is answers the search without running again.
      const known = resultsOf(search, mid, AS_IS).find(decisive)
      if (known === undefined) return probe(state, search, mid, "midpoint", search.spine[mid]!)
      search = narrow(search, known)
    }
    return advance(state, { ...search, phase: "auditing", candidate: search.hi })
  }
  if (incident.phase === "auditing") {
    for (let index = 1; index < incident.candidate!; index++) {
      if (!resultsOf(incident, index, ["midpoint", "audit"]).some(decisive)) {
        return probe(state, incident, index, "audit", incident.spine[index]!)
      }
    }
    return advance(state, { ...incident, phase: "confirming" })
  }
  return confirm(state, incident)
}

/**
 * Whether an arriving commit must wait in the held queue instead of being derived now.
 *
 * @category arrivals
 * @since 1.0.0
 * @throws {never}
 */
export const mustHold = (state: State): boolean =>
  state.headLock !== null ||
  (state.incident !== null && (state.incident.holding || !ACTIVE_PHASES.includes(state.incident.phase)))

/**
 * Queue an arrival (once per oid) until the incident ends.
 *
 * @category arrivals
 * @since 1.0.0
 * @throws {never}
 */
export const hold = (state: State, commit: Commit): State =>
  state.held.some((held) => held.oid === commit.oid) ? state : { ...state, held: [...state.held, commit] }

/**
 * After an arrival is accepted during probing, invalidate the captured tip: later arrivals are held.
 *
 * @category arrivals
 * @since 1.0.0
 * @throws {never}
 */
export const noteArrival = (state: State): State =>
  state.incident === null ? state : put(state, { ...state.incident, holding: true })

/**
 * Take the held arrivals once no incident is open; the host rebases and derives each in order.
 *
 * Taking the whole queue at once loses every outstanding disposition if the host stops mid-way; a durable host
 * drains one entry at a time with `nextHeld` and `disposeHeld` instead.
 *
 * @category arrivals
 * @since 1.0.0
 * @throws {never}
 */
export const drain = (state: State): { readonly state: State; readonly commits: ReadonlyArray<Commit> } =>
  state.incident !== null || state.held.length === 0
    ? { state, commits: [] }
    : { state: { ...state, held: [] }, commits: state.held }

/**
 * The oldest held arrival to derive next, or `null` while an incident or the head lock holds the queue (or it is
 * empty). The commit stays queued: deriving it removes it in the same state, and a refused derivation is settled
 * with `disposeHeld`, so a crash mid-drain keeps every commit not yet disposed.
 *
 * @category arrivals
 * @since 1.0.0
 * @throws {never}
 */
export const nextHeld = (state: State): Commit | null =>
  state.incident !== null || state.headLock !== null ? null : state.held[0] ?? null

/**
 * Settle one held arrival: remove exactly that commit from the queue and keep the rest in order.
 *
 * @category arrivals
 * @since 1.0.0
 * @throws {never}
 */
export const disposeHeld = (state: State, oid: string): State =>
  state.held.some((held) => held.oid === oid)
    ? { ...state, held: state.held.filter((held) => held.oid !== oid) }
    : state

const incidentOf = (
  state: State,
  trigger: Trigger,
  phase: Incident["phase"],
  spine: ReadonlyArray<string>,
  captured: string,
  fingerprint: string | null,
  withdrawn: ReadonlyArray<string>
): Incident => ({
  id: canonicalDigest(["incident", state.lineage, trigger, spine, state.epoch, state.closed.length]),
  trigger,
  phase,
  spine: [...spine],
  lo: 0,
  hi: spine.length - 1,
  fingerprint,
  candidate: null,
  probes: [],
  awaiting: null,
  captured,
  holding: false,
  blamed: [],
  withdrawn: sortedUnique(withdrawn),
  blocked: [],
  outcome: null,
  intent: null
})

/**
 * Fail closed: open an incident at `hi` that is blocked from the start, because no independent untainted anchor
 * below it can be established. Nothing promotes and arrivals are held until a person resolves the line.
 *
 * @category reconcile
 * @since 1.0.0
 * @throws {never}
 */
export const block = (state: State, trigger: Trigger, hi: string): Step => {
  if (state.incident !== null) return { state, requests: [], facts: [`incident_open:${trigger}`] }
  const incident = incidentOf(state, trigger, "blocked", [hi], hi, null, [])
  return {
    state: put({ ...state, verifying: null }, incident),
    requests: [],
    facts: [`incident:${trigger}:${incident.id}`, "reconcile_blocked:no_anchor"]
  }
}

/**
 * Open an incident over `(lo, hi]` on the spine. `lo` is the independent untainted anchor.
 *
 * @category reconcile
 * @since 1.0.0
 * @throws {never}
 */
export const open = (
  state: State,
  trigger: Trigger,
  lo: string | null,
  hi: string,
  fingerprint: string | null,
  withdrawn: ReadonlyArray<string> = []
): Step => {
  if (state.incident !== null) return { state, requests: [], facts: [`incident_open:${trigger}`] }
  const top = spineIndex(state, hi)
  const bottom = lo === null ? -1 : spineIndex(state, lo)
  const sameOid = trigger === "guard" || trigger === "cache_catastrophic"
  if (top < 0 || (!sameOid && (bottom < 0 || bottom > top))) {
    return { state, requests: [], facts: [`reconcile_refused:${trigger}:no_anchor`] }
  }
  const from = bottom < 0 ? top : bottom
  const spine = state.spine.slice(from, top + 1).map((entry) => entry.oid)
  // Only a queue drops without blame, and only commits of its own bracket above the anchor.
  if ((trigger !== "queue" && withdrawn.length > 0) || withdrawn.some((oid) => !spine.slice(1).includes(oid))) {
    return { state, requests: [], facts: [`reconcile_refused:${trigger}:withdrawn`] }
  }
  const phase = trigger === "sync" || trigger === "queue" ? "awaiting_lock" : "probing"
  const incident = incidentOf(state, trigger, phase, spine, hi, fingerprint, withdrawn)
  const opened = { ...state, verifying: null }
  const facts = [`incident:${trigger}:${incident.id}`]
  if (sameOid) {
    const step = probe(opened, incident, incident.hi, "cold", hi)
    return { ...step, facts }
  }
  if (incident.phase === "awaiting_lock") return requestLock(opened, incident, facts)
  const step = advance(opened, incident)
  return { ...step, facts: [...facts, ...step.facts] }
}

/**
 * Whether the open incident's cold truth at the same oid passed, so it now waits on a fresh complete proof of the
 * captured commit before it may close as `repaired_same_oid`.
 *
 * @category reconcile
 * @since 1.0.0
 * @throws {never}
 */
export const reverifying = (incident: Incident): boolean =>
  incident.phase === "probing" && incident.probes.some((probe) => probe.role === "cold" && probe.outcome === "pass")

// Cold truth passed at the captured oid: fence everything measured before it (a new epoch and cache generation),
// close the traps it answered and ask for a fresh, reuse-free proof of the captured commit. The incident stays open,
// so nothing promotes and the line does not reopen until that proof arrives and is complete.
const reverify = (state: State, incident: Incident): Step => {
  const fenced: State = { ...state, epoch: state.epoch + 1, generation: state.generation + 1, openTraps: [] }
  const entry = fenced.spine.find((candidate) => candidate.oid === incident.captured)!
  const step = measure(fenced, entry, true, incident.id)
  return {
    state: put(step.state, { ...incident, awaiting: null }),
    requests: step.requests,
    facts: [`reverify:${incident.captured}`]
  }
}

/**
 * Apply a probe reply to the open incident and choose the next probe or transition.
 *
 * @category reconcile
 * @since 1.0.0
 * @throws {never}
 */
export const observeProbe = (state: State, reply: Answer): Step => {
  const incident = state.incident!
  const awaiting = incident.awaiting!
  const rejected = rejectReply(state, { key: awaiting.key, subject: bracketOf(incident), capability: "probe" }, reply)
  if (rejected !== null) return { state, requests: [], facts: [`stale_reply:${rejected}`] }
  const decoded = decodeProbe(reply.payload)
  if (!decoded.ok) return { state, requests: [], facts: ["invalid_reply:probe"] }
  const result: Probe = { index: awaiting.index, oid: awaiting.oid, role: awaiting.role, ...decoded.value }
  let next: Incident = { ...incident, probes: [...incident.probes, result], awaiting: null }
  if (!decisive(result)) {
    const misses = next.probes.filter((p) => p.index === result.index && p.role === result.role && !decisive(p))
    if (misses.length >= MAX_INDETERMINATE) return halt(state, next, "indeterminate")
    return probe(state, next, result.index, result.role, result.oid)
  }
  if (result.outcome === "fail" && next.fingerprint === null) next = { ...next, fingerprint: result.fingerprint }
  if (result.role === "cold") {
    if (result.outcome === "pass") return reverify(state, next)
    if (next.hi === 0) {
      return {
        state: put(state, { ...next, phase: "blocked", outcome: null }),
        requests: [],
        facts: ["reconcile_blocked:no_anchor"]
      }
    }
  }
  if (result.role === "midpoint") next = narrow(next, result)
  return advance(state, next)
}

/**
 * Apply a lease event; every stale or ABA lease is reported and ignored.
 *
 * @category lock
 * @since 1.0.0
 * @throws {never}
 */
export const lease = (state: State, op: "acquired" | "lost" | "released", lock: Lock): Step => {
  const incident = state.incident
  if (op === "acquired") {
    const reason = incident === null || incident.phase !== "awaiting_lock"
      ? "no_intent"
      : state.headLock !== null
      ? "already_locked"
      : lock.incident !== incident.id
      ? "wrong_incident"
      : lock.expected !== state.unsafeHead
      ? "expected_oid"
      : lock.fence !== state.lastFence + 1
      ? "fence"
      : lock.generation !== state.generation
      ? "generation"
      : lock.epoch !== state.epoch
      ? "epoch"
      : null
    if (reason !== null) return { state, requests: [], facts: [`stale_lease:${reason}`] }
    const key = keyOf(state, lock.expected, incident!.id, incident!.intent!, "replace", lock.fence)
    return {
      state: put({ ...state, headLock: lock, lastFence: lock.fence }, { ...incident!, phase: "locked" }),
      requests: [{ key, demand: { kind: "replace", intent: incident!.intent! } }],
      facts: [`locked:${lock.fence}`]
    }
  }
  if (state.headLock === null || state.headLock.fence !== lock.fence || state.headLock.id !== lock.id) {
    return { state, requests: [], facts: [`stale_lease:${op}`] }
  }
  const unlocked = { ...state, headLock: null }
  if (op === "lost" && incident !== null && incident.phase === "locked") {
    return requestLock(unlocked, incident, ["lease_lost"])
  }
  if (incident !== null && incident.phase === "releasing") {
    return {
      state: close(unlocked, incident, incident.outcome!),
      requests: [],
      facts: [`released:${lock.fence}`, "drain"]
    }
  }
  return { state: unlocked, requests: [], facts: [`released:${lock.fence}`] }
}

const releaseRequest = (state: State, incident: Incident, lock: Lock): Requested => ({
  key: keyOf(state, lock.expected, incident.id, incident.intent!, "release", lock.fence),
  demand: { kind: "release", intent: incident.intent! }
})

/**
 * Apply a replacement under the held fence: truncate the spine at the base and queue the survivors for re-derivation.
 *
 * The event must account for every commit above its base exactly once: each is dropped or survives in order, the
 * survivors chain from the base and keep their commits' line order. The dropped set is the blamed culprit, a
 * queue's withdrawn commits, or, for a sync rebase, the local commits the updated remote already contains.
 *
 * @category lock
 * @since 1.0.0
 * @throws {never}
 */
export const replaced = (state: State, event: Extract<CoreEvent, { readonly tag: "Replaced" }>): Step => {
  const incident = state.incident
  const lock = state.headLock
  const dropped = sortedUnique(event.dropped)
  const start = incident === null ? -1 : spineIndex(state, incident.spine[0]!)
  const inBracket = (oid: string) => spineIndex(state, oid) > start
  const reason = incident === null || lock === null || incident.phase !== "locked"
    ? "not_locked"
    : event.fence !== lock.fence
    ? "fence"
    : event.intent !== incident.intent
    ? "intent"
    : state.replaced.includes(event.intent)
    ? "already_replaced"
    : dropped.length !== event.dropped.length || !dropped.every(inBracket) ||
        (incident.trigger === "sync"
          ? false
          : canonicalDigest(dropped) !== canonicalDigest(sortedUnique(dropsOf(incident))))
    ? "dropped"
    : null
  if (reason !== null) return { state, requests: [], facts: [`stale_replace:${reason}`] }
  const baseIndex = survivorsBase(state, start, dropped, event.survivors)
  if (baseIndex === null) return { state, requests: [], facts: ["stale_replace:survivors"] }
  const spine = state.spine.slice(0, baseIndex + 1)
  const base = spine[baseIndex]!
  const kept = new Set(spine.map((entry) => entry.oid))
  const revoked = new Set(state.revoked)
  const safeHead = state.safeHead !== null && kept.has(state.safeHead.oid)
    ? state.safeHead
    : [...state.anchors].reverse().find((anchor) => kept.has(anchor.oid) && !revoked.has(anchor.proof)) ?? null
  const outcome: IncidentOutcome = dropped.length > 0 && incident!.trigger !== "sync" ? "dropped" : "rebased"
  const next: State = {
    ...state,
    spine,
    cursor: base.oid,
    order: base.order,
    unsafeHead: base.oid,
    safeHead,
    obligations: base.obligations,
    epoch: state.epoch + 1,
    generation: state.generation + 1,
    replaced: [...state.replaced, event.intent],
    held: [...event.survivors, ...state.held],
    chain: canonicalDigest([state.chain, "replaced", event.intent, event.receipt])
  }
  return {
    state: put(next, { ...incident!, phase: "releasing", outcome }),
    requests: [releaseRequest(state, incident!, lock!)],
    facts: [`replaced:${event.intent}`, ...dropped.map((oid) => `dropped:${oid}`)]
  }
}

// The spine index the survivors replay onto, or `null` when they do not account for the commits above it: the
// parent of the first survivor, else just below the first dropped commit, else the tip (nothing moved).
const survivorsBase = (
  state: State,
  start: number,
  dropped: ReadonlyArray<string>,
  survivors: ReadonlyArray<Commit>
): number | null => {
  const firstDropped = Math.min(...dropped.map((oid) => spineIndex(state, oid)))
  const baseIndex = survivors.length > 0
    ? spineIndex(state, survivors[0]!.parents[0] ?? "")
    : dropped.length > 0
    ? firstDropped - 1
    : state.spine.length - 1
  if (baseIndex < start || (dropped.length > 0 && firstDropped <= baseIndex)) return null
  const drop = new Set(dropped)
  const remaining = state.spine.slice(baseIndex + 1).filter((entry) => !drop.has(entry.oid))
  if (remaining.length !== survivors.length) return null
  let parent = state.spine[baseIndex]!.oid
  for (const [index, survivor] of survivors.entries()) {
    if (survivor.order !== remaining[index]!.order || survivor.parents[0] !== parent) return null
    parent = survivor.oid
  }
  return baseIndex
}

/**
 * The join key a `replace` reply must carry for the open incident, or `null` when none is expected.
 *
 * @category lock
 * @since 1.0.0
 * @throws {never}
 */
export const replaceKey = (state: State): string | null =>
  state.incident?.phase === "locked" && state.headLock !== null
    ? keyOf(state, state.headLock.expected, state.incident.id, state.incident.intent!, "replace", state.headLock.fence)
    : null

/**
 * A textual conflict while replaying survivors: freeze the original tip, name the blocked work and release the lock.
 *
 * @category lock
 * @since 1.0.0
 * @throws {never}
 */
export const observeReplace = (state: State, reply: Answer): Step => {
  const incident = state.incident!
  const lock = state.headLock!
  const rejected = rejectReply(state, { key: replaceKey(state)!, subject: incident.id, capability: "replace" }, reply)
  if (rejected !== null) return { state, requests: [], facts: [`stale_reply:${rejected}`] }
  const decoded = decodeConflict(reply.payload)
  if (!decoded.ok) return { state, requests: [], facts: ["invalid_reply:replace"] }
  return {
    state: put(state, {
      ...incident,
      phase: "blocked",
      outcome: "textual_conflict",
      blocked: [...decoded.value.conflict]
    }),
    requests: [releaseRequest(state, incident, lock)],
    facts: decoded.value.conflict.map((oid) => `blocked:${oid}`)
  }
}
