/**
 * P40 invariants: the Lean models `Chain`, `Lock`, `Entitlement` and `CacheTriage` (spec/lean/lifecycle) against the
 * live Layer 1 and Layer 2 code, exhaustive bounded schedules, 10,000 seeded 100-step traces and six mutants.
 *
 * Reducer-to-model mapping. `Chain.promote` is `Heads.promote`: `epochMatch` is the proof subject's epoch against
 * the line's, `allRequiredPresent` the proof's required set against `requiredOf`, `noOpenTrap` the line's open traps,
 * `nonEmptyRequired` the commit's required obligations and `completeProof` every other `Proof.denials` condition.
 * `Lock.publish` is a `Lease acquired` followed by `Replaced`: `holderMatches` is the lock's incident, `leaseActive`
 * no `Lease lost` in between, `genMatches` the captured generation, `notFenced` the replacement's fence and a prior
 * `(epoch, intent)` the line's `replaced` outbox. `Entitlement.canOmit` is `eligibility(...).omit` with a Wilson
 * frontier of the given support. `CacheTriage.handleEvent` is `CacheTriage.triage` followed, when a judgment is
 * requested, by `recurrenceJudged`.
 *
 * Finite event alphabet: `EVENTS` below. Two schedules are equivalent when they reach the same line state (its JSON),
 * the same crash snapshot, the same pending duplicate and the same remaining bounds; exploration visits each class
 * once. A trap is the effect of `Invalidated{kind: trap}` on `openTraps`, and a fence the effect of a passing cold
 * truth (`Reconcile.reverify`: next epoch and generation, traps answered). A crash restores the state before the last
 * delivery while the outbox of replaced intents survives, as a durable host's does.
 *
 * Not covered here, and tested by P19 and P23: transport delivery order, wall clocks and lease expiry timing, storage
 * atomicity and GitHub's ref writes.
 */
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import * as CacheTriage from "../../src/chain/CacheTriage.ts"
import * as Heads from "../../src/chain/Heads.ts"
import {
  answer,
  type CacheSignalEvent,
  type Commit,
  type CoreEvent,
  disposeHeld,
  dropsOf,
  type Lock,
  matchesGlob,
  nextHeld,
  type Proof,
  reduce,
  replaceKey,
  requiredOf,
  spineIndex,
  type State,
  type Step,
  type Transition
} from "../../src/chain/index.ts"
import { eligibility, type EligibilityInput } from "../../src/factory/Eligibility.ts"
import { decide } from "../../src/factory/Settlement.ts"
import type { FailingChange } from "../../src/factory/Training.ts"
import {
  commitAt,
  d,
  fold,
  foldAll,
  history,
  HOST,
  line,
  proofFor,
  reseal,
  simpleWorld,
  unit
} from "../chain/harness.ts"
import { skilledCalibration } from "../factory/fixtures.ts"
import lifecycle from "../fixtures/lifecycle.json" with { type: "json" }

const decode = (rows: ReadonlyArray<string>) => rows.join(" ").split(" ").map(Number)
const lean = {
  chain: decode(lifecycle.chain),
  lock: decode(lifecycle.lock),
  entitlement: decode(lifecycle.entitlement),
  cachetriage: decode(lifecycle.cachetriage)
}
const bits = [false, true] as const
const world = simpleWorld(3)

/** The code under test; each mutant removes exactly one guard from the real implementation. */
interface Impl {
  readonly name: string
  readonly promote: (state: State, proof: Proof) => { readonly state: State; readonly refused: ReadonlyArray<string> }
  readonly reduce: (state: State, event: CoreEvent) => Transition
  readonly triage: (state: State, signal: CacheSignalEvent) => Step
  readonly omit: (input: EligibilityInput) => boolean
}

const real: Impl = {
  name: "real",
  promote: Heads.promote,
  reduce: (state, event) => reduce(state, event),
  triage: CacheTriage.triage,
  omit: (input) => eligibility(input).omit
}

const requiredIds = (state: State, oid: string): ReadonlyArray<string> =>
  requiredOf(state.spine.find((e) => e.oid === oid)?.obligations ?? []).map((o) => o.id)

