/**
 * Layer 2 operations: cache silences and health over Layer 1 triage, projections to the wire, the event log, attach
 * and the `l2_` tables.
 */
import { DatabaseSync } from "node:sqlite"
import { describe, expect, it } from "vitest"
import { decodeBody } from "../../src/api/SemanticDecode.ts"
import type { CacheLookupRecord, CacheSilenceRule } from "../../src/chain/ModelCache.ts"
import type { State } from "../../src/chain/ModelState.ts"
import { attachLine, DEFAULT_HISTORY, historyWindow } from "../../src/factory/Attach.ts"
import { emptyLedger, usage } from "../../src/factory/Budget.ts"
import {
  expire,
  health,
  noteSuppressed,
  override,
  SILENCE_TTL_MS,
  silenceView,
  track,
  unsilence
} from "../../src/factory/CacheControl.ts"
import { type Eligibility, eligibility } from "../../src/factory/Eligibility.ts"
import { after, append, contiguous, emptyLog, merge, prune, RETENTION_MS } from "../../src/factory/Events.ts"
import * as Factory from "../../src/factory/index.ts"
import {
  countsOf,
  type DecisionFacts,
  decisionView,
  groupView,
  paceView,
  proofView,
  providerView,
  type StatusFacts,
  statusView
} from "../../src/factory/Projection.ts"
import type { GroupRecord } from "../../src/factory/Schedule.ts"
import { L2_DDL, L2_MIGRATION, L2_TABLES } from "../../src/factory/Schema.ts"
import { localSettlement, settled } from "../../src/factory/Settlement.ts"
import { isoTime } from "../../src/factory/Time.ts"
import { commitAt, foldAll, line, proofFor, simpleWorld } from "../chain/harness.ts"
import { DAY0, decisionOf, hashOf, oidOf, skilledCalibration } from "./fixtures.ts"

const rule = (id: string, change: Partial<CacheSilenceRule> = {}): CacheSilenceRule => ({
  id,
  source: "strict_bazel",
  allowedSeverity: "non_catastrophic",
  kind: "recurring_benign_miss",
  targetPattern: "//packages/cli:*",
  causeFingerprint: hashOf("git-sha"),
  obligationScope: hashOf("scope"),
  scopeDigest: hashOf("scope-digest"),
  rationale: "Intentional GIT_SHA banner stamp; inherent miss.",
  modelDigest: hashOf("model"),
  distinctCommitsAtSilence: 2,
  silencedAtOrder: 3,
  silencedAtOid: oidOf("c3"),
  ...change
})

const withSilences = (state: State, rules: ReadonlyArray<CacheSilenceRule>): State => ({
  ...state,
  cache: { ...state.cache, silences: [...rules] }
})

const lookup = (outcome: CacheLookupRecord["actualOutcome"], source: CacheLookupRecord["source"]) => ({
  id: hashOf(`${outcome}${source}${Math.random()}`),
  record: {
    lineage: hashOf("lineage"),
    epoch: 0,
    oid: "c1",
    decisionId: "d",
    source,
    obligation: "o",
    target: "t",
    keyClass: "ac",
    inputFingerprint: hashOf("in"),
    expectedReuse: true,
    actualOutcome: outcome,
    notReusedReason: null,
    witnessDigest: hashOf("w"),
    attempt: "a1"
  }
})

