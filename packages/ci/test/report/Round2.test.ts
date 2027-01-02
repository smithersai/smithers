/**
 * The report of a replay that completed no commit still says why each commit was left out, and two failures of one
 * step are one entry only when they agree in exit code and in reason.
 */

import * as Schema from "effect/Schema"
import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { comparisonOf, observedTimings, ReplayCommit, ReplayReport } from "../../src/contract/ReplayReport.vibe"
import { coverage, failedSteps } from "../../src/report/Format.vibe"
import { html, text } from "../../src/report/index.vibe"
import { recommendationOf } from "../../src/report/Timing.ts"

const example: ReplayReport = Schema.decodeUnknownSync(ReplayReport)(
  JSON.parse(readFileSync(new URL("../fixtures/replay-report.example.json", import.meta.url), "utf8"))
)

const [green] = example.commits as [ReplayCommit, ReplayCommit]

const none: ReplayReport = {
  version: 1,
  repository: "example/repo",
  commits: [],
  baselineWallMs: 0,
  normalWallMs: 0,
  speedup: 0,
  mismatches: 0
}

describe("a report with no replayed commit", () => {
  const skipped: ReplayReport = {
    ...none,
    notReplayedCommits: [
      {
        commit: "0123456789abcdef",
        reason: "0 of 1 CI job can be reproduced on this machine\n  ci.yml:deploy  secret"
      },
      { commit: "fedcba9876543210", reason: "te\u001bst <b>" }
    ]
  }

  it("lists in the text each commit that was left out, with the first line of why", () => {
    expect(text(skipped).split("\n")).toEqual([
      "0 commits",
      "",
      "Keep CI unchanged for now · insufficient evidence",
      "No commits completed replay.",
      "Check which jobs can run here with smithers-ci inventory.",
      "Keep every required check enabled.",
      "",
      "commits not replayed",
      "0123456  0 of 1 CI job can be reproduced on this machine",
      "fedcba9  te�st <b>"
    ])
  })

  it("lists them on the page, after the count", () => {
    const page = html(skipped)
    expect(page).toContain("<p class=\"summary\">0 commits</p>\n<h2>Commits not replayed</h2>")
    expect(page).toContain(
      "<tr><th scope=\"row\"><code title=\"0123456789abcdef\">0123456</code></th><td class=\"sub\">0 of 1 CI job can be reproduced on this machine</td></tr>"
    )
    expect(page).toContain("te\u001bst &lt;b&gt;")
  })

  it("says nothing of left-out commits when there is none", () => {
    for (const report of [none, { ...none, notReplayedCommits: [] }]) {
      expect(text(report)).toContain("0 commits\n\nKeep CI unchanged for now · insufficient evidence")
      expect(html(report)).not.toContain("Commits not replayed")
    }
  })
})

describe("the failed steps of a commit", () => {
  const { fast: _fast, model: _model, skipped: _skipped, ...plain } = green
  const failed = (failures: ReadonlyArray<{ step: string; reason: string; exitCode?: number }>) => ({
    ...green.baseline,
    ok: false,
    failures
  })

  it("keeps two failures of one step with one exit code and different reasons apart", () => {
    const commit: ReplayCommit = {
      ...plain,
      baseline: failed([{ step: "build", exitCode: 1, reason: "error TS2322: not assignable" }]),
      normal: failed([{ step: "build", exitCode: 1, reason: "src/a.ts: no such file" }])
    }
    expect(failedSteps(commit).map((entry) => [entry.ways, entry.failure.reason])).toEqual([
      [["baseline"], "error TS2322: not assignable"],
      [["normal"], "src/a.ts: no such file"]
    ])
  })

  it("is one entry for the ways that failed alike, with or without an exit code", () => {
    const coded = { step: "build", exitCode: 1, reason: "error TS2322: not assignable" }
    const bare = { step: "wait", reason: "it made no progress for 10 minutes" }
    const commit: ReplayCommit = {
      ...plain,
      baseline: failed([coded, bare]),
      normal: failed([coded, bare, { ...bare, exitCode: 1 }, { ...coded, exitCode: 2 }]),
      fast: failed([coded])
    }
    expect(failedSteps(commit).map((entry) => [entry.ways, entry.failure.step, entry.failure.exitCode])).toEqual([
      [["baseline", "normal", "fast"], "build", 1],
      [["baseline", "normal"], "wait", undefined],
      [["normal"], "wait", 1],
      [["normal"], "build", 2]
    ])
  })
})

