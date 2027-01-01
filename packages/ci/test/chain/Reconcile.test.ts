import { describe, expect, it } from "vitest"
import * as Heads from "../../src/chain/Heads.ts"
import {
  answer,
  type Commit,
  disposeHeld,
  dropsOf,
  failureFingerprint,
  type Lock,
  nextHeld,
  type ProbeRole,
  type Requested,
  type State,
  type Transition
} from "../../src/chain/index.ts"
import {
  commitAt,
  d,
  drain,
  fold,
  foldAll,
  history,
  HOST,
  line,
  measureReply,
  proofFor,
  redRows,
  reduce,
  schedule,
  simpleWorld
} from "./harness.ts"

const world = simpleWorld(3)
type Fault = (applied: ReadonlySet<number>) => string | null

const original = (oid: string): number => Number(oid.replace(/r+$/, "").slice(1))
const appliedAt = (state: State, oid: string): Set<number> => {
  const upTo = state.spine.findIndex((e) => e.oid === oid)
  return new Set(state.spine.slice(0, upTo + 1).map((e) => original(e.oid)))
}

interface Log {
  readonly role: ProbeRole
  readonly oid: string
}

interface Host {
  readonly fault: Fault
  /** Overrides the oracle for one probe (flakes, infrastructure errors). */
  readonly override?: (
    role: ProbeRole,
    oid: string,
    count: number
  ) => { outcome: "pass" | "fail" | "flaky" | "infra"; fingerprint: string | null } | undefined
  /** Called after every probe with the probe count; may return a new state (arrivals). */
  readonly during?: (state: State, count: number) => State
  readonly conflict?: ReadonlyArray<string>
}

const lockFor = (state: State, overrides: Partial<Lock> = {}): Lock => ({
  id: `L${state.lastFence + 1}`,
  owner: "repair",
  fence: state.lastFence + 1,
  expected: state.unsafeHead!,
  epoch: state.epoch,
  baseProof: state.safeHead?.proof ?? null,
  generation: state.generation,
  lease: "lease",
  incident: state.incident!.id,
  ...overrides
})

const rebase = (state: State): ReadonlyArray<Commit> => {
  const drops = dropsOf(state.incident!)
  const blamed = new Set(drops)
  const base = drops.length > 0
    ? Math.min(...drops.map((oid) => state.spine.findIndex((e) => e.oid === oid))) - 1
    : state.spine.findIndex((e) => e.oid === state.incident!.spine[0])
  let parent = state.spine[base]!.oid
  return state.spine.slice(base + 1).filter((e) => !blamed.has(e.oid)).map((e) => {
    const commit = { oid: `${e.oid}r`, tree: `${e.tree}r`, parents: [parent], order: e.order, diff: d(["diff", e.oid]) }
    parent = commit.oid
    return commit
  })
}

/** Drive every non-measure request to completion; measure requests are returned. */
const drive = (start: Transition | { state: State; requests: ReadonlyArray<Requested> }, host: Host) => {
  let state = start.state
  const queue = [...start.requests]
  const log: Array<Log> = []
  const facts: Array<string> = "facts" in start ? [...start.facts] : []
  const measures: Array<Requested> = []
  while (queue.length > 0) {
    const request = queue.shift()!
    let next: Transition
    const demand = request.demand
    if (demand.kind === "probe") {
      const awaiting = state.incident!.awaiting!
      log.push({ role: awaiting.role, oid: awaiting.oid })
      const suspect = state.incident!.candidate === null ? null : state.incident!.spine[state.incident!.candidate]!
      const applied = awaiting.role === "minus_suspect"
        ? new Set([...appliedAt(state, awaiting.oid)].filter((i) => i !== original(suspect!)))
        : awaiting.role === "suspect_only"
        ? new Set([...appliedAt(state, state.incident!.spine[0]!), original(suspect!)])
        : appliedAt(state, awaiting.oid)
      const fingerprint = host.fault(applied)
      const reply = host.override?.(awaiting.role, awaiting.oid, log.length) ??
        { outcome: fingerprint === null ? "pass" as const : "fail" as const, fingerprint }
      next = reduce(state, { tag: "Observed", reply: answer(request.key, demand.bracket, HOST, reply) })
    } else if (demand.kind === "acquire") {
      next = reduce(state, { tag: "Lease", op: "acquired", lock: lockFor(state) })
    } else if (demand.kind === "replace") {
      if (host.conflict !== undefined) {
        next = reduce(state, {
          tag: "Observed",
          reply: answer(request.key, state.incident!.id, HOST, { conflict: [...host.conflict] })
        })
      } else {
        next = reduce(state, {
          tag: "Replaced",
          fence: state.headLock!.fence,
          intent: demand.intent,
          receipt: d(["receipt", demand.intent]),
          survivors: [...rebase(state)],
          dropped: [...dropsOf(state.incident!)]
        })
      }
    } else if (demand.kind === "release") {
      next = reduce(state, { tag: "Lease", op: "released", lock: state.headLock! })
    } else {
      measures.push(request)
      continue
    }
    state = next.state
    facts.push(...next.facts)
    queue.push(...next.requests)
    if (host.during !== undefined) state = host.during(state, log.length)
  }
  return { state, log, facts, measures }
}

/** Derive every held commit onto the rebuilt line, remapping parents to their rebased oids. */
const drainAndDerive = (state: State): State => {
  const drained = drain(state)
  let next = drained.state
  for (const commit of drained.commits) {
    const parent = commit.parents[0]!
    const remapped = next.spine.some((e) => e.oid === parent) ? commit : { ...commit, parents: [next.cursor!] }
    const done = fold(next, remapped, world)
    if (done.tag !== "done") throw new Error(`${commit.oid}: ${done.reason}`)
    next = done.state
  }
  return next
}

/** A line c0..c{n} with c0 promoted to safeHead and the tip under measurement. */
const anchored = (n: number): State => {
  const first = schedule(foldAll(line(), [commitAt(0)], world))
  const safe = reduce(first.state, measureReply(first.state, proofFor(first.state, "c0"))).state
  return foldAll(safe, history(n, 1), world)
}

