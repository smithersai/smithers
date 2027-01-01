import { describe, expect, it } from "vitest"
import {
  abstainReason,
  attributable,
  canonicalDigest,
  type ClassifierState,
  type Commit,
  decide,
  FEATURE_NAMES,
  featureSetDigest,
  Generation,
  HOST_FEATURE_COUNT,
  initialClassifier,
  install,
  isStrict,
  learn,
  LEGACY_FEATURE_NAMES,
  matchesGlob,
  reduce,
  revokeLabels,
  type TrainedGeneration,
  usableEnrichment
} from "../../src/chain/index.ts"
import { FEATURE_NAMES as SIGNAL_NAMES } from "../../src/predictive/Signals.ts"
import { commitAt, d, fold, foldAll, history, line, simpleWorld, type World } from "./harness.ts"

const units = ["a", "b", "c"]
const base = (i: number) => ((i * 5) % 7 + 1) / 20
const vector = (): Array<number | null> => Array.from({ length: HOST_FEATURE_COUNT }, (_, i) => base(i))

const supported = (overrides: Partial<TrainedGeneration> = {}): ClassifierState => {
  const prior = initialClassifier()
  const trained: TrainedGeneration = {
    generation: { ...prior.generation, version: 1 },
    weights: [...prior.base.weights],
    missingWeights: [...prior.base.missingWeights],
    bias: prior.base.bias,
    baseline: Array.from({ length: 10 }, () => 0.1),
    trainedAtOrder: 0,
    positives: 40,
    negatives: 400,
    ...overrides
  }
  return install(prior, trained)!
}

const score = (
  classifier: ClassifierState,
  values: Record<string, ReadonlyArray<number | null>> = {},
  commit: Commit = commitAt(5),
  extra: {
    diffKnown?: boolean
    changedFiles?: ReadonlyArray<string>
    enrichment?: Parameters<typeof decide>[0]["enrichment"]
  } = {}
) =>
  decide({
    classifier,
    enrichment: extra.enrichment ?? { userHints: [], externalContext: [] },
    commit,
    analysis: {
      diffKnown: extra.diffKnown ?? true,
      changedFiles: [...(extra.changedFiles ?? ["src/a.ts"])],
      units: units.map((unit) => ({ unit, durationMs: 1000, values: [...(values[unit] ?? vector())] })),
      assumptions: []
    },
    units,
    stepId: "s",
    epoch: 0,
    graph: d("g"),
    assumptions: []
  })