describe("paired timing summaries", () => {
  const jobs = { replayed: 1, total: 1 }
  const pair = (baseline: number, normal: number): ReplayCommit => ({
    ...green,
    jobs,
    baseline: { ...green.baseline, wallMs: baseline },
    normal: { ...green.normal, wallMs: normal }
  })
  const report = {
    ...none,
    jobs,
    commits: [pair(32000, 33000), pair(24000, 4000), pair(24000, 3000)],
    baselineWallMs: 80000,
    normalWallMs: 40000,
    speedup: 2
  }

  it("puts the median before the total and shows the slow change on the same scale", () => {
    const sample = comparisonOf(report)
    expect(coverage(report)).toBe("")
    expect(sample).toMatchObject({
      commits: 3,
      baselineMedianMs: 24000,
      normalMedianMs: 4000,
      normalSlowestMs: 33000,
      withinFiveSeconds: 2,
      slower: 1
    })
    expect(sample?.normalMeanMs).toBeCloseTo(40000 / 3)
    expect(sample?.baselineMeanMs).toBeCloseTo(80000 / 3)
    const written = text(report)
    expect(written.startsWith("Median CI time · 3 passing commits")).toBe(true)
    expect(written).toContain("Mean 26.7s → 13.3s · slowest normal 33.0s")
    expect(written).toContain("2 of 3 within 5s · 1 slower")
    expect(written).toMatch(/pass 32\.0s +pass 33\.0s .*█+.*██████████/)
    const page = html(report)
    expect(page).toContain("Median CI time · 3 passing commits")
    expect(page.match(/class="pair"/g)).toHaveLength(3)
    expect(page).toContain("class=\"fill normal\" style=\"width:12.12%\"")
    expect(page.indexOf("Median CI time")).toBeLessThan(page.indexOf("Total CI time"))
  })

  it("keeps raw times without ratios when ten measured commits lack the requested warmup", () => {
    const measured = {
      ...report,
      commits: Array.from({ length: 10 }, (_, index) => ({
        ...pair(2000, 1000),
        commit: (index + 1).toString(16).padStart(40, "0")
      })),
      baselineWallMs: 20000,
      normalWallMs: 10000,
      baselineCpuMs: 15000,
      normalCpuMs: 5000
    }
    const firstRun = { commit: "a".repeat(40), baselineMs: 500 }
    const comparison = comparisonOf(measured)
    expect(comparison?.commits).toBe(10)
    expect(comparisonOf({ ...measured, firstRun: { ...firstRun, normalMs: 0 } })).toEqual(comparison)
    for (const render of [text, html]) expect(render(measured)).toContain("2.0× faster")
    for (const missing of [{ cold: "no commit before the oldest" }, { firstRun }]) {
      const incomplete = { ...measured, ...missing, comparison }
      expect(comparisonOf(incomplete)).toBeNull()
      for (const render of [text, html]) {
        const shown = render(incomplete)
        expect(shown).toContain("Median for 10 passing commits · baseline 2.0s · normal 1.0s")
        expect(shown).toContain("15.0s of CPU time")
        expect(shown).not.toMatch(/×|faster|Median CI time/)
      }
    }
  })

  it("uses passing pairs for the totals and ratios even if saved aggregates claim a speedup", () => {
    const saved = {
      ...report,
      commits: [pair(100, 200)],
      baselineWallMs: 100,
      normalWallMs: 200,
      speedup: 10,
      speedupCommits: 1,
      comparison: comparisonOf(report)
    }
    for (const stale of [saved, { ...saved, baselineWallMs: 30000, normalWallMs: 3000 }]) {
      for (const rendered of [text(stale), html(stale)]) {
        expect(rendered).toContain("2.0× slower")
        expect(rendered).toContain("0.5×")
        expect(rendered).not.toMatch(/faster|10\.0×|30\.0s|3\.0s/)
      }
    }
  })

  it("rebuilds partial totals from the same passing pairs as the raw medians", () => {
    const saved = {
      ...report,
      commits: [pair(100, 200), pair(200, 400)],
      baselineWallMs: 30000,
      normalWallMs: 3000,
      speedup: 10,
      comparison: comparisonOf(report)
    }
    const failed = { ...green.baseline, ok: false }
    const mixed = { ...saved, commits: [...saved.commits, { ...green, jobs, baseline: failed, normal: failed }] }
    for (
      const partial of [
        { ...saved, jobs: { replayed: 1, total: 2 } },
        { ...saved, toolVersions: [{ job: "test", tool: "node", asked: "22", found: "26" }] },
        mixed,
        { ...mixed, speedupCommits: 2 }
      ]
    ) {
      expect(comparisonOf(partial)).toBeNull()
      for (const rendered of [text(partial), html(partial)]) {
        expect(rendered).toContain("Median for 2 passing commits · baseline 150ms · normal 300ms")
        expect(rendered).toContain("600ms")
        expect(rendered).not.toMatch(/×|faster|30\.0s|3\.0s|class="hero"/)
        if (partial.commits.length === 3) expect(rendered).toContain("2 of 3 commits")
      }
    }
  })

  it("omits the fast total if any passing commit lacks a fast run", () => {
    const { fast, ...first } = pair(200, 100)
    const measured = { ...first, fast: { ...fast!, wallMs: 50 } }
    const saved = { ...report, commits: [measured], fastWallMs: 9876 }
    const missing = { ...saved, commits: [measured, first] }
    const failed = { ...first.baseline, ok: false }
    const second = { ...first, fast: { ...fast!, wallMs: 70 } }
    const complete = {
      ...saved,
      commits: [measured, second, { ...first, baseline: failed, normal: failed }],
      speedupCommits: 2,
      fastWallMs: 120
    }
    for (const render of [text, html]) {
      expect(render(saved)).toContain("4.0×")
      expect(render(missing)).not.toMatch(/4\.0×|9\.9s/)
      for (const interruption of [{ stopped: "low disk" }, { flaky: 1 }]) {
        const partial = render({ ...missing, ...interruption })
        expect(partial).toContain("50ms")
        expect(partial).not.toMatch(/×|9\.9s/)
        expect(render({ ...complete, ...interruption })).toContain("120ms")
      }
      expect(render({ ...missing, jobs: { replayed: 1, total: 2 } })).not.toMatch(/×|9\.9s/)
    }
  })

  it("suppresses all medians after a stop even when passing pairs and saved summaries exist", () => {
    const stopped = { ...report, stopped: "low disk", comparison: comparisonOf(report) }
    expect(comparisonOf(stopped)).toBeNull()
    for (const rendered of [text(stopped), html(stopped)]) {
      expect(rendered).toContain("Low disk.")
      expect(rendered).not.toMatch(/Median|×|faster/)
    }
  })

  it("shows a zero duration in the commit row without drawing a bar for it", () => {
    const page = html({ ...report, commits: [pair(40000, 0), pair(40000, 40000)] })
    expect(page).toContain(
      "<span class=\"pair\"><span class=\"fill baseline\" style=\"width:100.00%\"></span></span>"
    )
    expect(page).toContain("<td class=\"num\">40.0s</td><td class=\"num\">0ms</td>")
  })

  it("averages both middle values, excludes failed baselines and includes five seconds", () => {
    const failed = { ...green.baseline, ok: false }
    expect(observedTimings({
      ...none,
      jobs,
      commits: [pair(5000, 5000), { ...green, jobs, baseline: failed, normal: failed }, pair(10000, 5001)]
    })).toMatchObject({
      commits: 2,
      normalMedianMs: 5000.5,
      baselineMedianMs: 7500,
      withinFiveSeconds: 1,
      slower: 0
    })
  })

  it("reads older reports but cannot infer historical workflow coverage from the newest commit", () => {
    const legacy = { ...none, commits: [green, green], comparison: comparisonOf(report) }
    for (
      const saved of [
        legacy,
        { ...legacy, jobs },
        { ...legacy, jobs, commits: [green, pair(2000, 1000)] },
        { ...legacy, jobs, commits: [{ ...green, jobs: { replayed: 2, total: 2 } }] },
        { ...legacy, targets: [] }
      ]
    ) {
      const decoded = Schema.decodeUnknownSync(ReplayReport)(saved)
      expect(decoded.comparison).toEqual(legacy.comparison)
      expect(comparisonOf(decoded)).toBeNull()
      for (const rendered of [text(decoded), html(decoded)]) {
        expect(rendered).not.toContain("Median CI time")
        expect(rendered).toContain("replayed work only")
      }
    }
  })

  it("compares native targets with or without a trial and still checks reported omissions", () => {
    const native = { ...none, targets: ["//:test"], commits: [green] }
    expect(comparisonOf(native)?.commits).toBe(1)
    expect(comparisonOf({ ...native, jobs })?.commits).toBe(1)
    expect(comparisonOf({ ...native, jobs: { replayed: 1, total: 2 } })).toBeNull()
    expect(comparisonOf({ ...native, commits: [{ ...green, notReplayed: [{ job: "other", reasons: [] }] }] }))
      .toBeNull()
  })

  it("does not promote a partial, empty, or inconsistent result", () => {
    for (
      const result of [
        none,
        { ...report, stopped: "low disk" },
        { ...report, mismatches: 1 },
        { ...report, speedupCommits: 0 },
        { ...report, speedupCommits: 2 },
        { ...report, flaky: 1 },
        { ...report, asked: { jobs: ["one"], needed: [], notAsked: 2 } },
        { ...report, notReplayedCommits: [{ commit: "older", reason: "no CI" }] },
        { ...report, jobs: { replayed: 0, total: 0 } },
        { ...report, jobs: { replayed: 1, total: 2 } },
        { ...report, notRead: [{ feature: "malformed-file", detail: "test.yml" }] },
        { ...report, runnerSteps: [{ job: "one", action: "upload", why: "on runner" }] },
        { ...report, stepsLeftOut: [{ job: "one", action: "upload", why: "omitted" }] },
        { ...report, commits: [{ ...green, jobs: { replayed: 1, total: 2 } }, green] },
        {
          ...report,
          jobs: { replayed: 1, total: 1 },
          commits: [{ ...green, jobs, notReplayed: [{ job: "some-variants", reasons: [] }] }, pair(5000, 5000)]
        },
        { ...report, commits: [{ ...green, jobs, normal: { ...green.normal, ok: false } }] },
        { ...example, mismatches: 0 }
      ]
    ) {
      expect(comparisonOf(result)).toBeNull()
      expect(text(result)).not.toMatch(/Median CI time|×/)
      expect(html(result)).not.toMatch(/Median CI time|×/)
    }
  })

  it("shows raw medians before totals without a ratio when jobs, platforms and versions differ", () => {
    const partial = {
      ...report,
      jobs: { replayed: 1, total: 2 },
      commits: [pair(79000, 33000), pair(78000, 32800), pair(77000, 58500)],
      baselineWallMs: 234000,
      normalWallMs: 124300,
      speedup: 234000 / 124300,
      notReplayed: [
        { job: "codeql-analysis.yml:analyze", reasons: [] },
        { job: "tests.yml:test", reasons: [{ feature: "other-system", detail: "windows, macos" }] }
      ],
      toolVersions: [{ job: "tests.yml:test", tool: "node", asked: "22.x", found: "26.5.0" }],
      baselineCpuMs: 449000,
      normalCpuMs: 240000,
      fastCpuMs: 150000,
      fastWallMs: 93000,
      startCost: { commitMs: 78000, startMs: 4000 },
      comparison: comparisonOf(report)
    } satisfies ReplayReport
    expect(comparisonOf(partial)).toBeNull()
    for (const rendered of [text(partial), html(partial)]) {
      expect(rendered).toContain("replayed work only · 1 of 2 jobs · tool versions differ")
      expect(rendered).toContain("Median for 3 passing commits · baseline 1m 18s · normal 33.0s")
      expect(rendered).toContain("3m 54s")
      expect(rendered).toContain("2m 04s")
      expect(rendered).toContain("7m 29s of CPU time")
      expect(rendered).toContain("asks for node 22.x")
      expect(rendered).not.toMatch(/×|faster|class="hero"|Median CI time/)
    }
  })

  it("withholds ratios for differing versions, missing remote cache and skipped steps even on complete jobs", () => {
    const slower = {
      ...report,
      commits: [pair(56000, 72000), pair(60000, 75000), pair(48900, 62000)],
      baselineWallMs: 164900,
      normalWallMs: 209000,
      speedup: 164900 / 209000
    }
    const version = { ...slower, toolVersions: [{ job: "test", tool: "node", asked: "22", found: "26.5.0" }] }
    const missing = { ...slower, withheld: ["CACHE_TOKEN"] }
    for (const partial of [version, missing]) {
      expect(comparisonOf(partial)).toBeNull()
      for (const rendered of [text(partial), html(partial)]) {
        expect(rendered).toContain("Median for 3 passing commits · baseline 56.0s · normal 1m 12s")
        expect(rendered).not.toMatch(/×|class="hero"|Median CI time/)
      }
    }
    expect(text(version)).toContain("tool versions differ")
    expect(text(missing)).toContain("remote cache unavailable")
    for (const side of ["baseline", "normal"] as const) {
      const first = pair(32000, 33000)
      const skipped = { ...first, [side]: { ...first[side], counts: { ...first[side].counts, skipped: 1 } } }
      const partial = { ...report, commits: [skipped, ...report.commits.slice(1)] }
      expect(comparisonOf(partial)).toBeNull()
      for (const rendered of [text(partial), html(partial)]) {
        expect(rendered).toContain("steps skipped")
        expect(rendered).not.toContain("×")
      }
    }
    for (const rendered of [text({ ...slower, toolVersions: [], withheld: [] }), html(slower)]) {
      expect(rendered).toContain("1.3× slower")
      expect(rendered).toContain("3 slower")
    }
  })
})