describe("cache silences over Layer 1 triage", () => {
  const state = withSilences(line(), [rule("sil-019"), rule("sil-022", { targetPattern: "//packages/docs:lint" })])

  it("tracks new rules, counts suppressed investigations and expires them on time", () => {
    const metas = track(state, [], DAY0)
    expect(metas.map((m) => [m.id, m.status, m.expiresAt])).toEqual([
      ["sil-019", "active", DAY0 + SILENCE_TTL_MS],
      ["sil-022", "active", DAY0 + SILENCE_TTL_MS]
    ])
    expect(track(state, metas, DAY0 + 1)).toEqual(metas)
    const seen = noteSuppressed(metas, "sil-019", DAY0 + 5)
    expect(seen[0]).toMatchObject({ suppressed: 1, lastSeenAt: DAY0 + 5 })
    expect(seen[1]).toEqual(metas[1])
    expect(expire(seen, DAY0 + SILENCE_TTL_MS - 1).events).toEqual([])
    const expired = expire(seen, DAY0 + SILENCE_TTL_MS)
    expect(expired.events).toEqual([
      { tag: "CacheSilenceRevoked", silenceId: "sil-019", reason: "expired" },
      { tag: "CacheSilenceRevoked", silenceId: "sil-022", reason: "expired" }
    ])
    expect(expired.metas.every((m) => m.status === "expired")).toBe(true)
    expect(expire(expired.metas, DAY0 + SILENCE_TTL_MS * 2).events).toEqual([])
    expect(expire([{ ...metas[0]!, expiresAt: null }], DAY0 + SILENCE_TTL_MS * 9).events).toEqual([])
  })

  it("marks a rule Layer 1 dropped after a scope change as invalidated", () => {
    const metas = track(state, [], DAY0)
    const narrowed = track(withSilences(line(), [rule("sil-022")]), metas, DAY0 + 1)
    expect(narrowed.map((m) => m.status)).toEqual(["invalidated_scope_change", "active"])
  })

  it("lets only the manage grant unsilence, and --allow-run never does", () => {
    const metas = track(state, [], DAY0)
    expect(unsilence(["read", "run"], metas, { silenceId: "sil-019", reason: "check" })).toEqual({
      ok: false,
      code: "denied"
    })
    expect(unsilence(["manage"], metas, { silenceId: "nope", reason: "check" })).toEqual({ ok: false, code: "missing" })
    const done = unsilence(["read", "manage"], metas, { silenceId: "sil-019", reason: "Investigate again" })
    if (!done.ok) throw new Error("refused")
    expect(done.ended.events).toEqual([{
      tag: "CacheSilenceRevoked",
      silenceId: "sil-019",
      reason: "Investigate again"
    }])
    expect(done.ended.metas.map((m) => m.status)).toEqual(["unsilenced_manual", "active"])
    expect(unsilence(["manage"], done.ended.metas, { silenceId: "sil-019", reason: "x" })).toEqual({
      ok: false,
      code: "missing"
    })
  })

  it("revokes every silence a catastrophic signal matches, and only those", () => {
    const metas = track(state, [], DAY0)
    const hit = override(state, metas, { target: "//packages/cli:version-stamp", causeFingerprint: hashOf("git-sha") })
    expect(hit.events).toEqual([{ tag: "CacheSilenceRevoked", silenceId: "sil-019", reason: "catastrophic_override" }])
    expect(override(state, metas, { target: "//packages/cli:x", causeFingerprint: hashOf("other") }).events).toEqual([])
  })

  it("shows each silence on the wire", () => {
    const meta = track(state, [], DAY0)[0]!
    const view = silenceView(rule("sil-019"), meta)
    expect(view).toMatchObject({
      id: "sil-019",
      allowedSeverity: "non_catastrophic",
      model: hashOf("model"),
      silencedAt: isoTime(DAY0),
      expiresAt: isoTime(DAY0 + SILENCE_TTL_MS),
      status: "active"
    })
    expect(decodeBody("CacheSilence", view).ok).toBe(true)
    expect(silenceView(rule("sil-019"), { ...meta, expiresAt: null }).expiresAt).toBeNull()
  })

  it("summarizes cache health over the last 24 hours", () => {
    const ledger = [
      ...Array.from({ length: 15 }, () => lookup("hit", "strict_bazel")),
      lookup("memo_hit", "strict_bazel"),
      lookup("miss", "strict_bazel"),
      lookup("bypass", "strict_bazel"),
      lookup("miss", "classifier")
    ]
    const busy: State = {
      ...state,
      cache: {
        ...state.cache,
        ledger,
        cases: [{
          id: "case",
          fingerprint: hashOf("f"),
          source: "strict_bazel",
          kind: "over_invalidation",
          target: "t",
          causeFingerprint: "c",
          scopeDigest: hashOf("s"),
          openedAtOrder: 1,
          openedAtOid: "c1",
          status: "open",
          fix: null,
          validation: null
        }],
        recurrences: [{
          fingerprint: hashOf("r"),
          source: "classifier",
          kind: "recurring_benign_hit",
          target: "t",
          causeFingerprint: "c",
          obligationScope: hashOf("o"),
          scopeDigest: hashOf("s"),
          commits: ["c1", "c2"],
          judging: true,
          verdict: null
        }]
      }
    }
    const signals = [
      { at: DAY0 + 1000, severity: "catastrophic" as const, disposition: null },
      { at: DAY0 - 86_400_000, severity: "catastrophic" as const, disposition: null },
      { at: DAY0 + 2000, severity: "non_catastrophic" as const, disposition: "agent_fix_applied" },
      { at: DAY0 + 86_400_000 * 2, severity: "catastrophic" as const, disposition: null }
    ]
    expect(health(busy, track(busy, [], DAY0), signals, DAY0 + 5000)).toEqual({
      bazelHitRateBps: 9411,
      catastrophic24h: 1,
      agentFixes24h: 1,
      activeSilences: 2,
      pendingInvestigations: 2
    })
    expect(health(line(), [], [], DAY0).bazelHitRateBps).toBeNull()
  })
})