const failTip = (state: State, fingerprint: string): Transition => {
  const measuring = schedule(state)
  const tip = measuring.state.unsafeHead!
  return reduce(
    measuring.state,
    measureReply(measuring.state, proofFor(measuring.state, tip, redRows(["u1"], fingerprint)))
  )
}

const count = (log: ReadonlyArray<Log>, role: ProbeRole) => log.filter((p) => p.role === role).length

describe("P17 leapfrog", () => {
  it("verifies A8 first, drops only A5, rebases A6-A9 and drains A10 once", () => {
    const first = schedule(foldAll(line(), [commitAt(0)], world))
    expect(first.requests).toHaveLength(1)
    const stacked = foldAll(first.state, history(8, 1), world)
    expect(schedule(stacked).requests).toEqual([])
    const released = reduce(stacked, measureReply(stacked, proofFor(stacked, "c0")))
    expect(released.facts).toEqual(["promoted:c0"])
    expect(released.requests).toHaveLength(1)
    expect(released.state.verifying!.oid).toBe("c8")
    const red = reduce(
      released.state,
      measureReply(released.state, proofFor(released.state, "c8", redRows(["u2"], "F5")))
    )
    expect(red.state.incident).toMatchObject({ trigger: "failure", fingerprint: "F5", captured: "c8" })
    let submitted = false
    const result = drive(red, {
      fault: (applied) => (applied.has(5) ? "F5" : null),
      during: (state, probes) => {
        if (probes === 1 && state.cursor === "c8") {
          const arrival = fold(state, commitAt(9), world)
          if (arrival.tag !== "done") throw new Error("A9 refused")
          expect(arrival.verdict.needs).not.toContain("held")
          return arrival.state
        }
        if (state.headLock !== null && !submitted) {
          submitted = true
          const arrival = fold(state, commitAt(10, { parents: ["c9"] }), world)
          expect(arrival).toMatchObject({
            tag: "done",
            verdict: { readiness: "blocked", needs: ["held"] },
            decision: null
          })
          return arrival.tag === "done" ? arrival.state : state
        }
        return state
      }
    })
    expect(result.log.filter((p) => p.role === "midpoint").map((p) => p.oid)).toEqual(["c4", "c6", "c5"])
    expect(result.log.find((p) => p.role === "reproduce")!.oid).toBe("c5")
    expect(result.facts).toContain("blame:c5")
    expect(result.facts).toContain("dropped:c5")
    expect(result.state.closed).toEqual([{
      id: red.state.incident!.id,
      trigger: "failure",
      outcome: "dropped",
      blamed: ["c5"]
    }])
    expect(result.state.safeHead!.oid).toBe("c0")
    // A10 arrived during the lock: it waited behind the rebased survivors and drains once.
    expect(submitted).toBe(true)
    expect(result.state.held.map((c) => c.oid)).toEqual(["c6r", "c7r", "c8r", "c9r", "c10"])
    const rebuilt = drainAndDerive(result.state)
    expect(rebuilt.spine.map((e) => e.oid)).toEqual(["c0", "c1", "c2", "c3", "c4", "c6r", "c7r", "c8r", "c9r", "c10"])
    expect(rebuilt.held).toEqual([])
    const verify = schedule(rebuilt)
    expect(verify.state.verifying!.oid).toBe("c10")
    const promoted = reduce(verify.state, measureReply(verify.state, proofFor(verify.state, "c10")))
    expect(promoted.state.safeHead!.oid).toBe("c10")
  })

  it("promotes A8 directly on the all-green arm, leaving A1-A7 unproved", () => {
    const first = schedule(foldAll(line(), [commitAt(0)], world))
    const stacked = foldAll(first.state, history(8, 1), world)
    const released = reduce(stacked, measureReply(stacked, proofFor(stacked, "c0")))
    const promoted = reduce(released.state, measureReply(released.state, proofFor(released.state, "c8")))
    expect(promoted.facts).toEqual(["promoted:c8"])
    expect(promoted.state.proofs.map((p) => p.oid)).toEqual(["c0", "c8"])
    expect(promoted.requests).toEqual([])
  })
})