const MUTANTS: ReadonlyArray<Impl> = [{
  ...real,
  name: "remove epoch check",
  promote: (state, proof) => {
    const r = Heads.promote({ ...state, epoch: proof.subject.epoch }, proof)
    return { state: { ...r.state, epoch: state.epoch }, refused: r.refused }
  }
}, {
  ...real,
  name: "remove all-label check",
  promote: (state, proof) =>
    Heads.promote(state, reseal({ ...proof, required: [...requiredIds(state, proof.subject.oid)] }))
}, {
  ...real,
  name: "remove trap veto",
  promote: (state, proof) => {
    const r = Heads.promote({ ...state, openTraps: [] }, proof)
    return { state: { ...r.state, openTraps: state.openTraps }, refused: r.refused }
  }
}, {
  ...real,
  name: "remove outbox dedupe",
  reduce: (state, event) => {
    if (event.tag !== "Replaced") return reduce(state, event)
    const t = reduce({ ...state, replaced: [] }, event)
    return { ...t, state: { ...t.state, replaced: [...state.replaced, ...t.state.replaced] } }
  }
}, {
  ...real,
  name: "remove cold bypass",
  promote: (state, proof) => Heads.promote(state, proof.fresh ? reseal({ ...proof, fresh: false }) : proof)
}, {
  ...real,
  name: "remove catastrophic-silence veto",
  triage: (state, signal) => {
    const rule = state.cache.silences.find((r) =>
      r.source === signal.source && matchesGlob(r.targetPattern, signal.target) &&
      r.causeFingerprint === signal.causeFingerprint
    )
    if (rule === undefined) return CacheTriage.triage(state, signal)
    const cache = { ...state.cache, passive: state.cache.passive + 1 }
    return {
      state: { ...state, cache: { ...cache, suppressedInvestigations: cache.suppressedInvestigations + 1 } },
      requests: [],
      facts: [`suppressed:${rule.id}`]
    }
  }
}]

// ---------------------------------------------------------------------------------------------------------------
// Reference tables, in the order each Lean `vectors` definition enumerates them.

const chainBase = (() => {
  const s = foldAll(line(), history(3), world)
  return Heads.promote(s, proofFor(s, "c1")).state
})()

const chainTable = (impl: Impl): Array<number> =>
  bits.flatMap((epoch) =>
    bits.flatMap((labels) =>
      bits.flatMap((noTrap) =>
        bits.flatMap((nonEmpty) =>
          bits.flatMap((whole) =>
            [1, 2, 3].map((target) => {
              const oid = `c${target - 1}`
              let s: State = noTrap ? chainBase : { ...chainBase, openTraps: ["trap"] }
              if (!nonEmpty) s = { ...s, spine: s.spine.map((e) => (e.oid === oid ? { ...e, obligations: [] } : e)) }
              const entry = s.spine.find((e) => e.oid === oid)!
              let proof = proofFor(s, oid, (rows) => rows, {
                subject: { ...Heads.subjectAt(s, entry), epoch: epoch ? s.epoch : s.epoch + 1 },
                ...(whole ? {} : { receipt: { digest: d(["receipt", oid]), ok: false, units: entry.units.length } })
              })
              if (!labels) proof = reseal({ ...proof, required: proof.required.slice(1) })
              const next = impl.promote(s, proof).state
              return next.safeHead === null ? 0 : spineIndex(next, next.safeHead.oid) + 1
            })
          )
        )
      )
    )
  )

const lockFor = (state: State, change: Partial<Lock> = {}): Lock => ({
  id: `L${state.lastFence + 1}`,
  owner: "writerA",
  fence: state.lastFence + 1,
  expected: state.unsafeHead!,
  epoch: state.epoch,
  baseProof: state.safeHead?.proof ?? null,
  generation: state.generation,
  lease: "lease",
  incident: state.incident!.id,
  ...change
})

/** The survivors a host replays onto the replacement's base, as `Rn` commits. */
const rebase = (state: State): ReadonlyArray<Commit> => {
  const drops = new Set(dropsOf(state.incident!))
  const base = Math.min(...[...drops].map((oid) => spineIndex(state, oid))) - 1
  let parent = state.spine[base]!.oid
  return state.spine.slice(base + 1).filter((e) => !drops.has(e.oid)).map((e) => {
    const commit = { oid: `${e.oid}r`, tree: `${e.tree}r`, parents: [parent], order: e.order, diff: d(["diff", e.oid]) }
    parent = commit.oid
    return commit
  })
}

const replacement = (state: State, fence: number): CoreEvent => ({
  tag: "Replaced",
  fence,
  intent: state.incident!.intent!,
  receipt: d(["receipt", state.incident!.intent!]),
  survivors: [...rebase(state)],
  dropped: [...dropsOf(state.incident!)]
})

const queued = (() => {
  let s = foldAll(line(), history(5), world)
  s = Heads.promote(s, proofFor(s, "c0")).state
  const event = { tag: "Diverged", base: "c0", proposed: "c4", predicate: d("q"), trigger: "queue", withdrawn: ["c2"] }
  return reduce(s, event).state
})()

const published = (t: Transition) => Number(t.facts.some((f) => f.startsWith("replaced:")))

