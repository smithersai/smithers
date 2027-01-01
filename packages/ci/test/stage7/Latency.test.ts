/**
 * P41 latency: a seeded benchmark through the real Layer 1 pipeline. After 20 warmups, 1,000 scored changes over
 * 100 targets interleave prioritize-only, candidate and baseline modes. Each change is timed for resident model
 * scoring (`decide` on the line's resident classifier) and for commit-to-visible projection (the accepted commit
 * folded through `derive`/`resume` into a committed state, then projected by `decisionView`, `statusView` and
 * `countsOf`). First attach progress is timed over fresh starts of the local factory, from `open` to the first
 * `sync.progress` event a watching client sees. UNRUN targets are never counted as a fast green.
 */

import * as Fs from "node:fs"
import * as Path from "node:path"
import { performance } from "node:perf_hooks"
import { describe, expect, it } from "vitest"
import { open } from "../../src/api/LocalHost.ts"
import type { Decision as WireDecision } from "../../src/api/Wire.ts"
import {
  type Commit,
  decide,
  type Decision,
  HOST_FEATURE_COUNT,
  MIN_POSITIVE_SUPPORT,
  reduce,
  type State
} from "../../src/chain/index.ts"
import type { ReplayCommit, ReplayReport } from "../../src/contract/ReplayReport.vibe"
import { emptyLedger, usage } from "../../src/factory/Budget.ts"
import { health } from "../../src/factory/CacheControl.ts"
import { type Eligibility, eligibility } from "../../src/factory/Eligibility.ts"
import { countsOf, decisionView, paceView, providerView, statusView } from "../../src/factory/Projection.ts"
import type { GroupRecord } from "../../src/factory/Schedule.ts"
import { localSettlement } from "../../src/factory/Settlement.ts"
import { recommendationOf, targetCounts, timingOf } from "../../src/report/Timing.ts"
import { analysisOf, commitAt, d, fold, line, unit, type World } from "../chain/harness.ts"
import { gitIn, temp } from "../execution/host.ts"
import { DAY0, hashOf, oidOf, skilledCalibration } from "../factory/fixtures.ts"

const SEED = Number(process.env["CHAIN_EVAL_SEED"] ?? 6301)
const TARGETS = 100
const WARMUPS = 20
const SCORED = 1000
const ATTACH_STARTS = 30
/** Commits the growth probe adds to the warmed line, and folds timed at each depth. */
const GROWTH = 80
const PROBES = 9
/**
 * The benchmark folds 1,000 real changes of a warmed 100-target line, each in a few milliseconds; the timeout leaves
 * room for a loaded machine.
 */
const BENCH_TIMEOUT_MS = 300_000
const SCORING_P95_MS = 200
const PROJECTION_P95_MS = 500
const ATTACH_P95_MS = 2000

type Mode = "prioritize-only" | "candidate" | "baseline"
const MODES: ReadonlyArray<Mode> = ["prioritize-only", "candidate", "baseline"]

