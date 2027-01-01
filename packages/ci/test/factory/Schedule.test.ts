/**
 * P28, P29 and P31: Ultra-Fast Mode. Layer 1 derives and scores every commit, so a docs-only PR inherits the Cargo
 * obligation an omitted PR added; groups are cut under hysteresis and dwell, with barriers, an integer risk cap and
 * a veto-only review that never shrinks a group; approved groups commit their `UNRUN` dispositions together with an
 * irrevocable checkpoint intent, so a leapfrogging verifier cannot orphan a promised checkpoint.
 */
import { describe, expect, it } from "vitest"
import { decodeBody } from "../../src/api/SemanticDecode.ts"
import { emptyLedger, pressure, reserve, settle } from "../../src/factory/Budget.ts"
import { eligibility } from "../../src/factory/Eligibility.ts"
import { decisionView, groupView } from "../../src/factory/Projection.ts"
import {
  applyReviews,
  barrierOf,
  type Candidate,
  candidateConfidenceBps,
  commitGroup,
  dispatchCheckpoint,
  emptyUltraLedger,
  leapfrogTarget,
  MAX_WIDTH,
  memberDigest,
  memoizable,
  MIN_ACTIVE_DWELL_MS,
  type ModeInput,
  type ModeState,
  nextMode,
  plan,
  type ProposedGroup,
  REVIEW_PROMPT_VERSION,
  reviewKey,
  type ReviewOutcome,
  reviewOutcome,
  reviewSubjectOf,
  reviewTimeoutMs,
  riskCapPpm,
  type Slot,
  type UltraLedger,
  unrunOf
} from "../../src/factory/Schedule.ts"
import { commitAt, fold, line, origin, unit, type World } from "../chain/harness.ts"
import { candidateOf, DAY0, decisionOf, hashOf, oidOf } from "./fixtures.ts"

const never = (_a: string, _b: string): boolean => false

const mode = (change: Partial<ModeInput> = {}): ModeInput => ({
  preferences: { ultra: "auto", throughput: "balanced", confidenceBps: 9900 },
  eligible: true,
  repairActive: false,
  reviewAvailable: true,
  ready: 8,
  pressure: 0.8,
  now: 0,
  tickMs: 1000,
  ...change
})

const groupsOf = (slots: ReadonlyArray<Slot>): ReadonlyArray<ReadonlyArray<number>> =>
  slots.map((slot) => slot.kind === "group" ? slot.group.members.map((c) => c.pr) : [slot.candidate.pr])

const allow = () => ({ verdict: "allow" as const, reasonCode: "independent_leaves" })

