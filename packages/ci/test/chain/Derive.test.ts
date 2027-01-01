import * as Schema from "effect/Schema"
import { describe, expect, it } from "vitest"
import {
  answer,
  appendSpine,
  armAssumptions,
  type Assumption,
  closure,
  type Commit,
  decodeStrict,
  dependents,
  derive,
  effectiveDeps,
  EnrichmentInput,
  frameDigest,
  isStrict,
  makeGraph,
  mergeEnrichment,
  obligationScope,
  reduce,
  resume,
  scopeDigestOf,
  spineDigest,
  State,
  stateDigest,
  type Unit,
  widen
} from "../../src/chain/index.ts"
import {
  analysisOf,
  commitAt,
  d,
  fold,
  foldAll,
  history,
  HOST,
  inspectionOf,
  line,
  measureReply,
  origin,
  proofFor,
  redRows,
  reseal,
  schedule,
  simpleWorld,
  unit,
  type World
} from "./harness.ts"

// 150 commits with merges, renames and deletions: units come and go with the order.
const evolving: World = {
  units: (commit) => {
    const base: Array<Unit> = [unit("core"), unit("lib", ["core"])]
    if (commit.order % 3 !== 0) base.push(unit(commit.order < 75 ? "app" : "app-renamed", ["lib"]))
    if (commit.order % 5 === 0) base.push(unit(`extra${commit.order % 2}`, ["core"], String(commit.order)))
    return base
  }
}

const merged = (n: number): ReadonlyArray<Commit> =>
  history(n).map((c) => (c.order % 7 === 6 ? { ...c, parents: [...c.parents, `side-${c.order}`] } : c))

const roundTrip = (state: State): State =>
  Schema.decodeUnknownSync(State, { onExcessProperty: "error" })(JSON.parse(JSON.stringify(state)))

describe("P04 history: one derive, one score per accepted step", () => {
  const commits = merged(150)
  const all = foldAll(line(), commits, evolving)

  it("folds all-at-once and incrementally with restarts to bit-identical state", () => {
    let live = line()
    for (const commit of commits) {
      const result = fold(live, commit, evolving)
      if (result.tag !== "done") throw new Error(result.reason)
      live = roundTrip(result.state)
    }
    expect(stateDigest(live)).toBe(stateDigest(all))
    expect(all.seq).toBe(150)
    expect(all.spine.map((e) => e.oid)).toEqual(commits.map((c) => c.oid))
    expect(new Set(all.spine.map((e) => e.decision)).size).toBe(150)
  })

  it("keeps every parent of a merge and tests the integrated tree", () => {
    const merge = all.spine.find((e) => e.oid === "c6")!
    expect(merge.parents).toEqual(["c5", "side-6"])
    expect(merge.subject.parents).toEqual(["c5", "side-6"])
    expect(merge.subject.tree).toBe("t6")
  })

  it("starts a 100-commit suffix cold at its declared boundary", () => {
    const suffix = foldAll(line(), commits.slice(50), evolving)
    expect(suffix.seq).toBe(100)
    expect(suffix.boundary).toEqual({ parents: ["c49"], order: 50 })
    expect(suffix.spine[0]!.oid).toBe("c50")
    expect(suffix.safeHead).toBeNull()
    expect(suffix.proofs).toEqual([])
    expect(all.boundary).toBeNull()
  })

  it("is indifferent to duplicate and out-of-order deliveries, replayed 10 times", () => {
    const base = foldAll(line(), commits.slice(0, 20), evolving)
    for (let round = 0; round < 10; round++) {
      let state = line()
      for (const commit of commits.slice(0, 20)) {
        for (
          const stale of [
            commit,
            commits[Math.max(0, commit.order - 1)]!,
            commits[Math.min(19, commit.order + 2 + round)]!
          ]
        ) {
          const result = fold(state, stale, evolving)
          if (result.tag === "done") state = result.state
          else expect(["duplicate_commit", "out_of_order", "not_first_parent_successor"]).toContain(result.reason)
        }
      }
      expect(stateDigest(state)).toBe(stateDigest(base))
    }
  })

  it("surfaces a gap for a missing object and fills it once", () => {
    const state = foldAll(line(), commits.slice(0, 5), evolving)
    const gap = fold(state, commits[6]!, evolving)
    expect(gap).toMatchObject({ tag: "refused", reason: "not_first_parent_successor", unchanged: stateDigest(state) })
    const filled = foldAll(state, commits.slice(5, 7), evolving)
    expect(stateDigest(filled)).toBe(stateDigest(foldAll(line(), commits.slice(0, 7), evolving)))
  })

  it("refuses malformed commits and illegal parents", () => {
    const state = line()
    expect(derive(state, { oid: "x" })).toMatchObject({ tag: "refused", reason: "invalid_commit" })
    expect(derive(state, commitAt(0, { parents: ["p", "p"] }))).toMatchObject({ reason: "duplicate_parent" })
    expect(derive(state, commitAt(0, { parents: ["c0"] }))).toMatchObject({ reason: "self_parent" })
    const one = foldAll(state, [commitAt(0)], evolving)
    expect(derive(one, commitAt(1, { order: 0 }))).toMatchObject({ reason: "out_of_order" })
  })
})