describe("recommendations for normal mode", () => {
  const jobs = { replayed: 2, total: 2 }
  const measured = (...times: ReadonlyArray<readonly [number, number]>): ReplayReport => ({
    ...none,
    jobs,
    commits: times.map(([baseline, normal], index) => ({
      commit: String(index + 1).padStart(40, "0"),
      changedFiles: 1,
      jobs,
      mismatches: [],
      baseline: { ...green.baseline, wallMs: baseline, workMs: 120000, cpuMs: 90000 },
      normal: { ...green.normal, wallMs: normal, workMs: 60000, cpuMs: 100000 }
    }))
  })
  const gain = measured([50000, 45000], [50000, 45000], [50000, 45000])
  const first = gain.commits[0]!
  const replaceFirst = (change: Partial<ReplayCommit>): ReplayReport => ({
    ...gain,
    commits: [{ ...first, ...change }, ...gain.commits.slice(1)]
  })

  it("requires matching target counts on each commit, including cache hits", () => {
    const changed = (ran: number) => ({ ...first.normal, counts: { ...first.normal.counts, ran } })
    for (const ran of [6, 8]) {
      const report = replaceFirst({ normal: changed(ran) })
      expect(comparisonOf(report)).toBeNull()
      expect(observedTimings(report)?.commits).toBe(3)
      expect(recommendationOf(report).decision).toBe("insufficient-evidence")
      expect(recommendationOf(report).reason).toContain("different target counts")
      for (const render of [text, html]) expect(render(report)).not.toContain("apply --check")
    }
    expect(recommendationOf(replaceFirst({ normal: changed(7) })).decision).toBe("trial")
  })
  it("decodes older replay commits and rejects unsuccessful or unnamed split evidence", () => {
    const decode = Schema.decodeUnknownSync(ReplayCommit)
    const original = example.commits[0]!
    expect(decode(original)).toStrictEqual(original)
    expect(original).not.toHaveProperty("expandedSteps")
    const split = (step: string, label: string, status: string) => ({
      ...original,
      expandedSteps: [{ step, targets: [{ label, status }] }]
    })
    for (const status of ["ran", "hit"]) {
      const valid = split("test", "part", status)
      expect(decode(valid)).toStrictEqual(valid)
    }
    for (const invalid of [split("", "part", "ran"), split("test", "", "hit"), split("test", "part", "failed")]) {
      expect(() => decode(invalid)).toThrow()
    }
  })

  it("accepts complete split results only when every part and hit is accounted for", () => {
    const counts = { ...first.baseline.counts, ran: 1, hit: 0 }
    const baseline = { ...first.baseline, counts }
    const normal = { ...first.normal, counts: { ...counts, hit: 1 } }
    const a = { label: "test-1", status: "ran" } as const
    const b = { label: "test-2", status: "hit" } as const
    const expanded = (targets: ReadonlyArray<{ label: string; status: "ran" | "hit" }>) =>
      replaceFirst({ baseline, normal, expandedSteps: [{ step: "test", targets }] })
    expect(comparisonOf(expanded([a, b]))?.commits).toBe(3)
    expect(comparisonOf(expanded([a]))).toBeNull()
    expect(comparisonOf(expanded([a, a]))).toBeNull()
    expect(comparisonOf(expanded([a, b, b]))).toBeNull()
    expect(comparisonOf(expanded([{ ...a, label: "test-1" }, { ...a, label: "test-2" }]))).toBeNull()
  })

  const withHits = (...hits: ReadonlyArray<number>) => ({
    ...gain,
    commits: hits.map((hit, index) => ({
      ...first,
      commit: String(index + 1).padStart(40, "0"),
      normal: {
        ...first.normal,
        counts: { ...first.normal.counts, hit, ran: 40 - hit },
        wallMs: hit ? 49000 : 53000,
        workMs: 125000
      }
    }))
  })

  it("separates paired time with and without reuse when normal mode costs more work", () => {
    const report = withHits(0, 2, 0, 1, 0)
    const advice = recommendationOf(report)
    expect(advice.decision).toBe("no-change")
    for (const output of [advice.next, text(report), html(report)]) {
      expect(output).toContain("2 commits with cache hits")
      expect(output).toContain("1.0s less")
      expect(output).toContain("3 commits without cache hits")
      expect(output).toContain("3.0s more")
    }
    expect(recommendationOf(withHits(0, 0, 1)).next).toContain("1 commit with cache hits")
    expect(recommendationOf(withHits(1, 1, 1)).next).toContain("3 commits with cache hits")
    expect(recommendationOf(withHits(1, 1, 1)).next).not.toContain("without cache hits")
    const tied = report.commits.map((pair) => ({ ...pair, normal: { ...pair.normal, wallMs: 50000 } }))
    expect(recommendationOf({ ...report, commits: tied }).next).toContain("same elapsed time")
    expect(recommendationOf({ ...report, flaky: 1 }).next).not.toContain("cache hits")
  })

  it.each(
    [[4949, "4.9s less"], [4950, "just under 5s less"]] as const
  )("uses the same elapsed label for a %i ms saving in the summary and reuse groups", (saved, label) => {
    const withReuse = withHits(1, 0, 0)
    const report = {
      ...withReuse,
      commits: withReuse.commits.map((pair) => ({
        ...pair,
        normal: { ...pair.normal, wallMs: pair.baseline.wallMs - saved }
      }))
    }
    const advice = recommendationOf(report)
    expect(advice).toMatchObject({ decision: "no-change", wallSavedMs: saved, workSavedMs: -5000 })
    const reuse = `1 commit with cache hits averaged ${label} than baseline. ` +
      `2 commits without cache hits averaged ${label} than baseline.`
    expect(advice.next).toBe(`Keep the current workflow. ${reuse}`)
    for (const render of [text, html]) {
      const output = render(report)
      expect(output).toContain(`elapsed ${label}`)
      expect(output).toContain(advice.next)
      expect(output).not.toContain("5.0s less")
    }
  })

  it("flags zero reuse even when a timing gain qualifies for a trial", () => {
    const slow = withHits(0, 0, 0)
    expect(recommendationOf(slow).next).toContain("No cache hits")
    const quick = {
      ...slow,
      commits: slow.commits.map((pair) => ({ ...pair, normal: { ...pair.normal, wallMs: 40000 } }))
    }
    const advice = recommendationOf(quick)
    expect(advice.decision).toBe("trial")
    expect(advice.next).toContain("No cache hits")
    expect(advice.next).toContain("order")
    expect(advice.next).toContain("apply --check")
  })

  it("counts elapsed time independently of parallel work and reports a CPU regression", () => {
    const advice = recommendationOf(gain)
    expect(advice).toMatchObject({ decision: "trial", wallSavedMs: 5000, workSavedMs: 60000, cpuSavedMs: -10000 })
    expect(advice.reason).toBe("Elapsed time fell by at least 5s and 10% on average and on 3 of 3 commits.")
    expect(advice.next).toContain("apply --check")
    const document = Schema.decodeUnknownSync(ReplayReport)({ ...gain, recommendation: advice })
    expect(document.recommendation).toEqual(advice)
    for (const render of [text, html]) {
      const output = render(document)
      expect(output).toContain("Try normal mode alongside CI")
      expect(output).toContain("elapsed 5.0s less · summed target time 1m 00s less · CPU time 10.0s more")
      expect(output).toContain(advice.reason)
      expect(output).toContain("Keep every required check enabled.")
    }
    const native = { ...gain, targets: ["//:unit"] }
    expect(recommendationOf(native).next).toContain("smithers-ci check")
    expect(recommendationOf(native).next).not.toContain("apply")
  })

  it.each(
    [
      ["5s", [[9999, 4999], [9999, 4999], [10001, 5001]], 5000, "5.0s less"],
      ["10%", [[100000, 90000], [100000, 90000], [100010, 90009]], 30001 / 3, "10.0s less"]
    ] as const
  )("qualifies at exactly %s regardless of commit order", (_threshold, times, saved, label) => {
    const [first, second, third] = times
    for (const order of [[first, second, third], [first, third, second], [third, first, second]]) {
      const report = measured(...order)
      const advice = recommendationOf(report)
      expect(advice).toMatchObject({ decision: "trial", wallSavedMs: saved, workSavedMs: 60000, cpuSavedMs: -10000 })
      expect(advice.reason).toBe("Elapsed time fell by at least 5s and 10% on average and on 3 of 3 commits.")
      for (const render of [text, html]) {
        const output = render(report)
        expect(output).toContain("Try normal mode alongside CI")
        expect(output).toContain(`elapsed ${label}`)
        expect(output).toContain(advice.reason)
      }
    }
  })

  it.each(
    [
      ["5s", [[10000, 5000], [10000, 5000], [10000, 5001]], 14999 / 3],
      ["10%", [[100000, 90000], [100000, 90000], [100000, 90001]], 29999 / 3]
    ] as const
  )("declines when the average falls just below %s even with a majority", (threshold, times, saved) => {
    const report = measured(...times)
    const advice = recommendationOf(report)
    expect(advice).toMatchObject({ decision: "no-change", wallSavedMs: saved })
    expect(advice.reason).toBe(`Average savings fell short of ${threshold}. 2 of 3 commits saved at least 5s and 10%.`)
    for (const render of [text, html]) {
      const output = render(report)
      expect(output).toContain("Keep CI unchanged")
      expect(output).toContain(advice.reason)
      expect(output).not.toContain("apply --check")
    }
  })

  it.each([10000.5, Number.MAX_VALUE])("keeps finite average savings for a %s ms baseline", (baseline) => {
    const pair = [baseline, baseline / 2] as const
    expect(recommendationOf(measured(pair, pair, pair))).toMatchObject({
      decision: "trial",
      wallSavedMs: baseline / 2
    })
  })

  it.each(
    [
      ["baseline", [2 ** 52 + 1, 2 ** 51], "trial"],
      ["normal", [2 ** 51, 2 ** 52 + 1], "no-change"]
    ] as const
  )(
    "keeps finite average savings when only the %s total is outside the safe integer range",
    (_mode, pair, decision) => {
      // The larger total would round away a millisecond if added as a number.
      const [baseline, normal] = pair
      expect(recommendationOf(measured(pair, pair, pair))).toMatchObject({
        decision,
        wallSavedMs: baseline - normal
      })
    }
  )

  it("preserves fractional normal times with an integer baseline", () => {
    const pair = [10000, 5000.5] as const
    const advice = recommendationOf(measured(pair, pair, pair))
    expect(advice).toMatchObject({ decision: "no-change", wallSavedMs: 4999.5 })
    expect(advice.reason).toBe(
      "Average savings fell short of 5s. 0 of 3 commits saved at least 5s and 10%. A trial needs both on most commits."
    )
  })

  it("rounds a 220.5ms average elapsed increase to 221ms in both reports", () => {
    const pairs = Array.from({ length: 10 }, (_, index) => [10000, index < 5 ? 10220 : 10221] as const)
    const report = measured(...pairs)
    const advice = recommendationOf(report)
    expect(advice).toMatchObject({ decision: "no-change", wallSavedMs: -220.5 })
    for (const render of [text, html]) {
      const output = render(report)
      expect(output).toContain("elapsed 221ms more")
      expect(output).not.toContain("elapsed 220ms more")
    }
  })

  it("shows extra summed work on a quicker run, without inventing missing CPU data", () => {
    const { cpuMs: _cpu, ...totals } = first.normal
    const trial = replaceFirst({ normal: { ...totals, workMs: 330000 } })
    const advice = recommendationOf(trial)
    expect(advice).toMatchObject({ decision: "trial", workSavedMs: -30000 })
    expect(advice).not.toHaveProperty("cpuSavedMs")
    for (const render of [text, html]) {
      const output = render(trial)
      expect(output).toContain("elapsed 5.0s less · summed target time 30.0s more")
      expect(output).not.toContain("CPU time")
    }
  })

  it("shows when average savings round up to the trial minimum but fall short", () => {
    const report = measured([40000, 35000], [40000, 35000], [40000, 35000], [40000, 35000], [40000, 35152])
    const advice = recommendationOf(report)
    expect(advice.decision).toBe("no-change")
    expect(advice.wallSavedMs).toBeCloseTo(4969.6)
    expect(advice.reason).toBe("Average savings fell short of 5s. 4 of 5 commits saved at least 5s and 10%.")
    for (const render of [text, html]) {
      const output = render(report)
      expect(output).toContain("Keep CI unchanged")
      expect(output).toContain("elapsed just under 5s less")
      expect(output).not.toContain("elapsed 5.0s less")
      expect(output).toContain(advice.reason)
    }
  })

  it("identifies the percentage requirement even when savings exceed five seconds", () => {
    const report = measured([100000, 94000], [100000, 94000], [100000, 94000])
    const advice = recommendationOf(report)
    expect(advice).toMatchObject({ decision: "no-change", wallSavedMs: 6000 })
    expect(advice.reason).toBe(
      "Average savings fell short of 10%. 0 of 3 commits saved at least 5s and 10%. A trial needs both on most commits."
    )
    for (const render of [text, html]) {
      const output = render(report)
      expect(output).toContain("Keep CI unchanged")
      expect(output).toContain("elapsed 6.0s less")
      expect(output).toContain(advice.reason)
    }
  })

  it("identifies a missed majority when average savings meet both requirements", () => {
    const report = measured([50000, 35000], [50000, 47000], [50000, 47000])
    const advice = recommendationOf(report)
    expect(advice).toMatchObject({ decision: "no-change", wallSavedMs: 7000 })
    expect(advice.reason).toBe("1 of 3 commits saved at least 5s and 10%. A trial needs both on most commits.")
    for (const render of [text, html]) {
      const output = render(report)
      expect(output).toContain("Keep CI unchanged")
      expect(output).toContain("elapsed 7.0s less")
      expect(output).toContain(advice.reason)
    }
  })

  it.each(
    [
      [
        49999,
        1 / 3,
        "less",
        "Average savings fell short of 5s and 10%. 0 of 3 commits saved at least 5s and 10%. " +
        "A trial needs both on most commits."
      ],
      [50001, -1 / 3, "more", "Normal mode did not reduce average elapsed time."]
    ] as const
  )("keeps the direction of a fractional millisecond delta for %i ms", (normal, saved, direction, reason) => {
    const report = measured([50000, normal], [50000, 50000], [50000, 50000])
    const advice = recommendationOf(report)
    expect(advice.decision).toBe("no-change")
    expect(advice.wallSavedMs).toBeCloseTo(saved)
    expect(advice.reason).toBe(reason)
    for (const render of [text, html]) {
      const output = render(report)
      expect(output).toContain("Keep CI unchanged")
      expect(output).toContain(`elapsed under 1ms ${direction}`)
      expect(output).not.toMatch(/elapsed 0ms (less|more)|elapsed unchanged/)
      expect(output).toContain(advice.reason)
    }
  })

  it("recommends nothing when parallel work falls but the wait stays the same", () => {
    const flat = measured([50000, 50000], [50000, 50000], [50000, 50000])
    const stale = { ...flat, recommendation: recommendationOf(gain), comparison: comparisonOf(gain), speedup: 42 }
    expect(recommendationOf(stale)).toMatchObject({ decision: "no-change", wallSavedMs: 0, workSavedMs: 60000 })
    for (const render of [text, html]) {
      const report = render(stale)
      expect(report).toContain("Keep CI unchanged")
      expect(report).toContain("elapsed unchanged")
      expect(report).toContain("scheduling")
      expect(report).toContain("critical path")
      expect(report).not.toMatch(/insufficient evidence|1\.0× faster|apply --check/)
    }
  })

  it("reports measured startup costs without blaming parallel scheduling on a short serial run", () => {
    const short = measured([2000, 1990], [2000, 2000], [2000, 1980])
    const serial = {
      ...short,
      commits: short.commits.map((pair) => ({
        ...pair,
        baseline: { ...pair.baseline, workMs: 1900 },
        normal: { ...pair.normal, workMs: 500, parts: { ms: { start: 950 } } }
      }))
    }
    expect(recommendationOf(serial).next).toContain("1.0s on startup")
    const missing = {
      ...serial,
      commits: serial.commits.map((pair) => ({ ...pair, normal: { ...pair.normal, parts: { ms: {} } } }))
    }
    expect(recommendationOf(missing).next).toContain("outside the measured targets")
  })

  it("requires both thresholds on the mean and a strict majority of matched changes", () => {
    for (
      const report of [
        measured([6000, 1001], [6000, 1001], [6000, 1001]),
        measured([60000, 55000], [60000, 55000], [60000, 55000]),
        measured([60000, 1000], [60000, 1000], [60000, 59999], [60000, 59999]),
        measured([60000, 1000], [60000, 1000], [60000, 300000])
      ]
    ) expect(recommendationOf(report).decision).toBe("no-change")
    const flat = replaceFirst({ normal: { ...first.normal, wallMs: 110000, workMs: 270000 } })
    expect(recommendationOf(flat).next).toContain("Keep the current workflow")
    expect(recommendationOf(measured([60000, 1000], [60000, 1000], [60000, 61000])).decision).toBe("trial")
  })

  it("does not turn missing evidence or a failed check into a measured no-change", () => {
    for (
      const report of [
        none,
        measured([10000, 1000]),
        { ...gain, commits: [first, first, first] },
        { ...gain, flaky: 1 },
        { ...gain, mismatches: 1 },
        { ...gain, stopped: "low disk" },
        { ...gain, reruns: { count: 1, ms: 300 } },
        { ...gain, fastNotMeasured: "unavailable" },
        { ...gain, withheld: ["CACHE"] },
        { ...gain, jobs: { replayed: 1, total: 2 } },
        { ...gain, cold: "missing parent" },
        replaceFirst({ normal: { ...first.normal, ok: false } }),
        replaceFirst({ normal: { ...first.normal, wallMs: 0 } }),
        replaceFirst({ normal: { ...first.normal, failures: [{ step: "test", reason: "failed" }] } }),
        ...[{ failed: 1 }, { cancelled: 1 }, { skipped: 1 }, { hit: 0, ran: 0 }].map((counts) =>
          replaceFirst({ normal: { ...first.normal, counts: { ...first.normal.counts, ...counts } } })
        )
      ]
    ) {
      const advice = recommendationOf(report)
      expect(advice.decision).toBe("insufficient-evidence")
      expect(advice).not.toHaveProperty("wallSavedMs")
      expect(text(report)).toContain(advice.reason)
      expect(html(report)).toContain(advice.reason)
    }
  })
})
