/**
 * Compare recorded runs without executing the workflow or trusting job totals.
 * @since 1.0.0
 */

import { createHash } from "node:crypto"
import { parseYaml } from "../inventory/Actions.vibe"
import { expandMatrix } from "../inventory/Matrix.vibe"
import { isRecord } from "../inventory/Values.vibe"

const digest = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value)
const time = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0
const identity = (job: string, matrix: Record<string, unknown>) =>
  JSON.stringify([job, Object.keys(matrix).sort().map((key) => [key, matrix[key]])])

// A name alone cannot establish whether a branch, path or activity filter matched.
const triggered = (on: unknown, event: string): boolean => {
  if (isRecord(on)) return on[event] === null || (isRecord(on[event]) && Object.keys(on[event]).length === 0)
  return Array.isArray(on) ? on.includes(event) : on === event
}

const required = (source: string, event: string) => {
  const parsed = parseYaml(source)
  if ("problem" in parsed || !isRecord(parsed.value)) return "invalid workflow"
  const { on, jobs } = parsed.value
  if (!triggered(on, event)) return "event absent or filtered"
  if (!isRecord(jobs) || !Object.keys(jobs).length) return "missing jobs"
  const expected = new Set<string>()
  for (const [job, spec] of Object.entries(jobs)) {
    if (!isRecord(spec) || "if" in spec || "uses" in spec || !Array.isArray(spec.steps) || !spec.steps.length) {
      return "conditional, reusable or empty job: " + job
    }
    const strategy = spec.strategy
    if (strategy !== undefined && !isRecord(strategy)) return "invalid strategy: " + job
    const matrix = expandMatrix(strategy?.matrix)
    if (matrix.problem) return "unresolved matrix: " + job
    for (const row of matrix.typedVariants ?? [{}]) {
      const key = identity(job, row)
      if (expected.has(key)) return "ambiguous matrix: " + job
      expected.add(key)
    }
  }
  return expected
}

type Verdict = {
  readonly status: "ran" | "reused"
  readonly failure: string | null
  readonly output: string
  readonly artifacts: string
}

const readJob = (value: Record<string, unknown>, warm: boolean): Verdict | undefined => {
  const { status, failure, output, artifacts } = value
  if (status !== "ran" && !(warm && status === "reused" && failure === null)) return undefined
  if (failure !== null && !digest(failure)) return undefined
  if (!digest(output) || !digest(artifacts)) return undefined
  return { status, failure, output, artifacts }
}

const lanes = ["baseline", "cold", "warm"] as const
type Lane = typeof lanes[number]

// Raw check receipts stay out of the printed report.
type Checks = Map<string, { cold: unknown; warm: unknown; reused: boolean }>

const compareRevision = (source: string, data: unknown) => {
  const checks: Checks = new Map()
  const failures = new Set<string>()
  const problems: Array<string> = []
  const blocked = (reason: string) => ({ matched: false, problems: [reason] })
  if (!isRecord(data)) return blocked("invalid evidence")
  const { revision, event, expectedFailure } = data
  if (typeof revision !== "string" || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision)) {
    return blocked("invalid revision")
  }
  if (event !== "push" && event !== "pull_request") return blocked("unsupported event")
  if (expectedFailure !== null && !digest(expectedFailure)) return blocked("missing or invalid failure expectation")
  const expected = required(source, event)
  if (typeof expected === "string") return blocked(expected)

  const workflow = createHash("sha256").update(source).digest("hex")
  const baseline = new Map<string, Verdict>()
  let reportedReuse = false
  const wall = new Map<Lane, number>()
  const runs = lanes.map((lane) => {
    const run = data[lane]
    if (!isRecord(run) || run.revision !== revision || run.event !== event || run.workflow !== workflow) {
      problems.push(lane + ": missing run or different revision, event or workflow")
      return { lane }
    }
    const { wallMs, setupMs, firstFailureMs, jobs } = run
    if (run.persistedCredentials !== false) problems.push(lane + ": checkout credentials are not disabled")
    if (!Array.isArray(run.excludedSteps) || run.excludedSteps.length) problems.push(lane + ": excluded steps")
    if (!time(wallMs) || !time(setupMs) || setupMs > wallMs || !Array.isArray(jobs)) {
      problems.push(lane + ": invalid timing or jobs")
      return { lane }
    }
    wall.set(lane, wallMs)
    const seen = new Set<string>()
    const results = new Map<string, Verdict | "excluded" | "invalid">()
    let caught = false
    for (const item of jobs as ReadonlyArray<unknown>) {
      if (!isRecord(item) || typeof item.job !== "string" || !isRecord(item.matrix)) {
        problems.push(lane + ": invalid job")
        continue
      }
      const key = identity(item.job, item.matrix)
      if (!expected.has(key) || seen.has(key)) {
        problems.push(lane + ": unexpected or duplicate " + key)
        continue
      }
      seen.add(key)
      const result = readJob(item, lane === "warm")
      if (!result) {
        const status = item.status === "excluded" ? "excluded" : "invalid"
        problems.push(lane + ": " + status + " " + key)
        results.set(key, status)
        continue
      }
      results.set(key, result)
      if (lane === "cold") checks.set(key, { cold: item.check, warm: undefined, reused: false })
      if (lane === "warm") {
        const pair = checks.get(key)
        if (pair) {
          pair.warm = item.check
          pair.reused = result.status === "reused"
        }
        if (result.status === "reused") reportedReuse = true
      }
      if (result.failure !== null) {
        if (result.failure === expectedFailure) caught = true
        else problems.push(lane + ": unexpected failure " + key)
      }
      if (lane === "baseline") {
        baseline.set(key, result)
        if (result.failure !== null) failures.add(key)
      } else {
        const original = baseline.get(key)
        if (
          !original || original.failure !== result.failure || original.output !== result.output ||
          original.artifacts !== result.artifacts
        ) problems.push(lane + ": verdict, output or artifacts differ " + key)
      }
    }
    if (expectedFailure !== null && !caught) problems.push(lane + ": expected failure was not observed")
    if (caught ? !time(firstFailureMs) || firstFailureMs > wallMs : firstFailureMs !== null) {
      problems.push(lane + ": invalid first failure time")
    }
    const rows = [...expected].map((key) => {
      if (!seen.has(key)) problems.push(lane + ": missing " + key)
      return { key, result: results.get(key) ?? "missing" }
    })
    return { lane, wallMs, setupMs, firstFailureMs, jobs: rows }
  })
  const matched = problems.length === 0
  const report = { matched, revision, workflow, event, expectedFailure, runs, problems }
  return { data, report, checks, failures, reportedReuse, wall }
}

