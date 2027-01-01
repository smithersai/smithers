import * as Schema from "effect/Schema"
import { describe, expect, it } from "vitest"
import {
  answer,
  type CacheLookupRecord,
  CacheSignalEvent,
  type CacheSignalEvent as Signal,
  CacheSilenceRule,
  currentFor,
  denials,
  integrityBreakOf,
  isStrict,
  ledgerSummary,
  type NonCatastrophicCacheEvent,
  reduce,
  scopeOf,
  State,
  stateDigest,
  toolsetScopeOf,
  toolsOf,
  type Transition,
  trustScopeOf
} from "../../src/chain/index.ts"
import {
  commitAt,
  d,
  fold,
  foldAll,
  HOST,
  line,
  measureReply,
  proofFor,
  schedule,
  unit,
  type World
} from "./harness.ts"

// `app` depends on `lib`; `other` is an unrelated package refined at commit 7; `app`'s own inputs move at commit 11.
const pkgWorld: World = {
  units: (c) => [
    unit("app", ["lib"], c.order >= 11 ? "moved" : ""),
    unit("lib"),
    unit("other", [], c.order >= 7 ? "refined" : "")
  ]
}

const lookup = (state: State, oid: string, overrides: Partial<CacheLookupRecord> = {}): CacheLookupRecord => ({
  lineage: state.lineage,
  epoch: state.epoch,
  oid,
  decisionId: state.spine.find((e) => e.oid === oid)?.decision ?? "none",
  source: "strict_bazel",
  obligation: state.obligations[0]!.id,
  target: "app",
  keyClass: "action",
  inputFingerprint: d(["in", oid]),
  expectedReuse: true,
  actualOutcome: "hit",
  notReusedReason: null,
  witnessDigest: d(["w", oid]),
  attempt: "a1",
  ...overrides
})

const benign = (
  oid: string,
  source: Signal["source"] = "strict_bazel",
  cause = "GIT_SHA stamp"
): NonCatastrophicCacheEvent => ({
  severity: "non_catastrophic",
  kind: source === "strict_bazel" ? "recurring_benign_miss" : "classifier_over_execution",
  source,
  decisionId: "dec",
  epoch: 0,
  oid,
  target: "app",
  causeFingerprint: cause,
  notReusedReason: "version stamp",
  detail: "intentional"
})

const record = (state: State, oid: string, signal: Signal, attempt = "a1"): Transition =>
  reduce(state, {
    tag: "CacheLookupRecorded",
    lookup: lookup(state, oid, {
      actualOutcome: "miss",
      expectedReuse: true,
      signal,
      attempt,
      notReusedReason: "stamp"
    })
  })

const reply = (t: Transition, kind: "proposeCacheFix" | "judgeBenignRecurrence", payload: unknown) => {
  const request = t.requests.find((r) => r.demand.kind === kind)!
  return answer(request.key, (request.demand as { scopeDigest: string }).scopeDigest, HOST, payload)
}

const inherent = { judgment: "inherent", rationale: "intentional version stamp", modelDigest: d("model") }
const noFix = { verdict: "no_fix", fix: null, validation: null }

describe("C01 complete lookup ledger", () => {
  it("records every outcome with its attribution, and nothing executed on an unexecuted commit", () => {
    let state = foldAll(line(), [commitAt(0)], pkgWorld)
    const outcomes = ["hit", "miss", "memo_hit", "predicted_omission", "bypass"] as const
    for (let i = 1; i <= 10; i++) {
      state = foldAll(state, [commitAt(i)], pkgWorld)
      const unexecuted = i % 4 === 0
      const rows = unexecuted
        ? [lookup(state, `c${i}`, { source: "classifier", actualOutcome: "not_executed", expectedReuse: false })]
        : outcomes.map((outcome) =>
          lookup(state, `c${i}`, {
            actualOutcome: outcome,
            source: outcome === "memo_hit" || outcome === "predicted_omission" ? "classifier" : "strict_bazel",
            expectedReuse: outcome !== "miss",
            notReusedReason: outcome === "miss" ? "inputs changed" : null
          })
        )
      for (const row of rows) {
        const t = reduce(state, { tag: "CacheLookupRecorded", lookup: row })
        expect(t.facts).toEqual([`lookup:${row.actualOutcome}`])
        state = t.state
      }
    }
    expect(state.cache.ledger).toHaveLength(8 * 5 + 2)
    expect(ledgerSummary(state)).toEqual({
      hit: 8,
      miss: 8,
      memo_hit: 8,
      predicted_omission: 8,
      bypass: 8,
      not_executed: 2
    })
    expect(ledgerSummary(state, "c4")).toEqual({ not_executed: 1 })
    const row = state.cache.ledger[1]!.record
    expect(row).toMatchObject({
      source: "strict_bazel",
      actualOutcome: "miss",
      notReusedReason: "inputs changed",
      epoch: 0
    })
    expect(row.decisionId).toBe(state.spine[1]!.decision)
    const again = reduce(state, { tag: "CacheLookupRecorded", lookup: row })
    expect(again.facts).toEqual(["duplicate_lookup"])
  })
})