/** Mulberry32: a small seeded generator, so every run of one seed sees the same changes. */
const generator = (seed: number) => {
  let a = seed >>> 0
  return (): number => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const targetIds: ReadonlyArray<string> = Array.from({ length: TARGETS }, (_, i) => `t${String(i).padStart(3, "0")}`)
const targets = targetIds.map((id, i) => unit(id, i === 0 ? [] : [targetIds[Math.floor((i - 1) / 4)]!]))

/** One generated change: which targets it touches and every target's host signals. */
interface Change {
  readonly touched: ReadonlyArray<string>
  readonly values: ReadonlyMap<string, ReadonlyArray<number>>
}

const changesOf = (seed: number, count: number): ReadonlyArray<Change> => {
  const next = generator(seed)
  return Array.from({ length: count }, () => {
    const size = 1 + Math.floor(next() * 20)
    const touched = new Set<string>()
    while (touched.size < size) touched.add(targetIds[Math.floor(next() * TARGETS)]!)
    const values = new Map(
      targetIds.map((id) => {
        const near = touched.has(id)
        return [
          id,
          Array.from(
            { length: HOST_FEATURE_COUNT },
            () => Math.round((near ? 0.4 + next() * 0.6 : next() * 0.5) * 1e4) / 1e4
          )
        ] as const
      })
    )
    return { touched: [...touched].sort(), values }
  })
}

const changes = changesOf(SEED, WARMUPS + SCORED)
const growth = changesOf(SEED + 1, GROWTH + 2 * PROBES)

/** Which generated change each commit carries, by object id. */
const carried = new Map<string, Change>()
const carry = (commit: Commit, change: Change): Commit => {
  carried.set(commit.oid, change)
  return commit
}
const changeAt = (commit: Commit): Change => carried.get(commit.oid)!

const world: World = {
  units: () => targets,
  values: (commit, id) => changeAt(commit).values.get(id)!,
  changedFiles: (commit) => changeAt(commit).touched.map((id) => `src/${id}.ts`)
}

/** A candidate successor of the line's tip: every scored change is a distinct next commit of the resident line. */
const successor = (state: State, oid: string, change: Change): Commit =>
  carry({ oid, tree: `tree-${oid}`, parents: [state.cursor!], order: state.order! + 1, diff: d(["diff", oid]) }, change)

const percentile = (samples: ReadonlyArray<number>, q: number): number => {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)]!
}

const summary = (samples: ReadonlyArray<number>) => ({
  n: samples.length,
  p50: percentile(samples, 0.5),
  p95: percentile(samples, 0.95),
  max: Math.max(...samples)
})

const fmt = (name: string, s: ReturnType<typeof summary>) =>
  `P41 ${name}: n=${s.n} p50=${s.p50.toFixed(2)}ms p95=${s.p95.toFixed(2)}ms max=${s.max.toFixed(2)}ms`

/** Print a receipt line; Vitest keeps a passing case's console quiet, so write to the process's own stdout. */
const receipt = (line: string): void => {
  process.stdout.write(`${line}\n`)
}

const wellFormed = (samples: ReadonlyArray<number>) => {
  expect(samples.every((ms) => Number.isFinite(ms) && ms >= 0)).toBe(true)
}

const eligibilityFor = (mode: Mode): Eligibility =>
  eligibility({
    preferences: { confidenceBps: mode === "prioritize-only" ? 10000 : 9900 },
    stage: "unsafe",
    frontier: Array.from({ length: 300 }, (_, i) => ({ change: `f${i}`, failedUnitRiskPpm: [500] })),
    psi: 0,
    modelValid: true,
    modelStale: false,
    activeIncident: false,
    killSwitch: mode === "baseline",
    stratumCertified: true,
    calibration: skilledCalibration
  })

const ELIGIBILITY: Readonly<Record<Mode, Eligibility>> = {
  "prioritize-only": eligibilityFor("prioritize-only"),
  candidate: eligibilityFor("candidate"),
  baseline: eligibilityFor("baseline")
}

/** The check rows a mode leaves: a candidate runs its selected targets only; the rest stay unrun (`skipped`). */
const rowsOf = (decision: Decision, mode: Mode, selected: number, change: Change) =>
  decision.scores.map((score) => ({
    unit: score.unit,
    status: mode === "candidate" && score.rank >= selected
      ? "skipped"
      : change.touched[0] === score.unit
      ? "failed"
      : "passed_fresh"
  }))

