/**
 * One decision about coverage and ratios for both report renderers.
 *
 * @since 1.0.0
 */

import { comparisonOf, differentTargetCounts, observedTimings, type ReplayReport } from "../contract/ReplayReport.vibe"
import { count, duration, jobsCovered, ratio, speedupCommits, times } from "./Format.vibe"

/**
 * A bar and its optional comparison with the baseline.
 *
 * @since 1.0.0
 * @private
 */
export interface Mode {
  readonly name: "baseline" | "normal" | "fast"
  readonly ms: number
  readonly ratio: number | undefined
}

type Advice = NonNullable<ReplayReport["recommendation"]>
type Sample = NonNullable<ReplayReport["comparison"]>

const insufficient = (reason: string, next: string): Advice => ({ decision: "insufficient-evidence", reason, next })

// comparisonOf is the single eligibility gate. Explain its failures without turning
// an incomplete pair, a retry or an optimistic saved total into evidence for a change.
const explain = (report: ReplayReport): Advice => {
  if (report.mismatches || report.commits.some((pair) => pair.mismatches.length)) {
    return insufficient("Check results disagree.", "Resolve the mismatches before comparing times.")
  }
  if (!report.commits.length) {
    return insufficient("No commits completed replay.", "Check which jobs can run here with smithers-ci inventory.")
  }
  if (report.stopped !== undefined) {
    return insufficient("Replay stopped early.", "Resolve the interruption and replay the same commits.")
  }
  if (report.flaky) {
    return insufficient("A result was flaky.", "Investigate the inconsistent check before measuring again.")
  }
  if (report.commits.some((pair) => !pair.baseline.ok || !pair.normal.ok)) {
    return insufficient("A failed run can finish early.", "Restore passing checks before comparing times.")
  }
  if (report.toolVersions?.length || report.withheld?.length) {
    return insufficient("The toolchain or cache differs from CI.", "Measure with the same tools and cache access.")
  }
  if (report.cold !== undefined || (report.firstRun !== undefined && report.firstRun.normalMs === undefined)) {
    return insufficient("The requested warmup did not finish.", "Include the preceding commit and repeat the replay.")
  }
  if (report.commits.some(differentTargetCounts)) {
    return insufficient(
      "Baseline and normal mode reported different target counts.",
      "Compare executed targets plus cache hits on each commit before comparing elapsed times."
    )
  }
  return insufficient(
    "Replay did not establish complete coverage.",
    "Check omitted jobs, steps and commits against CI."
  )
}

const minimumWallSavingsMs = 5000
const minimumRelativeSavingsMs = (baseline: number) => baseline / 10
const meaningful = (baseline: number, saved: number) =>
  saved >= minimumWallSavingsMs && saved >= minimumRelativeSavingsMs(baseline)

// Compare integer totals before computing the mean so separately rounded
// baseline and normal means cannot push exact savings below a threshold.
const exactWallSavings = (pairs: ReplayReport["commits"]) => {
  let baselineMs = 0
  let normalMs = 0
  for (const { baseline, normal } of pairs) {
    if (!Number.isSafeInteger(baseline.wallMs) || !Number.isSafeInteger(normal.wallMs)) return undefined
    baselineMs += baseline.wallMs
    normalMs += normal.wallMs
  }
  if (!Number.isSafeInteger(baselineMs) || !Number.isSafeInteger(normalMs)) return undefined

  const savedMs = baselineMs - normalMs
  return {
    wallSavedMs: savedMs / pairs.length,
    meetsWallMinimum: savedMs >= minimumWallSavingsMs * pairs.length,
    meetsRelativeMinimum: savedMs >= minimumRelativeSavingsMs(baselineMs)
  }
}

// Compare each change only with its own baseline. A cache hit and a quicker
// run can coincide without one causing the other.
const reuseTiming = (pairs: ReplayReport["commits"]) => {
  const reused = pairs.filter(({ normal }) => normal.counts.hit > 0)
  if (!reused.length) {
    return "No cache hits. Inspect why steps ran again and which inputs changed."
  }
  const describeGroup = (group: ReplayReport["commits"], label: string) => {
    const mean = group.reduce(
      (avg, { baseline, normal }, i) => avg + (baseline.wallMs - normal.wallMs - avg) / (i + 1),
      0
    )
    const change = mean === 0 ? "the same elapsed time as" : `${elapsedDelta(mean)} than`
    return `${count(group.length, "commit")} ${label} cache hits averaged ${change} baseline.`
  }
  const without = pairs.filter(({ normal }) => normal.counts.hit === 0)
  const withHits = describeGroup(reused, "with")
  return without.length ? `${withHits} ${describeGroup(without, "without")}` : withHits
}