describe("P28 Ultra-Fast Mode on eight queued PRs", () => {
  // PR #1 has two commits and adds a Cargo job; PR #2 is docs-only. Each PR integrates in turn on top of c0.
  const world: World = {
    units: (c) => (c.order >= 2 ? [unit("node"), unit("cargo")] : [unit("node")]),
    workflows: (c) => [
      {
        origin: origin("node"),
        condition: "yes",
        conditionProof: null,
        units: ["node"],
        equivalence: null,
        blocker: null
      },
      ...(c.order >= 2
        ? [{
          origin: origin("cargo"),
          condition: "yes" as const,
          conditionProof: null,
          units: ["cargo"],
          equivalence: null,
          blocker: null
        }]
        : [])
    ],
    changedFiles: (c) => (c.order === 3 ? ["docs/guide.md"] : [`src/${c.oid}.ts`])
  }
  const integrated = Array.from({ length: 10 }, (_, i) => commitAt(i))
  const folded = integrated.reduce<{ state: ReturnType<typeof line>; decisions: Array<unknown> }>((acc, commit) => {
    const done = fold(acc.state, commit, world)
    if (done.tag !== "done") throw new Error(`refused ${commit.oid}`)
    return { state: done.state, decisions: [...acc.decisions, done.decision] }
  }, { state: line(), decisions: [] })
  // PR #1 = c1, c2; PR #2 = c3 (docs only); PR #3..#8 = c4..c9.
  const prCommits: ReadonlyArray<ReadonlyArray<string>> = [["c1", "c2"], ["c3"], ["c4"], ["c5"], ["c6"], ["c7"], [
    "c8"
  ], ["c9"]]

  it("derives and scores every integrated commit, and the docs-only PR inherits the Cargo obligation", () => {
    expect(folded.state.spine.map((e) => e.oid)).toEqual(integrated.map((c) => c.oid))
    expect(folded.decisions.every((decision) => decision !== null)).toBe(true)
    const docsOnly = folded.state.spine.find((e) => e.oid === "c3")!
    expect(docsOnly.obligations.map((o) => o.origin.job).sort()).toEqual(["cargo", "node"])
    expect(docsOnly.units.map((u) => u.id).sort()).toEqual(["cargo", "node"])
  })

  it("cuts two groups of four and records six UNRUN PRs with checkpoints at #4 and #8", () => {
    let budget = emptyLedger()
    const reserved = reserve(budget, {
      id: "used",
      kind: "optional",
      ms: 48 * 60_000,
      at: DAY0,
      budgetMinutes: 60
    }, 0)
    if (!reserved.ok) throw new Error("refused")
    const charged = settle(reserved.ledger, {
      reservationId: "used",
      attemptId: "a0",
      intervals: [{ startMs: DAY0, endMs: DAY0 + 48 * 60_000 }]
    }, 1)
    if (!charged.ok) throw new Error("refused")
    budget = charged.ledger
    expect(pressure(budget, DAY0 + 3_600_000, 60)).toBe(0.8)
    const active = nextMode({ active: false, since: null }, mode({ ready: 8, pressure: pressure(budget, DAY0, 60) }))
    expect(active).toMatchObject({ pace: "active", maxWidth: 4 })
    const candidates = prCommits.map((commits, i) =>
      candidateOf(i + 1, { commits, integratedTip: commits.at(-1)!, estimatedEarlyMs: 60_000 })
    )
    const slots = plan({ candidates, confidenceBps: 9900, maxWidth: active.maxWidth, overlaps: never })
    expect(groupsOf(slots)).toEqual([[1, 2, 3, 4], [5, 6, 7, 8]])
    const reviewed = applyReviews(slots, (g) => reviewKey(reviewSubjectOf(g, (oid) => `tree-${oid}`)), allow)
    expect(reviewed.standalone).toEqual([])
    let ledger: UltraLedger = emptyUltraLedger()
    for (const approved of reviewed.approved) {
      const committed = commitGroup(ledger, approved, DAY0, 8)
      if (!committed.ok) throw new Error("refused")
      ledger = committed.ledger
    }
    const unrunPrs = [...new Set(ledger.unrun.map((u) => u.pr))]
    expect(unrunPrs).toEqual([1, 2, 3, 5, 6, 7])
    expect(ledger.unrun.map((u) => u.oid)).toEqual(["c1", "c2", "c3", "c4", "c6", "c7", "c8"])
    expect(ledger.intents.map((i) => i.tip)).toEqual(["c5", "c9"])
    // A leapfrogging verifier at the latest tip must first dispatch group #1's promised checkpoint.
    expect(leapfrogTarget(ledger, "c9")).toBe("c5")
    const first = dispatchCheckpoint(ledger, "c5")!
    expect(leapfrogTarget(first, "c9")).toBe("c9")
    const second = dispatchCheckpoint(first, "c9")!
    expect(leapfrogTarget(second, "c10")).toBe("c10")
    expect(dispatchCheckpoint(second, "c9")).toBeNull()
    expect(second.intents.every((i) => i.dispatched)).toBe(true)
    // Each omitted commit projects to an exact UNRUN decision with its group tip, on every surface.
    const unrun = unrunOf(ledger, "c3")!
    expect(unrun.pr).toBe(2)
    const wire = decisionView({
      decision: decisionOf(oidOf("c3")),
      at: DAY0,
      unrun,
      eligibility: eligibility({
        preferences: { confidenceBps: 9900 },
        stage: "unsafe",
        frontier: [],
        psi: 0,
        modelValid: true,
        modelStale: false,
        activeIncident: false,
        killSwitch: false,
        stratumCertified: true
      }),
      selected: 1,
      blocked: false,
      held: false,
      history: false
    })
    expect(wire.kind).toBe("unrun_ultra")
    expect(wire.why).toBe("UNRUN · Ultra-Fast Mode · group tip c5")
    expect(decodeBody("Decision", { ...wire, group: { ...groupView(unrun.group), tip: oidOf("c5") } }).ok).toBe(true)
    expect(unrunOf(ledger, "c5")).toBeUndefined()
    expect(unrunOf(ledger, "c9")).toBeUndefined()
  })

  it("commits a group all-or-nothing: a member already scheduled refuses the whole group", () => {
    const members = [candidateOf(1), candidateOf(2), candidateOf(3)]
    const group: ProposedGroup = { members, interiorRiskPpm: 200, savedMs: 117_000 }
    const first = commitGroup(emptyUltraLedger(), { group, key: "k", reason: "ok" }, DAY0, 3)
    if (!first.ok) throw new Error("refused")
    expect(first.group).toMatchObject({ tip: members[2]!.integratedTip, depth: 3, upperRiskPpm: 200 })
    const again = commitGroup(first.ledger, { group, key: "k2", reason: "ok" }, DAY0, 3)
    expect(again).toEqual({ ok: false, reason: "already_scheduled" })
    const overlapTip = commitGroup(
      first.ledger,
      {
        group: { members: [candidateOf(9), members[2]!], interiorRiskPpm: 100, savedMs: 1 },
        key: "k3",
        reason: "ok"
      },
      DAY0,
      1
    )
    expect(overlapTip.ok).toBe(false)
    const narrow = commitGroup(emptyUltraLedger(), { group, key: "k", reason: "ok" }, DAY0, 1)
    expect(narrow.ok && narrow.group.depth).toBe(3)
  })

  it("checks every member's barriers again before committing, and commits nothing when one is found", () => {
    const reviewedGroup = (change: Partial<Candidate>): ProposedGroup => ({
      members: [candidateOf(1), candidateOf(2, change), candidateOf(3)],
      interiorRiskPpm: 200,
      savedMs: 117_000
    })
    const cases: ReadonlyArray<[Partial<Candidate>, string]> = [
      [{ effectiveStageFloorBps: 10000 }, "stage_floor"],
      [{ decision: decisionOf(oidOf("z"), { abstain: "stale" }) }, "abstained"],
      [{ protectedBarrier: true }, "protected"]
    ]
    for (const [change, barrier] of cases) {
      const refused = commitGroup(emptyUltraLedger(), { group: reviewedGroup(change), key: "k", reason: "ok" }, DAY0, 3)
      expect(refused).toEqual({ ok: false, reason: "barrier", pr: 2, barrier })
    }
    const tipBarrier = commitGroup(
      emptyUltraLedger(),
      {
        group: {
          members: [candidateOf(1), candidateOf(2, { mandatoryPerShaGate: true })],
          interiorRiskPpm: 100,
          savedMs: 1
        },
        key: "k",
        reason: "ok"
      },
      DAY0,
      2
    )
    expect(tipBarrier).toEqual({ ok: false, reason: "barrier", pr: 2, barrier: "per_sha_gate" })
  })
})