const project = (state: State, decision: Decision, mode: Mode, change: Change, at: number) => {
  const elig = ELIGIBILITY[mode]
  const selected = mode === "candidate" ? change.touched.length : decision.scores.length
  const view = decisionView({
    decision,
    at,
    unrun: undefined,
    eligibility: elig,
    selected,
    blocked: false,
    held: false,
    history: false
  })
  const status = statusView(state, {
    rev: 1,
    seq: state.seq,
    scopes: ["read"],
    detached: false,
    offline: false,
    sync: { done: state.spine.length, total: state.spine.length, boundary: null, gap: 0 },
    safeProof: null,
    github: providerView(localSettlement(), null),
    lockSince: null,
    pace: paceView({
      mode: { state: { active: false, since: null }, pace: "idle", reason: "Idle", maxWidth: 1 },
      eligibility: elig,
      usage: usage(emptyLedger(), at, null),
      budgetMinutes: null,
      ready: 0,
      model: decision.generation,
      nextAudit: null
    }),
    cacheHealth: health(state, [], [], at),
    blockers: [],
    updatedAt: at
  })
  const counts = countsOf(rowsOf(decision, mode, selected, change))
  return { view, status, counts, selected }
}

interface Bench {
  readonly scoring: ReadonlyArray<number>
  readonly projection: ReadonlyArray<number>
  readonly modes: ReadonlyArray<Mode>
  readonly kinds: ReadonlyArray<WireDecision["kind"]>
  readonly counts: ReadonlyArray<ReturnType<typeof countsOf> & { readonly mode: Mode; readonly selected: number }>
  readonly positives: number
  readonly abstained: number
  readonly tip: State
}

/** The warmed line: 20 folded commits whose late fresh truth taught the resident classifier. None of it is timed. */
const warm = (): State => {
  let state = line()
  for (let order = 0; order < WARMUPS; order++) {
    const commit = carry(commitAt(order), changes[order]!)
    const done = fold(state, commit, world)
    if (done.tag !== "done" || done.decision === null) throw new Error(`warmup ${order} refused`)
    const failing = new Set(changes[order]!.touched.slice(0, 2))
    state = reduce(done.state, {
      tag: "Verified",
      record: {
        decisionId: done.decision.id,
        oid: commit.oid,
        outcomes: targetIds.map((id) =>
          failing.has(id)
            ? { unit: id, status: "failed" as const, tries: ["fail" as const] }
            : { unit: id, status: "passed_fresh" as const, tries: ["pass" as const] }
        )
      }
    }).state
  }
  return state
}

let warmed: State | undefined
const warmLine = (): State => (warmed ??= warm())

const run = (): Bench => {
  const state = warmLine()
  const scoring: Array<number> = []
  const projection: Array<number> = []
  const modes: Array<Mode> = []
  const kinds: Array<WireDecision["kind"]> = []
  const counts: Array<ReturnType<typeof countsOf> & { readonly mode: Mode; readonly selected: number }> = []
  let abstained = 0
  let last: State = state
  for (let i = 0; i < SCORED; i++) {
    const mode = MODES[i % MODES.length]!
    const change = changes[WARMUPS + i]!
    const commit = successor(state, `s${i}`, change)
    const analysis = analysisOf(world, commit, targets)
    // (a) Resident model scoring: one decide over all 100 targets on the line's resident classifier.
    const s0 = performance.now()
    const scored = decide({
      classifier: state.classifier,
      enrichment: state.enrichment,
      commit,
      analysis,
      units: targetIds,
      stepId: d(["bench", i]),
      epoch: state.epoch,
      graph: d(["graph", i]),
      assumptions: []
    })
    const s1 = performance.now()
    if (scored.decision.scores.length !== TARGETS) throw new Error(`scored ${scored.decision.scores.length} targets`)
    if (scored.decision.abstain !== null) abstained++
    // (b) Commit-to-visible: the accepted commit folds into a committed state, then every view is projected.
    const p0 = performance.now()
    const done = fold(state, commit, world)
    if (done.tag !== "done" || done.decision === null) throw new Error(`change ${i} refused`)
    const visible = project(done.state, done.decision, mode, change, DAY0 + i * 1000)
    const p1 = performance.now()
    scoring.push(s1 - s0)
    projection.push(p1 - p0)
    modes.push(mode)
    kinds.push(visible.view.kind)
    counts.push({ ...visible.counts, mode, selected: visible.selected })
    last = done.state
  }
  return { scoring, projection, modes, kinds, counts, positives: state.classifier.positives, abstained, tip: last }
}