describe("P04 resume admits only the exact reply", () => {
  const world = simpleWorld()
  const state = line()
  const commit = commitAt(0)
  const need = derive(state, commit)
  if (need.tag !== "need") throw new Error("expected need")
  const inspection = inspectionOf(world, commit)

  it("rejects wrong keys, subjects, issuers, digests and payloads", () => {
    const good = answer(need.key, "t0", HOST, inspection)
    expect(resume(state, need.resume, { ...good, key: "other" })).toMatchObject({ reason: "wrong_key" })
    expect(resume(state, need.resume, { ...good, subject: "t9" })).toMatchObject({ reason: "wrong_subject" })
    expect(resume(state, need.resume, { ...good, issuer: "mallory" })).toMatchObject({ reason: "untrusted_issuer" })
    expect(resume(state, need.resume, { ...good, value: d("forged") })).toMatchObject({ reason: "digest_mismatch" })
    expect(resume(state, need.resume, answer(need.key, "t0", HOST, { nope: 1 }))).toMatchObject({
      reason: "invalid_reply"
    })
  })

  it("rejects a frame cut from another state and a corrupt analysis frame", () => {
    const moved = foldAll(state, [commit], world)
    expect(resume(moved, need.resume, answer(need.key, "t0", HOST, inspection))).toMatchObject({
      reason: "stale_frame"
    })
    const analyze = resume(state, need.resume, answer(need.key, "t0", HOST, inspection))
    if (analyze.tag !== "need") throw new Error("expected analyze")
    const reply = answer(
      analyze.key,
      (analyze.demand as { graph: string }).graph,
      HOST,
      analysisOf(world, commit, inspection.units)
    )
    expect(resume(state, { ...analyze.resume, replies: [] }, reply)).toMatchObject({ reason: "corrupt_frame" })
    expect(resume(state, { ...analyze.resume, replies: [{ ...analyze.resume.replies[0]!, key: "x" }] }, reply))
      .toMatchObject({ reason: "corrupt_frame" })
    expect(resume(state, analyze.resume, { ...reply, key: "x" })).toMatchObject({ reason: "wrong_key" })
    expect(resume(state, analyze.resume, answer(analyze.key, reply.subject, HOST, { units: 1 }))).toMatchObject({
      reason: "invalid_reply"
    })
    expect(resume(state, analyze.resume, reply)).toMatchObject({ tag: "done" })
  })

  it("ignores undecodable events", () => {
    expect(reduce(state, { tag: "Nope" }).facts).toEqual(["invalid_event"])
  })
})