describe("P18 non-monotone bisection", () => {
  it("uses at most 4 midpoints on a monotone 16-commit break", () => {
    const result = drive(failTip(anchored(16), "F9"), { fault: (a) => (a.has(9) ? "F9" : null) })
    expect(count(result.log, "midpoint")).toBeLessThanOrEqual(4)
    expect(result.facts).toContain("blame:c9")
    expect(count(result.log, "audit")).toBe(7)
  })

  it("audits the prefix, keeps the repair at 5, drops 12, and finds the failure at 14 in the rebuilt suffix", () => {
    const fault: Fault = (a) => a.has(3) && !a.has(5) ? "A" : a.has(12) ? "B" : a.has(14) ? "C" : null
    const first = drive(failTip(anchored(16), "B"), { fault })
    const audited = first.log.filter((p) => p.role === "audit").map((p) => p.oid)
    expect(audited).toEqual(["c1", "c2", "c3", "c4", "c5", "c6", "c7", "c9"])
    expect(first.facts).toContain("blame:c12")
    expect(first.state.closed[0]!.blamed).toEqual(["c12"])
    const rebuilt = drainAndDerive(first.state)
    expect(rebuilt.spine.some((e) => e.oid === "c5")).toBe(true)
    expect(rebuilt.spine.some((e) => e.oid === "c12")).toBe(false)
    const second = drive(failTip(rebuilt, "C"), { fault })
    expect(second.facts).toContain("blame:c14r")
    expect(second.state.closed.map((c) => c.blamed)).toEqual([["c12"], ["c14r"]])
  })

  it("halts a two-commit interaction as a visible conflict with zero blame", () => {
    const result = drive(failTip(anchored(16), "XY"), { fault: (a) => (a.has(6) && a.has(9) ? "XY" : null) })
    expect(result.facts).toContain("conflict:interaction")
    expect(result.state.incident).toMatchObject({ phase: "conflict", outcome: "conflict", blamed: [] })
    expect(result.state.headLock).toBeNull()
    expect(result.state.spine).toHaveLength(17)
  })

  it("leaves the original tip intact on a textual rebase conflict and names the blocked work", () => {
    const result = drive(failTip(anchored(8), "F3"), { fault: (a) => (a.has(3) ? "F3" : null), conflict: ["c6"] })
    expect(result.facts).toContain("blocked:c6")
    expect(result.state.incident).toMatchObject({ phase: "blocked", outcome: "textual_conflict", blocked: ["c6"] })
    expect(result.state.spine).toHaveLength(9)
    expect(result.state.unsafeHead).toBe("c8")
    expect(result.state.headLock).toBeNull()
    expect(drain(result.state).commits).toEqual([])
  })

  it("clears a flake only after two fresh passes and blames no one", () => {
    const result = drive(failTip(anchored(4), "F"), { fault: () => null })
    expect(count(result.log, "reproduce") + count(result.log, "flake")).toBe(2)
    expect(result.state.closed[0]).toMatchObject({ outcome: "flake_cleared", blamed: [] })
  })

  it("halts without blame on unstable, mismatched, red-control, same-fingerprint and indeterminate evidence", () => {
    const unstable = drive(failTip(anchored(4), "F"), {
      fault: () => null,
      override: (role) => (role === "flake" ? { outcome: "fail", fingerprint: "F" } : undefined)
    })
    expect(unstable.facts).toContain("conflict:unstable")
    const mismatch = drive(failTip(anchored(4), "F"), {
      fault: (a) => (a.has(4) ? "F" : null),
      override: (role) => (role === "reproduce" ? { outcome: "fail", fingerprint: "G" } : undefined)
    })
    expect(mismatch.facts).toContain("conflict:fingerprint")
    const control = drive(failTip(anchored(4), "F"), {
      fault: (a) => (a.has(4) ? "F" : null),
      override: (role) => (role === "control" ? { outcome: "fail", fingerprint: "F" } : undefined)
    })
    expect(control.facts).toContain("conflict:control")
    // The tip still fails without the suspect: the search resumes above it, and the red control there halts.
    const minus = drive(failTip(anchored(6), "F"), {
      fault: (a) => (a.has(3) ? "F" : null),
      override: (role) => (role === "minus_suspect" ? { outcome: "fail", fingerprint: "F" } : undefined)
    })
    expect(minus.facts).toContain("rescan:c3")
    expect(minus.facts).toContain("conflict:control")
    const infra = drive(failTip(anchored(4), "F"), {
      fault: () => null,
      override: (role) => (role === "midpoint" ? { outcome: "infra", fingerprint: null } : undefined)
    })
    expect(infra.facts).toContain("conflict:indeterminate")
    expect(count(infra.log, "midpoint")).toBe(3)
    for (const halted of [unstable, mismatch, control, minus, infra]) expect(halted.state.incident!.blamed).toEqual([])
  })

  it("retries a flaky midpoint and blames a first-commit culprit without extra controls", () => {
    let flaked = false
    const result = drive(failTip(anchored(2), "F1"), {
      fault: (a) => (a.has(1) ? "F1" : null),
      override: (role) => {
        if (role !== "midpoint" || flaked) return undefined
        flaked = true
        return { outcome: "flaky", fingerprint: null }
      }
    })
    expect(result.log.map((p) => p.role)).toEqual(["midpoint", "midpoint", "reproduce", "minus_suspect"])
    expect(result.facts).toContain("blame:c1")
  })
})

describe("same-OID guard and cache repair", () => {
  const assumption = {
    id: "a1",
    scope: d("scope"),
    site: "u2",
    omits: ["u1"],
    guard: d("guard"),
    coverage: d("coverage"),
    status: "proposed" as const
  }
  const guarded = { ...world, assumptions: () => [assumption] }
  const armed = (): State => {
    const first = schedule(foldAll(line(), [commitAt(0)], guarded))
    const safe = reduce(first.state, measureReply(first.state, proofFor(first.state, "c0"))).state
    return foldAll(safe, history(3, 1), guarded)
  }
  const trap = (state: State) =>
    reduce(state, {
      tag: "Invalidated",
      evidence: { kind: "trap", oid: "c3", assumption: "a1", proof: null, keys: [] }
    })

  it("widens, runs cold truth at the same oid and advances epoch without dropping a commit", () => {
    const state = armed()
    expect(state.assumptions).toEqual([{ ...assumption, status: "armed" }])
    const trapped = trap(state)
    expect(trapped.facts.slice(0, 2)).toEqual(["widened:a1", `incident:guard:${trapped.state.incident!.id}`])
    expect(trapped.state.assumptions[0]!.status).toBe("violated_runtime")
    expect(trapped.state.openTraps).toEqual(["a1"])
    const cold = drive(trapped, { fault: () => null })
    expect(cold.log).toEqual([{ role: "cold", oid: "c3" }])
    // A cold pass fences the line but does not close it: a fresh complete proof of c3 must come first.
    expect(cold.facts).toContain("reverify:c3")
    expect(cold.facts).not.toContain("repaired_same_oid:c3")
    expect(cold.state.epoch).toBe(state.epoch + 1)
    expect(cold.state.generation).toBe(state.generation + 1)
    expect(cold.state.openTraps).toEqual([])
    expect(cold.state.closed).toEqual([])
    expect(cold.state.incident).not.toBeNull()
    expect(cold.state.safeHead!.oid).toBe("c0")
    expect(cold.measures.map((r) => r.demand)).toMatchObject([{ kind: "measure", fresh: true }])
    expect(cold.state.verifying!.oid).toBe("c3")
    expect(schedule(cold.state).requests).toEqual([])
    expect(Heads.promote(cold.state, proofFor(cold.state, "c3")).refused).toContain("incident")

    const repaired = reduce(cold.state, measureReply(cold.state, proofFor(cold.state, "c3")))
    expect(repaired.facts.slice(0, 2)).toEqual(["repaired_same_oid:c3", "promoted:c3"])
    expect(repaired.state.closed).toEqual([{
      id: trapped.state.incident!.id,
      trigger: "guard",
      outcome: "repaired_same_oid",
      blamed: []
    }])
    expect(repaired.state.incident).toBeNull()
    expect(repaired.state.safeHead).toMatchObject({ oid: "c3", epoch: state.epoch + 1 })
    expect(repaired.state.spine.map((e) => e.oid)).toEqual(state.spine.map((e) => e.oid))
  })

  it("halts a same-oid repair whose re-verification is stale, reused or incomplete", () => {
    const state = armed()
    const cold = drive(trap(state), { fault: () => null })
    const halted = (t: Transition) => {
      expect(t.state.incident).toMatchObject({ phase: "conflict", outcome: "conflict" })
      expect(t.state.closed).toEqual([])
      expect(t.state.safeHead!.oid).toBe("c0")
      expect(t.facts[t.facts.length - 1]).toBe("conflict:reverify")
    }
    // A proof from before the fence answers another epoch.
    const stale = reduce(cold.state, measureReply(cold.state, proofFor(state, "c3")))
    expect(stale.facts).toEqual([
      "denied:request_mismatch:epoch",
      "denied:request_mismatch:subject",
      "conflict:reverify"
    ])
    halted(stale)
    const reused = reduce(cold.state, measureReply(cold.state, proofFor(cold.state, "c3", undefined, { fresh: false })))
    expect(reused.facts).toEqual(["denied:fresh_required", "conflict:reverify"])
    halted(reused)
    const red = reduce(cold.state, measureReply(cold.state, proofFor(cold.state, "c3", redRows(["u1"], "G"))))
    expect(red.facts).toEqual(["denied:admissible_rows:u1:failed", "denied:fresh_means_fresh:u1", "conflict:reverify"])
    halted(red)
  })

  it("turns a failing cold run into bisection, and blocks without an anchor", () => {
    const bisected = drive(trap(armed()), { fault: (a) => (a.has(2) ? "G" : null) })
    expect(bisected.facts).toContain("blame:c2")
    const bare = foldAll(line(), history(2), guarded)
    const blocked = drive(
      reduce(bare, {
        tag: "Invalidated",
        evidence: { kind: "trap", oid: "c1", assumption: "a1", proof: null, keys: [] }
      }),
      {
        fault: () => "G"
      }
    )
    expect(blocked.facts).toContain("reconcile_blocked:no_anchor")
    expect(blocked.state.incident!.phase).toBe("blocked")
  })

  it("widens statically without an incident and reports unknown assumptions", () => {
    const state = armed()
    const statically = reduce(state, {
      tag: "Invalidated",
      evidence: { kind: "static", oid: "c3", assumption: "a1", proof: null, keys: [] }
    })
    expect(statically.state.assumptions[0]!.status).toBe("violated_static")
    expect(statically.state.incident).toBeNull()
    const unknown = reduce(state, {
      tag: "Invalidated",
      evidence: { kind: "trap", oid: "c3", assumption: "zz", proof: null, keys: [] }
    })
    expect(unknown.facts).toEqual(["unknown_assumption:zz"])
    expect(
      reduce(line(), {
        tag: "Invalidated",
        evidence: { kind: "trap", oid: "c3", assumption: null, proof: null, keys: [] }
      }).facts
    ).toEqual([])
  })
})