describe("C02 catastrophic events bypass every silence", () => {
  const setup = () => {
    let state = foldAll(line(), [commitAt(0)], pkgWorld)
    let m = schedule(state)
    const p0 = proofFor(m.state, "c0")
    state = reduce(m.state, measureReply(m.state, p0)).state
    state = foldAll(state, [commitAt(1)], pkgWorld)
    m = schedule(state)
    const p1 = proofFor(
      m.state,
      "c1",
      (rows) => rows.map((r) => r.unit === "app" ? { ...r, status: "reused", sourceProof: p0.id } : r),
      { fresh: false }
    )
    state = reduce(m.state, measureReply(m.state, p1)).state
    expect(state.safeHead!.oid).toBe("c1")
    // An active silence for exactly (strict_bazel, app, cause).
    state = foldAll(state, [commitAt(2)], pkgWorld)
    state = reduce(record(state, "c1", benign("c1", "strict_bazel", "poison")).state, {
      tag: "CacheFixEvaluated",
      caseId: state.cache.cases[0]?.id ?? "x",
      reply: answer("x", "x", HOST, noFix)
    }).state
    const second = record(state, "c2", benign("c2", "strict_bazel", "poison"))
    state = reduce(second.state, {
      tag: "CacheRecurrenceJudged",
      fingerprint: second.state.cache.recurrences[0]!.fingerprint,
      reply: reply(second, "judgeBenignRecurrence", inherent)
    }).state
    expect(state.cache.silences).toHaveLength(1)
    return { state, p0, p1, key: p1.rows.find((row) => row.unit === "app")!.key }
  }

  const catastrophe = (
    kind: "false_hit_soundness_break" | "false_omission_soundness_break" | "cas_integrity_mismatch",
    source: Signal["source"],
    keys: ReadonlyArray<string>
  ): Signal => ({
    severity: "catastrophic",
    kind,
    source,
    decisionId: "dec",
    epoch: 0,
    oid: "c1",
    target: "app",
    causeFingerprint: "poison",
    quarantinedKeys: [...keys],
    detail: "cold check disagreed"
  })

  it("quarantines in trust scope, revokes proofs and labels, and reconciles despite the silence", () => {
    const { key, p0, p1, state } = setup()
    const silence = state.cache.silences[0]!
    const t = reduce(state, {
      tag: "CacheLookupRecorded",
      lookup: lookup(state, "c1", { signal: catastrophe("false_hit_soundness_break", "strict_bazel", [key, key]) })
    })
    // The catastrophe removes the silence covering its target, with its recurrence, so nothing stays muted.
    expect(t.facts).toContain(`unsilenced:${silence.id}:catastrophic`)
    expect(t.state.cache.silences).toEqual([])
    expect(t.state.cache.recurrences).toEqual([])
    expect(t.requests[0]!.demand).toEqual({ kind: "quarantineCache", keys: [key], trustScope: trustScopeOf(state) })
    expect(t.requests[1]!.demand.kind).toBe("probe")
    // c0 produced the poisoned key fresh and c1 reused it: both proofs fall and no earlier anchor remains.
    expect(t.facts).toContain(`revoked:${p0.id}`)
    expect(t.facts).toContain(`revoked:${p1.id}`)
    expect(t.facts.some((f) => f.startsWith("incident:cache_catastrophic:"))).toBe(true)
    expect(t.state.safeHead).toBeNull()
    expect(t.state.disputed).toBe("c1")
    expect(t.state.cache.quarantined).toEqual([key])
    expect(t.state.cache.suppressedInvestigations).toBe(0)
    expect(t.state.incident!.awaiting!.role).toBe("cold")
    // A delayed old writer cannot resurrect the key: any proof resting on it is denied.
    const resurrected = proofFor(t.state, "c1")
    expect(denials(resurrected, currentFor(t.state, "c1")!).map((x) => x.condition)).toContain("clean_attempts")
  })

  it("handles classifier false omissions and CAS mismatches from both sources, and tip-less lines", () => {
    const { state } = setup()
    for (
      const [kind, source] of [["false_omission_soundness_break", "classifier"], [
        "cas_integrity_mismatch",
        "strict_bazel"
      ]] as const
    ) {
      const t = reduce(state, {
        tag: "CacheLookupRecorded",
        lookup: lookup(state, "c1", { signal: catastrophe(kind, source, [d(kind)]) })
      })
      expect(t.facts[0]).toBe(`catastrophic:${source}:${kind}`)
      expect(t.state.cache.catastrophic).toBe(1)
    }
    const empty = line()
    const bare = reduce(empty, {
      tag: "CacheLookupRecorded",
      lookup: {
        ...lookup(foldAll(line(), [commitAt(0)], pkgWorld), "c0"),
        lineage: empty.lineage,
        signal: catastrophe("cas_integrity_mismatch", "strict_bazel", ["k"])
      }
    })
    expect(bare.facts).toContain("reconcile_refused:cache_catastrophic:no_tip")
  })

  it("derives a CAS integrity break from a hit whose outputs contradict what the line's proofs stored", () => {
    const { key, p0, state } = setup()
    const stored = p0.rows.find((row) => row.unit === "app")!.outputs
    const hit = (overrides: Partial<CacheLookupRecord>) =>
      reduce(state, { tag: "CacheLookupRecorded", lookup: lookup(state, "c2", { key, outputs: stored, ...overrides }) })
    // A hit replaying what a proof stored under its key, or a key no proof stored, is consistent.
    expect(hit({}).facts).toEqual(["lookup:hit"])
    expect(hit({ key: d("unproved"), outputs: d("other") }).facts).toEqual(["lookup:hit"])
    expect(hit({ outputs: null }).facts).toEqual(["lookup:hit"])
    expect(hit({ actualOutcome: "miss", outputs: d("other") }).facts).toEqual(["lookup:miss"])
    const legacy = lookup(state, "c2")
    expect(integrityBreakOf(state, legacy)).toBeUndefined()
    expect(integrityBreakOf(state, { ...legacy, key })).toBeUndefined()
    expect(integrityBreakOf({ ...state, revoked: state.proofs.map((proof) => proof.id) }, {
      ...legacy,
      key,
      outputs: d("other")
    })).toBeUndefined()
    expect(integrityBreakOf({ ...state, trust: d("other-trust") }, { ...legacy, key, outputs: d("other") }))
      .toBeUndefined()
    // Replayed bytes its key never stored quarantine the key, whatever non-catastrophic signal the lookup carried.
    const broken = hit({ outputs: d("other"), signal: benign("c2", "strict_bazel", "poison") })
    expect(broken.facts[0]).toBe("catastrophic:strict_bazel:cas_integrity_mismatch")
    expect(broken.requests[0]!.demand).toEqual({
      kind: "quarantineCache",
      keys: [key],
      trustScope: trustScopeOf(state)
    })
    expect(broken.facts).toContain(`revoked:${p0.id}`)
    expect(broken.state.cache.ledger.at(-1)!.record.outputs).toBe(d("other"))
    // A catastrophic signal the lookup already carries is triaged as it is.
    const carried = hit({
      outputs: d("other"),
      signal: catastrophe("false_hit_soundness_break", "classifier", [d("k")])
    })
    expect(carried.facts[0]).toBe("catastrophic:classifier:false_hit_soundness_break")
    expect(carried.requests[0]!.demand).toMatchObject({ keys: [d("k")] })
  })

  it("makes catastrophic-as-non-catastrophic and catastrophic silences unrepresentable", () => {
    const decodeSignal = Schema.decodeUnknownSync(CacheSignalEvent, { onExcessProperty: "error" })
    expect(() => decodeSignal({ ...benign("c1"), kind: "false_hit_soundness_break" })).toThrow()
    expect(() =>
      decodeSignal({ ...catastrophe("false_hit_soundness_break", "strict_bazel", []), severity: "non_catastrophic" })
    ).toThrow()
    expect(() => decodeSignal({ ...benign("c1"), quarantinedKeys: [] })).toThrow()
    expect(decodeSignal(catastrophe("cas_integrity_mismatch", "classifier", ["k"])).severity).toBe("catastrophic")
    const { state } = setup()
    const rule = state.cache.silences[0]!
    expect(isStrict(CacheSilenceRule, rule)).toBe(true)
    expect(isStrict(CacheSilenceRule, { ...rule, allowedSeverity: "catastrophic" })).toBe(false)
    expect(isStrict(CacheSilenceRule, { ...rule, kind: "false_hit_soundness_break" })).toBe(false)
    expect(isStrict(CacheSilenceRule, { ...rule, distinctCommitsAtSilence: 1 })).toBe(false)
    expect(isStrict(CacheSilenceRule, { ...rule, silencedAtMs: 1 })).toBe(false)
  })
})

