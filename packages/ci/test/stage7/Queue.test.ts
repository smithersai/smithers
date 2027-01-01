/**
 * P21 queue: a stack of pull requests #41–#45 on `main`. #42 is withdrawn while #45 verifies and #43's source commit
 * is replaced. The withdrawal is replayed and #45's stale pass redelivered. The universal reconciler (`queue`
 * trigger) drops #42 exactly once, the stack #41 / #43' / #44' / #45' is derived and scored afresh with no inherited
 * proof, review or `UNRUN` disposition, the original source branches stay as they were, and a conflicting dependent
 * pull request is held without dropping anything.
 */
import { describe, expect, it } from "vitest"
import * as Heads from "../../src/chain/Heads.ts"
import {
  answer,
  type Commit,
  disposeHeld,
  type Lock,
  nextHeld,
  type State,
  type Transition
} from "../../src/chain/index.ts"
import {
  applyReviews,
  commitGroup,
  emptyUltraLedger,
  memberDigest,
  plan,
  type ProposedGroup,
  reviewKey,
  reviewSubjectOf,
  unrunOf
} from "../../src/factory/Schedule.ts"
import {
  commitAt,
  d,
  fold,
  foldAll,
  HOST,
  line,
  measureReply,
  proofFor,
  reduce,
  schedule,
  simpleWorld
} from "../chain/harness.ts"
import { candidateOf, oidOf } from "../factory/fixtures.ts"

const world = simpleWorld(3)
const STACK = [41, 42, 43, 44, 45] as const

const commit = (oid: string, parent: string, order: number, tree = `${oid}t`): Commit => ({
  oid,
  tree,
  parents: [parent],
  order,
  diff: d(["diff", oid])
})

/** The source branch head of each pull request; #43's is replaced by a new commit. */
const sources: Readonly<Record<string, string>> = Object.fromEntries(STACK.map((pr) => [pr, oidOf(`source${pr}`)]))

/** `main` at c0 with a safe head, the stack integrated on top, and #45 under measurement. */
const stacked = () => {
  const first = schedule(foldAll(line(), [commitAt(0)], world))
  let state = reduce(first.state, measureReply(first.state, proofFor(first.state, "c0"))).state
  expect(state.safeHead!.oid).toBe("c0")
  let parent = "c0"
  for (const [i, pr] of STACK.entries()) {
    const done = fold(state, commit(`p${pr}`, parent, i + 1), world)
    if (done.tag !== "done") throw new Error(`#${pr} refused: ${done.reason}`)
    state = done.state
    parent = `p${pr}`
  }
  const measuring = schedule(state)
  expect(measuring.state.verifying!.oid).toBe("p45")
  // #45 passes, but its reply arrives only after #42 is withdrawn.
  const stalePass = measureReply(measuring.state, proofFor(measuring.state, "p45"))
  return { state: measuring.state, stalePass }
}

/** The queue's withdrawal of #42 from the integrated stack, as the host delivers it (and may deliver it again). */
const withdrawal = {
  tag: "Diverged" as const,
  base: "c0",
  proposed: "p45",
  predicate: d(["queue", "withdraw", 42]),
  trigger: "queue" as const,
  withdrawn: ["p42"]
}

const lockFor = (state: State): Lock => ({
  id: `L${state.lastFence + 1}`,
  owner: "queue",
  fence: state.lastFence + 1,
  expected: state.unsafeHead!,
  epoch: state.epoch,
  baseProof: state.safeHead?.proof ?? null,
  generation: state.generation,
  lease: "lease",
  incident: state.incident!.id
})

/** #43' is a new source commit; #44' and #45' are the same source branches replayed onto it. */
const survivors: ReadonlyArray<Commit> = [
  commit("p43x", "p41", 3, "t43-replaced"),
  commit("p44x", "p43x", 4),
  commit("p45x", "p44x", 5)
]

const replacedEvent = (state: State) => ({
  tag: "Replaced" as const,
  fence: state.headLock!.fence,
  intent: state.incident!.intent!,
  receipt: d(["receipt", state.incident!.intent!]),
  survivors: [...survivors],
  dropped: ["p42"]
})

const dropsIn = (transitions: ReadonlyArray<Transition>) =>
  transitions.flatMap((t) => t.facts).filter((f) => f.startsWith("dropped:"))

/** Derive every held arrival one at a time, as a durable host drains the queue. */
const drainHeld = (state: State): State => {
  let next = state
  for (let held = nextHeld(next); held !== null; held = nextHeld(next)) {
    const done = fold(next, held, world)
    next = done.tag === "done" ? done.state : disposeHeld(next, held.oid)
  }
  return next
}