describe("P19 fenced lock", () => {
  const awaitingLock = () => {
    const opened = failTip(anchored(4), "F2")
    const run = drive(opened, { fault: (a) => (a.has(2) ? "F2" : null) })
    return run
  }
  const pending = (): State => {
    const opened = failTip(anchored(4), "F2")
    let state = opened.state
    let queue = [...opened.requests]
    while (queue[0]?.demand.kind === "probe") {
      const request = queue[0]!
      const awaiting = state.incident!.awaiting!
      const suspect = state.incident!.candidate === null ? null : state.incident!.spine[state.incident!.candidate]!
      const applied = awaiting.role === "minus_suspect"
        ? new Set([...appliedAt(state, awaiting.oid)].filter((i) => i !== original(suspect!)))
        : appliedAt(state, awaiting.oid)
      const next = reduce(state, {
        tag: "Observed",
        reply: answer(request.key, (request.demand as { bracket: string }).bracket, HOST, {
          outcome: applied.has(2) ? "fail" : "pass",
          fingerprint: applied.has(2) ? "F2" : null
        })
      })
      state = next.state
      queue = [...next.requests]
    }
    expect(queue[0]!.demand.kind).toBe("acquire")
    return state
  }

  it("completes the happy path once", () => {
    const run = awaitingLock()
    expect(run.state.closed[0]!.outcome).toBe("dropped")
    expect(run.state.lastFence).toBe(1)
    expect(run.state.replaced).toHaveLength(1)
  })

  it("rejects stale, ABA and foreign leases", () => {
    const state = pending()
    const lease = (lock: Lock) => reduce(state, { tag: "Lease", op: "acquired", lock }).facts
    expect(lease(lockFor(state, { incident: "other" }))).toEqual(["stale_lease:wrong_incident"])
    expect(lease(lockFor(state, { expected: "c2" }))).toEqual(["stale_lease:expected_oid"])
    expect(lease(lockFor(state, { fence: 7 }))).toEqual(["stale_lease:fence"])
    expect(lease(lockFor(state, { generation: state.generation - 1 }))).toEqual(["stale_lease:generation"])
    expect(lease(lockFor(state, { epoch: 9 }))).toEqual(["stale_lease:epoch"])
    const locked = reduce(state, { tag: "Lease", op: "acquired", lock: lockFor(state) }).state
    expect(reduce(locked, { tag: "Lease", op: "acquired", lock: lockFor(locked) }).facts).toEqual([
      "stale_lease:no_intent"
    ])
    expect(
      reduce({ ...locked, incident: { ...locked.incident!, phase: "awaiting_lock" } }, {
        tag: "Lease",
        op: "acquired",
        lock: lockFor(locked)
      }).facts
    ).toEqual(["stale_lease:already_locked"])
    expect(reduce(line(), { tag: "Lease", op: "acquired", lock: lockFor(state) }).facts).toEqual([
      "stale_lease:no_intent"
    ])
  })

  it("re-acquires with a new fence after a lost lease and never applies the old fence's replacement", () => {
    const state = pending()
    const first = reduce(state, { tag: "Lease", op: "acquired", lock: lockFor(state) })
    const oldLock = first.state.headLock!
    const intent = first.state.incident!.intent!
    const lost = reduce(first.state, { tag: "Lease", op: "lost", lock: oldLock })
    expect(lost.facts).toEqual(["lease_lost"])
    expect(lost.requests[0]!.demand.kind).toBe("acquire")
    const newIntent = lost.state.incident!.intent!
    expect(newIntent).not.toBe(intent)
    const stale = reduce(lost.state, {
      tag: "Replaced",
      fence: oldLock.fence,
      intent,
      receipt: d("r"),
      survivors: [],
      dropped: ["c2"]
    })
    expect(stale.facts).toEqual(["stale_replace:not_locked"])
    const relocked = reduce(lost.state, { tag: "Lease", op: "acquired", lock: lockFor(lost.state) })
    expect(relocked.state.headLock!.fence).toBe(2)
    const event = (overrides: object) => ({
      tag: "Replaced" as const,
      fence: 2,
      intent: newIntent,
      receipt: d("r"),
      survivors: [...rebase(relocked.state)],
      dropped: ["c2"],
      ...overrides
    })
    expect(reduce(relocked.state, event({ fence: 1 })).facts).toEqual(["stale_replace:fence"])
    expect(reduce(relocked.state, event({ intent })).facts).toEqual(["stale_replace:intent"])
    expect(reduce(relocked.state, event({ dropped: ["c3"] })).facts).toEqual(["stale_replace:dropped"])
    expect(reduce(relocked.state, event({ survivors: [] })).facts).toEqual(["stale_replace:survivors"])
    const applied = reduce(relocked.state, event({}))
    expect(applied.facts).toEqual([`replaced:${newIntent}`, "dropped:c2"])
    // A lost response after the ref commit is redelivered: it never replays.
    expect(reduce(applied.state, event({})).facts).toEqual(["stale_replace:not_locked"])
    expect(reduce({ ...applied.state, incident: { ...applied.state.incident!, phase: "locked" } }, event({})).facts)
      .toEqual(["stale_replace:already_replaced"])
    expect(reduce(applied.state, { tag: "Lease", op: "released", lock: oldLock }).facts).toEqual([
      "stale_lease:released"
    ])
    const lostAfter = reduce(applied.state, { tag: "Lease", op: "lost", lock: applied.state.headLock! })
    expect(lostAfter.state.incident).toBeNull()
    expect(lostAfter.facts).toEqual(["released:2", "drain"])
  })

  it("holds every arrival during the lock and refuses promotion", () => {
    const state = pending()
    const locked = reduce(state, { tag: "Lease", op: "acquired", lock: lockFor(state) }).state
    const arrival = fold(locked, commitAt(5), world)
    expect(arrival).toMatchObject({ tag: "done", verdict: { needs: ["held"] } })
    if (arrival.tag !== "done") throw new Error("refused")
    expect(arrival.state.unsafeHead).toBe("c4")
    expect(fold(arrival.state, commitAt(5), world)).toMatchObject({ state: { held: [{ oid: "c5" }] } })
    expect(schedule(locked).requests).toEqual([])
  })

  it("accepts one arrival during probing, then buffers the stream so the incident finishes", () => {
    let order = 17
    const result = drive(failTip(anchored(16), "F9"), {
      fault: (a) => (a.has(9) ? "F9" : null),
      during: (state) => {
        const arrival = fold(state, commitAt(order, { parents: [state.cursor!] }), world)
        order++
        return arrival.tag === "done" ? arrival.state : state
      }
    })
    expect(result.state.closed[0]!.blamed).toEqual(["c9"])
    expect(result.state.held.filter((c) => c.oid === "c17")).toEqual([])
    expect(result.state.held.length).toBeGreaterThan(8)
    expect(result.log.length).toBeLessThan(20)
  })

  it("halts as an interaction when an arrival during probing still fails without a suspect at the bracket's top", () => {
    // c3 arrives while c1 is probed. Bisection settles on c2, the last captured commit, and c3 without c2 still
    // fails with the incident's fingerprint: there is nothing above c2 to rescan.
    const result = drive(failTip(anchored(2), "F"), {
      fault: (a) => (a.has(2) || a.has(3) ? "F" : null),
      during: (state, probes) => {
        if (probes !== 1) return state
        const arrival = fold(state, commitAt(3, { parents: [state.cursor!] }), world)
        if (arrival.tag !== "done") throw new Error("refused")
        return arrival.state
      }
    })
    expect(result.state.cursor).toBe("c3")
    expect(result.state.incident!.spine).toEqual(["c0", "c1", "c2"])
    expect(result.log).toEqual([
      { role: "midpoint", oid: "c1" },
      { role: "reproduce", oid: "c2" },
      { role: "control", oid: "c1" },
      { role: "minus_suspect", oid: "c3" }
    ])
    expect(result.facts).toContain("conflict:interaction")
    expect(result.facts.filter((f) => f.startsWith("rescan:") || f.startsWith("blame:"))).toEqual([])
    expect(result.state.incident).toMatchObject({ phase: "conflict", outcome: "conflict", blamed: [] })
  })

  it("drains held arrivals one at a time, keeping the rest queued across an interruption", () => {
    const state = anchored(3)
    const run = drive(
      reduce(state, { tag: "Diverged", base: "c1", proposed: "c3", predicate: d("sync"), trigger: "sync" }),
      { fault: () => null }
    )
    const held = { ...run.state, held: [...run.state.held, commitAt(9, { parents: ["c3r"], order: 9 })] }
    expect(held.held.map((c) => c.oid)).toEqual(["c2r", "c3r", "c9"])
    // Nothing drains while an incident or the head lock holds the queue.
    expect(nextHeld({ ...held, incident: failTip(anchored(2), "F").state.incident })).toBeNull()
    expect(nextHeld({ ...held, headLock: lockFor(failTip(anchored(2), "F").state) })).toBeNull()
    expect(nextHeld(line())).toBeNull()
    const first = nextHeld(held)!
    expect(first.oid).toBe("c2r")
    const derived = fold(held, first, world)
    if (derived.tag !== "done") throw new Error("refused")
    // Deriving the entry disposed of it in the same state; the host stops here and resumes later.
    expect(derived.state.held.map((c) => c.oid)).toEqual(["c3r", "c9"])
    expect(nextHeld(derived.state)!.oid).toBe("c3r")
    // A refused entry is settled explicitly and only it leaves the queue.
    expect(fold(derived.state, { ...commitAt(9), parents: ["zz"] }, world).tag).toBe("refused")
    const settled = disposeHeld(derived.state, "c9")
    expect(settled.held.map((c) => c.oid)).toEqual(["c3r"])
    expect(disposeHeld(settled, "c9")).toBe(settled)
    const resumed = fold(settled, nextHeld(settled)!, world)
    if (resumed.tag !== "done") throw new Error("refused")
    expect(resumed.state.held).toEqual([])
    expect(resumed.state.spine.map((e) => e.oid)).toEqual(["c0", "c1", "c2r", "c3r"])
  })

  it("refuses a replacement without an incident and survivors without a parent", () => {
    const idle = anchored(2)
    const event = {
      tag: "Replaced" as const,
      fence: 1,
      intent: d("intent"),
      receipt: d("receipt"),
      survivors: [],
      dropped: []
    }
    expect(reduce(idle, event).facts).toEqual(["stale_replace:not_locked"])
    const state = pending()
    const locked = reduce(state, { tag: "Lease", op: "acquired", lock: lockFor(state) }).state
    const orphan = { oid: "c9r", tree: "t9r", parents: [], order: 9, diff: d(["diff", "c9"]) }
    expect(
      reduce(locked, {
        ...event,
        fence: locked.headLock!.fence,
        intent: locked.incident!.intent!,
        survivors: [orphan],
        dropped: [...dropsOf(locked.incident!)]
      }).facts
    ).toEqual(["stale_replace:survivors"])
  })

  it("rejects stale probe and replace replies", () => {
    const opened = failTip(anchored(4), "F2")
    const request = opened.requests[0]!
    const bracket = (request.demand as { bracket: string }).bracket
    expect(
      reduce(opened.state, {
        tag: "Observed",
        reply: answer(request.key, bracket, "mallory", { outcome: "pass", fingerprint: null })
      }).facts
    )
      .toEqual(["stale_reply:untrusted_issuer"])
    expect(
      reduce(opened.state, { tag: "Observed", reply: answer(request.key, bracket, HOST, { outcome: "maybe" }) }).facts
    )
      .toEqual(["invalid_reply:probe"])
    const state = pending()
    const locked = reduce(state, { tag: "Lease", op: "acquired", lock: lockFor(state) })
    const key = locked.requests[0]!.key
    expect(reduce(locked.state, { tag: "Observed", reply: answer(key, "wrong", HOST, { conflict: [] }) }).facts)
      .toEqual(["stale_reply:wrong_subject"])
    expect(
      reduce(locked.state, { tag: "Observed", reply: answer(key, locked.state.incident!.id, HOST, { nope: 1 }) }).facts
    )
      .toEqual(["invalid_reply:replace"])
  })
})