describe("P13 one unified scorer (predictive-features-v4)", () => {
  it("extends the 51 legacy signals, which predictive/Signals now reads from the chain", () => {
    expect(LEGACY_FEATURE_NAMES).toHaveLength(51)
    expect(SIGNAL_NAMES).toBe(LEGACY_FEATURE_NAMES)
    expect(FEATURE_NAMES).toHaveLength(64)
    expect(new Set(FEATURE_NAMES).size).toBe(64)
    expect(FEATURE_NAMES.slice(51)).toContain("lsp_static_violations_log")
    expect(FEATURE_NAMES.slice(51)).toContain("user_hint_critical")
  })

  it("makes exactly one decision per accepted step over 100 revisions, abstaining where it must", () => {
    const world: World = {
      ...simpleWorld(3),
      units: (c) => simpleWorld(c.order >= 60 ? 4 : 3).units(c),
      diffKnown: (c) => c.order % 17 !== 0
    }
    let state = line()
    const decisions = []
    for (const commit of history(100).map((c) => (c.order === 33 ? { ...c, diff: null } : c))) {
      const done = fold(state, commit, world)
      if (done.tag !== "done") throw new Error(done.reason)
      decisions.push(done.decision!)
      state = done.state
    }
    expect(decisions).toHaveLength(100)
    expect(new Set(decisions.map((x) => x.id)).size).toBe(100)
    expect(new Set(decisions.map((x) => x.generation)).size).toBe(1)
    expect(decisions[33]!.abstain).toBe("missing_diff")
    expect(decisions[34]!.abstain).toBe("missing_diff")
    expect(decisions[35]!.abstain).toBe("low_support")
    expect(decisions[60]!.scores.map((x) => x.unit)).toEqual(["u0", "u1", "u2", "u3"])
    for (const decision of decisions) {
      expect(decision.scores.map((x) => x.rank).sort()).toEqual(decision.scores.map((_, i) => i))
      expect(decision.reasons.length).toBe(decision.scores.length * 3)
    }
  })

  it("is sensitive to every single-feature ablation through its score or its explicit missingness", () => {
    const classifier = supported()
    const full = score(classifier)
    expect(full.decision.missing).toEqual([])
    let scoreChanges = 0
    for (let i = 0; i < HOST_FEATURE_COUNT; i++) {
      const ablated = vector()
      ablated[i] = null
      const result = score(classifier, { b: ablated })
      expect(result.decision.missing).toEqual([`b:${FEATURE_NAMES[i]!}`])
      const before = full.decision.scores.find((x) => x.unit === "b")!
      const after = result.decision.scores.find((x) => x.unit === "b")!
      if (after.riskPpm !== before.riskPpm || after.signals !== before.signals) scoreChanges++
    }
    expect(scoreChanges).toBe(HOST_FEATURE_COUNT)
    const hinted = score(classifier, {}, commitAt(5), {
      enrichment: {
        userHints: [{ id: "h", text: "t", asOfOrder: 1, criticalFileGlobs: ["src/**"] }],
        externalContext: []
      }
    })
    expect(hinted.decision.scores.every((x, i) => x.riskPpm > full.decision.scores[i]!.riskPpm)).toBe(true)
    const contextual = score(classifier, {}, commitAt(5), {
      enrichment: { userHints: [], externalContext: [{ asOfOrder: 2, sourceId: "pr", dataDigest: d("r") }] }
    })
    expect(contextual.decision.scores[0]!.riskPpm).toBeGreaterThan(full.decision.scores[0]!.riskPpm)
    expect(contextual.decision.abstain).toBeNull()
  })

  it("fails open on missing diff, malformed signals, protected change, staleness, drift and low support", () => {
    const classifier = supported()
    expect(score(classifier).decision.abstain).toBeNull()
    expect(score(classifier, {}, commitAt(5), { diffKnown: false }).decision.abstain).toBe("missing_diff")
    expect(score(classifier, {}, commitAt(5, { diff: null })).decision.abstain).toBe("missing_diff")
    expect(score(classifier, { a: [1, 2] }).decision.abstain).toBe("malformed_signals")
    expect(
      score(classifier, {}, commitAt(5), {
        enrichment: {
          userHints: [{ id: "h", text: "t", asOfOrder: 9, criticalTargetPatterns: ["b"] }],
          externalContext: []
        }
      }).decision.abstain
    ).toBeNull()
    expect(
      score(classifier, {}, commitAt(5), {
        enrichment: {
          userHints: [{ id: "h", text: "t", asOfOrder: 5, criticalTargetPatterns: ["b"] }],
          externalContext: []
        }
      }).decision.abstain
    ).toBe("protected_change")
    expect(score(classifier, {}, commitAt(1002)).decision.abstain).toBe("stale")
    expect(score(initialClassifier()).decision.abstain).toBe("low_support")
    const drifted = supported({ baseline: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0] })
    let state = drifted
    for (let k = 0; k < 7; k++) state = score(state).classifier
    expect(state.recent.length).toBeGreaterThanOrEqual(20)
    expect(score(state).decision.abstain).toBe("drift")
    expect(abstainReason(drifted, { diffKnown: true, malformed: false, protected: false, order: 0 })).toBeNull()
    expect(score(classifier, { a: [] }).decision.missing).toHaveLength(HOST_FEATURE_COUNT)
  })

  it("ranks by risk density deterministically", () => {
    const hot = vector().map((v, i) => (i === 1 ? 1 : v))
    const result = score(supported(), { c: hot })
    expect(result.decision.scores.find((x) => x.unit === "c")!.rank).toBe(0)
    expect(score(supported(), { c: hot }).decision).toEqual(result.decision)
  })
})