let bench: Bench | undefined
const benchmark = (): Bench => (bench ??= run())

const totals = (ok: boolean, ran: number, skipped: number, wallMs: number) => ({
  ok,
  wallMs,
  workMs: wallMs,
  counts: { hit: 0, ran, failed: 0, skipped }
})

const pair = (i: number, skipped: number): ReplayCommit => ({
  commit: oidOf(`replay${i}`),
  jobs: { replayed: 1, total: 1 },
  changedFiles: 3,
  baseline: totals(true, TARGETS, 0, 120_000),
  normal: totals(true, TARGETS - skipped, skipped, skipped > 0 ? 20_000 : 60_000),
  mismatches: []
})

const reportOf = (commits: ReadonlyArray<ReplayCommit>): ReplayReport => ({
  version: 1,
  repository: "acme/press",
  commits,
  jobs: { replayed: 1, total: 1 },
  baselineWallMs: commits.reduce((sum, c) => sum + c.baseline.wallMs, 0),
  normalWallMs: commits.reduce((sum, c) => sum + c.normal.wallMs, 0),
  speedup: 1,
  mismatches: 0
})

describe("P41 latency benchmark over the real Layer 1 pipeline", () => {
  it("P41 scores 1,000 seeded changes x 100 targets after 20 warmups, interleaving the three modes", () => {
    const result = benchmark()
    expect(changes).toHaveLength(WARMUPS + SCORED)
    // The same seed yields the same change sets.
    expect(changesOf(SEED, 5).map((c) => c.touched)).toEqual(changes.slice(0, 5).map((c) => c.touched))
    expect(result.positives).toBeGreaterThanOrEqual(MIN_POSITIVE_SUPPORT)
    expect(result.abstained).toBe(0)
    // Each scored change is committed on the warmed line: the last one sits right after the 20 warmups.
    expect(result.tip.spine).toHaveLength(WARMUPS + 1)
    expect(result.tip.cursor).toBe(`s${SCORED - 1}`)
    expect(result.modes).toHaveLength(SCORED)
    for (const mode of MODES) {
      expect(result.modes.filter((m) => m === mode).length).toBeGreaterThanOrEqual(Math.floor(SCORED / 3))
    }
    expect(result.modes.slice(0, 6)).toEqual([...MODES, ...MODES])
    expect(ELIGIBILITY.candidate.omit).toBe(true)
    expect(ELIGIBILITY["prioritize-only"].reason).toBe("full_by_preference")
    expect(ELIGIBILITY.baseline.reason).toBe("kill_switch")
    result.modes.forEach((mode, i) => {
      const kind = result.kinds[i]!
      expect([mode, kind]).toEqual([mode, mode === "candidate" ? "early_dispatched" : "full_only"])
    })
  }, BENCH_TIMEOUT_MS)

  it("P41 resident model scoring p95 <= 200 ms over exactly 1,000 measured changes", () => {
    const { scoring } = benchmark()
    expect(scoring).toHaveLength(SCORED)
    wellFormed(scoring)
    const s = summary(scoring)
    receipt(fmt("resident scoring", s))
    expect(s.p50).toBeLessThanOrEqual(s.p95)
    expect(s.p95).toBeLessThanOrEqual(s.max)
    expect(s.p95).toBeLessThanOrEqual(SCORING_P95_MS)
  }, 90_000)

  it("P41 committed-event-to-visible projection p95 <= 500 ms over exactly 1,000 measured changes", () => {
    const { projection } = benchmark()
    expect(projection).toHaveLength(SCORED)
    wellFormed(projection)
    const s = summary(projection)
    receipt(fmt("commit-to-visible projection", s))
    expect(s.p50).toBeLessThanOrEqual(s.p95)
    expect(s.p95).toBeLessThanOrEqual(s.max)
    expect(s.p95).toBeLessThanOrEqual(PROJECTION_P95_MS)
  }, 90_000)

  it("P41 never counts an UNRUN target as a fast green in projection counts", () => {
    const { counts } = benchmark()
    for (const c of counts) {
      expect(c.required).toBe(TARGETS)
      expect(c.passedFresh + c.reused + c.failed + c.incomplete).toBe(TARGETS)
      expect(c.reused).toBe(0)
      if (c.mode === "candidate") {
        // Every target the candidate left unrun is incomplete, never passed.
        expect(c.incomplete).toBe(TARGETS - c.selected)
        expect(c.passedFresh + c.failed).toBe(c.selected)
      } else {
        expect(c.incomplete).toBe(0)
      }
    }
    expect(counts.some((c) => c.mode === "candidate" && c.incomplete > 0)).toBe(true)
    const unrun = countsOf(targetIds.map(() => ({ status: "skipped" })))
    expect(unrun).toEqual({ required: TARGETS, passedFresh: 0, reused: 0, failed: 0, incomplete: TARGETS })
    const group: GroupRecord = {
      id: "g_p41",
      reviewKey: hashOf("k"),
      tip: oidOf("tip"),
      members: [{ pr: 41, source: oidOf("s41"), oid: oidOf("tip") }],
      at: DAY0,
      depth: 1,
      upperRiskPpm: 600,
      savedMs: 60_000,
      reason: "Independent leaf packages",
      model: hashOf("generation")
    }
    const { tip } = benchmark()
    const next = successor(tip, "unrun", changes[WARMUPS]!)
    const decision = decide({
      classifier: tip.classifier,
      enrichment: tip.enrichment,
      commit: next,
      analysis: analysisOf(world, next, targets),
      units: targetIds,
      stepId: d("unrun"),
      epoch: tip.epoch,
      graph: d("graph"),
      assumptions: []
    }).decision
    const view = decisionView({
      decision,
      at: DAY0,
      unrun: { group, pr: 41 },
      eligibility: ELIGIBILITY.candidate,
      selected: 5,
      blocked: false,
      held: false,
      history: false
    })
    expect(view.kind).toBe("unrun_ultra")
    expect(view.why.startsWith("UNRUN")).toBe(true)
  }, 90_000)

  it("P41 never counts UNRUN as a fast green in the timing summary (report/Timing)", () => {
    const complete = reportOf([pair(0, 0), pair(1, 0), pair(2, 0)])
    const unrun = reportOf([pair(0, 60), pair(1, 60), pair(2, 60)])
    // Fully run pairs are comparable evidence.
    const fullTiming = timingOf(complete)
    expect(fullTiming.sample).not.toBeNull()
    expect(fullTiming.sample!.commits).toBe(3)
    expect(fullTiming.speed).toBeGreaterThan(1)
    expect(targetCounts(complete)).toContain(
      "normal targets · 3 commits · 0 cache hits · 300 ran · 0 failed · 0 skipped"
    )
    // Faster wall time bought by unrun targets is never a green comparison.
    const unrunTiming = timingOf(unrun)
    expect(unrunTiming.sample).toBeNull()
    expect(unrunTiming.speed).toBeUndefined()
    expect(unrunTiming.modes.find((m) => m.name === "normal")!.ratio).toBeUndefined()
    expect(unrunTiming.limits.join(" ")).toContain("steps skipped")
    expect(recommendationOf(unrun).decision).toBe("insufficient-evidence")
    const lines = targetCounts(unrun)
    expect(lines).toContain("normal targets · 3 commits · 0 cache hits · 120 ran · 0 failed · 180 skipped")
    expect(lines).toContain("baseline targets · 3 commits · 0 cache hits · 300 ran · 0 failed · 0 skipped")
  }, 30_000)
})