describe("P29 hysteresis and dwell", () => {
  const step = (state: ModeState, change: Partial<ModeInput>) => nextMode(state, mode(change))

  it("enters at 6 ready under 80% pressure, holds at 4, and leaves at 2 only after dwell", () => {
    const five = step({ active: false, since: null }, { ready: 5, now: 0 })
    expect(five).toMatchObject({ pace: "idle", reason: "Idle · queue below threshold (5/6 ready)", maxWidth: 1 })
    const six = step(five.state, { ready: 6, now: 1_500 })
    expect(six).toMatchObject({ pace: "active", state: { active: true, since: 1_000 }, maxWidth: 4 })
    const four = step(six.state, { ready: 4, now: 10_000 })
    expect(four.pace).toBe("active")
    const early = step(four.state, { ready: 2, now: 1_000 + MIN_ACTIVE_DWELL_MS - 1 })
    expect(early.pace).toBe("active")
    const late = step(early.state, { ready: 2, now: 1_000 + MIN_ACTIVE_DWELL_MS + 999 })
    expect(late).toMatchObject({ pace: "idle", state: { active: false, since: null } })
    const stillBusy = step(six.state, { ready: 3, now: 1_000 + MIN_ACTIVE_DWELL_MS * 3 })
    expect(stillBusy.pace).toBe("active")
  })

  it("needs 12 ready below 80% pressure, and 4 ready when throughput comes first", () => {
    expect(step({ active: false, since: null }, { ready: 7, pressure: 0.79 })).toMatchObject({
      pace: "idle",
      reason: "Idle · queue below threshold (7/12 ready)"
    })
    expect(step({ active: false, since: null }, { ready: 7, pressure: 0.8 }).pace).toBe("active")
    expect(step({ active: false, since: null }, { ready: 12, pressure: 0 }).pace).toBe("active")
    const fast = { ultra: "auto", throughput: "throughput", confidenceBps: 9900 } as const
    expect(step({ active: false, since: null }, { ready: 4, pressure: 0, preferences: fast })).toMatchObject({
      pace: "active",
      maxWidth: 8
    })
    expect(step({ active: false, since: null }, { ready: 3, pressure: 0, preferences: fast }).pace).toBe("idle")
    expect(MAX_WIDTH).toEqual({ individual: 1, balanced: 4, throughput: 8 })
  })

  it.each(
    [
      [{ preferences: { ultra: "off", throughput: "balanced", confidenceBps: 9900 } }, "off", "Off by preference"],
      [{ preferences: { ultra: "auto", throughput: "individual", confidenceBps: 9900 } }, "off", "Off by preference"],
      [
        { preferences: { ultra: "auto", throughput: "balanced", confidenceBps: 10000 } },
        "off",
        "Off · 100% runs all checks"
      ],
      [{ eligible: false }, "ineligible", "Waiting for eligibility"],
      [{ repairActive: true }, "ineligible", "Waiting · repair in progress"],
      [{ reviewAvailable: false }, "unavailable", "Unavailable · risk review timed out"]
    ] as const
  )("turns off at once on a veto (%o)", (change, pace, reason) => {
    const vetoed = nextMode({ active: true, since: 0 }, mode({ ready: 20, now: 1_000, ...change }))
    expect(vetoed).toEqual({ state: { active: false, since: null }, pace, reason, maxWidth: 1 })
  })
})