const lockTable = (impl: Impl): Array<number> => [
  ...bits.flatMap((holder) =>
    bits.flatMap((live) =>
      bits.flatMap((gen) =>
        bits.flatMap((current) =>
          bits.map((done) => {
            const s = done ? { ...queued, replaced: [queued.incident!.intent!] } : queued
            const lock = lockFor(s, {
              ...(holder ? {} : { incident: d("another holder") }),
              ...(gen ? {} : { generation: s.generation - 1 })
            })
            let t = impl.reduce(s, { tag: "Lease", op: "acquired", lock })
            if (!live && t.state.headLock !== null) {
              t = impl.reduce(t.state, { tag: "Lease", op: "lost", lock: t.state.headLock })
            }
            const fence = (t.state.headLock?.fence ?? lock.fence) - (current ? 0 : 1)
            return published(impl.reduce(t.state, replacement(t.state, fence)))
          })
        )
      )
    )
  ),
  ...[0, 1, 2, 3].map((moves) => {
    const captured = lockFor(queued)
    let s = queued
    for (let i = 0; i < moves; i++) s = Heads.advanceUnsafe(s, i % 2 === 0 ? "c3" : "c4")
    const t = impl.reduce(s, { tag: "Lease", op: "acquired", lock: captured })
    return published(impl.reduce(t.state, replacement(t.state, captured.fence)))
  })
]

const caught = (count: number): ReadonlyArray<FailingChange> =>
  Array.from({ length: count }, (_, i) => ({ change: `f${i}`, failedUnitRiskPpm: [5000, 2500] }))

const entitlementTable = (impl: Impl): Array<number> =>
  bits.flatMap((certified) =>
    [0, 267, 268, 400].flatMap((support) =>
      [100, 250, 251].flatMap((psi) =>
        bits.flatMap((incident) =>
          bits.flatMap((release) =>
            [9900, 10000].map((confidenceBps) =>
              Number(impl.omit({
                preferences: { confidenceBps },
                stage: release ? "release" : "unsafe",
                frontier: caught(support),
                psi: psi / 1000,
                modelValid: true,
                modelStale: false,
                activeIncident: incident,
                killSwitch: false,
                stratumCertified: certified,
                calibration: skilledCalibration
              }))
            )
          )
        )
      )
    )
  )

// `app` depends on `lib`; both layers report on `app`.
const pkgWorld = simpleWorldOf(["app", "lib"])
function simpleWorldOf(ids: ReadonlyArray<string>) {
  return { units: () => ids.map((id, i) => unit(id, i === 0 ? ids.slice(1) : [])) }
}
const poisoned = d("poisoned key")
const signalOf = (source: CacheSignalEvent["source"], catastrophic: boolean, oid: string): CacheSignalEvent =>
  catastrophic
    ? {
      severity: "catastrophic",
      kind: "false_hit_soundness_break",
      source,
      decisionId: "dec",
      epoch: 0,
      oid,
      target: "app",
      causeFingerprint: "poison",
      quarantinedKeys: [poisoned],
      detail: "cold check disagreed"
    }
    : {
      severity: "non_catastrophic",
      kind: source === "strict_bazel" ? "recurring_benign_miss" : "classifier_over_execution",
      source,
      decisionId: "dec",
      epoch: 0,
      oid,
      target: "app",
      causeFingerprint: "poison",
      notReusedReason: "version stamp",
      detail: "intentional"
    }

const judge = (state: State, step: Step, inherent: boolean): Step => {
  const request = step.requests.find((r) => r.demand.kind === "judgeBenignRecurrence")!
  const demand = request.demand as { readonly fingerprint: string; readonly scopeDigest: string }
  const payload = inherent
    ? { judgment: "inherent", rationale: "intentional version stamp", modelDigest: d("model") }
    : { judgment: "actionable", rationale: null, modelDigest: null }
  return CacheTriage.recurrenceJudged(state, demand.fingerprint, answer(request.key, demand.scopeDigest, HOST, payload))
}

/** Lines with c0..c3: fresh, with one prior occurrence of the pattern, and with the pattern silenced. */
const cacheLines = (source: CacheSignalEvent["source"]) => {
  const fresh = foldAll(line(), history(4), pkgWorld)
  const recurring = CacheTriage.triage(fresh, signalOf(source, false, "c1")).state
  const second = CacheTriage.triage(recurring, signalOf(source, false, "c2"))
  const silenced = judge(second.state, second, true).state
  expect(silenced.cache.silences).toHaveLength(1)
  return { fresh, recurring, silenced }
}
const lines = { strict_bazel: cacheLines("strict_bazel"), classifier: cacheLines("classifier") }

const cacheTable = (impl: Impl): Array<number> =>
  (["strict_bazel", "classifier"] as const).flatMap((source) =>
    bits.flatMap((catastrophic) =>
      bits.flatMap((silenced) =>
        bits.flatMap((recurring) =>
          bits.map((inherent) => {
            const base = lines[source]
            const s = silenced ? base.silenced : recurring ? base.recurring : base.fresh
            let step = impl.triage(s, signalOf(source, catastrophic, "c3"))
            const has = (kind: string) => step.requests.some((r) => r.demand.kind === kind)
            const fact = (prefix: string) => step.facts.some((f) => f.startsWith(prefix))
            let mask = (has("quarantineCache") ? 1 : 0) + (fact("unsilenced:") ? 2 : 0) +
              (fact("incident:cache_catastrophic") ? 4 : 0) + (fact("suppressed:") ? 8 : 0) +
              (step.state.cache.passive + step.state.cache.catastrophic > s.cache.passive + s.cache.catastrophic
                ? 16
                : 0) +
              (has("proposeCacheFix") ? 32 : 0) + (has("judgeBenignRecurrence") ? 64 : 0)
            if (has("judgeBenignRecurrence")) {
              step = judge(step.state, step, inherent)
              if (fact("silenced:")) mask += 128
            }
            if (!step.state.cache.quarantined.includes(poisoned)) mask += 256
            const covered = step.state.cache.silences.some((r) =>
              r.source === source && matchesGlob(r.targetPattern, "app")
            )
            return mask + (covered ? 512 : 0)
          })
        )
      )
    )
  )