/** Median commit-to-visible time of `PROBES` candidate successors of `state`, each folded and projected. */
const probeAt = (state: State, label: string, offset: number): number => {
  const samples = Array.from({ length: PROBES }, (_, j) => {
    const change = growth[offset + j]!
    const commit = successor(state, `${label}-${j}`, change)
    const t0 = performance.now()
    const done = fold(state, commit, world)
    if (done.tag !== "done" || done.decision === null) throw new Error(`probe ${label}-${j} refused`)
    project(done.state, done.decision, "candidate", change, DAY0)
    return performance.now() - t0
  })
  wellFormed(samples)
  return percentile(samples, 0.5)
}

describe("P41 commit-to-visible latency as the line grows", () => {
  // Derive checks a frame against `frameDigest` (src/chain/ModelState.ts), which folds the spine's rolling digest in
  // place of the spine, so a fold's cost does not depend on how many commits the line has accepted.
  it("P41 commit-to-visible stays flat from 20 to 100 accepted commits", () => {
    const shallow = warmLine()
    const shallowMs = probeAt(shallow, "shallow", GROWTH)
    let deep = shallow
    for (let k = 0; k < GROWTH; k++) {
      const done = fold(deep, successor(deep, `g${k}`, growth[k]!), world)
      if (done.tag !== "done") throw new Error(`growth ${k} refused`)
      deep = done.state
    }
    expect(deep.spine).toHaveLength(WARMUPS + GROWTH)
    const deepMs = probeAt(deep, "deep", GROWTH + PROBES)
    receipt(
      `P41 commit-to-visible median: depth ${WARMUPS} ${shallowMs.toFixed(2)}ms, depth ${WARMUPS + GROWTH} ${
        deepMs.toFixed(2)
      }ms`
    )
    expect(deepMs).toBeLessThanOrEqual(shallowMs * 1.5)
  }, 90_000)
})