describe("C03 verified cache improvements", () => {
  const opened = (kind: "over_invalidation" | "classifier_over_execution") => {
    const state = foldAll(line(), [commitAt(0), commitAt(1)], pkgWorld)
    const signal: Signal = {
      ...benign("c1", kind === "over_invalidation" ? "strict_bazel" : "classifier", "CI_BUILD_URL"),
      kind
    }
    const t = record(state, "c1", signal)
    expect(t.requests.map((r) => r.demand.kind)).toEqual(["proposeCacheFix"])
    expect(t.state.cache.cases).toHaveLength(1)
    return t
  }
  const evaluate = (t: Transition, payload: unknown) =>
    reduce(t.state, {
      tag: "CacheFixEvaluated",
      caseId: t.state.cache.cases[0]!.id,
      reply: reply(t, "proposeCacheFix", payload)
    })
  const validated = { structural: true, perturbed: true, coldParity: true, reuseGainPpm: 1_000_000 }

  it.each(["over_invalidation", "classifier_over_execution"] as const)(
    "accepts a validated general fix for %s into S_t+1",
    (kind) => {
      const t = opened(kind)
      const accepted = evaluate(t, { verdict: "proposed", fix: d("drop CI_BUILD_URL"), validation: validated })
      expect(accepted.state.cache.cases[0]).toMatchObject({
        status: "accepted",
        fix: d("drop CI_BUILD_URL"),
        validation: validated
      })
      // The fix changes the tools of S_t+1 and app's own scope, never the line's composed toolset or an unrelated
      // package's scope.
      expect(accepted.state.toolset).toBe(t.state.toolset)
      expect(toolsOf(accepted.state)).not.toBe(toolsOf(t.state))
      expect(accepted.state.cache.fixes).toEqual([{
        caseId: t.state.cache.cases[0]!.id,
        target: "app",
        fix: d("drop CI_BUILD_URL")
      }])
      expect(scopeOf(accepted.state, "app")).not.toEqual(scopeOf(t.state, "app"))
      expect(scopeOf(accepted.state, "other")).toEqual(scopeOf(t.state, "other"))
      expect(scopeOf(accepted.state, "lib")).toEqual(scopeOf(t.state, "lib"))
      const next = foldAll(accepted.state, [commitAt(2)], pkgWorld)
      expect(next.spine[2]!.subject.tools).toBe(toolsOf(accepted.state))
      expect(evaluate(t, { verdict: "proposed", fix: d("x"), validation: validated }).state.cache.cases[0]!.status)
        .toBe("accepted")
      expect(
        reduce(accepted.state, {
          tag: "CacheFixEvaluated",
          caseId: accepted.state.cache.cases[0]!.id,
          reply: reply(t, "proposeCacheFix", noFix)
        }).facts
      )
        .toEqual(["stale_case"])
    }
  )

  it("rejects an unsafe fix that fails perturbed-input equivalence, and keeps outages visible", () => {
    const t = opened("over_invalidation")
    const unsafe = evaluate(t, {
      verdict: "proposed",
      fix: d("drop USED_ENV"),
      validation: { ...validated, perturbed: false }
    })
    expect(unsafe.state.cache.cases[0]!.status).toBe("rejected")
    expect(toolsOf(unsafe.state)).toBe(toolsOf(t.state))
    expect(unsafe.state.cache.fixes).toEqual([])
    expect(evaluate(t, { verdict: "proposed", fix: null, validation: validated }).state.cache.cases[0]!.status).toBe(
      "rejected"
    )
    expect(
      evaluate(t, { verdict: "proposed", fix: d("f"), validation: { ...validated, reuseGainPpm: 0 } }).state.cache
        .cases[0]!.status
    ).toBe("rejected")
    expect(evaluate(t, { verdict: "proposed", fix: d("f"), validation: null }).state.cache.cases[0]!.status).toBe(
      "rejected"
    )
    expect(evaluate(t, { verdict: "unavailable", fix: null, validation: null }).state.cache.cases[0]!.status).toBe(
      "unavailable"
    )
    expect(evaluate(t, noFix).state.cache.cases[0]!.status).toBe("no_fix")
    expect(evaluate(t, { verdict: "maybe" }).facts).toEqual(["invalid_reply:fix"])
    const forged = reply(t, "proposeCacheFix", noFix)
    expect(
      reduce(t.state, {
        tag: "CacheFixEvaluated",
        caseId: t.state.cache.cases[0]!.id,
        reply: { ...forged, issuer: "agent" }
      }).facts
    )
      .toEqual(["stale_reply:untrusted_issuer"])
  })
})