describe("P18 fail, fix, fail", () => {
  const midpoints = (log: ReadonlyArray<Log>) => log.filter((p) => p.role === "midpoint").map((p) => p.oid)

  it("moves past a midpoint in an earlier repaired failure of another fingerprint and blames the persistent one", () => {
    // fail@3 (A), fix@5, fail@8 (B): the first midpoint, c4, lands in the repaired window.
    const fault: Fault = (a) => a.has(3) && !a.has(5) ? "A" : a.has(8) ? "B" : null
    const result = drive(failTip(anchored(9), "B"), { fault })
    expect(midpoints(result.log)).toEqual(["c4", "c6", "c7", "c8"])
    expect(result.facts).not.toContain("conflict:fingerprint")
    expect(result.facts).toContain("blame:c8")
    expect(result.state.closed[0]).toMatchObject({ outcome: "dropped", blamed: ["c8"] })
  })

  it("isolates commit 12 on a 14-commit spine with fail@3, fix@5 and fail@12", () => {
    const fault: Fault = (a) => a.has(3) && !a.has(5) ? "A" : a.has(12) ? "B" : null
    const result = drive(failTip(anchored(13), "B"), { fault })
    expect(result.facts).toContain("blame:c12")
    expect(result.facts.filter((fact) => fact.startsWith("conflict:"))).toEqual([])
  })

  it("moves past a midpoint at 7 inside a longer repaired window", () => {
    const fault: Fault = (a) => a.has(3) && !a.has(8) ? "A" : a.has(12) ? "B" : null
    const result = drive(failTip(anchored(15), "B"), { fault })
    expect(midpoints(result.log)).toEqual(["c7", "c11", "c13", "c12"])
    expect(result.facts).toContain("blame:c12")
  })

  it("rescans above a suspect whose same-fingerprint red was repaired, reusing measured commits", () => {
    const fault: Fault = (a) => a.has(3) && !a.has(5) ? "F" : a.has(8) ? "F" : null
    const result = drive(failTip(anchored(9), "F"), { fault })
    expect(result.facts).toContain("rescan:c3")
    expect(result.facts).toContain("blame:c8")
    // c4 was measured before the rescan and is never run again as a midpoint.
    expect(midpoints(result.log)).toEqual(["c4", "c2", "c3", "c6", "c7", "c8"])
    expect(result.state.closed[0]).toMatchObject({ outcome: "dropped", blamed: ["c8"] })
  })

  it("answers a rescan midpoint from a commit already measured as-is", () => {
    // fail@1 (F) fixed by 2, and F again from 3: the first search settles on c1, whose red was repaired, and the
    // rescan above it lands on c3, measured in the first search.
    const fault: Fault = (a) => (a.has(1) && !a.has(2)) || a.has(3) ? "F" : null
    const result = drive(failTip(anchored(6), "F"), { fault })
    expect(result.facts).toContain("rescan:c1")
    expect(result.facts).toContain("blame:c3")
    expect(midpoints(result.log)).toEqual(["c3", "c1", "c2"])
  })

  it("names a failure by its failing units the same way wherever it is measured", () => {
    expect(failureFingerprint(["u2", "u1", "u2"])).toBe(failureFingerprint(["u1", "u2"]))
    expect(failureFingerprint(["u0"])).toBe(d(["red", "u0"]))
    expect(failureFingerprint(["u1"])).not.toBe(failureFingerprint(["u1", "u2"]))
  })
})