describe("P41 first attach progress", () => {
  it("P41 first attach progress p95 <= 2 s over 30 fresh starts of the local factory", async () => {
    const checkout = Path.join(temp("p41-attach"), "press")
    Fs.mkdirSync(checkout)
    gitIn(checkout, "init", "-q", "-b", "main")
    for (let i = 0; i < 3; i++) {
      const file = i === 0 ? "package.json" : `src/m${i}.js`
      Fs.mkdirSync(Path.dirname(Path.join(checkout, file)), { recursive: true })
      Fs.writeFileSync(
        Path.join(checkout, file),
        i === 0 ? JSON.stringify({ scripts: { test: "node -e 0" } }) : `export const m${i} = ${i}\n`
      )
      gitIn(checkout, "add", ".")
      gitIn(checkout, "-c", "commit.gpgsign=false", "commit", "-q", "-m", file)
    }
    const head = gitIn(checkout, "rev-parse", "HEAD")
    const noBuild = temp("p41-no-build")
    const samples: Array<number> = []
    for (let start = 0; start < ATTACH_STARTS; start++) {
      const t0 = performance.now()
      const client = await open({
        kind: "local",
        cwd: checkout,
        stateDir: temp(`p41-state-${start}`),
        clock: () => DAY0 + start,
        buildFrom: noBuild
      })
      await client.attach({ key: `attach-${start}`, rev: 0 })
      let first: { readonly done: number; readonly total: number } | null = null
      for await (const event of client.watch({ after: 0 })) {
        if (event.type === "sync.progress") {
          first = event.data as { readonly done: number; readonly total: number }
          break
        }
      }
      samples.push(performance.now() - t0)
      expect(first).not.toBeNull()
      expect(first!.done).toBeGreaterThanOrEqual(1)
      expect(first!.total).toBe(3)
      await client.drain()
      expect((await client.status({})).unsafeHead).toBe(head)
      await client.close()
    }
    expect(samples).toHaveLength(ATTACH_STARTS)
    wellFormed(samples)
    const s = summary(samples)
    receipt(fmt("first attach progress", s))
    expect(s.p95).toBeLessThanOrEqual(ATTACH_P95_MS)
  }, 90_000)
})