type Target = { readonly status: "ran" | "failed" | "hit"; readonly key: string }
type Targets = Map<string, Target>
const invalid = (problem: string, status: "skipped" | "unknown" | "none" = "unknown") => ({ problem, status })

// Validate the whole invocation, including siblings of the selected target.
// A failed invocation only counts if the named consumer alone failed.
const readCheck = (value: unknown, revision: string, failed: string | null, cold: boolean) => {
  if (
    !isRecord(value) || value.schema !== 1 || value.kind !== "check" || value.revision !== revision ||
    value.dirty !== false || value.stale !== false || value.cacheEnabled !== true ||
    !Array.isArray(value.results)
  ) return invalid("missing, dirty, stale or incompatible check receipt")
  const targets: Targets = new Map()
  for (const item of value.results as ReadonlyArray<unknown>) {
    if (!isRecord(item) || typeof item.label !== "string" || !item.label || targets.has(item.label)) {
      return invalid("invalid or duplicate target")
    }
    const { label, key, status, verdict } = item
    if (status === "skipped" || status === "cancelled") return invalid("skipped or cancelled target", "skipped")
    if (!digest(key)) return invalid("missing action key")
    if (status !== "ran" && status !== "failed" && !(status === "hit" && !cold)) {
      return invalid("invalid status or cold hit")
    }
    if ((status === "failed") !== (label === failed) || verdict !== (label === failed ? "fail" : "pass")) {
      return invalid("unexpected target verdict or mixed attempts")
    }
    targets.set(label, { status, key })
  }
  if (value.ok !== (failed === null)) return invalid("check outcome disagrees with expected verdict")
  return targets
}

type Probe = { readonly leg: string; readonly target: string }
type Sample = { readonly generation: string; readonly cold: Targets; readonly warm: Targets }
type Compared = Extract<ReturnType<typeof compareRevision>, { report: unknown }>

const sample = (
  { data, report, checks, failures }: Compared,
  probe: Probe,
  original?: Sample
): Sample | ReturnType<typeof invalid> => {
  if (!isRecord(data.cold) || !digest(data.cold.generation)) return invalid("missing cold cache generation")
  const generation = data.cold.generation
  if (!isRecord(data.warm) || data.warm.source !== (original?.generation ?? generation)) {
    return invalid("warm source differs from original cold generation")
  }
  const pair = checks.get(probe.leg)
  if (!pair) return invalid("unknown job or matrix variant")
  const failed = report.expectedFailure === null ? null : probe.target
  if (failed !== null && (failures.size !== 1 || !failures.has(probe.leg))) {
    return invalid("planted failure on wrong job or matrix variant")
  }
  const cold = readCheck(pair.cold, report.revision, failed, true)
  if ("problem" in cold) return invalid("cold: " + cold.problem, cold.status)
  const warm = readCheck(pair.warm, report.revision, failed, false)
  if ("problem" in warm) return invalid("warm: " + warm.problem, warm.status)
  const producer = original?.cold ?? cold
  if (!cold.has(probe.target) || cold.size !== producer.size || warm.size !== cold.size) {
    return invalid("target roster differs")
  }
  for (const [label, fresh] of cold) {
    const next = warm.get(label)
    const prior = producer.get(label)
    if (!prior || !next || next.key !== fresh.key) return invalid("target roster or cold and warm keys differ")
    if (next.status === "hit" && prior.key !== next.key) return invalid("hit does not match its producer")
  }
  if (!original && warm.get(probe.target)!.status !== "hit") return invalid("selected target ran fresh", "none")
  if (pair.reused && [...warm.values()].some((row) => row.status !== "hit")) {
    return invalid("job reports full reuse with fresh targets")
  }
  return { generation, cold, warm }
}

