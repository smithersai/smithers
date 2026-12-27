const LIMIT = 256 * 1024
const fail = (message) => {
  throw Error(message)
}
const forbidden = new Set(["__proto__", "prototype", "constructor"])
const text =
  (max = 240) =>
  (v) =>
    typeof v === "string" && v.trim() && v.length <= max ? v : fail("Expected nonempty text, at most " + max + " characters")
const num =
  (max = 1e12) =>
  (v) =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= max ? v : fail("Expected a bounded nonnegative number")
const integer =
  (max = 1e9) =>
  (v) =>
    Number.isSafeInteger(num(max)(v)) ? v : fail("Expected an integer")
const bool = (v) => (typeof v === "boolean" ? v : fail("Expected a boolean"))
const nullable = (check) => (v) => (v === null ? null : check(v))
const list =
  (check, max = 64, min = 0) =>
  (v) => {
    if (!Array.isArray(v) || v.length < min || v.length > max) fail("Invalid list length")
    return v.map(check)
  }
const object = (shape) => (v) => {
  if (!v || typeof v !== "object" || Array.isArray(v) || Object.keys(v).length !== Object.keys(shape).length) fail("Invalid fields")
  for (const k of Object.keys(v)) if (!Object.hasOwn(shape, k)) fail("Unknown field: " + k)
  return Object.fromEntries(Object.entries(shape).map(([k, check]) => [k, check(v[k])]))
}
const choice =
  (...values) =>
  (v) =>
    values.includes(v) ? v : fail("Expected " + values.join(" or "))
