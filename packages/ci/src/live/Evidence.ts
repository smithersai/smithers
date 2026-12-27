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

/**
 * One workflow at one revision. A matching negative control is evidence that
 * the expected failure was caught, never a passing build or a speed claim.
 * @category comparison
 * @since 1.0.0
 */
export const compareEvidence = (source: string, data: unknown) => {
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
      if (result.failure !== null) {
        if (result.failure === expectedFailure) caught = true
        else problems.push(lane + ": unexpected failure " + key)
      }
      if (lane === "baseline") baseline.set(key, result)
      else {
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
  if (!matched || expectedFailure !== null) return report
  return {
    ...report,
    coldDeltaMs: wall.get("cold")! - wall.get("baseline")!,
    warmDeltaMs: wall.get("warm")! - wall.get("baseline")!
  }
}