describe("queue withdrawal and sync rebase", () => {
  const lockedAfter = (opened: Transition) => {
    const acquire = opened.requests[0]!
    expect(acquire.demand.kind).toBe("acquire")
    return reduce(opened.state, { tag: "Lease", op: "acquired", lock: lockFor(opened.state) })
  }
  const commit = (oid: string, parent: string, order: number): Commit => ({
    oid,
    tree: `${oid}t`,
    parents: [parent],
    order,
    diff: d(["diff", oid])
  })
  const replacing = (state: State, survivors: ReadonlyArray<Commit>, dropped: ReadonlyArray<string>) =>
    reduce(state, {
      tag: "Replaced",
      fence: state.headLock!.fence,
      intent: state.incident!.intent!,
      receipt: d(["receipt", state.incident!.intent!]),
      survivors: [...survivors],
      dropped: [...dropped]
    })

  it("drops a withdrawn pull request that nobody blamed and replays the rest", () => {
    const state = anchored(4)
    const opened = reduce(state, {
      tag: "Diverged",
      base: "c0",
      proposed: "c4",
      predicate: d("queue"),
      trigger: "queue",
      withdrawn: ["c2"]
    })
    expect(opened.state.incident).toMatchObject({ trigger: "queue", withdrawn: ["c2"], blamed: [] })
    const run = drive(opened, { fault: () => null })
    expect(run.facts).toContain("dropped:c2")
    expect(run.state.closed[0]).toMatchObject({ trigger: "queue", outcome: "dropped", blamed: [] })
    expect(run.state.held.map((c) => c.oid)).toEqual(["c3r", "c4r"])
    const rebuilt = drainAndDerive(run.state)
    expect(rebuilt.spine.map((e) => e.oid)).toEqual(["c0", "c1", "c3r", "c4r"])
  })

  it("refuses a withdrawal outside the queue bracket or on another trigger", () => {
    const state = anchored(4)
    const diverge = (trigger: "queue" | "sync", withdrawn: ReadonlyArray<string>) =>
      reduce(state, {
        tag: "Diverged",
        base: "c2",
        proposed: "c4",
        predicate: d("q"),
        trigger,
        withdrawn: [...withdrawn]
      })
    expect(diverge("queue", ["c1"]).facts).toEqual(["reconcile_refused:queue:withdrawn"])
    expect(diverge("queue", ["c2"]).facts).toEqual(["reconcile_refused:queue:withdrawn"])
    expect(diverge("sync", ["c3"]).facts).toEqual(["reconcile_refused:sync:withdrawn"])
  })

  it("refuses a queue replacement that drops other commits than the withdrawn ones", () => {
    const state = anchored(4)
    const locked = lockedAfter(reduce(state, {
      tag: "Diverged",
      base: "c0",
      proposed: "c4",
      predicate: d("queue"),
      trigger: "queue",
      withdrawn: ["c2"]
    }))
    expect(replacing(locked.state, [commit("c4r", "c2", 4)], ["c3"]).facts).toEqual(["stale_replace:dropped"])
    expect(replacing(locked.state, [], ["c2", "c2"]).facts).toEqual(["stale_replace:dropped"])
  })

  it("accepts a sync rebase whose survivors are fewer because the remote already has a patch", () => {
    const state = anchored(3)
    const locked = lockedAfter(
      reduce(state, { tag: "Diverged", base: "c1", proposed: "c3", predicate: d("sync"), trigger: "sync" })
    )
    const order = (oid: string) => state.spine.find((e) => e.oid === oid)!.order
    const applied = replacing(locked.state, [commit("c3r", "c1", order("c3"))], ["c2"])
    expect(applied.facts).toEqual([`replaced:${locked.state.incident!.intent!}`, "dropped:c2"])
    expect(applied.state.spine.map((e) => e.oid)).toEqual(["c0", "c1"])
    expect(applied.state.held.map((c) => c.oid)).toEqual(["c3r"])
    expect(applied.state.incident).toMatchObject({ phase: "releasing", outcome: "rebased" })
  })

  it("accepts a sync rebase that moved nothing, and refuses survivors that do not account for the line", () => {
    const state = anchored(3)
    const locked = lockedAfter(
      reduce(state, { tag: "Diverged", base: "c1", proposed: "c3", predicate: d("sync"), trigger: "sync" })
    )
    const order = (oid: string) => state.spine.find((e) => e.oid === oid)!.order
    const none = replacing(locked.state, [], [])
    expect(none.state.spine.map((e) => e.oid)).toEqual(["c0", "c1", "c2", "c3"])
    expect(none.state.incident).toMatchObject({ outcome: "rebased" })
    // A survivor out of line order, a broken parent chain, a base below the bracket, or one survivor short.
    expect(replacing(locked.state, [commit("c3r", "c1", order("c2"))], ["c2"]).facts)
      .toEqual(["stale_replace:survivors"])
    expect(
      replacing(locked.state, [commit("c2r", "c1", order("c2")), commit("c3r", "c1", order("c3"))], []).facts
    ).toEqual(["stale_replace:survivors"])
    expect(replacing(locked.state, [commit("c1r", "c0", order("c1"))], []).facts).toEqual(["stale_replace:survivors"])
    expect(replacing(locked.state, [commit("c3r", "c1", order("c3"))], []).facts).toEqual(["stale_replace:survivors"])
    expect(replacing(locked.state, [commit("c3r", "c2", order("c3"))], ["c2"]).facts)
      .toEqual(["stale_replace:survivors"])
    expect(replacing(locked.state, [], ["c0"]).facts).toEqual(["stale_replace:dropped"])
  })
})