describe("P29 groups, barriers and the risk cap", () => {
  const cut = (candidates: ReadonlyArray<Candidate>, confidenceBps = 9900, maxWidth = 4, overlaps = never) =>
    groupsOf(plan({ candidates, confidenceBps, maxWidth, overlaps }))

  it("runs each barrier on its own and keeps grouping around it", () => {
    const barriers: ReadonlyArray<[Partial<Candidate>, string]> = [
      [{ protectedBarrier: true }, "protected"],
      [{ mandatoryPerShaGate: true }, "per_sha_gate"],
      [{ evidenceValid: false }, "evidence"],
      [{ activeIncident: true }, "incident"],
      [{ interveningDispatch: true }, "intervening_dispatch"],
      [{ effectiveStageFloorBps: 10000 }, "stage_floor"],
      [{ effectiveStageFloorBps: 10001 }, "stage_floor"],
      [{ effectiveStageFloorBps: -1 }, "stage_floor"],
      [{ effectiveStageFloorBps: Number.NaN }, "stage_floor"],
      [{ effectiveStageFloorBps: 9950.5 }, "stage_floor"],
      [{ decision: decisionOf(oidOf("x"), { abstain: "missing_diff" }) }, "unknown_diff"],
      [{ decision: decisionOf(oidOf("x"), { missing: ["cargo"] }) }, "unknown_diff"],
      ...["protected_change", "malformed_signals", "drift", "stale", "low_support"].map(
        (abstain): [Partial<Candidate>, string] => [{ decision: decisionOf(oidOf("x"), { abstain }) }, "abstained"]
      ),
      [{ upperRiskPpm: Number.NaN }, "missing_risk"],
      [{ upperRiskPpm: -1 }, "missing_risk"]
    ]
    for (const [change, barrier] of barriers) {
      const blocked = candidateOf(3, change)
      expect(barrierOf(blocked)).toBe(barrier)
      const slots = plan({
        candidates: [candidateOf(1), candidateOf(2), blocked, candidateOf(4), candidateOf(5)],
        confidenceBps: 9900,
        maxWidth: 4,
        overlaps: never
      })
      expect(groupsOf(slots)).toEqual([[1, 2], [3], [4, 5]])
      expect(slots[1]).toMatchObject({ kind: "standalone", reason: barrier })
    }
    expect(barrierOf(candidateOf(1, { effectiveStageFloorBps: 9999 }))).toBeNull()
    expect(barrierOf(candidateOf(1, { effectiveStageFloorBps: 0 }))).toBeNull()
  })

  it("never places a 100% stage floor or an abstaining candidate inside a group at 99% global confidence", () => {
    for (
      const change of [
        { effectiveStageFloorBps: 10000 },
        { decision: decisionOf(oidOf("d"), { abstain: "drift" }) },
        { decision: decisionOf(oidOf("p"), { abstain: "protected_change" }) }
      ]
    ) {
      const slots = plan({
        candidates: [candidateOf(1), candidateOf(2, change), candidateOf(3), candidateOf(4)],
        confidenceBps: 9900,
        maxWidth: 4,
        overlaps: never
      })
      expect(groupsOf(slots)).toEqual([[1], [2], [3, 4]])
      const inside = slots.flatMap((slot) => slot.kind === "group" ? interiorOf(slot) : [])
      expect(inside.map((c) => c.pr)).toEqual([3])
    }
  })

  it("holds each candidate to max(global confidence, its stage floor) and caps a group by its strictest member", () => {
    expect(candidateConfidenceBps(candidateOf(1, { effectiveStageFloorBps: 9995 }), 9900)).toBe(9995)
    expect(candidateConfidenceBps(candidateOf(1, { effectiveStageFloorBps: 9000 }), 9999)).toBe(9999)
    const risky = (floor: number) =>
      [1, 2, 3, 4].map((pr) => candidateOf(pr, { upperRiskPpm: 400, effectiveStageFloorBps: pr === 2 ? floor : 9900 }))
    // A global 99% alone would allow 400 + 400 (and stop at 1200); PR #2's 99.95% floor caps its group at 500.
    expect(cut(risky(9900))).toEqual([[1, 2, 3], [4]])
    expect(cut(risky(9995))).toEqual([[1, 2], [3, 4]])
    // A floor below the global setting never loosens the cap.
    const low = [1, 2, 3].map((pr) => candidateOf(pr, { upperRiskPpm: 60, effectiveStageFloorBps: 9000 }))
    expect(cut(low, 9999)).toEqual([[1, 2], [3]])
  })

  it("never groups overlapping touch sets", () => {
    const shared = hashOf("shared")
    expect(cut([candidateOf(1, { touchSet: shared }), candidateOf(2, { touchSet: shared }), candidateOf(3)])).toEqual([
      [1],
      [2, 3]
    ])
    const overlaps = (a: string, b: string) => [a, b].includes(hashOf("touch1")) && [a, b].includes(hashOf("touch3"))
    expect(cut([candidateOf(1), candidateOf(2), candidateOf(3)], 9900, 4, overlaps)).toEqual([[1, 2], [3]])
  })

  it("caps the summed interior upper risk in integer ppm with no independence assumption", () => {
    expect(riskCapPpm(9900)).toBe(1000)
    expect(riskCapPpm(9990)).toBe(1000)
    expect(riskCapPpm(9995)).toBe(500)
    expect(riskCapPpm(9999)).toBe(100)
    expect(riskCapPpm(10000)).toBe(0)
    expect(riskCapPpm(9000)).toBe(1000)
    const risky = [1, 2, 3, 4].map((pr) => candidateOf(pr, { upperRiskPpm: 400 }))
    // 400 + 400 = 800 fits; adding a third interior (1200) does not.
    expect(cut(risky)).toEqual([[1, 2, 3], [4]])
    expect(cut(risky, 9999)).toEqual([[1], [2], [3], [4]])
    expect(cut([candidateOf(1, { upperRiskPpm: 50 }), candidateOf(2), candidateOf(3)], 9999)).toEqual([[1, 2], [3]])
  })

  it("keeps widths at 4, 8 and 1, runs everything alone at 100%, and flushes short tails at once", () => {
    const nine = Array.from({ length: 9 }, (_, i) => candidateOf(i + 1, { upperRiskPpm: 10 }))
    expect(cut(nine)).toEqual([[1, 2, 3, 4], [5, 6, 7, 8], [9]])
    expect(cut(nine, 9900, 8)).toEqual([[1, 2, 3, 4, 5, 6, 7, 8], [9]])
    expect(cut(nine, 9900, 1)).toEqual(nine.map((c) => [c.pr]))
    expect(cut(nine, 10000, 8)).toEqual(nine.map((c) => [c.pr]))
    expect(cut([candidateOf(1)])).toEqual([[1]])
    expect(cut([])).toEqual([])
  })

  it("dissolves a group that would not save more early time than its reviews cost", () => {
    const costly = [1, 2].map((pr) => candidateOf(pr, { estimatedEarlyMs: 1_000, estimatedReviewMs: 600 }))
    const slots = plan({ candidates: costly, confidenceBps: 9900, maxWidth: 4, overlaps: never })
    expect(slots).toEqual(costly.map((candidate) => ({ kind: "standalone", candidate, reason: "no_savings" })))
  })
})