const facts = (change: Partial<DecisionFacts> = {}): DecisionFacts => ({
  decision: decisionOf(oidOf("d4")),
  at: DAY0,
  unrun: undefined,
  eligibility: eligibility({
    preferences: { confidenceBps: 9900 },
    stage: "unsafe",
    frontier: Array.from({ length: 300 }, (_, i) => ({ change: `f${i}`, failedUnitRiskPpm: [500] })),
    psi: 0,
    modelValid: true,
    modelStale: false,
    activeIncident: false,
    killSwitch: false,
    stratumCertified: true,
    calibration: skilledCalibration
  }),
  selected: 1,
  blocked: false,
  held: false,
  history: false,
  ...change
})

const group: GroupRecord = {
  id: "g_1",
  reviewKey: hashOf("k"),
  tip: oidOf("d4"),
  members: [{ pr: 41, source: oidOf("s1"), oid: oidOf("b1") }, { pr: 44, source: oidOf("s4"), oid: oidOf("d4") }],
  at: DAY0,
  depth: 8,
  upperRiskPpm: 600,
  savedMs: 180_000,
  reason: "Independent leaf packages",
  model: hashOf("generation")
}

describe("projections to the wire", () => {
  it("counts fresh, reused, failed and incomplete checks separately", () => {
    expect(countsOf([
      { status: "passed_fresh" },
      { status: "reused" },
      { status: "failed" },
      { status: "skipped" },
      { status: "cancelled" }
    ])).toEqual({ required: 5, passedFresh: 1, reused: 1, failed: 1, incomplete: 2 })
  })

  it("projects a Layer 1 proof", () => {
    const state = foldAll(line(), [commitAt(0)], simpleWorld(2))
    const proof = proofFor(state, "c0")
    const view = proofView(proof, DAY0, true)
    expect(view).toMatchObject({ id: proof.id, oid: "c0", cold: true, counts: { required: 2, passedFresh: 2 } })
    expect(decodeBody("Proof", { ...view, oid: oidOf("c0") }).ok).toBe(true)
  })

  it("projects every kind of original decision, and each decodes", () => {
    const cases: ReadonlyArray<[Partial<DecisionFacts>, string, string | null]> = [
      [{ unrun: { group, pr: 41 } }, "unrun_ultra", null],
      [{ blocked: true }, "abstained", "blocked"],
      [{ decision: decisionOf(oidOf("x"), { missing: ["cargo"] }) }, "abstained", "missing_signals"],
      [{ decision: decisionOf(oidOf("x"), { abstain: "missing_diff" }) }, "abstained", "missing_diff"],
      [{ decision: decisionOf(oidOf("x"), { abstain: "malformed_signals" }) }, "abstained", "corrupt_model"],
      [{ decision: decisionOf(oidOf("x"), { abstain: "protected_change" }) }, "full_only", "protected"],
      [{ decision: decisionOf(oidOf("x"), { abstain: "stale" }) }, "full_only", "unavailable"],
      [{ decision: decisionOf(oidOf("x"), { abstain: "drift" }) }, "full_only", "drift_fail_open"],
      [{ decision: decisionOf(oidOf("x"), { abstain: "low_support" }) }, "full_only", "calibration_learning"],
      [{ decision: decisionOf(oidOf("x"), { abstain: "something_new" }) }, "full_only", "unavailable"],
      [{ held: true }, "full_only", "held"],
      [{ history: true }, "full_only", "history"],
      [{ eligibility: { ...facts().eligibility, omit: false, reason: "drift" } }, "full_only", "drift_fail_open"],
      [{ selected: 2 }, "full_only", "ordinary"],
      [{ selected: 0 }, "full_only", "ordinary"],
      [{ selected: 1 }, "early_dispatched", null]
    ]
    for (const [change, kind, reason] of cases) {
      const view = decisionView(facts(change))
      expect([view.kind, "reason" in view ? view.reason : null]).toEqual([kind, reason])
      expect(decodeBody("Decision", view).ok).toBe(true)
    }
    expect(decisionView(facts())).toMatchObject({ selected: 1, total: 2, why: "1/2 selected · 1 not run early" })
    const reasons: ReadonlyArray<Eligibility["reason"]> = [
      "full_by_preference",
      "release",
      "kill_switch",
      "invalid_model",
      "stale_model",
      "active_incident",
      "uncertified_stratum",
      "calibration_learning"
    ]
    for (const reason of reasons) {
      const view = decisionView(facts({ eligibility: { ...facts().eligibility, omit: false, reason } }))
      expect(view.kind).toBe("full_only")
    }
  })

  it("projects a group, settlement and pace", () => {
    expect(groupView(group)).toMatchObject({ width: 2, depth: 8, review: "allow", estimatedMs: 180_000 })
    expect(decodeBody("ApprovedGroup", groupView(group)).ok).toBe(true)
    expect(providerView(localSettlement(), null)).toEqual({
      state: "local",
      actual: null,
      target: null,
      observedAt: null,
      reason: null
    })
    expect(providerView(settled(oidOf("a0")), DAY0).observedAt).toBe(isoTime(DAY0))
    const pace = paceView({
      mode: { state: { active: true, since: 0 }, pace: "active", reason: "Active · 8 ready", maxWidth: 4 },
      eligibility: facts().eligibility,
      usage: usage(emptyLedger(), DAY0, 60),
      budgetMinutes: 60,
      ready: 8,
      model: hashOf("generation"),
      nextAudit: DAY0
    })
    expect(decodeBody("Pace", pace).ok).toBe(true)
    expect(
      paceView({
        mode: { state: { active: false, since: null }, pace: "off", reason: "Off by preference", maxWidth: 1 },
        eligibility: facts().eligibility,
        usage: usage(emptyLedger(), DAY0, null),
        budgetMinutes: null,
        ready: 0,
        model: null,
        nextAudit: null
      }).nextAudit
    ).toBeNull()
  })

  it("projects the status phase from Layer 1 state and Layer 2 facts", () => {
    const base: StatusFacts = {
      rev: 7,
      seq: 3,
      scopes: ["read"],
      detached: false,
      offline: false,
      sync: { done: 1, total: 1, boundary: null, gap: 0 },
      safeProof: null,
      github: providerView(localSettlement(), null),
      lockSince: null,
      pace: paceView({
        mode: { state: { active: false, since: null }, pace: "idle", reason: "Idle", maxWidth: 1 },
        eligibility: facts().eligibility,
        usage: usage(emptyLedger(), DAY0, null),
        budgetMinutes: null,
        ready: 0,
        model: null,
        nextAudit: null
      }),
      cacheHealth: health(line(), [], [], DAY0),
      blockers: [],
      updatedAt: DAY0
    }
    const live = foldAll(line(), [commitAt(0)], simpleWorld(2))
    const lock = {
      id: "l",
      owner: "o",
      fence: 1,
      expected: "c0",
      epoch: 0,
      baseProof: null,
      generation: 1,
      lease: "x",
      incident: "r7"
    }
    const blocker = { code: "runner", message: "macOS package test requires a macOS runner", remedy: "Add a runner" }
    const phase = (state: State, change: Partial<StatusFacts> = {}) => statusView(state, { ...base, ...change }).phase
    expect(phase(line())).toBe("empty")
    expect(phase(live)).toBe("live")
    expect(phase(live, { detached: true })).toBe("detached")
    expect(phase(live, { offline: true })).toBe("offline")
    expect(phase({ ...live, headLock: lock })).toBe("repairing")
    expect(phase(live, { sync: { done: 63, total: 100, boundary: null, gap: 0 } })).toBe("syncing")
    expect(phase(live, { sync: { done: 63, total: null, boundary: null, gap: 0 } })).toBe("live")
    expect(phase(live, { blockers: [blocker] })).toBe("blocked")
    const proof = proofView(proofFor(live, "c0"), DAY0, false)
    const anchored = { ...live, safeHead: { oid: "c0", tree: "t0", proof: proof.id, epoch: 0, seq: 1 } }
    expect(phase(anchored, { blockers: [blocker], safeProof: proof })).toBe("live")
    expect(statusView(anchored, { ...base, safeProof: proof }).safeHead).toEqual(proof)
    expect(statusView(live, { ...base, safeProof: proof }).safeHead).toBeNull()
    const locked = statusView({ ...live, headLock: lock, held: [commitAt(5)] }, { ...base, lockSince: DAY0 })
    expect(locked.lock).toEqual({ repair: "r7", held: 1, since: isoTime(DAY0) })
    expect(statusView({ ...live, headLock: lock }, base).lock).toBeNull()
    expect(statusView(live, base)).toMatchObject({ version: 1, repo: "repo", line: "main", rev: 7, seq: 3 })
  })
})

