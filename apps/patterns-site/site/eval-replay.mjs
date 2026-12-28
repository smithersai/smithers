// Portable evidence for the default outcome + equality rule. Keep this
// separate from history: imported runs are never evidence for promotion.
import { asEval, compareEval, limits } from "./run-records.mjs"

export const maxReplayBytes = 256_000
const format = "smithers.eval-replay.v1"
const modes = ["dry", "sample", "local", "api", "manual", "mcp", "browser", "cloud", "providers"]
const id = value => typeof value === "string" && /^[a-f0-9]{16}$/.test(value)
const hash = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value)
const exact = (value, keys) => value && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))

function requireValid(ok) {
  if (!ok) throw new TypeError("Choose a valid failed eval comparison.")
}

function record(data, runId) {
  requireValid(exact(data, ["revision", "mode", "status", "input", "steps"]) &&
    (data.revision === null || id(data.revision)) && modes.includes(data.mode) &&
    ["completed", "failed", "stopped"].includes(data.status) && hash(data.input) &&
    Array.isArray(data.steps) && data.steps.length < limits.steps)
  let last = 0
  const seen = new Set()
  const steps = data.steps.map(step => {
    requireValid(exact(step, ["id", "index", "definition", "outcome", "output"]) &&
      id(step.id) && !seen.has(step.id) && id(step.definition) &&
      Number.isInteger(step.index) && step.index > last && step.index < limits.steps &&
      ["executed", "failed", "skipped", "stopped", "pending"].includes(step.outcome) &&
      (step.output === null || (step.outcome === "executed" && hash(step.output))))
    seen.add(step.id)
    last = step.index
    return { ...step, output: step.output && { digest: step.output } }
  })
  return { version: 1, flowId: "replay", runId, ...data, input: { digest: data.input }, steps }
}

export function replayFailure(json) {
  requireValid(typeof json === "string" && json.length <= maxReplayBytes)
  const file = JSON.parse(json)
  requireValid(exact(file, ["format", "stepId", "baseline", "candidate"]) && file.format === format &&
    (file.stepId === null || id(file.stepId)))
  const baseline = record(file.baseline, "baseline"), candidate = record(file.candidate, "candidate")
  requireValid((file.stepId || baseline.status === "completed") && baseline.input.digest === candidate.input.digest &&
    baseline.steps.length && baseline.steps.every(step => ["executed", "skipped"].includes(step.outcome)) &&
    (!file.stepId || (baseline.steps.length === 1 && baseline.steps[0].id === file.stepId && baseline.steps[0].outcome === "executed")) &&
    candidate.steps.every(step => baseline.steps.some(item => item.id === step.id)))
  const test = asEval(baseline, { id: "replay", stepId: file.stepId })
  const result = compareEval(test, candidate)
  requireValid(result.verdict === "fail")
  return { baseline, candidate, ...result }
}

export function exportFailure(test, original, run) {
  requireValid(original?.runId === test.runId && original.flowId === test.flowId &&
    test.criteria.length === 2 && test.criteria[0].type === "outcome" && test.criteria[1].type === "equals" &&
    test.criteria.every(item => !item.step))
  // Explicit projection only. In particular never include labels, retained
  // text, workflow source, run IDs, tool arguments or provider metadata.
  const selected = new Set(test.expect.map(step => step.id))
  const project = raw => ({
    revision: raw.revision ?? null, mode: raw.mode, status: raw.status, input: raw.input?.digest,
    steps: raw.steps.filter(step => selected.has(step.id)).map(step => ({
      id: step.id, index: step.index, definition: step.definition, outcome: step.outcome,
      output: step.output?.digest ?? null
    }))
  })
  const json = JSON.stringify({ format, stepId: test.stepId, baseline: project(original), candidate: project(run) })
  const result = replayFailure(json)
  requireValid(JSON.stringify(result.checks) === JSON.stringify(compareEval(test, run).checks))
  return json
}