describe("P41 a frame's digest does not grow with the line", () => {
  const world = simpleWorld()
  const grown = foldAll(line(), history(12), world)
  const copy = roundTrip(grown)

  it("folds the spine's rolling digest, equal for a decoded copy and for one entry appended at a time", () => {
    expect(copy).not.toBe(grown)
    expect(copy.spine).not.toBe(grown.spine)
    expect(spineDigest(copy.spine)).toBe(spineDigest(grown.spine))
    expect(frameDigest(copy)).toBe(frameDigest(grown))
    expect(stateDigest(copy)).toBe(stateDigest(grown))
    const rebuilt = copy.spine.reduce(appendSpine, [] as State["spine"])
    expect(rebuilt).toEqual(copy.spine)
    expect(spineDigest(rebuilt)).toBe(spineDigest(grown.spine))
    expect(spineDigest([])).not.toBe(spineDigest(grown.spine))
  })

  it("changes when any spine entry or any other field changes", () => {
    const [first, ...rest] = copy.spine
    const edited = { ...copy, spine: [{ ...first!, decision: d("other") }, ...rest] }
    expect(spineDigest(edited.spine)).not.toBe(spineDigest(copy.spine))
    expect(frameDigest(edited)).not.toBe(frameDigest(copy))
    expect(frameDigest({ ...copy, seq: copy.seq + 1 })).not.toBe(frameDigest(copy))
    expect(spineDigest([...copy.spine].reverse())).not.toBe(spineDigest(copy.spine))
    // A frame cut from the edited state never resumes against the original.
    const commit = commitAt(12)
    const need = derive(edited, commit)
    if (need.tag !== "need") throw new Error("expected need")
    expect(need.resume.before).toBe(frameDigest(edited))
    expect(resume(copy, need.resume, answer(need.key, commit.tree, HOST, inspectionOf(world, commit))))
      .toMatchObject({ reason: "stale_frame", unchanged: stateDigest(copy) })
  })
})

describe("P04 obligations are frozen before filtering", () => {
  it("holds an unexplained disappearance and releases an explained one", () => {
    let removeLint = false
    const world: World = {
      units: () => [unit("a"), unit("b")],
      workflows: (c) => [
        {
          origin: origin("test"),
          condition: "yes",
          conditionProof: null,
          units: ["a"],
          equivalence: null,
          blocker: null
        },
        ...(c.order === 0
          ? [{
            origin: origin("lint"),
            condition: "yes" as const,
            conditionProof: null,
            units: ["b"],
            equivalence: null,
            blocker: null
          }]
          : [])
      ],
      removals: () => (removeLint ? [{ source: ".github/workflows/ci.yml", job: "lint", witness: d("rm") }] : [])
    }
    const first = foldAll(line(), [commitAt(0)], world)
    const held = fold(first, commitAt(1), world)
    if (held.tag !== "done") throw new Error("refused")
    expect(held.verdict.readiness).toBe("blocked")
    expect(held.verdict.needs).toEqual(["blocker:lint:unexplained_disappearance"])
    // The hold persists until a witnessed removal explains it.
    const still = fold(held.state, commitAt(2), world)
    if (still.tag !== "done") throw new Error("refused")
    expect(still.verdict.needs).toEqual(["blocker:lint:unexplained_disappearance"])
    removeLint = true
    const explained = fold(still.state, commitAt(3), world)
    if (explained.tag !== "done") throw new Error("refused")
    expect(explained.verdict.readiness).toBe("conservative")
    expect(explained.verdict.needs).toEqual(["abstain:low_support"])
    expect(explained.state.obligations.map((o) => o.origin.job)).toEqual(["test"])
  })

  it("turns missing, unknown and unproved obligations into needs, and explains a proven-inapplicable one", () => {
    const world: World = {
      units: () => [unit("a")],
      workflows: () => [
        { origin: origin("none"), condition: "yes", conditionProof: null, units: [], equivalence: null, blocker: null },
        {
          origin: origin("ghost"),
          condition: "yes",
          conditionProof: null,
          units: ["zz"],
          equivalence: null,
          blocker: null
        },
        {
          origin: origin("maybe"),
          condition: "unknown",
          conditionProof: null,
          units: ["a"],
          equivalence: null,
          blocker: null
        },
        {
          origin: origin("claim"),
          condition: "no",
          conditionProof: null,
          units: ["a"],
          equivalence: null,
          blocker: null
        },
        {
          origin: origin("mac"),
          condition: "yes",
          conditionProof: null,
          units: ["a"],
          equivalence: null,
          blocker: "wrong_os"
        },
        {
          origin: origin("docs"),
          condition: "no",
          conditionProof: d("witness"),
          units: [],
          equivalence: null,
          blocker: null
        },
        {
          origin: origin("docs"),
          condition: "no",
          conditionProof: d("witness"),
          units: [],
          equivalence: null,
          blocker: null
        }
      ]
    }
    const done = fold(line(), commitAt(0), world)
    if (done.tag !== "done") throw new Error("refused")
    expect([...done.verdict.needs].sort()).toEqual([
      "blocker:claim:unproved_condition",
      "blocker:ghost:missing_unit",
      "blocker:mac:wrong_os",
      "blocker:none:no_runnable_units",
      "unknown_condition:claim",
      "unknown_condition:maybe"
    ])
    expect(done.state.obligations).toHaveLength(6)
    expect(done.state.spine[0]!.units.map((u) => u.id)).toEqual(["a"])
  })
})