const investigate = (pairs: ReplayReport["commits"], workSavedMs: number) => {
  if (workSavedMs <= 0) {
    return `Keep the current workflow. ${reuseTiming(pairs)}`
  }
  if (pairs.some(({ baseline }) => baseline.workMs > baseline.wallMs)) {
    return "Parallel work can overlap. Check scheduling and the last required job on the critical path."
  }
  const starts = pairs.map(({ normal }) => normal.parts?.ms["start"])
  if (starts.every((ms): ms is number => ms !== undefined && ms >= 0)) {
    const start = starts.reduce((avg, ms, i) => avg + (ms - avg) / (i + 1), 0)
    return `Normal mode spent ${duration(start)} on startup per commit. Compare setup costs with the work saved.`
  }
  return "Check setup and scheduling time outside the measured targets."
}

const advise = (report: ReplayReport, sample: Sample | null): Advice => {
  if (sample === null) return explain(report)
  if (report.reruns?.count || report.fastNotMeasured !== undefined) {
    return insufficient("A retry or unfinished mode affected the replay.", "Investigate the run and repeat it cleanly.")
  }
  const pairs = report.commits
  if (sample.commits < 3 || new Set(pairs.map((pair) => pair.commit)).size !== pairs.length) {
    return insufficient(
      "A trial needs at least three distinct commits.",
      "Replay representative changes with smithers-ci replay --commits 3."
    )
  }
  if (
    pairs.some((pair) =>
      [pair.baseline, pair.normal].some((run) =>
        run.wallMs === 0 || run.counts.cancelled || run.counts.failed || run.counts.hit + run.counts.ran === 0 ||
        run.failures?.length
      )
    )
  ) {
    return insufficient(
      "A run lacks a positive duration or complete results.",
      "Check the target counts and replay again."
    )
  }

  // Work and CPU are distinct from wall time. Average each mode separately
  // to avoid overflow, including when some pairs have opposite signs.
  const average = (mode: "baseline" | "normal", key: "workMs" | "cpuMs") =>
    pairs.reduce((avg, pair, i) => avg + (pair[mode][key]! - avg) / (i + 1), 0)
  const exactWall = exactWallSavings(pairs)
  const wallSavedMs = exactWall?.wallSavedMs ?? (sample.baselineMeanMs - sample.normalMeanMs)
  const workSavedMs = average("baseline", "workMs") - average("normal", "workMs")
  const savings = {
    wallSavedMs,
    workSavedMs,
    ...(pairs.every(({ baseline, normal }) => baseline.cpuMs !== undefined && normal.cpuMs !== undefined)
      ? { cpuSavedMs: average("baseline", "cpuMs") - average("normal", "cpuMs") }
      : {})
  }
  const wins =
    pairs.filter(({ baseline, normal }) => meaningful(baseline.wallMs, baseline.wallMs - normal.wallMs)).length
  const meetsWallMinimum = exactWall?.meetsWallMinimum ?? (wallSavedMs >= minimumWallSavingsMs)
  const meetsRelativeMinimum = exactWall?.meetsRelativeMinimum ??
    (wallSavedMs >= minimumRelativeSavingsMs(sample.baselineMeanMs))
  const lacksMajority = wins <= pairs.length / 2
  if (!meetsWallMinimum || !meetsRelativeMinimum || lacksMajority) {
    const missed = [meetsWallMinimum ? "" : "5s", meetsRelativeMinimum ? "" : "10%"].filter(Boolean).join(" and ")
    const averageReason = missed ? `Average savings fell short of ${missed}. ` : ""
    const commitReason = `${wins} of ${pairs.length} commits saved at least 5s and 10%.` +
      (lacksMajority ? " A trial needs both on most commits." : "")
    return {
      ...savings,
      decision: "no-change",
      reason: wallSavedMs <= 0
        ? "Normal mode did not reduce average elapsed time."
        : averageReason + commitReason,
      next: investigate(pairs, workSavedMs)
    }
  }
  const context = pairs.every(({ normal }) => normal.counts.hit === 0)
    ? "No cache hits. Repeat with the run order reversed before attributing the gain to reuse. "
    : ""
  return {
    ...savings,
    decision: "trial",
    reason: `Elapsed time fell by at least 5s and 10% on average and on ${wins} of ${pairs.length} commits.`,
    next: context + (report.targets === undefined
      ? "Preview with smithers-ci apply --check. Compare both workflows on the same commits before switching."
      : "Compare smithers-ci check with current CI on the same commits for these targets.")
  }
}

/**
 * Recommend a side-by-side trial only when elapsed savings are meaningful
 * and repeatable. Re-evaluate the pairs even for reports that include advice.
 *
 * @throws {never}
 * @category accessors
 * @since 1.0.0
 */
export const recommendationOf = (report: ReplayReport): Advice => advise(report, comparisonOf(report))

const delta = (ms: number) => {
  if (ms === 0) return "unchanged"
  const rounded = duration(Math.abs(ms))
  return `${rounded === "0ms" ? "under 1ms" : rounded} ${ms > 0 ? "less" : "more"}`
}