describe("P13 policy-free online learning", () => {
  it("learns only from complete attributable fresh outcomes, and revokes them on demand", () => {
    const world = simpleWorld(3)
    const state = foldAll(line(), history(3), world)
    const decision = state.spine[2]!.decision
    const learned = reduce(state, {
      tag: "Verified",
      record: {
        decisionId: decision,
        oid: "c2",
        outcomes: [
          { unit: "u0", status: "failed", tries: ["fail"] },
          { unit: "u1", status: "passed_fresh", tries: ["pass", "pass"] },
          { unit: "u2", status: "reused", tries: ["pass"] },
          { unit: "zz", status: "failed", tries: ["fail"] }
        ]
      }
    })
    expect(learned.facts).toEqual([`learned:${decision}`])
    const c = learned.state.classifier
    expect([c.positives, c.negatives, c.labels.length]).toEqual([1, 1, 2])
    expect(c.online.bias).not.toBe(0)
    expect(c.generation.version).toBe(1)
    expect(c.pending.filter((p) => p.decisionId === decision).map((p) => p.unit)).toEqual(["u2"])
    expect(c.trainedAtOrder).toBe(2)
    const unlabeled = reduce(state, {
      tag: "Verified",
      record: {
        decisionId: decision,
        oid: "c2",
        outcomes: [
          { unit: "u0", status: "passed_fresh", tries: ["fail", "pass"] },
          { unit: "u1", status: "cancelled", tries: ["pass"] },
          { unit: "u2", status: "failed", tries: ["infra"] }
        ]
      }
    })
    expect(unlabeled.facts).toEqual(["unlabeled"])
    expect(reduce(state, { tag: "Verified", record: { decisionId: decision, oid: "zz", outcomes: [] } }).facts).toEqual(
      ["stale_record"]
    )
    expect(attributable({ unit: "u", status: "skipped", tries: ["pass"] })).toBe(false)
    expect(attributable({ unit: "u", status: "failed", tries: [] })).toBe(false)

    const earlier = reduce(learned.state, {
      tag: "Verified",
      record: {
        decisionId: state.spine[1]!.decision,
        oid: "c1",
        outcomes: [{ unit: "u0", status: "failed", tries: ["fail"] }]
      }
    }).state.classifier
    const partial = revokeLabels(earlier, new Set(["c2"]))
    expect([partial.labels.length, partial.positives, partial.negatives]).toEqual([1, 1, 0])
    expect(partial.online.bias).toBeGreaterThan(0)
    const revoked = revokeLabels(c, new Set(["c2"]))
    expect([revoked.labels.length, revoked.positives, revoked.negatives, revoked.online.bias]).toEqual([0, 0, 0, 0])
    expect(revokeLabels(c, new Set(["nope"]))).toBe(c)
    const external = install(c, {
      generation: { ...c.generation, features: featureSetDigest() },
      weights: [...c.base.weights],
      missingWeights: [...c.base.missingWeights],
      bias: -2,
      baseline: Array.from({ length: 10 }, () => 0.1),
      trainedAtOrder: 2,
      positives: 50,
      negatives: 50
    })!
    const withLabels = learn(external, {
      decisionId: decision,
      oid: "c2",
      outcomes: [{ unit: "u2", status: "failed", tries: ["fail"] }]
    }, 3)
    const kept = revokeLabels(withLabels, new Set(["c2"]))
    expect([kept.positives, kept.negatives]).toEqual([50, 50])
  })

  it("installs a whole injected generation and rejects a wrong shape or an undeclared field", () => {
    const state = line()
    const prior = state.classifier
    const trained = {
      generation: { ...prior.generation, version: 9 },
      weights: [...prior.base.weights],
      missingWeights: [...prior.base.missingWeights],
      bias: -1,
      baseline: Array.from({ length: 10 }, () => 0.1),
      trainedAtOrder: 0,
      positives: 30,
      negatives: 30
    }
    const ok = reduce(state, { tag: "Generation", trained })
    expect(ok.facts).toEqual(["generation:9"])
    expect(ok.state.classifier).toMatchObject({ external: true, positives: 30, labels: [] })
    expect(reduce(state, { tag: "Generation", trained: { ...trained, weights: [1] } }).facts).toEqual([
      "generation_rejected"
    ])
    expect(reduce(state, { tag: "Generation", trained: { ...trained, baseline: [1] } }).facts).toEqual([
      "generation_rejected"
    ])
    expect(reduce(state, { tag: "Generation", trained: { ...trained, missingWeights: [] } }).facts).toEqual([
      "generation_rejected"
    ])
    expect(
      reduce(state, {
        tag: "Generation",
        trained: { ...trained, generation: { ...trained.generation, features: d("v3") } }
      }).facts
    )
      .toEqual(["generation_rejected"])
    const copiedSettings = { ...trained, generation: { ...trained.generation, settings: { level: 0.99 } } }
    expect(reduce(state, { tag: "Generation", trained: copiedSettings }).facts).toEqual(["invalid_event"])
    expect(isStrict(Generation, copiedSettings.generation)).toBe(false)
    expect(canonicalDigest(prior.generation)).toBe(canonicalDigest(line().classifier.generation))
  })
})