describe("P05 enrichment: causal, opt-in, strictly two channels", () => {
  const world = simpleWorld(3)
  const plain = history(20)
  const hinted = plain.map((c) =>
    c.order === 3
      ? {
        ...c,
        enrichment: {
          userHints: [{ id: "h1", text: "auth is fragile", asOfOrder: 10, criticalTargetPatterns: ["u1"] }],
          externalContext: { asOfOrder: 12, sourceId: "pr-7", dataDigest: d("reviews") }
        }
      }
      : c
  )

  it("never lets an enrichment influence a step before its asOfOrder", () => {
    const decisions = (commits: ReadonlyArray<Commit>) => {
      let state = line()
      return commits.map((c) => {
        const r = fold(state, c, world)
        if (r.tag !== "done") throw new Error(r.reason)
        state = r.state
        return r.decision!
      })
    }
    const without = decisions(plain)
    const withHints = decisions(hinted)
    for (let i = 0; i < 10; i++) expect(withHints[i]!.scores).toEqual(without[i]!.scores)
    expect(withHints[10]!.scores.find((s) => s.unit === "u1")!.riskPpm).toBeGreaterThan(
      without[10]!.scores.find((s) => s.unit === "u1")!.riskPpm
    )
    expect(withHints[10]!.abstain).toBe("protected_change")
    const u0 = (scores: ReadonlyArray<{ readonly unit: string; readonly riskPpm: number }>) =>
      scores.find((s) => s.unit === "u0")!.riskPpm
    expect(u0(withHints[11]!.scores)).toBe(u0(without[11]!.scores))
    expect(withHints[12]!.scores.find((s) => s.unit === "u0")!.riskPpm).toBeGreaterThan(
      without[12]!.scores.find((s) => s.unit === "u0")!.riskPpm
    )
  })

  it("never weakens obligations, and ignores the delivery order of later context", () => {
    const a = foldAll(line(), hinted, world)
    const b = foldAll(line(), plain, world)
    expect(a.obligations).toEqual(b.obligations)
    expect(a.spine.map((e) => e.subject.obligations)).toEqual(b.spine.map((e) => e.subject.obligations))
    const contexts = [5, 7, 9].map((k) => ({ asOfOrder: 15, sourceId: `r${k}`, dataDigest: d(k) }))
    const deliver = (order: ReadonlyArray<number>) =>
      plain.map((c) =>
        c.order >= 4 && c.order <= 6
          ? { ...c, enrichment: { externalContext: contexts[order[c.order - 4]!]! } }
          : c.order === 7
          ? {
            ...c,
            enrichment: { userHints: [{ id: "dup", text: "x", asOfOrder: 1 }, { id: "dup", text: "y", asOfOrder: 1 }] }
          }
          : c
      )
    expect(stateDigest(foldAll(line(), deliver([0, 1, 2]), world))).toBe(
      stateDigest(foldAll(line(), deliver([2, 0, 1]), world))
    )
  })

  it("rejects an undeclared thirdChannel at decode", () => {
    const poisoned = { ...commitAt(0), enrichment: { userHints: [], thirdChannel: { leak: true } } }
    expect(derive(line(), poisoned)).toMatchObject({ tag: "refused", reason: "invalid_commit" })
    expect(isStrict(EnrichmentInput, { thirdChannel: {} })).toBe(false)
    expect(isStrict(EnrichmentInput, { externalContext: { asOfOrder: 1, sourceId: "s", dataDigest: "d", extra: 1 } }))
      .toBe(false)
    expect(decodeStrict(EnrichmentInput)({ userHints: [] })).toEqual({ ok: true, value: { userHints: [] } })
  })
})