describe("divergence: sync, queue and audit", () => {
  it("rebases a sync divergence without blame", () => {
    const state = anchored(3)
    const opened = reduce(state, { tag: "Diverged", base: "c1", proposed: "c3", predicate: d("sync"), trigger: "sync" })
    expect(opened.requests[0]!.demand.kind).toBe("acquire")
    const run = drive(opened, { fault: () => null })
    expect(run.state.closed[0]).toMatchObject({ trigger: "sync", outcome: "rebased", blamed: [] })
    expect(run.state.held.map((c) => c.oid)).toEqual(["c2r", "c3r"])
    expect(
      reduce(run.state, { tag: "Diverged", base: "zz", proposed: "c1", predicate: d("q"), trigger: "queue" }).facts
    )
      .toEqual(["reconcile_refused:queue:no_anchor"])
  })

  it("revokes proofs after the audit anchor, records the disputed head and bisects from the anchor", () => {
    const first = schedule(foldAll(line(), [commitAt(0)], world))
    let state = reduce(first.state, measureReply(first.state, proofFor(first.state, "c0"))).state
    state = foldAll(state, history(4, 1), world)
    const measuring = schedule(state)
    state = reduce(measuring.state, measureReply(measuring.state, proofFor(measuring.state, "c4"))).state
    expect(state.safeHead!.oid).toBe("c4")
    const audit = reduce(state, { tag: "Diverged", base: "c0", proposed: "c4", predicate: d("cold"), trigger: "audit" })
    expect(audit.state.safeHead!.oid).toBe("c0")
    expect(audit.state.disputed).toBe("c4")
    expect(audit.state.revoked).toEqual([state.proofs[1]!.id])
    const run = drive(audit, { fault: (a) => (a.has(3) ? "R" : null) })
    expect(run.facts).toContain("blame:c3")
    expect(
      reduce(run.state, { tag: "Diverged", base: "c0", proposed: "c4", predicate: d("x"), trigger: "sync" }).facts
        .length
    )
      .toBeGreaterThan(0)
  })

  it("refuses a second incident and a failure without an anchor", () => {
    const opened = failTip(anchored(3), "F")
    expect(
      reduce(opened.state, { tag: "Diverged", base: "c0", proposed: "c3", predicate: d("x"), trigger: "queue" }).facts
    )
      .toEqual(["incident_open:queue"])
    const bare = foldAll(line(), history(3), world)
    const measuring = schedule(bare)
    const red = reduce(
      measuring.state,
      measureReply(measuring.state, proofFor(measuring.state, "c2", redRows(["u0"], "F")))
    )
    expect(red.facts).toContain("reconcile_refused:failure:no_anchor")
  })
})