const tables = (impl: Impl) => ({
  chain: chainTable(impl),
  lock: lockTable(impl),
  entitlement: entitlementTable(impl),
  cachetriage: cacheTable(impl)
})

// ---------------------------------------------------------------------------------------------------------------
// Bounded schedules over the real reducer.

const EVENTS = [
  "derive",
  "prove",
  "prove_stale_epoch",
  "prove_missing_label",
  "prove_reused_cold",
  "trap",
  "fence",
  "queue",
  "acquire_a",
  "acquire_b",
  "lose",
  "replace",
  "conflict",
  "release",
  "move",
  "crash",
  "duplicate"
] as const
type EventName = (typeof EVENTS)[number]

interface Bounds {
  readonly commits: number
  readonly traps: number
  readonly fences: number
  readonly moves: number
  readonly acquires: number
  readonly crashes: number
  readonly duplicates: number
}
const EXHAUSTIVE: Bounds = { commits: 4, traps: 1, fences: 0, moves: 2, acquires: 2, crashes: 1, duplicates: 1 }
const RANDOM: Bounds = { commits: 4, traps: 2, fences: 2, moves: 2, acquires: 2, crashes: 1, duplicates: 1 }

type Delivery = { readonly kind: "promote"; readonly proof: Proof } | {
  readonly kind: "event"
  readonly event: CoreEvent
}

interface Sys {
  readonly key: string
  readonly state: State
  readonly before: State | null
  readonly last: Delivery | null
  readonly writerA: Lock | null
  readonly used: Bounds
}

interface Edge {
  readonly next: Sys
  readonly facts: ReadonlyArray<string>
  readonly violations: ReadonlyArray<string>
}

const ZERO: Bounds = { commits: 0, traps: 0, fences: 0, moves: 0, acquires: 0, crashes: 0, duplicates: 0 }

/** Admissibility as the Lean `Chain.Proof` flags, computed without `Proof.denials`. */
const flags = (pre: State, proof: Proof) => {
  const required = requiredIds(pre, proof.subject.oid)
  return {
    epochMatch: proof.subject.epoch === pre.epoch,
    allRequiredPresent: proof.required.length === required.length &&
      required.every((id) => proof.required.includes(id)),
    noOpenTrap: pre.openTraps.length === 0,
    nonEmptyRequired: required.length > 0,
    coldIsCold: !proof.fresh || proof.rows.every((row) => row.status === "passed_fresh")
  }
}

const position = (s: State) => (s.safeHead === null ? -1 : spineIndex(s, s.safeHead.oid))

const check = (pre: State, delivery: Delivery, post: State, facts: ReadonlyArray<string>): Array<string> => {
  const out: Array<string> = []
  if (delivery.kind === "promote" && post.safeHead !== pre.safeHead) {
    for (const [flag, ok] of Object.entries(flags(pre, delivery.proof))) if (!ok) out.push(`promoted_without:${flag}`)
    if (pre.headLock !== null || pre.incident !== null) out.push("promoted_while_held")
    if (position(post) < position(pre)) out.push("safe_backward")
  }
  if (delivery.kind === "event" && post.anchors.length !== pre.anchors.length) out.push("anchor_without_proof")
  if (post.epoch < pre.epoch || post.lastFence < pre.lastFence) out.push("fence_regressed")
  if (post.safeHead !== null && spineIndex(post, post.safeHead.oid) < 0) out.push("safe_off_line")
  if (new Set(post.replaced).size !== post.replaced.length) out.push("replaced_twice")
  for (const f of facts) {
    if (f.startsWith("replaced:") && pre.replaced.includes(f.slice(9))) out.push("replaced_twice")
  }
  if (delivery.kind === "event" && delivery.event.tag === "Lease" && facts.some((f) => f.startsWith("locked:"))) {
    const lock = delivery.event.lock
    if (
      pre.headLock !== null || lock.generation !== pre.generation || lock.expected !== pre.unsafeHead ||
      lock.fence !== pre.lastFence + 1 || lock.epoch !== pre.epoch
    ) out.push("stale_lock_accepted")
  }
  if (
    delivery.kind === "event" && delivery.event.tag === "Replaced" && published({ state: post, requests: [], facts })
  ) {
    if (pre.headLock === null || delivery.event.fence !== pre.headLock.fence) out.push("unfenced_replace")
  }
  const anchor = post.safeHead
  const settle = decide({
    preference: "safe",
    connected: true,
    accessOk: true,
    actual: null,
    proof: anchor === null ? null : { id: anchor.proof, oid: anchor.oid, epoch: anchor.epoch, revoked: false },
    epoch: post.epoch,
    descends: true,
    auditCurrent: true,
    reviewsSatisfied: true,
    mintsNewSha: false,
    recovering: post.incident !== null,
    disputed: null
  })
  if (settle.kind === "fast_forward" && (settle.to !== anchor?.oid || post.incident !== null)) out.push("bad_settle")
  return out
}