// This experiment is deliberately limited to declared inputs. An observed
// read can change without changing a declaration key. That requires evidence
// from the record validator, which check --json does not currently supply.
const changedInput = (
  source: string,
  change: unknown,
  report: Compared["report"],
  probe: Probe,
  original: Sample
) => {
  if (!isRecord(change) || !digest(change.path) || !digest(change.before)) return "missing input identity or contents"
  const control = change.control
  if (
    typeof control !== "string" || control === probe.target || original.warm.get(control)?.status !== "hit" ||
    original.warm.get(control)!.key === original.cold.get(probe.target)!.key
  ) {
    return "missing independent control hit"
  }
  const revisions = new Set([report.revision])
  const contents = new Set([change.before])
  const generations = new Set([original.generation])
  const keys = new Set([original.cold.get(probe.target)!.key, original.cold.get(control)!.key])
  const trials = []
  for (const phase of ["broken", "recovered"] as const) {
    const comparison = compareRevision(source, change[phase])
    if (!("report" in comparison)) return phase + ": " + comparison.problems.join(", ")
    const { data, report: result } = comparison
    if (!result.matched) return phase + ": " + result.problems.join(", ")
    if (
      revisions.has(result.revision) || result.event !== report.event ||
      (result.expectedFailure !== null) !== (phase === "broken")
    ) return phase + ": repeated revision, different event or wrong failure expectation"
    if (data.path !== change.path || !digest(data.input) || contents.has(data.input)) {
      return phase + ": missing or unchanged input"
    }
    const current = sample(comparison, probe, original)
    if ("problem" in current) return phase + ": " + current.problem
    if (generations.has(current.generation)) return phase + ": shared cold cache generation"
    if (current.warm.get(control)!.status !== "hit") return phase + ": independent control did not hit"
    const target = current.warm.get(probe.target)!
    if (target.status === "hit" || keys.has(target.key)) return phase + ": consumer did not run with a distinct key"
    revisions.add(result.revision)
    contents.add(data.input)
    generations.add(current.generation)
    keys.add(target.key)
    trials.push({
      phase,
      revision: result.revision,
      input: data.input,
      expectedFailure: result.expectedFailure,
      key: target.key,
      status: target.status
    })
  }
  return { status: "verified", path: change.path, before: change.before, control, trials }
}

/**
 * Compare job parity separately from evidence that a specific target hit.
 * Only a passing paired experiment can support a comparison of elapsed times.
 * @category comparison
 * @since 1.0.0
 */
export const compareEvidence = (source: string, evidence: unknown, mode: "parity" | "reuse" | "change" = "parity") => {
  const result = compareRevision(source, evidence)
  const unknown = { status: "unknown" }
  if (!("report" in result)) return { ...result, accepted: false, reuse: unknown, change: unknown }
  const { data, reportedReuse, wall, report } = result
  const reject = (reason: string, status = "unknown") => ({
    ...report,
    accepted: false,
    reuse: { status },
    change: unknown,
    problems: [...report.problems, reason]
  })
  if (!report.matched) return { ...report, accepted: false, reuse: unknown, change: unknown }
  if (!("probe" in data) && !("change" in data) && mode === "parity") {
    return { ...report, accepted: true, reuse: { status: reportedReuse ? "unknown" : "none" }, change: unknown }
  }
  const probe = data.probe
  if (
    !isRecord(probe) || typeof probe.job !== "string" || !isRecord(probe.matrix) ||
    typeof probe.target !== "string" || !probe.target
  ) return reject("missing job, typed matrix or target for reuse probe")
  if (report.expectedFailure !== null) return reject("reuse requires a passing original revision")
  const selected = { leg: identity(probe.job, probe.matrix), target: probe.target }
  const original = sample(result, selected)
  if ("problem" in original) return reject(original.problem, original.status)
  const target = original.warm.get(selected.target)!
  const reuse = { status: "verified", ...selected, key: target.key, generation: original.generation }
  const requested = "change" in data || mode === "change"
  const change = requested ? changedInput(source, data.change, report, selected, original) : unknown
  if (typeof change === "string") return { ...reject(change), reuse }
  return {
    ...report,
    accepted: true,
    reuse,
    change,
    coldDeltaMs: wall.get("cold")! - wall.get("baseline")!,
    warmDeltaMs: wall.get("warm")! - wall.get("baseline")!
  }
}