describe("head revocation and reorg below the safe head", () => {
  const promotedTo = (n: number): State => {
    let state = anchored(n)
    const measuring = schedule(state)
    state = reduce(measuring.state, measureReply(measuring.state, proofFor(measuring.state, `c${n}`))).state
    expect(state.safeHead!.oid).toBe(`c${n}`)
    return state
  }

  it("revokes a proof by evidence, disputes the head, and clears the dispute on re-promotion", () => {
    const state = promotedTo(2)
    const revoked = reduce(state, {
      tag: "Invalidated",
      evidence: { kind: "proof", oid: "c2", assumption: null, proof: state.safeHead!.proof, keys: [] }
    })
    expect(revoked.facts).toEqual([`revoked:${state.safeHead!.proof}`])
    expect(revoked.state).toMatchObject({ safeHead: { oid: "c0" }, disputed: "c2" })
    const measuring = schedule(revoked.state)
    const again = reduce(
      measuring.state,
      measureReply(measuring.state, proofFor(measuring.state, "c2", undefined, { issuedSeq: 99 }))
    )
    expect(again.state).toMatchObject({ safeHead: { oid: "c2" }, disputed: null })
  })

  it("opens a failure incident with a derived fingerprint, and refuses promotion during it", () => {
    const state = anchored(3)
    const measuring = schedule(state)
    const red = reduce(
      measuring.state,
      measureReply(
        measuring.state,
        proofFor(
          measuring.state,
          "c3",
          (rows) => rows.map((r, i) => i === 0 ? { ...r, status: "failed" as const, tries: ["fail" as const] } : r)
        )
      )
    )
    expect(red.state.incident!.fingerprint).toBe(d(["red", "u0"]))
    expect(red.facts[0]).toMatch(/^denied:/)
    const { promote } = Heads
    expect(promote(red.state, proofFor(red.state, "c3")).refused).toContain("incident")
    const forged = reduce(
      measuring.state,
      measureReply(measuring.state, proofFor(measuring.state, "c3", redRows(["u0"], "F"), { issuer: "mallory" }))
    )
    expect(forged.state.incident).toBeNull()
  })

  it("keeps the latest kept anchor when a sync reorg drops the safe head, and none without one", () => {
    const state = promotedTo(3)
    const run = drive(
      reduce(state, { tag: "Diverged", base: "c1", proposed: "c3", predicate: d("sync"), trigger: "sync" }),
      { fault: () => null }
    )
    expect(run.state.safeHead!.oid).toBe("c0")
    const bare = foldAll(line(), history(3), world)
    const unanchored = drive(
      reduce(bare, { tag: "Diverged", base: "c0", proposed: "c2", predicate: d("sync"), trigger: "sync" }),
      { fault: () => null }
    )
    expect(unanchored.state.safeHead).toBeNull()
    expect(unanchored.state.held.map((c) => c.oid)).toEqual(["c1r", "c2r"])
  })

  it("skips anchors that left the spine when moving the safe head back", () => {
    const state = promotedTo(2)
    const ghost = { ...state.anchors[0]!, oid: "gone", proof: d("ghost") }
    const moved = Heads.revoke({ ...state, anchors: [ghost, ...state.anchors] }, [state.safeHead!.proof], [])
    expect(moved.state.safeHead!.oid).toBe("c0")
    const none = Heads.revoke({ ...state, anchors: [ghost, state.anchors[1]!] }, [state.safeHead!.proof], [])
    expect(none.state.safeHead).toBeNull()
  })
})

describe("culprit at the tip", () => {
  it("skips the minus-suspect control when the suspect is the tip, and orders red rows by unit", () => {
    const state = anchored(3)
    const measuring = schedule(state)
    const red = reduce(
      measuring.state,
      measureReply(measuring.state, proofFor(measuring.state, "c3", redRows(["u2", "u1"], "T")))
    )
    expect(red.state.incident!.fingerprint).toBe("T")
    const run = drive(red, { fault: (a) => (a.has(3) ? "T" : null) })
    expect(run.log.map((p) => p.role)).not.toContain("minus_suspect")
    expect(run.facts).toContain("blame:c3")
  })
})