describe("enrichment gating", () => {
  it("matches globs and gates both channels by asOfOrder", () => {
    expect(matchesGlob("src/**", "src/a/b.ts")).toBe(true)
    expect(matchesGlob("src/*.ts", "src/a/b.ts")).toBe(false)
    expect(matchesGlob("a?c", "abc")).toBe(true)
    expect(matchesGlob("a.c(1)", "a.c(1)")).toBe(true)
    expect(matchesGlob("a.c", "abc")).toBe(false)
    const log = {
      userHints: [{ id: "x", text: "t", asOfOrder: 3 }, { id: "y", text: "t", asOfOrder: 9 }],
      externalContext: [{ asOfOrder: 4, sourceId: "s", dataDigest: "d" }]
    }
    expect(usableEnrichment(log, 3)).toEqual({ userHints: [log.userHints[0]], externalContext: [] })
    expect(usableEnrichment(log, 9).userHints).toHaveLength(2)
  })
})

describe("scorer edge cases", () => {
  it("scores (does not abstain) on a supported line, and measures drift only against a calibration histogram", () => {
    const prior = line().classifier
    const trained = {
      generation: { ...prior.generation, version: 2 },
      weights: [...prior.base.weights],
      missingWeights: [...prior.base.missingWeights],
      bias: prior.base.bias,
      baseline: Array.from({ length: 10 }, () => 0.1),
      trainedAtOrder: 0,
      positives: 30,
      negatives: 30
    }
    const state = reduce(line(), { tag: "Generation", trained }).state
    const done = fold(state, commitAt(0), simpleWorld(3))
    expect(done).toMatchObject({ tag: "done", verdict: { readiness: "ranked", needs: [] } })
    let calibrated = supported()
    for (let k = 0; k < 7; k++) calibrated = score(calibrated).classifier
    calibrated = {
      ...calibrated,
      baseline: [
        ...Array.from(
          { length: 10 },
          (_, i) =>
            calibrated.recent.filter((x) => Math.min(9, Math.floor(x / 1e5)) === i).length / calibrated.recent.length
        )
      ]
    }
    expect(score(calibrated).decision.abstain).toBeNull()
  })

  it("treats a unit the analysis omitted as malformed and all-missing, and learns from missing values", () => {
    const result = decide({
      classifier: supported(),
      enrichment: { userHints: [], externalContext: [] },
      commit: commitAt(5),
      analysis: {
        diffKnown: true,
        changedFiles: [],
        units: [{ unit: "a", durationMs: 5, values: vector() }],
        assumptions: []
      },
      units: ["a", "z"],
      stepId: "s",
      epoch: 0,
      graph: d("g"),
      assumptions: []
    })
    expect(result.decision.abstain).toBe("malformed_signals")
    expect(result.decision.missing.filter((m) => m.startsWith("z:"))).toHaveLength(HOST_FEATURE_COUNT)
    expect(result.decision.scores.find((x) => x.unit === "z")!.durationMs).toBe(0)
    const learned = learn(result.classifier, {
      decisionId: result.decision.id,
      oid: "c5",
      outcomes: [{ unit: "z", status: "failed", tries: ["fail"] }]
    }, 5)
    expect(learned.online.missingWeights[0]).toBeGreaterThan(0)
    expect(learned.online.weights[0]).toBe(0)
  })
})