const ids = new Map<string, number>()
const texts = new Map<string, number>()
const textId = (text: string) => {
  if (!texts.has(text)) texts.set(text, texts.size)
  return texts.get(text)!
}
const stateIds = new WeakMap<State, number>()
const stateId = (s: State | null) => {
  if (s === null) return -1
  const cached = stateIds.get(s)
  if (cached !== undefined) return cached
  const json = JSON.stringify(s)
  if (!ids.has(json)) ids.set(json, ids.size)
  stateIds.set(s, ids.get(json)!)
  return ids.get(json)!
}
const sysOf = (raw: Omit<Sys, "key">, bounds: Bounds): Sys => {
  // A spent crash or duplicate can never use its snapshot or payload, and writer A's lock dies with its incident.
  const fields = {
    ...raw,
    before: raw.used.crashes >= bounds.crashes ? null : raw.before,
    last: raw.used.duplicates >= bounds.duplicates ? null : raw.last,
    writerA: raw.state.incident === null ? null : raw.writerA
  }
  const last = fields.last === null
    ? -1
    : textId(fields.last.kind === "promote" ? fields.last.proof.id : JSON.stringify(fields.last))
  const key = [
    stateId(fields.state),
    stateId(fields.before),
    last,
    fields.writerA === null ? -1 : textId(JSON.stringify(fields.writerA)),
    ...Object.values(fields.used)
  ].join(":")
  return { ...fields, key }
}

const root = (bounds: Bounds): Sys =>
  sysOf({ state: line(), before: null, last: null, writerA: null, used: ZERO }, bounds)

const deliver = (impl: Impl, s: State, delivery: Delivery) =>
  delivery.kind === "promote"
    ? { ...impl.promote(s, delivery.proof), facts: [] as ReadonlyArray<string> }
    : impl.reduce(s, delivery.event)