const interiorOf = (slot: Extract<Slot, { kind: "group" }>): ReadonlyArray<Candidate> => slot.group.members.slice(0, -1)

describe("P29 veto-only review", () => {
  const members = [1, 2, 3, 4].map((pr) => candidateOf(pr))
  const slots = plan({ candidates: members, confidenceBps: 9900, maxWidth: 4, overlaps: never })
  const group = (slots[0] as Extract<Slot, { kind: "group" }>).group
  const trees = (oid: string) => `tree-${oid}`

  it("memoizes by ordered sources, trees, graph, generation and prompt version", () => {
    const subject = reviewSubjectOf(group, trees)
    expect(subject).toEqual({
      orderedSourceOids: members.map((c) => c.source),
      integratedTreeOids: members.map((c) => `tree-${c.integratedTip}`),
      graphDigest: hashOf("graph"),
      generationDigest: hashOf("generation"),
      promptVersion: REVIEW_PROMPT_VERSION
    })
    expect(reviewKey(subject)).toBe(reviewKey(reviewSubjectOf(group, trees)))
    const variants = [
      { ...subject, orderedSourceOids: [...subject.orderedSourceOids].reverse() },
      { ...subject, integratedTreeOids: subject.integratedTreeOids.map((t) => `${t}x`) },
      { ...subject, graphDigest: hashOf("graph2") },
      { ...subject, generationDigest: hashOf("generation2") },
      { ...subject, promptVersion: "ultra-review-v2" }
    ]
    expect(new Set([subject, ...variants].map(reviewKey)).size).toBe(6)
  })

  it("times out after 10 s by default, configurable within 5–15 s", () => {
    expect(reviewTimeoutMs()).toBe(10_000)
    expect([5_000, 15_000, 4_999, 15_001, 7_500.5].map(reviewTimeoutMs)).toEqual([5_000, 15_000, null, null, null])
    expect(reviewOutcome(allow(), 10_001, 10_000)).toEqual({ verdict: "timeout", reasonCode: "timeout" })
    expect(reviewOutcome(allow(), 10_000, 10_000)).toEqual(allow())
    expect(reviewOutcome(null, 10, 10_000)).toEqual({ verdict: "outage", reasonCode: "outage" })
    const verdicts: ReadonlyArray<ReviewOutcome> = [
      allow(),
      { verdict: "hold", reasonCode: "x" },
      { verdict: "unknown", reasonCode: "x" }
    ]
    expect(verdicts.every(memoizable)).toBe(true)
    expect(memoizable({ verdict: "timeout", reasonCode: "timeout" })).toBe(false)
    expect(memoizable({ verdict: "outage", reasonCode: "outage" })).toBe(false)
  })

  it.each(["hold", "unknown", "timeout", "outage"] as const)(
    "runs every member alone on %s and never reviews a smaller group",
    (verdict) => {
      const asked: Array<string> = []
      const reviewed = applyReviews(slots, (g) => reviewKey(reviewSubjectOf(g, trees)), (key) => {
        asked.push(key)
        return { verdict, reasonCode: verdict }
      })
      expect(asked).toHaveLength(1)
      expect(reviewed.approved).toEqual([])
      expect(reviewed.awaiting).toEqual([])
      expect(reviewed.standalone.map((s) => [s.candidate.pr, s.reason])).toEqual(
        [1, 2, 3, 4].map((pr) => [pr, `review_${verdict}`])
      )
    }
  )

  it.each(["hold", "unknown", "timeout", "outage"] as const)(
    "never regroups members vetoed by %s on a later tick until their membership changes",
    (verdict) => {
      const ready = [1, 2, 3, 4, 5, 6, 7].map((pr) => candidateOf(pr))
      const keyOf = (g: ProposedGroup) => reviewKey(reviewSubjectOf(g, trees))
      const asked: Array<ReadonlyArray<number>> = []
      const outcomeOf = (members: ReadonlyArray<number>) => (key: string): ReviewOutcome => {
        const group = [...byKey.entries()].find(([k]) => k === key)![1]
        asked.push(group)
        return members.join() === group.join() ? { verdict, reasonCode: verdict } : allow()
      }
      const byKey = new Map<string, ReadonlyArray<number>>()
      const tick = (
        candidates: ReadonlyArray<Candidate>,
        vetoed: ReadonlyArray<string>,
        veto: ReadonlyArray<number>
      ) => {
        const slots = plan({ candidates, confidenceBps: 9900, maxWidth: 4, overlaps: never, vetoed })
        for (const slot of slots) {
          if (slot.kind === "group") byKey.set(keyOf(slot.group), slot.group.members.map((c) => c.pr))
        }
        return { slots, reviewed: applyReviews(slots, keyOf, outcomeOf(veto), vetoed) }
      }
      // Tick 1: [1..4] is vetoed and every member runs alone.
      const first = tick(ready.slice(0, 4), [], [1, 2, 3, 4])
      expect(groupsOf(first.slots)).toEqual([[1, 2, 3, 4]])
      expect(first.reviewed.vetoed).toEqual(ready.slice(0, 4).map(memberDigest))
      // Tick 2: #1 has left the queue; #2..#4 must not be fished into [2..5] under a new memo key.
      const second = tick(ready.slice(1), first.reviewed.vetoed, [])
      expect(groupsOf(second.slots)).toEqual([[2], [3], [4], [5, 6, 7]])
      expect(second.slots.slice(0, 3).map((slot) => slot.kind === "standalone" && slot.reason)).toEqual([
        "vetoed",
        "vetoed",
        "vetoed"
      ])
      expect(second.reviewed.standalone.map((s) => [s.candidate.pr, s.reason])).toEqual([
        [2, "vetoed"],
        [3, "vetoed"],
        [4, "vetoed"]
      ])
      expect(asked).toEqual([[1, 2, 3, 4], [5, 6, 7]])
      // #1 is forgotten once it leaves the plan; the rest stay remembered.
      expect(second.reviewed.vetoed).toEqual(ready.slice(1, 4).map(memberDigest))
      // Tick 3: #3 gained a commit, so its membership changed and it may group again; #2 and #4 stay alone.
      const pushed = candidateOf(3, { commits: [oidOf("tip3"), oidOf("fix3")], integratedTip: oidOf("fix3") })
      expect(memberDigest(pushed)).not.toBe(memberDigest(ready[2]!))
      const third = tick([ready[1]!, pushed, ready[3]!, ...ready.slice(4)], second.reviewed.vetoed, [])
      expect(groupsOf(third.slots)).toEqual([[2], [3], [4], [5, 6, 7]])
      expect(third.slots[1]).toMatchObject({ kind: "standalone", reason: "ordinary" })
      expect(third.reviewed.vetoed).toEqual([memberDigest(ready[1]!), memberDigest(ready[3]!)])
      // Tick 4: the vetoed members have run; nothing is remembered and grouping resumes.
      const fourth = tick(ready.slice(4), third.reviewed.vetoed, [])
      expect(groupsOf(fourth.slots)).toEqual([[5, 6, 7]])
      expect(fourth.reviewed.vetoed).toEqual([])
    }
  )

  it("lets a barrier outrank a remembered veto", () => {
    const blocked = candidateOf(2, { activeIncident: true })
    const slots = plan({
      candidates: [candidateOf(1), blocked],
      confidenceBps: 9900,
      maxWidth: 4,
      overlaps: never,
      vetoed: [memberDigest(blocked)]
    })
    expect(slots.map((slot) => slot.kind === "standalone" && slot.reason)).toEqual(["ordinary", "incident"])
  })

  it("waits for a review not yet answered and keeps standalone slots moving", () => {
    const mixed = plan({
      candidates: [...members, candidateOf(5, { protectedBarrier: true })],
      confidenceBps: 9900,
      maxWidth: 4,
      overlaps: never
    })
    const reviewed = applyReviews(mixed, () => "pending", () => undefined)
    expect(reviewed.awaiting).toEqual([{ group, key: "pending" }])
    expect(reviewed.standalone.map((s) => [s.candidate.pr, s.reason])).toEqual([[5, "protected"]])
  })
})

