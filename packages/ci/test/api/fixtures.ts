/**
 * One consistent read model of `orchard/press` for the wire tests: an eight-PR Ultra-Fast queue with six `UNRUN`
 * PRs, a checking group tip, a safe head, a repair with probes, and classifier and Bazel cache signals and silences.
 */

import type {
  ApprovedGroup,
  CacheSignal,
  CacheSilence,
  Check,
  Decision,
  Item,
  Proof,
  Repair,
  Revision,
  Status
} from "../../src/api/Wire.ts"
import { type LineStore, openStore, type View } from "../../src/factory/Commands.ts"
import { initialSettings } from "../../src/factory/Preferences.ts"
import { hashOf, oidOf } from "../factory/fixtures.ts"

export const AT = "2026-12-30T14:02:41.000Z"
export const NOW = Date.parse(AT)

export const proof: Proof = {
  id: "p8",
  oid: oidOf("a0"),
  epoch: 2,
  plan: hashOf("plan"),
  verifiedAt: AT,
  cold: false,
  counts: { required: 20, passedFresh: 18, reused: 2, failed: 0, incomplete: 0 }
}

export const coldProof: Proof = {
  ...proof,
  id: "p9",
  cold: true,
  counts: { required: 20, passedFresh: 20, reused: 0, failed: 0, incomplete: 0 }
}

const tipOf = (pr: number) => oidOf(`tip${pr}`)

export const groupOf = (first: number): ApprovedGroup => ({
  id: `g${first}`,
  tip: tipOf(first + 3),
  at: AT,
  width: 4,
  depth: 8,
  upperRiskPpm: 600,
  review: "allow",
  reason: "Independent leaf packages, zero overlapping closures",
  estimatedMs: 180_000,
  model: hashOf("generation")
})

export const unrunDecision = (pr: number): Decision => ({
  id: `dec${pr}`,
  stepId: `st${pr}`,
  epoch: 2,
  at: AT,
  kind: "unrun_ultra",
  group: groupOf(pr <= 4 ? 1 : 5),
  model: hashOf("generation"),
  why: "UNRUN · Ultra-Fast Mode"
})

export const earlyDecision = (pr: number): Decision => ({
  id: `dec${pr}`,
  stepId: `st${pr}`,
  epoch: 2,
  at: AT,
  kind: "early_dispatched",
  selected: 3,
  total: 20,
  model: hashOf("generation"),
  why: "3/20 selected · 17 not run early"
})

export const queue: ReadonlyArray<Item> = [1, 2, 3, 4, 5, 6, 7, 8].map((pr) => ({
  pr: 40 + pr,
  source: oidOf(`source${pr}`),
  commits: pr === 1 ? [oidOf("tip1a"), tipOf(1)] : [tipOf(pr)],
  tip: tipOf(pr),
  position: pr,
  state: "integrated",
  decision: pr % 4 === 0 ? earlyDecision(pr) : unrunDecision(pr),
  verification: pr % 4 === 0 ? "running" : "not_requested",
  replacement: null
}))

const check = (i: number): Check => ({
  id: `chk${i}`,
  job: "api / node 22 / tests",
  matrix: { node: 22, os: "ubuntu", flaky: false, extra: null },
  unit: `//packages/api:test${i}`,
  status: i % 2 === 0 ? "passed_fresh" : "reused",
  reason: "Changed parser.ts",
  durationMs: 3200,
  output: hashOf(`out${i}`),
  source: "src/parser.ts",
  evidence: i % 2 === 0 ? "fresh" : "observed",
  attempts: i % 2 === 0
    ? [{
      id: `att${i}`,
      at: AT,
      cold: false,
      status: "pass",
      durationMs: 3200,
      evidence: "fresh",
      output: hashOf(`out${i}`),
      failure: null
    }]
    : []
})

export const tipRevision: Revision = {
  oid: tipOf(4),
  epoch: 2,
  stepId: "st4",
  parents: [tipOf(3)],
  originalDecision: earlyDecision(4),
  verification: "running",
  proof: null,
  includedIn: null,
  counts: { required: 20, passedFresh: 10, reused: 2, failed: 0, incomplete: 8 },
  checks: { items: Array.from({ length: 12 }, (_, i) => check(i)), next: null, asOf: 0 },
  blockers: [],
  repair: null,
  replacement: null,
  reproduceCmd: "smithers-ci verify d4000004 --wait"
}

export const unrunRevision: Revision = {
  ...tipRevision,
  oid: tipOf(2),
  stepId: "st2",
  parents: [tipOf(1)],
  originalDecision: unrunDecision(2),
  verification: "not_requested",
  includedIn: tipOf(4),
  counts: { required: 0, passedFresh: 0, reused: 0, failed: 0, incomplete: 0 },
  checks: { items: [], next: null, asOf: 0 }
}