/** One event of the alphabet; `null` when it is not enabled or its bound is spent. */
const stepOf = (impl: Impl, sys: Sys, name: EventName, bounds: Bounds): Edge | null => {
  const s = sys.state
  const use = (field: keyof Bounds) => ({ ...sys.used, [field]: sys.used[field] + 1 })
  const spent = (field: keyof Bounds) => sys.used[field] >= bounds[field]
  const local = (state: State, field: keyof Bounds): Edge => ({
    next: sysOf({ ...sys, state, used: use(field) }, bounds),
    facts: [],
    violations: state.epoch < s.epoch ? ["fence_regressed"] : []
  })
  const send = (delivery: Delivery, used = sys.used, writerA = sys.writerA): Edge | null => {
    const t = deliver(impl, s, delivery)
    if (t.state === s) return null
    const captured = writerA ?? (t.state.incident?.phase === "awaiting_lock" ? lockFor(t.state) : null)
    return {
      next: sysOf({ state: t.state, before: s, last: delivery, writerA: captured, used }, bounds),
      facts: t.facts,
      violations: check(s, delivery, t.state, t.facts)
    }
  }
  const tip = s.unsafeHead
  const onLine = tip !== null && spineIndex(s, tip) >= 0
  switch (name) {
    case "derive": {
      const held = nextHeld(s)
      const fresh = s.incident === null && s.headLock === null && !spent("commits")
      if (held === null && !fresh) return null
      const commit = held !== null
        ? spineIndex(s, held.parents[0] ?? "") >= 0 ? held : { ...held, parents: [s.cursor!] }
        : commitAt(sys.used.commits, { parents: s.cursor === null ? [] : [s.cursor] })
      const done = fold(s, commit, world)
      const state = done.tag === "done" ? done.state : held !== null ? disposeHeld(s, held.oid) : s
      return {
        next: sysOf({ ...sys, state, used: held !== null ? sys.used : use("commits") }, bounds),
        facts: [],
        violations: []
      }
    }
    case "prove":
      return onLine ? send({ kind: "promote", proof: proofFor(s, tip) }) : null
    case "prove_stale_epoch": {
      if (!onLine) return null
      const entry = s.spine[spineIndex(s, tip)]!
      return send({
        kind: "promote",
        proof: proofFor(s, tip, (r) => r, { subject: { ...entry.subject, epoch: s.epoch + 1 } })
      })
    }
    case "prove_missing_label": {
      if (!onLine) return null
      const proof = proofFor(s, tip)
      return send({ kind: "promote", proof: reseal({ ...proof, required: proof.required.slice(1) }) })
    }
    case "prove_reused_cold": {
      const source = s.safeHead?.proof
      if (!onLine || source === undefined) return null
      const proof = proofFor(
        s,
        tip,
        (rows) => rows.map((row, i) => (i === 0 ? { ...row, status: "reused", sourceProof: source } : row))
      )
      return send({ kind: "promote", proof })
    }
    case "trap":
      return spent("traps") || s.incident !== null
        ? null
        : local({ ...s, openTraps: [...s.openTraps, `trap${sys.used.traps}`] }, "traps")
    case "fence":
      return spent("fences") || s.incident !== null
        ? null
        : local({ ...s, epoch: s.epoch + 1, generation: s.generation + 1, openTraps: [] }, "fences")
    case "move": {
      if (spent("moves") || s.incident?.phase !== "awaiting_lock") return null
      const last = s.spine[s.spine.length - 1]!.oid
      return local(Heads.advanceUnsafe(s, tip === last ? s.spine[s.spine.length - 2]!.oid : last), "moves")
    }
    case "queue": {
      if (s.incident !== null || !onLine || s.spine.length < 3) return null
      const from = Math.max(0, position(s))
      if (from + 1 >= spineIndex(s, tip)) return null
      return send(
        {
          kind: "event",
          event: {
            tag: "Diverged",
            base: s.spine[from]!.oid,
            proposed: tip,
            predicate: d("queue"),
            trigger: "queue",
            withdrawn: [s.spine[from + 1]!.oid]
          }
        },
        sys.used,
        null
      )
    }
    case "acquire_a":
    case "acquire_b": {
      if (s.incident === null || spent("acquires")) return null
      const lock = name === "acquire_a" ? sys.writerA : lockFor(s, { id: `B${s.lastFence + 1}`, owner: "writerB" })
      return lock === null
        ? null
        : send({ kind: "event", event: { tag: "Lease", op: "acquired", lock } }, use("acquires"))
    }
    case "lose":
    case "release":
      return s.headLock === null
        ? null
        : send({ kind: "event", event: { tag: "Lease", op: name === "lose" ? "lost" : "released", lock: s.headLock } })
    case "replace":
      return s.headLock === null || s.incident?.phase !== "locked"
        ? null
        : send({ kind: "event", event: replacement(s, s.headLock.fence) })
    case "conflict": {
      const key = replaceKey(s)
      if (key === null) return null
      const reply = answer(key, s.incident!.id, HOST, { conflict: [s.unsafeHead!] })
      return send({ kind: "event", event: { tag: "Observed", reply } })
    }
    case "crash": {
      if (sys.before === null || spent("crashes")) return null
      // The durable outbox of replaced intents outlives the crash; everything else rolls back.
      const replaced = [...new Set([...sys.before.replaced, ...s.replaced])]
      const state = { ...sys.before, replaced }
      return {
        next: sysOf({ ...sys, state, before: null, last: null, used: use("crashes") }, bounds),
        facts: [],
        violations: []
      }
    }
    case "duplicate":
      return sys.last === null || spent("duplicates") ? null : send(sys.last, use("duplicates"))
  }
}

/**
 * A proof attempt reads only the line state. When the implementation returns
 * that state unchanged, the event is disabled for every schedule at that
 * state, regardless of snapshot, duplicate, writer or remaining bounds.
 * An enabled edge still carries all four, so compute and check it per class.
 * Never share a refusal between implementations, including mutants.
 */
const machine = (impl: Impl, bounds: Bounds) => {
  const memo = new Map<string, Edge | null>()
  const refused = new Map<number, Set<EventName>>()
  return (sys: Sys, name: EventName): Edge | null => {
    const proof = name === "prove" || name === "prove_stale_epoch" || name === "prove_missing_label" ||
      name === "prove_reused_cold"
    const line = stateId(sys.state)
    if (proof && refused.get(line)?.has(name)) return null
    const key = `${sys.key}|${name}`
    const known = memo.get(key)
    if (known !== undefined) return known
    const edge = stepOf(impl, sys, name, bounds)
    if (proof && edge === null) {
      const disabled = refused.get(line) ?? new Set<EventName>()
      disabled.add(name)
      refused.set(line, disabled)
    } else {
      memo.set(key, edge)
    }
    return edge
  }
}

/** Breadth-first over equivalence classes until every bounded schedule is covered, or the first violation. */
const explore = (impl: Impl, stopAtFirst: boolean) => {
  const step = machine(impl, EXHAUSTIVE)
  const start = root(EXHAUSTIVE)
  const seen = new Map<string, Sys>([[start.key, start]])
  const violations: Array<string> = []
  let queue = [start]
  let transitions = 0
  while (queue.length > 0) {
    const next: Array<Sys> = []
    for (const sys of queue) {
      for (const name of EVENTS) {
        const edge = step(sys, name)
        if (edge === null) continue
        transitions++
        violations.push(...edge.violations.map((v) => `${name}:${v}`))
        if (stopAtFirst && violations.length > 0) return { states: seen, transitions, violations }
        if (!seen.has(edge.next.key)) {
          seen.set(edge.next.key, edge.next)
          next.push(edge.next)
        }
      }
    }
    queue = next
  }
  return { states: seen, transitions, violations }
}