describe("the event log", () => {
  const source = { repo: "press", line: "main", rev: 7, epoch: 2 }

  it("numbers events in order, pages them and expires old cursors", () => {
    let log = emptyLog()
    for (let i = 0; i < 5; i++) log = append(log, source, "sync.progress", { done: i, total: 5, gap: 0 }, DAY0 + i).log
    expect(log.seq).toBe(5)
    const page = after(log, 1, 2)
    expect(page).toMatchObject({ ok: true, next: 3, more: true })
    expect(page.ok && page.items.map((e) => e.id)).toEqual(["ev_2", "ev_3"])
    expect(after(log, 5, 10)).toEqual({ ok: true, items: [], next: 5, more: false })
    expect(after(log, -3, 10)).toEqual({ ok: false, code: "expired", floor: 0 })
    expect(prune(log, DAY0 + 4)).toBe(log)
    const pruned = prune(log, DAY0 + RETENTION_MS + 2)
    expect(pruned.floor).toBe(3)
    expect(after(pruned, 2, 10)).toEqual({ ok: false, code: "expired", floor: 3 })
    expect(after(pruned, 3, 10)).toMatchObject({ ok: true, next: 5 })
    expect(after(emptyLog(), 0, 10)).toEqual({ ok: true, items: [], next: 0, more: false })
  })

  it("merges 100 replayed, duplicated and reordered events into one monotone copy", () => {
    let log = emptyLog()
    for (let i = 0; i < 100; i++) log = append(log, source, "sync.progress", { done: i, total: 100, gap: 0 }, DAY0).log
    const events = log.events.map((e) => e.event)
    const shuffled = [...events, ...events.slice(10, 40)].sort((a, b) =>
      ((a.seq * 7919) % 101) - ((b.seq * 7919) % 101)
    )
    const merged = merge(events.slice(0, 5), shuffled)
    expect(merged.map((e) => e.seq)).toEqual(events.map((e) => e.seq))
    expect(contiguous(merged, 0)).toBe(100)
    expect(contiguous([events[0]!, events[2]!], 0)).toBe(1)
  })
})