describe("C04 model-driven silencing of recurring benign patterns", () => {
  const run = (options: { readonly judgment?: object; readonly restart?: boolean } = {}) => {
    let state = foldAll(line(), [commitAt(0)], pkgWorld)
    const investigations: Array<string> = []
    const counts = { benignMiss: 0 }
    for (let i = 1; i <= 12; i++) {
      state = foldAll(state, [commitAt(i)], pkgWorld)
      if (options.restart === true) {
        state = Schema.decodeUnknownSync(State, { onExcessProperty: "error" })(JSON.parse(JSON.stringify(state)))
      }
      const signals: Array<Signal> = []
      if (i % 2 === 0 && i <= 10) signals.push(benign(`c${i}`))
      if (i % 3 === 0) signals.push(benign(`c${i}`, "classifier", "leaf unchanged"))
      for (const signal of signals) {
        if (signal.source === "strict_bazel") counts.benignMiss++
        for (const attempt of ["a1", "a2"]) {
          const t = record(state, `c${i}`, signal, attempt)
          state = t.state
          for (const request of t.requests) {
            investigations.push(`${request.demand.kind}@${i}:${signal.source}`)
            if (request.demand.kind === "proposeCacheFix") {
              state = reduce(state, {
                tag: "CacheFixEvaluated",
                caseId: request.demand.caseId,
                reply: reply(t, "proposeCacheFix", noFix)
              }).state
            } else {
              state = reduce(state, {
                tag: "CacheRecurrenceJudged",
                fingerprint: (request.demand as { fingerprint: string }).fingerprint,
                reply: reply(t, "judgeBenignRecurrence", options.judgment ?? inherent)
              }).state
            }
          }
        }
      }
    }
    return { state, investigations, counts }
  }

  it("silences by the second distinct commit, counts retries once and keeps every event as telemetry", () => {
    const { investigations, state } = run()
    expect(investigations).toEqual([
      "proposeCacheFix@2:strict_bazel",
      "proposeCacheFix@3:classifier",
      "judgeBenignRecurrence@4:strict_bazel",
      "judgeBenignRecurrence@6:classifier",
      // app's own inputs moved at 11: the classifier silence no longer matches, so one fresh investigation.
      "proposeCacheFix@12:classifier"
    ])
    expect(state.cache.silences.map((s) => [s.source, s.distinctCommitsAtSilence, s.silencedAtOid])).toEqual([
      ["strict_bazel", 2, "c4"],
      ["classifier", 2, "c6"]
    ])
    expect(state.cache.silences[0]).toMatchObject({
      rationale: "intentional version stamp",
      modelDigest: d("model"),
      allowedSeverity: "non_catastrophic"
    })
    // Suppressed: the retry of each judged delivery (bazel 4, classifier 6), then bazel 6, 8, 10 and classifier 9
    // with their retries. The refinement at 7 reset nothing.
    expect(state.cache.suppressedInvestigations).toBe(2 + 6 + 2)
    expect(state.cache.passive).toBe(18)
    expect(state.cache.ledger).toHaveLength(18)
    expect(state.proofs).toEqual([])
    expect(state.taint).toEqual([])
  })

  it("survives restarts and the unrelated refinement at commit 7, but not app's own change at 11", () => {
    const restarted = run({ restart: true })
    expect(stateDigest(restarted.state)).toBe(stateDigest(run().state))
    const { state } = run()
    // After 11, app's own scope moved: one fresh investigation, not a silence.
    const t = record(state, "c12", benign("c12"))
    expect(t.requests.map((r) => r.demand.kind)).toEqual(["proposeCacheFix"])
    const before11 = foldAll(line(), [
      commitAt(0),
      commitAt(1),
      commitAt(2),
      commitAt(3),
      commitAt(4),
      commitAt(5),
      commitAt(6),
      commitAt(7)
    ], pkgWorld)
    const at6 = foldAll(line(), [
      commitAt(0),
      commitAt(1),
      commitAt(2),
      commitAt(3),
      commitAt(4),
      commitAt(5),
      commitAt(6)
    ], pkgWorld)
    expect(scopeOf(before11, "app")).toEqual(scopeOf(at6, "app"))
    expect(scopeOf(before11, "other")).not.toEqual(scopeOf(at6, "other"))
  })

  it("keeps a model outage pending and visible, then re-judges on the next distinct commit", () => {
    const { investigations, state } = run({ judgment: { judgment: "unavailable", rationale: null, modelDigest: null } })
    expect(state.cache.silences).toEqual([])
    expect(investigations.filter((x) => x.startsWith("judge") && x.endsWith("strict_bazel"))).toEqual([
      "judgeBenignRecurrence@4:strict_bazel",
      "judgeBenignRecurrence@6:strict_bazel",
      "judgeBenignRecurrence@8:strict_bazel",
      "judgeBenignRecurrence@10:strict_bazel"
    ])
    expect(state.cache.recurrences[0]).toMatchObject({ judging: false, verdict: "unavailable" })
    const unproven = run({ judgment: { judgment: "inherent", rationale: null, modelDigest: null } })
    expect(unproven.state.cache.silences).toEqual([])
    expect(unproven.state.cache.recurrences[0]!.verdict).toBe("uncertain")
  })

  it("revokes a silence on request and starts exactly one fresh investigation", () => {
    let state = foldAll(line(), [commitAt(0), commitAt(1), commitAt(2)], pkgWorld)
    const first = record(state, "c2", benign("c2"))
    state = reduce(first.state, {
      tag: "CacheFixEvaluated",
      caseId: first.state.cache.cases[0]!.id,
      reply: reply(first, "proposeCacheFix", noFix)
    }).state
    state = foldAll(state, [commitAt(3), commitAt(4)], pkgWorld)
    const second = record(state, "c4", benign("c4"))
    state = reduce(second.state, {
      tag: "CacheRecurrenceJudged",
      fingerprint: second.state.cache.recurrences[0]!.fingerprint,
      reply: reply(second, "judgeBenignRecurrence", inherent)
    }).state
    const silence = state.cache.silences[0]!
    state = foldAll(state, [commitAt(5), commitAt(6)], pkgWorld)
    expect(record(state, "c6", benign("c6")).facts).toEqual([`suppressed:${silence.id}`])
    const revoked = reduce(state, { tag: "CacheSilenceRevoked", silenceId: silence.id, reason: "expired" })
    expect(revoked.facts).toEqual([`unsilenced:${silence.id}:expired`])
    expect(revoked.state.cache.silences).toEqual([])
    expect(reduce(revoked.state, { tag: "CacheSilenceRevoked", silenceId: silence.id, reason: "again" }).facts).toEqual(
      ["stale_silence"]
    )
    const fresh = record(revoked.state, "c6", benign("c6"))
    expect(fresh.requests.map((r) => r.demand.kind)).toEqual(["proposeCacheFix"])
  })

  it("ignores stale judgments, foreign issuers, invalid payloads and probe commits", () => {
    const state = foldAll(line(), [commitAt(0), commitAt(1), commitAt(2)], pkgWorld)
    expect(
      reduce(state, { tag: "CacheRecurrenceJudged", fingerprint: "nope", reply: answer("k", "s", HOST, inherent) })
        .facts
    )
      .toEqual(["stale_judgment"])
    const off = record(state, "probe-oid", benign("probe-oid"))
    expect(off.facts).toEqual(["recurrence_unchanged"])
    const first = record(state, "c1", benign("c1"))
    const again = record(first.state, "c1", benign("c1"), "a2")
    expect(again.facts).toEqual(["recurrence_unchanged"])
    const second = record(first.state, "c2", benign("c2"))
    const fingerprint = second.state.cache.recurrences[0]!.fingerprint
    const good = reply(second, "judgeBenignRecurrence", inherent)
    expect(reduce(second.state, { tag: "CacheRecurrenceJudged", fingerprint, reply: { ...good, key: "x" } }).facts)
      .toEqual(["stale_reply:wrong_key"])
    expect(
      reduce(second.state, {
        tag: "CacheRecurrenceJudged",
        fingerprint,
        reply: answer(good.key, good.subject, HOST, { judgment: "?" })
      }).facts
    )
      .toEqual(["invalid_reply:recurrence"])
    const judging = record(second.state, "c2", benign("c2"), "a3")
    expect(judging.requests).toEqual([])
    const third = foldAll(second.state, [commitAt(3)], pkgWorld)
    expect(record(third, "c3", benign("c3")).facts).toEqual([`recurrence:${fingerprint}`, `rejudge:${fingerprint}`])
    // A case already open for the pattern is never opened twice, even when its recurrence starts over.
    const restarted = { ...first.state, cache: { ...first.state.cache, recurrences: [] } }
    const counted = record(restarted, "c2", benign("c2"))
    expect(counted.facts).toEqual(["recurrence_counted"])
    expect(counted.state.cache.cases).toEqual(first.state.cache.cases)
  })

  for (const source of ["classifier", "strict_bazel"] as const) {
    it(`replaces a delayed ${source} judgment on the next recurrence and settles on the replacement`, () => {
      const state = foldAll(line(), [commitAt(0), commitAt(1), commitAt(2), commitAt(3)], pkgWorld)
      const first = record(state, "c1", benign("c1", source))
      const second = record(first.state, "c2", benign("c2", source))
      const fingerprint = second.state.cache.recurrences[0]!.fingerprint
      const delayed = reply(second, "judgeBenignRecurrence", inherent)
      // The pattern recurs before the first judgment returns: a replacement over all three commits is issued.
      const third = record(second.state, "c3", benign("c3", source))
      expect(third.facts).toEqual([`recurrence:${fingerprint}`, `rejudge:${fingerprint}`])
      expect(third.requests.map((r) => r.demand)).toEqual([{
        kind: "judgeBenignRecurrence",
        fingerprint,
        commits: ["c1", "c2", "c3"],
        scopeDigest: third.state.cache.recurrences[0]!.scopeDigest
      }])
      expect(third.requests[0]!.key).not.toBe(delayed.key)
      // The delayed reply answers a superseded request and is refused without touching the recurrence.
      const late = reduce(third.state, { tag: "CacheRecurrenceJudged", fingerprint, reply: delayed })
      expect(late.facts).toEqual(["stale_reply:wrong_key"])
      expect(late.state).toBe(third.state)
      // The replacement's reply settles it: judging clears and the silence is written.
      const settled = reduce(late.state, {
        tag: "CacheRecurrenceJudged",
        fingerprint,
        reply: reply(third, "judgeBenignRecurrence", inherent)
      })
      expect(settled.facts[0]).toMatch(/^silenced:/)
      expect(settled.state.cache.recurrences[0]).toMatchObject({ judging: false, verdict: "inherent" })
      expect(settled.state.cache.silences).toHaveLength(1)
    })
  }
})