const mulberry32 = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

const WITNESSES = ["promotion", "trap", "expired_lock_recovery", "failed_rebase", "settlement"] as const

const walk = (impl: Impl, traces: number, length: number) => {
  const step = machine(impl, RANDOM)
  const violations: Array<string> = []
  const witnesses = new Map<string, number>()
  let steps = 0
  for (let seed = 1; seed <= traces; seed++) {
    const random = mulberry32(seed)
    const note = (witness: string) => {
      if (!witnesses.has(witness)) witnesses.set(witness, seed)
    }
    let sys = root(RANDOM)
    let lost = false
    for (let i = 0; i < length; i++) {
      steps++
      const name = EVENTS[Math.floor(random() * EVENTS.length)]!
      const edge = step(sys, name)
      if (edge === null) continue
      violations.push(...edge.violations.map((v) => `seed ${seed} step ${i} ${name}:${v}`))
      if (name === "prove" && edge.next.state.safeHead !== sys.state.safeHead) note("promotion")
      if (name === "trap" && step(edge.next, "prove") === null) note("trap")
      if (edge.facts.includes("lease_lost")) lost = true
      if (lost && edge.facts.some((f) => f.startsWith("replaced:"))) note("expired_lock_recovery")
      if (edge.facts.some((f) => f.startsWith("blocked:"))) note("failed_rebase")
      sys = edge.next
    }
    if (sys.state.safeHead !== null && sys.state.incident === null) note("settlement")
  }
  return { steps, violations, witnesses }
}

// ---------------------------------------------------------------------------------------------------------------

describe("P40 Lean models", () => {
  it("P40 keeps the lifecycle fixture current and rechecks the proofs where Lean is installed", () => {
    execFileSync(process.execPath, ["spec/lean/lifecycle/check.mjs", "--test"], {
      cwd: new URL("../../", import.meta.url),
      timeout: 110000,
      stdio: "pipe"
    })
    for (const model of ["Chain", "Lock", "Entitlement", "CacheTriage"]) {
      const source = readFileSync(new URL(`../../spec/lean/lifecycle/${model}.lean`, import.meta.url), "utf8")
      expect(source, model).not.toMatch(/\b(?:axiom|sorry|admit|native_decide)\b/)
      expect(source.match(/^theorem \w+/gm)!.length, model).toBe(source.match(/\btheorem\b/g)!.length)
    }
    expect([lean.chain.length, lean.lock.length, lean.entitlement.length, lean.cachetriage.length])
      .toEqual([96, 36, 192, 32])
  }, 120000)

  it("P40 agrees with every Chain, Lock, Entitlement and CacheTriage reference row", () => {
    const live = tables(real)
    expect(live.chain).toEqual(lean.chain)
    expect(live.lock).toEqual(lean.lock)
    expect(live.entitlement).toEqual(lean.entitlement)
    expect(live.cachetriage).toEqual(lean.cachetriage)
  })
})