const elapsedDelta = (ms: number) =>
  ms > 0 && ms < minimumWallSavingsMs && duration(ms) === duration(minimumWallSavingsMs)
    ? "just under 5s less"
    : delta(ms)

const describe = ({ decision, reason, next, wallSavedMs, workSavedMs, cpuSavedMs }: Advice) => {
  const title = {
    "no-change": "Keep CI unchanged",
    "insufficient-evidence": "Keep CI unchanged for now · insufficient evidence",
    trial: "Try normal mode alongside CI"
  }[decision]
  const means = wallSavedMs === undefined || workSavedMs === undefined ? [] : [[
    "Mean per commit",
    `elapsed ${elapsedDelta(wallSavedMs)}`,
    `summed target time ${delta(workSavedMs)}`,
    ...(cpuSavedMs === undefined ? [] : [`CPU time ${delta(cpuSavedMs)}`])
  ].join(" · ")]
  return [title, ...means, reason, next, "Keep every required check enabled."]
}

const limited = (report: ReplayReport, observed: ReturnType<typeof observedTimings>): ReadonlyArray<string> => {
  const covered = observed?.commits ?? speedupCommits(report)
  const limits = [
    "Totals for replayed work only",
    covered < report.commits.length ? `${covered} of ${count(report.commits.length, "commit")}` : "",
    jobsCovered(report),
    (report.toolVersions?.length ?? 0) > 0 ? "tool versions differ" : "",
    (report.withheld?.length ?? 0) > 0 ? "remote cache unavailable" : "",
    report.commits.some((pair) =>
        pair.baseline.ok && (pair.baseline.counts.skipped > 0 || pair.normal.counts.skipped > 0)
      )
      ? "steps skipped"
      : ""
  ].filter((part) => part !== "").join(" · ")
  return observed === null ? [limits] : [
    limits,
    `Median for ${count(observed.commits, "passing commit")} · baseline ${
      duration(observed.baselineMedianMs)
    } · normal ${duration(observed.normalMedianMs)}`
  ]
}

/**
 * Restrict incomplete or inconsistent evidence to raw timings. Never rely
 * on a saved comparison to certify the current report.
 *
 * @since 1.0.0
 * @private
 */
export const timingOf = (report: ReplayReport) => {
  const sample = comparisonOf(report)
  const observed = sample ?? observedTimings(report)
  // Sum the same passing commits, in the same order, as replay's reportOf. A saved
  // speedup or total can otherwise disagree with the very pairs shown beside it.
  const pairs = observed === null ? undefined : report.commits.filter((pair) => pair.baseline.ok)
  const baseline = pairs?.reduce((sum, pair) => sum + pair.baseline.wallMs, 0) ?? report.baselineWallMs
  const normal = pairs?.reduce((sum, pair) => sum + pair.normal.wallMs, 0) ?? report.normalWallMs
  const compare = (ms: number) => sample === null || baseline === 0 ? undefined : ratio(baseline, ms)
  const speed = compare(normal)
  const modes: Array<Mode> = [
    { name: "baseline", ms: baseline, ratio: undefined },
    { name: "normal", ms: normal, ratio: speed }
  ]
  if (report.fastWallMs !== undefined && report.commits.every((pair) => !pair.baseline.ok || pair.fast !== undefined)) {
    const fast = pairs?.reduce((sum, pair) => sum + pair.fast!.wallMs, 0) ?? report.fastWallMs
    modes.push({ name: "fast", ms: fast, ratio: compare(fast) })
  }
  return {
    sample,
    // Rounding a tie to "1.0× faster" would contradict the measured wait.
    speed: speed !== undefined && times(speed < 1 ? 1 / speed : speed) === "1.0×" ? undefined : speed,
    modes,
    guidance: describe(advise(report, sample)),
    limits: sample === null ? limited(report, observed) : []
  }
}

/**
 * Tally the target statuses of each recorded mode. Include failed commits,
 * even when the timing comparison only covers passing pairs.
 *
 * @since 1.0.0
 * @private
 */
export const targetCounts = (report: ReplayReport): ReadonlyArray<string> => {
  const lines: Array<string> = []
  for (const mode of ["baseline", "normal", "fast"] as const) {
    let commits = 0
    let hits = 0
    let ran = 0
    let failed = 0
    let skipped = 0
    let cancelled = 0
    for (const commit of report.commits) {
      const run = commit[mode]
      if (run === undefined) continue
      commits++
      hits += run.counts.hit
      ran += run.counts.ran
      failed += run.counts.failed
      skipped += run.counts.skipped
      cancelled += run.counts.cancelled ?? 0
    }
    if (commits > 0) {
      lines.push([
        `${mode} targets`,
        count(commits, "commit"),
        count(hits, "cache hit"),
        `${ran} ran`,
        `${failed} failed`,
        `${skipped} skipped`,
        ...(cancelled ? [`${cancelled} cancelled`] : [])
      ].join(" · "))
    }
  }
  return lines
}