describe("P21 queue", () => {
  it("P21 withdraws #42 while #45 verifies, drops it exactly once and rebuilds #41 / #43' / #44' / #45'", () => {
    const { state, stalePass } = stacked()
    const decisions = new Map(state.spine.map((e) => [e.oid, e.decision]))
    const log: Array<Transition> = []
    const apply = (from: State, event: Parameters<typeof reduce>[1]) => {
      const t = reduce(from, event)
      log.push(t)
      return t
    }

    const opened = apply(state, withdrawal)
    expect(opened.state.incident).toMatchObject({
      trigger: "queue",
      withdrawn: ["p42"],
      blamed: [],
      phase: "awaiting_lock"
    })
    expect(opened.state.verifying).toBeNull()
    expect(opened.requests.map((r) => r.demand.kind)).toEqual(["acquire"])

    // The replayed withdrawal finds the incident already open and changes nothing.
    const replay = apply(opened.state, withdrawal)
    expect(replay.facts).toEqual(["incident_open:queue"])
    expect(replay.state).toBe(opened.state)

    // #45's pass answers a measurement the withdrawal cancelled: it is stale and promotes nothing.
    const early = apply(opened.state, stalePass)
    expect(early.facts).toEqual(["stale_reply:unknown_key"])
    expect(early.state.safeHead!.oid).toBe("c0")

    const locked = apply(opened.state, { tag: "Lease", op: "acquired", lock: lockFor(opened.state) })
    expect(locked.requests.map((r) => r.demand.kind)).toEqual(["replace"])
    const replaced = apply(locked.state, replacedEvent(locked.state))
    expect(replaced.facts).toEqual([`replaced:${locked.state.incident!.intent}`, "dropped:p42"])
    expect(replaced.state.spine.map((e) => e.oid)).toEqual(["c0", "p41"])
    expect(replaced.state.held.map((c) => c.oid)).toEqual(["p43x", "p44x", "p45x"])

    // A redelivered replacement is refused; the lease release closes the incident once.
    expect(apply(replaced.state, replacedEvent(locked.state)).facts).toEqual(["stale_replace:not_locked"])
    const released = apply(replaced.state, { tag: "Lease", op: "released", lock: replaced.state.headLock! })
    expect(released.state.incident).toBeNull()
    expect(released.state.closed).toEqual([{
      id: locked.state.incident!.id,
      trigger: "queue",
      outcome: "dropped",
      blamed: []
    }])

    // Replaying the withdrawal and the stale pass after the reorg: no second incident, no second drop.
    expect(apply(released.state, withdrawal).facts).toEqual(["reconcile_refused:queue:no_anchor"])
    expect(apply(released.state, stalePass).facts).toEqual(["stale_reply:unknown_key"])
    expect(dropsIn(log)).toEqual(["dropped:p42"])

    const rebuilt = drainHeld(released.state)
    expect(rebuilt.spine.map((e) => e.oid)).toEqual(["c0", "p41", "p43x", "p44x", "p45x"])
    expect(rebuilt.held).toEqual([])
    // Rescored afresh: new decisions, no proof, anchor or label carried over from #43–#45.
    for (const oid of ["p43x", "p44x", "p45x"]) {
      const entry = rebuilt.spine.find((e) => e.oid === oid)!
      expect([...decisions.values()]).not.toContain(entry.decision)
      expect(rebuilt.proofs.some((p) => p.oid === oid)).toBe(false)
    }
    expect(rebuilt.anchors.map((a) => a.oid)).toEqual(["c0"])
    expect(rebuilt.epoch).toBe(state.epoch + 1)
    // The old #45 proof names a commit that is no longer on the line.
    expect(Heads.promote(rebuilt, proofFor(state, "p45")).refused).toContain("off_line")

    const measuring = schedule(rebuilt)
    expect(measuring.state.verifying!.oid).toBe("p45x")
    expect(reduce(measuring.state, stalePass).facts).toEqual(["stale_reply:unknown_key"])
    const promoted = reduce(measuring.state, measureReply(measuring.state, proofFor(measuring.state, "p45x")))
    expect(promoted.facts).toEqual(["promoted:p45x"])
  })

  it("P21 rescored candidates inherit no review approval, veto or UNRUN disposition, and keep their source branches", () => {
    const tip = (pr: number, suffix = "") => oidOf(`tip${pr}${suffix}`)
    const before = STACK.map((pr) => candidateOf(pr))
    const after = [
      before[0]!,
      candidateOf(43, { source: oidOf("source43-replaced"), integratedTip: tip(43, "x"), commits: [tip(43, "x")] }),
      candidateOf(44, { integratedTip: tip(44, "x"), commits: [tip(44, "x")] }),
      candidateOf(45, { integratedTip: tip(45, "x"), commits: [tip(45, "x")] })
    ]
    const treeOf = (oid: string) => d(["tree", oid])
    const keyOf = (group: ProposedGroup) => reviewKey(reviewSubjectOf(group, treeOf))
    const never = () => false
    const slotsBefore = plan({ candidates: before, confidenceBps: 9900, maxWidth: 8, overlaps: never })
    const groupsBefore = slotsBefore.flatMap((s) => (s.kind === "group" ? [s.group] : []))
    expect(groupsBefore.length).toBeGreaterThan(0)
    // Every group of the original stack was approved, and #43–#45 were vetoed on another tick.
    const memo = new Map(groupsBefore.map((g) => [keyOf(g), { verdict: "allow" as const, reasonCode: "ok" }]))
    const reviewedBefore = applyReviews(slotsBefore, keyOf, (key) => memo.get(key))
    expect(reviewedBefore.approved).toHaveLength(groupsBefore.length)
    let ledger = emptyUltraLedger()
    for (const approved of reviewedBefore.approved) {
      const committed = commitGroup(ledger, approved, 0, approved.group.members.length)
      if (!committed.ok) throw new Error(committed.reason)
      ledger = committed.ledger
    }
    const oldVetoes = before.slice(2).map(memberDigest)

    const slotsAfter = plan({ candidates: after, confidenceBps: 9900, maxWidth: 8, overlaps: never, vetoed: oldVetoes })
    const reviewed = applyReviews(slotsAfter, keyOf, (key) => memo.get(key), oldVetoes)
    expect(reviewed.approved).toEqual([])
    expect(reviewed.vetoed).toEqual([])
    expect(reviewed.awaiting.length + reviewed.standalone.length).toBeGreaterThan(0)
    for (const candidate of after.slice(1)) {
      expect(unrunOf(ledger, candidate.integratedTip)).toBeUndefined()
      expect(ledger.intents.some((i) => i.tip === candidate.integratedTip)).toBe(false)
    }
    // #44' and #45' are the original source branches replayed; only #43's source changed.
    expect(after.map((c) => c.source)).toEqual([sources[41], oidOf("source43-replaced"), sources[44], sources[45]])
    expect(before.map((c) => c.source)).toEqual(STACK.map((pr) => sources[pr]))
  })

  it("P21 holds a conflicting dependent pull request cleanly: nothing dropped, the original tip frozen", () => {
    const { state } = stacked()
    const opened = reduce(state, withdrawal)
    const locked = reduce(opened.state, { tag: "Lease", op: "acquired", lock: lockFor(opened.state) })
    const replace = locked.requests[0]!
    // #44 depends on #42: replaying it without #42 conflicts.
    const conflict = reduce(locked.state, {
      tag: "Observed",
      reply: answer(replace.key, locked.state.incident!.id, HOST, { conflict: ["p44"] })
    })
    expect(conflict.facts).toEqual(["blocked:p44"])
    expect(conflict.state.incident).toMatchObject({ phase: "blocked", outcome: "textual_conflict", blocked: ["p44"] })
    expect(conflict.requests.map((r) => r.demand.kind)).toEqual(["release"])
    const released = reduce(conflict.state, { tag: "Lease", op: "released", lock: conflict.state.headLock! })
    expect(released.state.headLock).toBeNull()
    // The line and every source commit stay as they were; nothing is dropped or promoted.
    expect(released.state.spine.map((e) => e.oid)).toEqual(["c0", ...STACK.map((pr) => `p${pr}`)])
    expect(released.state.safeHead!.oid).toBe("c0")
    expect(released.state.replaced).toEqual([])
    expect(released.state.closed).toEqual([])
    expect([...conflict.facts, ...released.facts].some((f) => f.startsWith("dropped:"))).toBe(false)
    // Arrivals wait behind the blocked incident until a person resolves it.
    const arrival = fold(released.state, commit("p46", "p45", 6), world)
    if (arrival.tag !== "done") throw new Error(arrival.reason)
    expect(arrival.state.held.map((c) => c.oid)).toEqual(["p46"])
    expect(nextHeld(arrival.state)).toBeNull()
    // A late replacement under the released lease cannot drop #42 behind the person's back.
    const late = reduce(released.state, {
      tag: "Replaced",
      fence: locked.state.headLock!.fence,
      intent: locked.state.incident!.intent!,
      receipt: d("late"),
      survivors: [...survivors],
      dropped: ["p42"]
    })
    expect(late.facts).toEqual(["stale_replace:not_locked"])
  })
})
