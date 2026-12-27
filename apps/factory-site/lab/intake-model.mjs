const LIMIT = 256 * 1024
const SCHEMA = "smithers/intake/1"
const privileged = new Set(["preview", "promote", "reject", "fold", "policy", "testPolicy", "process", "replace"])
const fields = {
  author: ["reporter", "origin", "title", "key", "value", "observed"],
  import: ["json"],
  export: ["source"],
  inspect: [],
  preview: ["id"],
  promote: ["id", "reason", "issue"],
  reject: ["id", "reason"],
  fold: ["id", "into", "reason"],
  confirm: ["id", "source", "note"],
  policy: ["protect", "autoReplies", "retries"],
  testPolicy: ["scenario"],
  process: ["id"],
  replace: ["from", "to", "reason"]
}
const fail = (message) => {
  throw Error(message)
}
function clean(value, depth = 0, seen = new Set(), budget = { nodes: 0, bytes: 0 }) {
  if (++budget.nodes > 12000) fail("Too much JSON data")
  if (depth > 16) fail("Data is too deeply nested")
  if (value === null || typeof value === "boolean") return value
  if (typeof value === "string") {
    budget.bytes += byteSize(value)
    if (budget.bytes > LIMIT) fail("Text is too large")
    return value
  }
  if (typeof value === "number" && Number.isFinite(value)) return value
  if (!value || typeof value !== "object" || seen.has(value)) fail("Expected JSON data")
  const proto = Object.getPrototypeOf(value)
  if (!Array.isArray(value) && proto !== Object.prototype && proto !== null) fail("Expected a plain object")
  seen.add(value)
  const result = Array.isArray(value) ? [] : {}
  if (Reflect.ownKeys(value).length > 2048) fail("Too many fields")
  if (Array.isArray(value) && Reflect.ownKeys(value).length !== value.length + 1) fail("Sparse array")
  for (const key of Reflect.ownKeys(value)) {
    if (Array.isArray(value) && key === "length") continue
    if (typeof key !== "string" || ["__proto__", "constructor", "prototype"].includes(key)) fail("Unsafe field")
    if (Array.isArray(value) && !/^(0|[1-9]\d*)$/.test(key)) fail("Invalid array field")
    const d = Object.getOwnPropertyDescriptor(value, key)
    if (!Object.hasOwn(d, "value") || !d.enumerable) fail("Expected JSON fields")
    budget.bytes += key.length
    if (budget.bytes > LIMIT) fail("JSON data is too large")
    result[key] = clean(d.value, depth + 1, seen, budget)
  }
  seen.delete(value)
  if (Array.isArray(value) && result.length !== value.length) fail("Sparse array")
  return result
}
function object(value, required, optional = []) {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("Expected an object")
  if (required.some((k) => !Object.hasOwn(value, k)) || Object.keys(value).some((k) => ![...required, ...optional].includes(k)))
    fail("Missing or unknown fields")
}
function text(value, max, label, empty = false) {
  if (
    typeof value !== "string" ||
    value.length > max ||
    (!empty && !value.trim()) ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)
  )
    fail("Invalid " + label)
  return value.trim()
}
function number(value, max, min = 1) {
  if (typeof value === "string" && /^(0|[1-9]\d*)$/.test(value)) value = Number(value)
  if (!Number.isSafeInteger(value) || value < min || value > max) fail("Invalid integer")
  return value
}
function bool(value) {
  if (value === true || value === "true") return true
  if (value === false || value === "false") return false
  return fail("Choose true or false")
}
function contract(ctx, key, value) {
  const rules = ctx.core.contracts[ctx.id]
  if (typeof key !== "string" || !Object.hasOwn(rules, key)) fail("Unknown rule")
  return number(value, rules[key][2])
}
function suggestion(raw, ctx) {
  object(raw, ["schema", "product", "revision", "reporter", "origin", "title", "example"])
  if (raw.schema !== SCHEMA || raw.product !== ctx.id || raw.revision !== ctx.book.revision)
    fail("Wrong suggestion format, product or revision")
  object(raw.example, ["key", "value", "observed"])
  if (typeof raw.example.value !== "number") fail("Suggestion value must be a JSON integer")
  const origin = text(raw.origin, 500, "origin")
  if (!/^https:\/\//i.test(origin)) fail("Origin must be an HTTPS URL")
  let url
  try {
    url = new URL(origin)
  } catch {
    fail("Invalid origin URL")
  }
  if (!url.hostname || url.username || url.password) fail("Invalid origin URL")
  return {
    schema: SCHEMA,
    product: ctx.id,
    revision: ctx.book.revision,
    reporter: text(raw.reporter, 100, "reporter"),
    origin,
    title: text(raw.title, 160, "title"),
    example: {
      key: raw.example.key,
      value: contract(ctx, raw.example.key, raw.example.value),
      observed: text(raw.example.observed, 4000, "observation", true)
    }
  }
}
const empty = () => ({
  version: 1,
  reports: [],
  cases: [],
  sources: [],
  fixtures: [],
  replacements: [],
  policy: { protect: false, autoReplies: false, retries: 2 },
  tests: { incomplete: false, unavailable: false }
})
const id = (value) => text(value, 100, "identifier")
const digest = (value) => {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) fail("Invalid digest")
  return value
}
function array(value, max = 64) {
  if (!Array.isArray(value) || value.length > max) fail("Collection limit exceeded")
  return value
}
function refs(value, pool) {
  array(value)
  if (!value.length || new Set(value).size !== value.length || value.some((k) => !pool.some((x) => x.id === k))) fail("Invalid references")
}
function measurements(groups) {
  array(groups, 4)
  for (const group of groups)
    for (const row of array(group, 64)) {
      array(row, 3)
      if (row.length !== 3) fail("Invalid contract comparison")
      text(row[0], 200, "check name")
      for (const value of row.slice(1)) {
        if (value !== null && !["string", "number", "boolean"].includes(typeof value)) fail("Invalid check value")
        if (typeof value === "string") text(value, 2000, "check value", true)
      }
    }
  return groups
}
function stateOf(input, ctx) {
  const s = clean(input)
  if (byteSize(JSON.stringify(s)) > LIMIT) fail("State exceeds 256 KiB")
  object(s, [], ["version", "reports", "cases", "sources", "fixtures", "replacements", "policy", "tests"])
  if (!Object.keys(s).length) return empty()
  object(s, Object.keys(empty()))
  if (s.version !== 1) fail("Unknown intake state version")
  for (const key of ["reports", "cases", "sources", "fixtures", "replacements"]) array(s[key])
  for (const key of ["reports", "cases", "sources", "fixtures"]) {
    for (const row of s[key]) id(row.id)
    if (new Set(s[key].map((x) => x.id)).size !== s[key].length) fail("Duplicate identifier")
  }
  object(s.policy, ["protect", "autoReplies", "retries"])
  if (typeof s.policy.protect !== "boolean" || typeof s.policy.autoReplies !== "boolean") fail("Invalid policy")
  if (typeof s.policy.retries !== "number") fail("Invalid retry budget")
  number(s.policy.retries, 3, 0)
  object(s.tests, ["incomplete", "unavailable"])
  if (Object.values(s.tests).some((v) => typeof v !== "boolean") || (s.policy.autoReplies && (!s.tests.incomplete || !s.tests.unavailable)))
    fail("Response policy tests are required")
  for (const c of s.cases) {
    object(c, ["id", "key", "value", "observed"])
    if (typeof c.value !== "number") fail("Invalid example integer")
    digest(c.id)
    contract(ctx, c.key, c.value)
    text(c.observed, 4000, "observation", true)
  }
  for (const src of s.sources) {
    object(src, ["id", "caseId", "reporter", "origin", "title"])
    digest(src.id)
    const c = s.cases.find((c) => c.id === src.caseId)
    if (!c) fail("Unknown source example")
    suggestion(
      {
        schema: SCHEMA,
        product: ctx.id,
        revision: ctx.book.revision,
        reporter: src.reporter,
        origin: src.origin,
        title: src.title,
        example: { key: c.key, value: c.value, observed: c.observed }
      },
      ctx
    )
  }
  for (const r of s.reports) {
    object(r, ["id", "caseIds", "sourceIds", "status", "target", "decisions", "preview", "confirmations", "questioned", "worker"])
    refs(r.caseIds, s.cases)
    refs(r.sourceIds, s.sources)
    if (r.sourceIds.some((k) => !r.caseIds.includes(s.sources.find((x) => x.id === k).caseId))) fail("Source lost its example")
    if (!["pending", "promoted", "rejected", "folded"].includes(r.status)) fail("Invalid request status")
    text(r.target, 100, "fold target", true)
    if (r.status === "folded" && (!s.reports.some((x) => x.id === r.target) || r.target === r.id)) fail("Invalid fold target")
    array(r.decisions, 32)
    for (const d of r.decisions) {
      object(d, ["action", "reason", "at"])
      if (!["promote", "fold", "reject"].includes(d.action)) fail("Invalid decision")
      text(d.reason, 240, "reason")
      text(d.at, 40, "time")
    }
    if (r.status !== "pending" && r.decisions.at(-1)?.action !== { promoted: "promote", rejected: "reject", folded: "fold" }[r.status])
      fail("Missing maintainer decision")
    object(r.worker, ["attempts", "base", "error", "escalated"])
    if (typeof r.worker.attempts !== "number") fail("Invalid attempt count")
    number(r.worker.attempts, 4, 0)
    text(r.worker.base, 100, "base", true)
    text(r.worker.error, 500, "failure", true)
    if (typeof r.worker.escalated !== "boolean") fail("Invalid worker state")
    array(r.questioned)
    if (r.questioned.some((k) => !r.sourceIds.includes(k)) || new Set(r.questioned).size !== r.questioned.length)
      fail("Invalid question recipient")
    array(r.confirmations, 16)
    for (const c of r.confirmations) {
      object(c, ["source", "run", "note", "at"])
      if (!r.sourceIds.includes(c.source)) fail("Unknown confirmation source")
      digest(c.run)
      text(c.note, 500, "confirmation")
      text(c.at, 40, "time")
    }
    if (r.preview !== null) {
      object(r.preview, ["base", "key", "output", "receipt", "passed", "checks", "before"])
      text(r.preview.base, 100, "base")
      digest(r.preview.key)
      digest(r.preview.output)
      digest(r.preview.receipt)
      if (typeof r.preview.passed !== "boolean") fail("Invalid preview")
      measurements(r.preview.checks)
      measurements(r.preview.before)
    }
    const examples = r.caseIds.map((k) => s.cases.find((c) => c.id === k))
    if (examples.some((c) => c.key !== examples[0].key || c.value !== examples[0].value))
      fail("Folded examples must propose the same rule value")
  }
  for (const f of s.fixtures) {
    object(f, ["id", "report", "caseIds", "sourceIds", "key", "value", "run", "base", "output", "checks", "before"])
    if (typeof f.value !== "number") fail("Invalid fixture integer")
    refs(f.caseIds, s.cases)
    refs(f.sourceIds, s.sources)
    contract(ctx, f.key, f.value)
    if (
      !s.reports.some((r) => r.id === f.report) ||
      f.sourceIds.some((k) => !f.caseIds.includes(s.sources.find((x) => x.id === k).caseId)) ||
      f.caseIds.some((k) => {
        const c = s.cases.find((x) => x.id === k)
        return c.key !== f.key || c.value !== f.value
      })
    )
      fail("Invalid fixture attribution")
    digest(f.run)
    digest(f.output)
    text(f.base, 100, "base")
    measurements(f.checks)
    measurements(f.before)
  }
  for (const r of s.replacements) {
    object(r, ["from", "to", "reason", "at"])
    const from = s.fixtures.find((f) => f.id === r.from),
      to = s.fixtures.find((f) => f.id === r.to)
    if (!from || !to || from.key !== to.key || from.id === to.id) fail("Invalid replacement")
    text(r.reason, 240, "replacement reason")
    text(r.at, 40, "time")
  }
  if (new Set(s.replacements.map((x) => x.from)).size !== s.replacements.length) fail("Example already replaced")
  for (const r of s.replacements) {
    const seen = new Set([r.from])
    let next = r.to
    while (next) {
      if (seen.has(next)) fail("Replacement cycle")
      seen.add(next)
      next = s.replacements.find((x) => x.from === next)?.to
    }
  }
  return s
}
function report(s, key) {
  const r = s.reports.find((r) => r.id === id(key))
  if (!r) fail("Unknown request")
  return r
}
function active(r) {
  if (["folded", "rejected"].includes(r.status)) fail("Choose an open or promoted request")
}
const casesFor = (s, r) => r.caseIds.map((k) => s.cases.find((c) => c.id === k))
const worker = () => ({ attempts: 0, base: "", error: "", escalated: false })
const decision = (reason, ctx) => ({ reason: text(reason, 240, "decision reason"), at: text(ctx.now, 40, "time") })
function intent(s, r, ctx, reason) {
  const c = casesFor(s, r)[0]
  return { op: "change", base: ctx.base, key: c.key, value: c.value, reason }
}
function response(evidence, available, attempts, retries, questioned = false) {
  if (!evidence) return questioned ? "already-questioned" : "question"
  if (available) return "preview"
  return attempts <= retries ? "retry" : "escalate"
}
async function preview(s, r, ctx) {
  if (!casesFor(s, r).some((c) => c.observed)) fail("Import a complete example and fold it into this request before preview")
  const input = intent(s, r, ctx, "Intake preview: " + r.id)
  ctx.core.preview(ctx.book, input)
  if (r.worker.base !== ctx.base) r.worker = { ...worker(), base: ctx.base }
  if (r.worker.escalated || r.worker.attempts > s.policy.retries)
    fail("Retry budget exhausted; escalate internally or preview on a new base")
  r.preview = null
  try {
    const run = await ctx.core.verify(ctx.book, input, "intake-preview")
    const evidence = {
      base: ctx.base,
      key: digest(run.key),
      output: digest(run.output),
      receipt: digest(run.receipt),
      passed: run.after.passed,
      checks: measurements(clean(run.after.checks)),
      before: measurements(clean(run.before.checks))
    }
    if (typeof evidence.passed !== "boolean") fail("Invalid verification result")
    r.preview = evidence
    r.worker = { ...worker(), base: ctx.base }
    return { outcome: "preview", evidence, checks: evidence.checks, before: evidence.before }
  } catch (error) {
    r.preview = null
    r.worker.attempts++
    r.worker.error =
      String(error?.message ?? error)
        .replace(/[\u0000-\u001f\u007f]/g, " ")
        .slice(0, 500) || "Verification unavailable"
    r.worker.escalated = response(true, false, r.worker.attempts, s.policy.retries) === "escalate"
    return {
      outcome: r.worker.escalated ? "escalate" : "retry",
      attempts: r.worker.attempts,
      error: r.worker.error,
      audience: "maintainers"
    }
  }
}

export {
  LIMIT,
  SCHEMA,
  privileged,
  fields,
  fail,
  clean,
  object,
  text,
  number,
  bool,
  contract,
  suggestion,
  id,
  digest,
  stateOf,
  report,
  active,
  casesFor,
  worker,
  decision,
  response,
  preview
}

export function byteSize(value) {
  return new TextEncoder().encode(value).length
}