describe("toolset scope before any graph", () => {
  it("scopes a target to the line's toolset when no commit has been derived", () => {
    const empty = line()
    expect(empty.graph).toBeNull()
    expect(toolsetScopeOf(empty, "app")).toBe(empty.toolset)
    const fixed = { ...empty, cache: { ...empty.cache, fixes: [{ caseId: d("case"), target: "app", fix: d("fix") }] } }
    expect(toolsetScopeOf(fixed, "app")).toBe(d(["toolset", empty.toolset, fixed.cache.fixes]))
    expect(toolsetScopeOf(fixed, "lib")).toBe(empty.toolset)
  })
})

describe("C05 tenant isolation", () => {
  it("keeps silences, cases and quarantines inside one tenant's line", () => {
    const a = foldAll(line("tenant-a"), [commitAt(0), commitAt(1)], pkgWorld)
    const b = foldAll(line("tenant-b"), [commitAt(0), commitAt(1)], pkgWorld)
    expect(a.lineage).not.toBe(b.lineage)
    expect(trustScopeOf(a)).not.toBe(trustScopeOf(b))
    const foreign = reduce(b, { tag: "CacheLookupRecorded", lookup: lookup(a, "c1", { signal: benign("c1") }) })
    expect(foreign.facts).toEqual(["foreign_lineage"])
    expect(foreign.state).toBe(b)
    const inA = record(a, "c1", benign("c1"))
    const inB = record(b, "c1", benign("c1"))
    expect(inA.requests[0]!.demand).not.toEqual(inB.requests[0]!.demand)
    expect(inA.requests[0]!.key).not.toBe(inB.requests[0]!.key)
    const quarantineA = reduce(a, {
      tag: "CacheLookupRecorded",
      lookup: lookup(a, "c1", {
        signal: {
          ...benign("c1"),
          severity: "catastrophic",
          kind: "false_hit_soundness_break",
          quarantinedKeys: ["k"]
        } as unknown as Signal,
        notReusedReason: null
      })
    })
    expect(quarantineA.facts).toEqual(["invalid_event"])
    const real = reduce(a, {
      tag: "CacheLookupRecorded",
      lookup: lookup(a, "c1", {
        signal: {
          severity: "catastrophic",
          kind: "false_hit_soundness_break",
          source: "strict_bazel",
          decisionId: "d",
          epoch: 0,
          oid: "c1",
          target: "app",
          causeFingerprint: "p",
          quarantinedKeys: ["k"],
          detail: "x"
        }
      })
    })
    expect(real.requests[0]!.demand).toMatchObject({ kind: "quarantineCache", trustScope: trustScopeOf(a) })
    expect(b.cache.quarantined).toEqual([])
    expect(fold(b, commitAt(2), pkgWorld).tag).toBe("done")
  })
})