describe("P31 benefit accounting on a deterministic replay", () => {
  it("runs at least 50% fewer early checks on 40 low-risk PRs in bursts of eight", () => {
    let individual = 0
    let grouped = 0
    for (let burst = 0; burst < 5; burst++) {
      const candidates = Array.from({ length: 8 }, (_, i) => candidateOf(burst * 8 + i + 1, { upperRiskPpm: 50 }))
      individual += candidates.length
      const slots = plan({ candidates, confidenceBps: 9900, maxWidth: 4, overlaps: never })
      grouped += slots.length
    }
    expect(grouped).toBeLessThanOrEqual(individual / 2)
  })

  it("keeps a concealed failing middle PR inside a verified group tip: its failure surfaces at the checkpoint", () => {
    const candidates = [1, 2, 3, 4].map((pr) => candidateOf(pr))
    const slots = plan({ candidates, confidenceBps: 9900, maxWidth: 4, overlaps: never })
    const approved = applyReviews(slots, () => "k", () => allow()).approved[0]!
    const committed = commitGroup(emptyUltraLedger(), approved, DAY0, 4)
    if (!committed.ok) throw new Error("refused")
    // The tip includes the middle PR's change, so the checkpoint dispatched at the tip runs over it.
    expect(leapfrogTarget(committed.ledger, oidOf("later"))).toBe(candidates[3]!.integratedTip)
    expect(unrunOf(committed.ledger, candidates[1]!.integratedTip)?.group.tip).toBe(candidates[3]!.integratedTip)
  })
})