describe("attach and the l2_ tables", () => {
  it("folds the last 100 first-parent commits by default and reports the boundary", () => {
    const commits = Array.from({ length: 150 }, (_, i) => i)
    expect(DEFAULT_HISTORY).toBe(100)
    const window = historyWindow(commits)
    expect(window.commits).toHaveLength(100)
    expect(window.commits[0]).toBe(50)
    expect(window.boundary).toBe(49)
    expect(historyWindow(commits, "all")).toEqual({ commits, boundary: null })
    expect(historyWindow(commits, 500)).toEqual({ commits, boundary: null })
    expect(historyWindow([], 10)).toEqual({ commits: [], boundary: null })
  })

  it("starts every Layer 1 and Layer 2 record of a new line", () => {
    const attached = attachLine({ tenant: "t", repo: "press", line: "main", issuers: [], attachedAt: DAY0 })
    expect(attached.state).toMatchObject({ repo: "press", line: "main", spine: [], unsafeHead: null })
    expect(attached.settings).toMatchObject({ confidenceBps: 9900, rev: 0 })
    expect(attached.audit).toMatchObject({ line: "press/main", coldHours: 24, anchorAt: DAY0 })
    expect(attached.settlement.state).toBe("local")
    expect(attached.mode).toEqual({ active: false, since: null })
    expect(Object.keys(Factory).sort()).toContain("Commands")
  })

  it("creates every l2_ table in SQLite, apart from any l1_ table", () => {
    expect(L2_MIGRATION).toBe("l2_0001_factory")
    expect(L2_TABLES.every((table) => table.startsWith("l2_"))).toBe(true)
    expect(L2_DDL.join("\n")).not.toMatch(/\bl1_/)
    const db = new DatabaseSync(":memory:")
    try {
      db.exec("PRAGMA foreign_keys = ON")
      for (const statement of L2_DDL) db.exec(statement)
      for (const statement of L2_DDL) db.exec(statement)
      const created = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all()
        .map((entry) => (entry as { readonly name: string }).name)
      expect(created).toEqual([...L2_TABLES].sort())
    } finally {
      db.close()
    }
  })
})