export const repair: Repair = {
  id: "r7",
  epoch: 2,
  trigger: "failure",
  phase: "rewriting",
  base: oidOf("a0"),
  oldTip: tipOf(4),
  newTip: null,
  firstBad: tipOf(2),
  retained: true,
  held: 1,
  trap: null,
  reason: "web / node 24 / tests failed",
  probes: {
    items: [tipOf(1), tipOf(2), tipOf(3)].map((oid, i) => ({
      oid,
      at: AT,
      originallyUnrun: true,
      outcome: i === 0 ? "good" : i === 1 ? "bad" : "inconclusive",
      failure: i === 1 ? hashOf("fp") : null
    })),
    next: null,
    asOf: 0
  },
  moves: {
    items: [
      { old: tipOf(1), new: tipOf(1), action: "keep" },
      { old: tipOf(2), new: null, action: "drop" },
      { old: tipOf(3), new: oidOf("e3"), action: "rebase" }
    ],
    next: null,
    asOf: 0
  }
}

export const signals: ReadonlyArray<CacheSignal> = [
  {
    id: "sig-901",
    at: AT,
    epoch: 2,
    oid: tipOf(2),
    decisionId: "dec2",
    source: "strict_bazel",
    severity: "catastrophic",
    kind: "false_hit_soundness_break",
    target: "//packages/web:test",
    causeFingerprint: hashOf("cause901"),
    detail: "Cold audit failed on a cached key",
    repairId: "r9",
    quarantinedKeys: [hashOf("8f3a")]
  },
  {
    id: "sig-412",
    at: AT,
    epoch: 2,
    oid: tipOf(3),
    decisionId: "dec3",
    source: "strict_bazel",
    severity: "non_catastrophic",
    kind: "over_invalidation",
    target: "//packages/web:build",
    causeFingerprint: hashOf("cause412"),
    detail: "Missed three times on an unused variable",
    notReusedReason: "env_var_drift",
    disposition: "agent_fix_applied",
    silenceId: null,
    fixSummary: "Narrowed the variable allowlist"
  },
  {
    id: "sig-019",
    at: AT,
    epoch: 2,
    oid: tipOf(3),
    decisionId: "dec3",
    source: "classifier",
    severity: "non_catastrophic",
    kind: "recurring_benign_miss",
    target: "//packages/cli:version-stamp",
    causeFingerprint: hashOf("git-sha"),
    detail: "Embeds the commit in a banner",
    notReusedReason: null,
    disposition: "silenced_by_model",
    silenceId: "sil-019",
    fixSummary: null
  }
]

export const silence = (id: string, status: CacheSilence["status"] = "active"): CacheSilence => ({
  id,
  source: "strict_bazel",
  allowedSeverity: "non_catastrophic",
  kind: "recurring_benign_miss",
  targetPattern: "//packages/cli:version-stamp",
  causeFingerprint: hashOf("git-sha"),
  obligationScope: hashOf("scope"),
  rationale: "Intentional GIT_SHA banner stamp; inherent miss.",
  model: hashOf("model"),
  distinctCommitsAtSilence: 2,
  suppressedInvestigations: 4,
  silencedAtOid: tipOf(3),
  silencedAt: AT,
  lastSeenAt: AT,
  scopeDigest: hashOf("scope-digest"),
  expiresAt: null,
  status
})

export const status: View["status"] = {
  version: 1,
  repo: "orchard-press",
  line: "main",
  epoch: 2,
  phase: "live",
  sync: { done: 100, total: 100, boundary: oidOf("boundary"), gap: 0 },
  unsafeHead: tipOf(4),
  safeHead: proof,
  github: { state: "settled", actual: oidOf("a0"), target: tipOf(4), observedAt: AT, reason: null },
  lock: null,
  pace: {
    state: "active",
    reason: "Active · 8 ready",
    usedMs: 48 * 60_000,
    reservedMs: 0,
    budgetMinutes: 60,
    ready: 8,
    confidenceBps: 9900,
    effectiveBps: 9900,
    support: 312,
    supportRequired: 268,
    model: hashOf("generation"),
    nextAudit: AT
  },
  cacheHealth: {
    bazelHitRateBps: 9410,
    catastrophic24h: 0,
    agentFixes24h: 1,
    activeSilences: 2,
    pendingInvestigations: 0
  },
  blockers: [],
  updatedAt: AT
}

export const view: View = {
  status,
  revisions: [tipRevision, unrunRevision],
  queue,
  repairs: [repair],
  signals,
  silences: [silence("sil-019"), silence("sil-022"), silence("sil-001", "expired")]
}

export const store = (): LineStore => openStore(initialSettings(), view)

export type { Status }