describe("graph IR and optimistic overlay", () => {
  const units = [unit("a"), unit("b", ["a"]), unit("c", ["b", "a"]), unit("d")]
  const inspection = {
    ...inspectionOf(simpleWorld(1), commitAt(0)),
    units,
    declarations: [["z", "1"], ["a", "2"]] as Array<readonly [string, string]>
  }
  const graph = makeGraph(inspection, [], d("rules"))
  const assumption = (
    id: string,
    site: string,
    omits: ReadonlyArray<string>,
    status: Assumption["status"] = "proposed"
  ): Assumption => ({
    id,
    scope: d(id),
    site,
    omits: [...omits],
    guard: d("g"),
    coverage: d("c"),
    status
  })

  it("orders declarations and arms only assumptions that omit existing strict edges", () => {
    expect(graph.declarations).toEqual([["a", "2"], ["z", "1"]])
    const armed = armAssumptions(graph, [
      assumption("z2", "c", ["a"]),
      assumption("z1", "c", ["b"], "armed"),
      assumption("bad-edge", "b", ["d"]),
      assumption("empty", "b", []),
      assumption("unknown-site", "q", ["a"]),
      assumption("static", "c", ["a"], "violated_static")
    ])
    expect(armed.map((x) => [x.id, x.status])).toEqual([["z1", "armed"], ["z2", "armed"]])
    const overlay = effectiveDeps(graph, armed)
    expect(overlay.get("c")).toEqual([])
    expect(overlay.get("b")).toEqual(["a"])
    // The strict graph stays a superset; widening restores the omitted edges.
    const widened = widen(armed, new Set(["z1"]), "violated_runtime")
    expect(effectiveDeps(graph, widened).get("c")).toEqual(["b"])
    expect(closure(graph, "c")).toEqual(["a", "b", "c"])
    expect(closure(graph, "missing")).toEqual([])
    expect(dependents(graph, ["a"])).toEqual(["a", "b", "c"])
    expect(dependents(graph, ["d"])).toEqual(["d"])
  })

  it("scopes a target by its own closure", () => {
    expect(obligationScope(null, "missing")).toBe(obligationScope(graph, "missing"))
    const refined = makeGraph(
      { ...inspection, units: [...units.slice(0, 3), unit("d", [], "refined")] },
      [],
      d("rules")
    )
    expect(obligationScope(refined, "c")).toBe(obligationScope(graph, "c"))
    expect(obligationScope(refined, "d")).not.toBe(obligationScope(graph, "d"))
    expect(scopeDigestOf("o", "t", "m", "s")).not.toBe(scopeDigestOf("o", "t", "m", "s2"))
  })

  it("orders hints with equal availability by id", () => {
    const merged = mergeEnrichment({ userHints: [], externalContext: [] }, {
      userHints: [{ id: "b", text: "x", asOfOrder: 1 }, { id: "a", text: "y", asOfOrder: 1 }],
      externalContext: { asOfOrder: 2, sourceId: "s", dataDigest: "d" }
    })
    expect(merged.userHints.map((h) => h.id)).toEqual(["a", "b"])
    expect(mergeEnrichment(merged, undefined)).toBe(merged)
    const more = mergeEnrichment(merged, { externalContext: { asOfOrder: 1, sourceId: "t", dataDigest: "e" } })
    expect(more.externalContext.map((c) => c.sourceId)).toEqual(["t", "s"])
  })
})

describe("a measurement reply answers only its own request", () => {
  const world = simpleWorld(3)
  const denied = ["denied:request_mismatch:oid", "denied:request_mismatch:subject"]

  it("denies a valid proof of c0 while c1 is outstanding, without moving the safe head or learning", () => {
    const measuring = schedule(foldAll(line(), history(2), world))
    expect(measuring.state.verifying!.oid).toBe("c1")
    const other = reduce(measuring.state, measureReply(measuring.state, proofFor(measuring.state, "c0")))
    expect(other.facts).toEqual(denied)
    expect(other.state.safeHead).toBeNull()
    expect(other.state.proofs).toEqual([])
    expect(other.state.classifier).toBe(measuring.state.classifier)
    expect(other.state.verifying).toBeNull()
    // A red proof of another revision opens no incident either.
    const red = reduce(
      measuring.state,
      measureReply(measuring.state, proofFor(measuring.state, "c0", redRows(["u1"], "F")))
    )
    expect(red.facts).toEqual(denied)
    expect(red.state.incident).toBeNull()
  })

  it("denies a valid proof of a later arrival c1 while c0 is outstanding", () => {
    const measuring = schedule(foldAll(line(), history(1), world))
    expect(measuring.state.verifying!.oid).toBe("c0")
    const arrived = foldAll(measuring.state, [commitAt(1)], world)
    expect(arrived.verifying!.oid).toBe("c0")
    const later = reduce(arrived, measureReply(arrived, proofFor(arrived, "c1")))
    expect(later.facts).toEqual(denied)
    expect(later.state.safeHead).toBeNull()
    expect(later.state.anchors).toEqual([])
    // The proof it asked for still promotes exactly its own revision.
    const own = reduce(arrived, measureReply(arrived, proofFor(arrived, "c0")))
    expect(own.facts[0]).toBe("promoted:c0")
    expect(own.state.safeHead!.oid).toBe("c0")
  })

  it("denies a proof of the requested oid under another epoch or subject", () => {
    const measuring = schedule(foldAll(line(), history(2), world))
    const good = proofFor(measuring.state, "c1")
    const epoch = reseal({ ...good, subject: { ...good.subject, epoch: good.subject.epoch + 1 } })
    expect(reduce(measuring.state, measureReply(measuring.state, epoch)).facts).toEqual([
      "denied:request_mismatch:epoch",
      "denied:request_mismatch:subject"
    ])
    const plan = reseal({ ...good, subject: { ...good.subject, plan: d("another plan") } })
    expect(reduce(measuring.state, measureReply(measuring.state, plan)).facts).toEqual([
      "denied:request_mismatch:subject"
    ])
  })
})