const id = (v) => (/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,95}$/.test(text(96)(v)) ? v : fail("Invalid identifier"))
const digest = (v) => (/^[a-f0-9]{64}$/.test(text(64)(v)) ? v : fail("Expected SHA256 digest"))
const date = (v) => {
  text(24)(v)
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v) || !Number.isFinite(Date.parse(v)) || new Date(v).toISOString() !== v)
    fail("Expected UTC ISO timestamp")
  return v
}
function safe(value) {
  let nodes = 0
  function walk(v, depth) {
    if (++nodes > 18000 || depth > 16) fail("Data is too complex")
    if (v === null || typeof v === "boolean") return
    if (typeof v === "number") {
      if (!Number.isFinite(v)) fail("Nonfinite number")
      return
    }
    if (typeof v === "string") {
      if (v.length > LIMIT) fail("Text is too large")
      return
    }
    if (typeof v !== "object") fail("Expected JSON data")
    const proto = Object.getPrototypeOf(v)
    if (Array.isArray(v) ? proto !== Array.prototype : proto !== Object.prototype && proto !== null) fail("Expected plain JSON data")
    for (const k of Reflect.ownKeys(v)) {
      if (typeof k !== "string" || forbidden.has(k)) fail("Unsafe key")
      const d = Object.getOwnPropertyDescriptor(v, k)
      if (!Object.hasOwn(d, "value")) fail("Accessors are forbidden")
      if (Array.isArray(v) && k === "length") continue
      if (!d.enumerable) fail("Hidden fields are forbidden")
      walk(d.value, depth + 1)
    }
    if (Array.isArray(v) && Object.keys(v).length !== v.length) fail("Sparse or decorated array")
  }
  walk(value, 0)
  if (new TextEncoder().encode(JSON.stringify(value)).length > LIMIT) fail("State exceeds 256 KiB; remove older measurements")
  return value
}
function json(value) {
  if (typeof value === "string") {
    if (value.length > LIMIT) fail("Import exceeds 256 KiB")
    try {
      value = JSON.parse(value)
    } catch {
      fail("Invalid JSON")
    }
  }
  return safe(value)
}
const mixCheck = object({ cold: num(100), warm: num(100) })
function mix(v) {
  v = mixCheck(v)
  if (Math.abs(v.cold + v.warm - 100) > 1e-8) fail("Cold and warm percentages must total 100")
  return v
}
const targetCheck = object({ key: text(80), value: integer(2147483647) })
const methodCheck = object({
  version: text(80),
  workload: text(1200),
  exclusions: list(text(240), 24),
  optimizationBudgetMs: num(86400000),
  scoring: choice("elapsedMs", "chargeUsd"),
  estimateUsd: nullable(num(1e6)),
  mix,
  target: nullable(targetCheck)
})
const controlsCheck = object({
  model: text(120),
  environment: text(240),
  tools: list(text(120), 32),
  tasks: list(text(120), 64, 1),
  guidance: text(240),
  unseen: bool
})
const turnCheck = object({
  milestone: text(120),
  label: text(240),
  contextTokens: integer(),
  inputTokens: integer(),
  outputTokens: integer(),
  retries: integer(10000),
  tools: integer(100000),
  elapsedMs: num(86400000),
  chargeUsd: nullable(num(1e6))
})
const cacheCheck = object({
  expectedHits: integer(),
  observedHits: integer(),
  selected: list(text(240), 128),
  criticalPath: list(text(240), 128),
  optimization: bool,
  fallback: nullable(text(600))
})
function sampleCheck(v) {
  v = object({
    mode: choice("cold", "warm", "mixed"),
    elapsedMs: num(86400000),
    preparation: text(1200),
    distribution: mix,
    turns: list(turnCheck, 96, 1),
    cache: cacheCheck
  })(v)
  if ((v.mode === "cold" && v.distribution.cold !== 100) || (v.mode === "warm" && v.distribution.warm !== 100))
    fail("Sample mode contradicts distribution")
  if (v.turns.some((t) => t.contextTokens > t.inputTokens)) fail("Repeated context cannot exceed input tokens")
  if ((!v.cache.optimization || v.cache.observedHits < v.cache.expectedHits) && !v.cache.fallback)
    fail("Explain disabled optimization or missing cache hits")
  return v
}
const issueCheck = object({
  number: (v) => (integer(999999999)(v) > 0 ? v : fail("Expected positive issue number")),
  completed: bool,
  command: text(600),
  steps: list(object({ name: text(240), simulated: bool, leftFactory: bool }), 32, 1),
  dependencies: list(text(240), 32)
})
function runCheck(v) {
  v = object({
    id,
    methodHash: digest,
    approvalId: id,
    base: text(160),
    startedAt: date,
    source: text(600),
    controls: controlsCheck,
    optimizationMs: num(86400000),
    artifacts: list(text(600), 24),
    passed: bool,
    firstAttemptPassed: bool,
    usabilityFailures: integer(10000),
    issue: nullable(issueCheck),
    samples: list(sampleCheck, 12, 1)
  })(v)
  if (v.firstAttemptPassed && !v.passed) fail("First-attempt success requires a passing run")
  return v
}
const approvalCheck = object({ id, hash: digest, base: text(160), at: date })
const entryCheck = object({ run: runCheck, method: methodCheck, approval: approvalCheck, reviewed: bool })
const bindingCheck = object({ base: text(160), key: text(80), value: integer(2147483647), evidence: id, hash: digest })
function stateCheck(input) {
  safe(input)
  if (!input || typeof input !== "object" || Array.isArray(input)) fail("Expected state object")
  if (Object.keys(input).length === 0)
    return { method: null, hash: null, approval: null, policy: false, entries: [], selection: null, binding: null }
  const s = object({
    method: nullable(methodCheck),
    hash: nullable(digest),
    approval: nullable(approvalCheck),
    policy: bool,
    entries: list(entryCheck, 24),
    selection: nullable(
      object({ kind: choice("cost", "guidance"), left: id, right: id, distribution: mix, milestone: nullable(text(120)) })
    ),
    binding: nullable(bindingCheck)
  })(input)
  if (Boolean(s.method) !== Boolean(s.hash) || (s.approval && s.approval.hash !== s.hash)) fail("Inconsistent method approval")
  for (const e of s.entries)
    if (e.run.methodHash !== e.approval.hash || e.run.approvalId !== e.approval.id || e.run.base !== e.approval.base)
      fail("Inconsistent evidence approval")
  if (new Set(s.entries.map((e) => e.run.id)).size !== s.entries.length) fail("Duplicate run identifiers")
  return s
}
function validateTarget(target, ctx) {
  const contract = ctx.core?.contracts?.[ctx.id]
  if (!contract || !Object.hasOwn(contract, target.key) || target.value < 1 || target.value > contract[target.key][2])
    fail("Choose a valid product setting")
}
const human = (ctx) => {
  if (ctx.human !== true) fail("Maintainer action required")
}
const find = (s, key) => s.entries.find((e) => e.run.id === key) ?? fail("Unknown measured run")
function approved(s, ctx) {
  if (!s.approval || s.approval.hash !== s.hash || s.approval.base !== ctx.base)
    fail("Review and approve the current method on this base first")
}
function boundRun(s, e, ctx) {
  approved(s, ctx)
  if (e.run.methodHash !== s.hash || e.run.approvalId !== s.approval.id || e.run.base !== ctx.base)
    fail("Run does not reference the current reviewed method and base")
  if (Date.parse(e.run.startedAt) < Date.parse(s.approval.at)) fail("Run predates method approval; execute it again")
}
const sum = (values) => values.reduce((a, b) => a + b, 0)
function totals(turns) {
  const keys = ["contextTokens", "inputTokens", "outputTokens", "retries", "tools"]
  return {
    ...Object.fromEntries(keys.map((k) => [k, sum(turns.map((t) => t[k]))])),
    turnElapsedMs: sum(turns.map((t) => t.elapsedMs)),
    chargeUsd: turns.some((t) => t.chargeUsd === null) ? null : sum(turns.map((t) => t.chargeUsd)),
    knownChargeUsd: sum(turns.map((t) => t.chargeUsd ?? 0)),
    unpricedTokens: sum(turns.filter((t) => t.chargeUsd === null).map((t) => t.inputTokens + t.outputTokens)),
    unpricedTurns: turns.filter((t) => t.chargeUsd === null).length
  }
}
function summary(run, distribution, milestone = null) {
  const byMode = (mode) =>
    run.samples
      .filter((s) => s.mode === mode)
      .map((s) => {
        const total = totals(s.turns.filter((t) => milestone === null || t.milestone === milestone))
        return { ...total, elapsedMs: milestone === null ? s.elapsedMs : total.turnElapsedMs }
      })
  const modes = Object.fromEntries(["cold", "warm", "mixed"].map((mode) => [mode, byMode(mode)]))
  const weighted = (key) => {
    let value = 0
    for (const mode of ["cold", "warm"]) {
      if (!distribution[mode]) continue
      if (!modes[mode].length || modes[mode].some((s) => s[key] === null)) return null
      value += ((sum(modes[mode].map((s) => s[key])) / modes[mode].length) * distribution[mode]) / 100
    }
    return value
  }
  return {
    id: run.id,
    controls: run.controls,
    measured: modes,
    modeledMix: { distribution, elapsedMs: weighted("elapsedMs"), chargeUsd: weighted("chargeUsd") },
    recorded: totals(run.samples.flatMap((s) => s.turns)),
    firstAttemptPassed: run.firstAttemptPassed,
    usabilityFailures: run.usabilityFailures
  }
}
// The size ranking loses sequence. Only compare first changes when every
// weighted sample agrees on milestone order. Returning to an earlier phase
// would mix its later turns into the score for the first occurrence.
function firstDifference(runs, distribution, differences) {
  let order
  for (const run of runs) {
    for (const sample of run.samples) {
      if (!distribution[sample.mode]) continue
      const steps = sample.turns.map((t) => t.milestone).filter((m, i, list) => m !== list[i - 1])
      if (new Set(steps).size !== steps.length) return { status: "unaligned" }
      if (order && (order.length !== steps.length || order.some((m, i) => m !== steps[i]))) return { status: "unaligned" }
      order = steps
    }
  }
  if (!order) return { status: "unmeasured" }
  const scores = new Map(differences.map((d) => [d.milestone, d.delta]))
  for (const milestone of order) {
    const delta = scores.get(milestone)
    if (delta == null) return { status: "unmeasured", milestone }
    if (delta !== 0) return { status: "changed", milestone }
  }
  return { status: "equal" }
}
function comparison(s, selection) {
  const a = find(s, selection.left).run,
    b = find(s, selection.right).run
  if (a.id === b.id) fail("Choose two different runs")
  if (!a.passed || !b.passed) fail("Comparison requires two passing runs")
  if (a.methodHash !== b.methodHash || a.methodHash !== s.hash) fail("Compare runs of the current method")
  if (a.base !== b.base) fail("Hold the revision fixed")
  const changedControls = ["model", "environment", "tools", "tasks", "unseen"].filter(
    (k) => JSON.stringify(a.controls[k]) !== JSON.stringify(b.controls[k])
  )
  if (changedControls.includes("tasks")) fail("Hold tasks fixed")
  if (selection.kind === "guidance" && (changedControls.length || !a.controls.unseen))
    fail("Guidance evaluation requires fixed model, environment, tools and unseen tasks")
  const milestones = [...new Set([...a.samples, ...b.samples].flatMap((x) => x.turns.map((t) => t.milestone)))]
  const differences = milestones
    .map((milestone) => {
      const left = summary(a, selection.distribution, milestone).modeledMix
      const right = summary(b, selection.distribution, milestone).modeledMix
      const key = s.method?.scoring ?? "chargeUsd"
      return { milestone, left, right, delta: left[key] === null || right[key] === null ? null : right[key] - left[key] }
    })
    .sort((x, y) => (y.delta === null ? -1 : Math.abs(y.delta)) - (x.delta === null ? -1 : Math.abs(x.delta)))
  if (selection.milestone !== null && !milestones.includes(selection.milestone)) fail("Unknown milestone")
  return {
    kind: selection.kind,
    changedControls,
    scoreMetric: s.method.scoring,
    left: summary(a, selection.distribution),
    right: summary(b, selection.distribution),
    differences,
    firstDifference: firstDifference([a, b], selection.distribution, differences),
    turns:
      selection.milestone === null
        ? null
        : [a, b].map((r) => ({
            id: r.id,
            samples: r.samples.map((x) => ({ mode: x.mode, turns: x.turns.filter((t) => t.milestone === selection.milestone) }))
          })),
    guidanceChanged: a.controls.guidance !== b.controls.guidance,
    unseen: a.controls.unseen,
    note: "Mixture uses measured cold/warm means; mixed samples stay separate. Milestone time sums turns; run time is wall time. Charges are source-reported."
  }
}
function eligible(s, e, ctx) {
  boundRun(s, e, ctx)
  const r = e.run
  if (!e.reviewed || !r.passed) fail("Maintainer must review passing measured evidence")
  if (r.optimizationMs > s.method.optimizationBudgetMs) fail("Optimization budget exceeded; review a new method and rerun")
  if (!r.issue?.completed || r.issue.steps.some((step) => step.simulated))
    fail("Complete a real issue without simulated steps before promotion")
  for (const mode of ["cold", "warm"])
    if (s.method.mix[mode] && !r.samples.some((sample) => sample.mode === mode)) fail("Measure every configured cold/warm mode")
  if (
    s.method.mix.cold &&
    s.method.mix.warm &&
    !r.samples.some((x) => x.mode === "mixed" && JSON.stringify(x.distribution) === JSON.stringify(s.method.mix))
  )
    fail("Measure a mixed sample with the reviewed distribution")
  const score = summary(r, s.method.mix).modeledMix[s.method.scoring]
  if (score === null) fail("Scoring measurement is missing or unpriced")
}
function commandCheck(c, extra) {
  const allowed = new Set(["op", ...extra])
  for (const k of Object.keys(c)) if (!allowed.has(k)) fail("Unknown command field: " + k)
  for (const k of extra) if (!Object.hasOwn(c, k)) fail("Missing command field: " + k)
}

export {
  fail,
  text,
  integer,
  choice,
  id,
  digest,
  date,
  safe,
  json,
  mix,
  methodCheck,
  runCheck,
  stateCheck,
  validateTarget,
  human,
  find,
  boundRun,
  totals,
  summary,
  comparison,
  eligible,
  commandCheck
}