describe("P40 bounded schedules", () => {
  it("agrees with independent proof attempts across snapshots, duplicates, budgets and mutants", () => {
    const start = root(EXHAUSTIVE)
    const derived = stepOf(real, start, "derive", EXHAUSTIVE)!.next
    const proved = stepOf(real, derived, "prove", EXHAUSTIVE)!.next
    const advanced = stepOf(real, proved, "derive", EXHAUSTIVE)!.next
    for (const impl of [real, ...MUTANTS]) {
      const step = machine(impl, EXHAUSTIVE)
      for (const sys of [start, derived, proved, advanced]) {
        const spent = sysOf({
          ...sys,
          before: null,
          last: null,
          used: { ...sys.used, duplicates: 1, crashes: 1 }
        }, EXHAUSTIVE)
        expect(spent.key).not.toBe(sys.key)
        for (const name of EVENTS.filter((event) => event.startsWith("prove"))) {
          for (const from of [sys, spent]) {
            expect(step(from, name), `${impl.name}: ${from.key} ${name}`).toEqual(stepOf(impl, from, name, EXHAUSTIVE))
          }
        }
      }
    }
  })

  it("P40 explores every schedule of <= 4 commits, 2 writers, 2 lease generations, 1 crash and 1 duplicate", () => {
    const run = explore(real, false)
    expect(run.violations).toEqual([])
    // The schedule count: every equivalence class reachable within the bounds, and every enabled event from each.
    expect([run.states.size, run.transitions]).toEqual([27287, 41145])
    // Progress: from every class with no incident or lock, at most a fence and one good proof promote the tip.
    const step = machine(real, { ...EXHAUSTIVE, fences: EXHAUSTIVE.fences + 1 })
    let idle = 0
    for (const sys of run.states.values()) {
      const s = sys.state
      if (s.incident !== null || s.headLock !== null || s.unsafeHead === null || s.safeHead?.oid === s.unsafeHead) {
        continue
      }
      if (spineIndex(s, s.unsafeHead) <= position(s)) continue
      idle++
      const clean = s.openTraps.length === 0 ? sys : step(sys, "fence")!.next
      expect(step(clean, "prove")?.next.state.safeHead?.oid, sys.key).toBe(s.unsafeHead)
    }
    expect(idle).toBeGreaterThan(0)
  }, 300000)

  it("P40 runs 10,000 seeded 100-step traces with zero violations and every witness", () => {
    const run = walk(real, 10000, 100)
    expect(run.steps).toBe(1_000_000)
    expect(run.violations).toEqual([])
    expect([...run.witnesses.keys()].sort()).toEqual([...WITNESSES].sort())
  }, 300000)

  it("P40 witnesses a catastrophic cache reorg: quarantine through the silence, cold truth, a fresh proof", () => {
    const { silenced } = lines.strict_bazel
    const s = Heads.promote(silenced, proofFor(silenced, "c1")).state
    const t = reduce(s, {
      tag: "CacheLookupRecorded",
      lookup: {
        lineage: s.lineage,
        epoch: s.epoch,
        oid: "c3",
        decisionId: "dec",
        source: "strict_bazel",
        obligation: s.obligations[0]!.id,
        target: "app",
        keyClass: "action",
        inputFingerprint: d("in"),
        expectedReuse: true,
        actualOutcome: "hit",
        notReusedReason: null,
        witnessDigest: d("w"),
        attempt: "a1",
        signal: signalOf("strict_bazel", true, "c3")
      }
    })
    expect(t.state.cache.silences).toEqual([])
    expect(t.requests[0]!.demand).toMatchObject({ kind: "quarantineCache", keys: [poisoned] })
    expect(t.state.incident).toMatchObject({ trigger: "cache_catastrophic", captured: "c3" })
    const cold = t.requests.find((r) => r.demand.kind === "probe")!
    const passed = reduce(t.state, {
      tag: "Observed",
      reply: answer(cold.key, (cold.demand as { bracket: string }).bracket, HOST, {
        outcome: "pass",
        fingerprint: null
      })
    })
    expect(passed.facts).toEqual(["reverify:c3"])
    expect(passed.state.epoch).toBe(s.epoch + 1)
    const v = passed.state.verifying!
    // A reused row under the cold re-verification is refused; only a reuse-free proof repairs the line.
    const reused = proofFor(
      passed.state,
      "c3",
      (rows) => rows.map((row, i) => (i === 0 ? { ...row, status: "reused", sourceProof: s.safeHead!.proof } : row))
    )
    const refused = reduce(passed.state, { tag: "Observed", reply: answer(v.key, v.subject, HOST, reused) })
    expect(refused.facts).toContain("conflict:reverify")
    const repaired = reduce(passed.state, {
      tag: "Observed",
      reply: answer(v.key, v.subject, HOST, proofFor(passed.state, "c3"))
    })
    expect(repaired.facts).toEqual(["repaired_same_oid:c3", "promoted:c3"])
    expect(repaired.state.safeHead).toMatchObject({ oid: "c3", epoch: s.epoch + 1 })
  })
})

/** What kills each mutant first: the reference tables that disagree, else the first schedule violation. */
const KILLED_BY: Readonly<Record<string, ReadonlyArray<string>>> = {
  "remove epoch check": ["table:chain"],
  "remove all-label check": ["table:chain"],
  "remove trap veto": ["table:chain"],
  "remove outbox dedupe": ["table:lock"],
  "remove cold bypass": ["schedule:prove_reused_cold:promoted_without:coldIsCold"],
  "remove catastrophic-silence veto": ["table:cachetriage"]
}

describe("P40 mutants", () => {
  it.each(MUTANTS.map((m) => [m.name, m] as const))("P40 kills the mutant: %s", (_, mutant) => {
    const live = tables(mutant)
    const killedBy = Object.entries(live).filter(([model, rows]) =>
      JSON.stringify(rows) !== JSON.stringify(lean[model as keyof typeof lean])
    ).map(([model]) => `table:${model}`)
    // A mutant no reference row tells apart must break an invariant in the bounded schedules.
    if (killedBy.length === 0) killedBy.push(...explore(mutant, true).violations.map((v) => `schedule:${v}`))
    expect(killedBy, mutant.name).not.toEqual([])
    expect(KILLED_BY[mutant.name]).toEqual(killedBy)
  }, 300000)

  it("P40 kills 6/6 mutants", () => {
    expect(MUTANTS.map((m) => m.name)).toEqual([
      "remove epoch check",
      "remove all-label check",
      "remove trap veto",
      "remove outbox dedupe",
      "remove cold bypass",
      "remove catastrophic-silence veto"
    ])
  })
})