describe("P0-6 scopes survive ordinary source edits and unrelated fixes", () => {
  // `app`'s file contents (its inputs) change on every commit; its structure never does.
  const editing: World = {
    units: (c) => [
      { ...unit("app", ["lib"]), inputs: d(["inputs", "app", c.order]) },
      unit("lib"),
      unit("other")
    ]
  }

  it("keeps one recurrence counting across source edits and silences it by the second distinct commit", () => {
    let state = foldAll(line(), [commitAt(0), commitAt(1), commitAt(2)], editing)
    expect(scopeOf(state, "app")).toEqual(scopeOf(foldAll(line(), [commitAt(0), commitAt(1)], editing), "app"))
    const first = record(state, "c1", benign("c1"))
    state = reduce(first.state, {
      tag: "CacheFixEvaluated",
      caseId: first.state.cache.cases[0]!.id,
      reply: reply(first, "proposeCacheFix", noFix)
    }).state
    const second = record(state, "c2", benign("c2"))
    expect(second.requests.map((r) => r.demand.kind)).toEqual(["judgeBenignRecurrence"])
    state = reduce(second.state, {
      tag: "CacheRecurrenceJudged",
      fingerprint: second.state.cache.recurrences[0]!.fingerprint,
      reply: reply(second, "judgeBenignRecurrence", inherent)
    }).state
    const silence = state.cache.silences[0]!
    state = foldAll(state, [commitAt(3), commitAt(4)], editing)
    expect(record(state, "c4", benign("c4")).facts).toEqual([`suppressed:${silence.id}`])
  })

  it("keeps another package's silence when a fix for app is accepted", () => {
    let state = foldAll(line(), [commitAt(0), commitAt(1), commitAt(2)], editing)
    const onOther = (oid: string) => ({ ...benign(oid, "strict_bazel", "other stamp"), target: "other" })
    const first = record(state, "c1", onOther("c1"))
    state = reduce(first.state, {
      tag: "CacheFixEvaluated",
      caseId: first.state.cache.cases[0]!.id,
      reply: reply(first, "proposeCacheFix", noFix)
    }).state
    const second = record(state, "c2", onOther("c2"))
    state = reduce(second.state, {
      tag: "CacheRecurrenceJudged",
      fingerprint: second.state.cache.recurrences[0]!.fingerprint,
      reply: reply(second, "judgeBenignRecurrence", inherent)
    }).state
    const silence = state.cache.silences[0]!
    const opened = record(state, "c2", { ...benign("c2", "strict_bazel", "CI_BUILD_URL"), kind: "over_invalidation" })
    const validated = { structural: true, perturbed: true, coldParity: true, reuseGainPpm: 1_000_000 }
    state = reduce(opened.state, {
      tag: "CacheFixEvaluated",
      caseId: opened.state.cache.cases.find((c) => c.target === "app")!.id,
      reply: reply(opened, "proposeCacheFix", {
        verdict: "proposed",
        fix: d("drop CI_BUILD_URL"),
        validation: validated
      })
    }).state
    expect(state.cache.fixes.map((fix) => fix.target)).toEqual(["app"])
    state = foldAll(state, [commitAt(3)], editing)
    expect(record(state, "c3", onOther("c3")).facts).toEqual([`suppressed:${silence.id}`])
  })
})