describe("audit divergence on the proved root", () => {
  const world = simpleWorld(3)
  const rooted = () => {
    const first = schedule(foldAll(line(), history(1), world))
    const promoted = reduce(first.state, measureReply(first.state, proofFor(first.state, "c0"))).state
    const learned = reduce(promoted, {
      tag: "Verified",
      record: {
        decisionId: promoted.spine[0]!.decision,
        oid: "c0",
        outcomes: [{ unit: "u0", status: "failed", tries: ["fail"] }]
      }
    }).state
    return foldAll(learned, history(2, 1), world)
  }

  it("revokes the root's proof, clears the safe head, rolls back its labels and blocks the line", () => {
    const state = rooted()
    expect(state.safeHead!.oid).toBe("c0")
    expect(state.classifier.labels.map((label) => label.oid)).toContain("c0")
    const root = state.safeHead!.proof
    const audit = reduce(state, { tag: "Diverged", base: "c0", proposed: "c0", predicate: d("cold"), trigger: "audit" })
    expect(audit.state.revoked).toEqual([root])
    expect(audit.state.safeHead).toBeNull()
    expect(audit.state.disputed).toBe("c0")
    expect(audit.state.classifier.labels.filter((label) => label.oid === "c0")).toEqual([])
    expect(audit.state.incident).toMatchObject({ trigger: "audit", phase: "blocked", blamed: [] })
    expect(audit.facts).toEqual([
      `revoked:${root}`,
      `incident:audit:${audit.state.incident!.id}`,
      "reconcile_blocked:no_anchor"
    ])
    // Fail closed: nothing is measured or promoted while the line is blocked.
    expect(schedule(audit.state).requests).toEqual([])
    expect(
      reduce(audit.state, { tag: "Diverged", base: "c0", proposed: "c0", predicate: d("x"), trigger: "audit" })
        .facts
    ).toEqual(["incident_open:audit"])
  })

  it("revokes every proof at or after an unanchored audited commit and keeps the earlier anchor", () => {
    let state = rooted()
    const measuring = schedule(state)
    state = reduce(measuring.state, measureReply(measuring.state, proofFor(measuring.state, "c2"))).state
    expect(state.safeHead!.oid).toBe("c2")
    const tip = state.safeHead!.proof
    const audit = reduce(state, { tag: "Diverged", base: "zz", proposed: "c1", predicate: d("cold"), trigger: "audit" })
    expect(audit.state.revoked).toEqual([tip])
    expect(audit.state.safeHead!.oid).toBe("c0")
    expect(audit.state.incident!.phase).toBe("blocked")
    const after = reduce(state, { tag: "Diverged", base: "c2", proposed: "c1", predicate: d("cold"), trigger: "audit" })
    expect(after.state.revoked).toEqual([tip])
    expect(after.facts).toContain("reconcile_blocked:no_anchor")
  })

  it("refuses an audit of a commit that is not on the line without revoking anything", () => {
    const state = rooted()
    const audit = reduce(state, { tag: "Diverged", base: "c0", proposed: "zz", predicate: d("cold"), trigger: "audit" })
    expect(audit.facts).toEqual(["reconcile_refused:audit:no_anchor"])
    expect(audit.state).toBe(state)
  })
})
