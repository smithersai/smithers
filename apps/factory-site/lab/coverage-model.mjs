const BAD = new Set(["__proto__", "prototype", "constructor"])
const HEX = /^[a-f0-9]{64}$/
const MAX = 256 * 1024
const ARTIFACTS = ["transcript", "timings", "flow", "report"]
const fail = (message) => {
  throw Error(message)
}
function safe(value, depth = 0) {
  if (depth > 20) fail("Data is too deeply nested")
  if (value === null || typeof value === "boolean") return
  if (typeof value === "number" && Number.isFinite(value)) return
  if (typeof value === "string") {
    if (new TextEncoder().encode(value).length > MAX) fail("JSON exceeds 256 KiB")
    return
  }
  if (Array.isArray(value)) {
    if (Object.getPrototypeOf(value) !== Array.prototype) fail("Expected a plain JSON array")
    if (value.length > 512) fail("Too many entries")
    if (Reflect.ownKeys(value).length !== value.length + 1) fail("Expected a dense JSON array")
    for (let index = 0; index < value.length; index++) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index))
      if (!descriptor || !Object.hasOwn(descriptor, "value")) fail("Expected a dense JSON array")
    }
    value.forEach((item) => safe(item, depth + 1))
    return
  }
  if (!value || typeof value !== "object" || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail("Expected JSON data")
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string" || BAD.has(key)) fail("Unsafe key")
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (!descriptor.enumerable || !Object.hasOwn(descriptor, "value")) fail("Expected plain JSON fields")
    safe(descriptor.value, depth + 1)
  }
}
function object(value, keys) {
  if (!value || Array.isArray(value) || typeof value !== "object") fail("Expected an object")
  if (Object.keys(value).some((key) => !keys.includes(key))) fail("Unknown field")
  return value
}
function text(value, label, max = 240) {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value !== value.trim() ||
    value.length > max ||
    /[\u0000-\u0008\u000b-\u001f\u007f]/.test(value)
  )
    fail("Invalid " + label)
  return value
}
function timestamp(value) {
  text(value, "time")
  if (!Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) fail("Expected an ISO timestamp")
  return value
}
function id(value) {
  text(value, "identifier", 160)
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/.test(value) || BAD.has(value)) fail("Invalid identifier")
  return value
}
function digest(value) {
  if (typeof value !== "string" || !HEX.test(value)) fail("Expected a SHA256 digest")
  return value
}
function number(value, integer = false) {
  if (typeof value !== "number" || !Number.isFinite(value) || (integer && (!Number.isSafeInteger(value) || value < 1 || value >= 1e9)))
    fail("Invalid number")
  return value
}
function list(value, max) {
  if (!Array.isArray(value) || value.length > max) fail("Invalid list")
  return value
}
function unique(values) {
  if (new Set(values).size !== values.length) fail("Duplicate entry")
}
function pins(value, label = "path") {
  list(value, 128).forEach((pin) => {
    object(pin, [label, "digest"])
    text(pin[label], label, 300)
    digest(pin.digest)
  })
  unique(value.map((pin) => pin[label]))
  return value
}
function claim(value) {
  object(value, [
    "kind",
    "workload",
    "samples",
    "users",
    "environment",
    "metric",
    "operator",
    "threshold",
    "inputs",
    "dependencies",
    "artifacts",
    "consumer",
    "task",
    "checks"
  ])
  if (!["example", "capacity", "consumer"].includes(value.kind)) fail("Invalid claim kind")
  for (const key of ["workload", "environment", "metric"]) text(value[key], key)
  number(value.samples, true)
  number(value.users, true)
  number(value.threshold)
  if (!["lte", "gte", "eq"].includes(value.operator)) fail("Invalid comparison")
  list(value.inputs, 128).forEach((path) => text(path, "input path", 300))
  if (!value.inputs.length) fail("Declare pinned inputs")
  unique(value.inputs)
  pins(value.dependencies, "name")
  list(value.artifacts, 4).forEach((kind) => {
    if (!ARTIFACTS.includes(kind)) fail("Unknown artifact kind")
  })
  unique(value.artifacts)
  if (value.kind === "consumer") {
    text(value.consumer, "consumer")
    text(value.task, "upgrade task")
    list(value.checks, 16).forEach((check) => text(check, "consumer check"))
    if (!value.checks.length || !value.artifacts.includes("report")) fail("Consumer checks and report are required")
  } else if (["consumer", "task", "checks"].some((key) => Object.hasOwn(value, key))) fail("Consumer fields require a consumer claim")
  return value
}
function cell(value) {
  object(value, ["id", "feature", "layer", "owner", "na", "claim"])
  id(value.id)
  text(value.feature, "feature")
  text(value.layer, "layer")
  if (typeof value.owner !== "string" || typeof value.na !== "string") fail("Set owner and applicability")
  if (value.na) {
    text(value.na, "not applicable reason", 1000)
    if (value.claim !== null) fail("Not applicable cells cannot claim coverage")
    if (value.owner) text(value.owner, "owner")
  } else {
    text(value.owner, "owner")
    claim(value.claim)
  }
  return value
}
function evidence(value) {
  object(value, [
    "id",
    "cell",
    "time",
    "claim",
    "tree",
    "inputs",
    "dependencies",
    "samples",
    "users",
    "observed",
    "status",
    "diagnostic",
    "artifacts",
    "attested"
  ])
  id(value.id)
  id(value.cell)
  timestamp(value.time)
  claim(value.claim)
  if (value.tree !== null) digest(value.tree)
  pins(value.inputs)
  pins(value.dependencies, "name")
  number(value.samples, true)
  number(value.users, true)
  number(value.observed)
  if (!["passed", "failed"].includes(value.status)) fail("Invalid evidence status")
  if (typeof value.diagnostic !== "string" || value.diagnostic.length > 2000) fail("Invalid diagnostic")
  if (value.status === "failed") text(value.diagnostic, "failure diagnostic", 2000)
  list(value.artifacts, 4).forEach((artifact) => {
    object(artifact, ["kind", "ref", "uploaded", "redacted"])
    if (!ARTIFACTS.includes(artifact.kind)) fail("Unknown artifact kind")
    text(artifact.ref, "artifact reference", 500)
    if (typeof artifact.uploaded !== "boolean" || typeof artifact.redacted !== "boolean") fail("Declare artifact retention and redaction")
  })
  unique(value.artifacts.map((artifact) => artifact.kind))
  if (typeof value.attested !== "boolean") fail("Invalid attestation")
  return value
}
function stateOf(input) {
  safe(input)
  if (new TextEncoder().encode(JSON.stringify(input)).length > MAX) fail("Coverage state exceeds 256 KiB")
  if (input && !Object.keys(input).length && !Array.isArray(input)) return { version: 1, policy: { required: false }, reviews: [] }
  object(input, ["version", "policy", "reviews"])
  if (input.version !== 1) fail("Unsupported coverage version")
  object(input.policy, ["required"])
  if (typeof input.policy.required !== "boolean") fail("Invalid review policy")
  list(input.reviews, 24).forEach((review) => {
    object(review, [
      "id",
      "run",
      "ticket",
      "title",
      "assumptions",
      "base",
      "output",
      "receipt",
      "commits",
      "cells",
      "evidence",
      "decision",
      "note",
      "time"
    ])
    for (const key of ["id", "run", "base"]) id(review[key])
    number(review.ticket, true)
    text(review.title, "title", 160)
    text(review.assumptions, "assumptions", 2000)
    digest(review.output)
    digest(review.receipt)
    timestamp(review.time)
    list(review.commits, 512).forEach(id)
    unique(review.commits)
    list(review.cells, 64).forEach(cell)
    unique(review.cells.map((entry) => entry.id))
    list(review.evidence, 128).forEach(evidence)
    unique(review.evidence.map((entry) => entry.id))
    if (review.evidence.some((entry) => !review.cells.some((item) => item.id === entry.cell))) fail("Evidence references a missing cell")
    if (!["pending", "approved", "returned"].includes(review.decision)) fail("Invalid decision")
    if (typeof review.note !== "string" || review.note.length > 2000) fail("Invalid review note")
  })
  unique(input.reviews.map((review) => review.id))
  return structuredClone(input)
}
function decode(value) {
  if (typeof value !== "string") return value
  if (new TextEncoder().encode(value).length > MAX) fail("JSON exceeds 256 KiB")
  try {
    return JSON.parse(value)
  } catch {
    fail("Invalid JSON")
  }
}
function human(ctx) {
  if (ctx.human !== true) fail("A maintainer must perform this action")
}
function binding(ctx, key) {
  id(key)
  const run = ctx.book.runs.find((entry) => entry.key === key)
  if (!run) fail("Candidate is missing from the current book")
  id(run.input.base)
  digest(run.output)
  digest(run.receipt)
  const index = ctx.book.accepted.indexOf(run.input.base)
  const commits =
    run.input.base === ctx.book.revision ? [] : index >= 0 ? ctx.book.accepted.slice(0, index + 1) : fail("Candidate ancestry is missing")
  return { run, commits }
}
function currentPins(run) {
  if (!Array.isArray(run.digests) || !run.digests.length) return null
  const result = []
  for (let group = 0; group < run.digests.length; group++) {
    if (!Array.isArray(run.digests[group])) return null
    for (const pin of run.digests[group]) {
      if (typeof pin.path !== "string" || !HEX.test(pin.sha)) return null
      result.push({ path: group + ":" + pin.path, digest: pin.sha })
    }
  }
  if (!result.length || new Set(result.map((pin) => pin.path)).size !== result.length) return null
  return result
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
function assessment(review, ctx) {
  let bound
  try {
    bound = binding(ctx, review.run)
  } catch (error) {
    return { ready: false, issues: [error.message], cells: [] }
  }
  const { run, commits } = bound
  const issues = []
  if (run.input.base !== ctx.core.head(ctx.book)) issues.push("Base changed; rerun affected checks and rebase the review")
  if (review.base !== run.input.base || review.output !== run.output || review.receipt !== run.receipt || !same(review.commits, commits))
    issues.push("Candidate changed; rebase the review")
  if (run.input.issue !== undefined && run.input.issue !== review.ticket) issues.push("Ticket differs from the candidate")
  if (run.after?.passed !== true) issues.push("Candidate checks failed; return to implementation")
  const inputs = currentPins(run)
  if (!inputs) issues.push("Pinned tree is unknown; regenerate candidate evidence")
  if (!review.cells.length || !review.cells.some((item) => !item.na)) issues.push("Assign at least one applicable feature and layer")
  const cells = review.cells.map((item) => {
    if (item.na) return { id: item.id, ready: true, issues: [], reused: false }
    const local = [],
      check = review.evidence.filter((entry) => entry.cell === item.id).at(-1)
    if (!check) return { id: item.id, ready: false, issues: ["Untested; attach evidence"], reused: false }
    if (!same(check.claim, item.claim)) local.push("Claim changed; rerun this cell")
    if (!check.tree || !inputs) local.push("Pinned tree unknown; no live checkout fallback")
    for (const path of item.claim.inputs) {
      const expected = inputs?.find((pin) => pin.path === path),
        actual = check.inputs.find((pin) => pin.path === path)
      if (!expected || !actual) {
        local.push("Unknown input: " + path)
        break
      }
      if (actual.digest !== expected.digest) {
        local.push("Input changed: " + path)
        break
      }
    }
    if (check.inputs.length !== item.claim.inputs.length) local.push("Evidence input scope differs")
    for (const dependency of item.claim.dependencies) {
      if (check.dependencies.find((pin) => pin.name === dependency.name)?.digest !== dependency.digest) {
        local.push("Dependency changed: " + dependency.name)
        break
      }
    }
    if (check.dependencies.length !== item.claim.dependencies.length) local.push("Dependency scope differs")
    if (check.samples < item.claim.samples || check.users < item.claim.users) local.push("Workload sample or user count is insufficient")
    const threshold = item.claim.threshold
    if (
      !(item.claim.operator === "lte"
        ? check.observed <= threshold
        : item.claim.operator === "gte"
          ? check.observed >= threshold
          : check.observed === threshold)
    )
      local.push("Acceptance threshold failed")
    if (check.status === "failed") local.push("Failed: " + check.diagnostic)
    const required = new Set([...item.claim.artifacts, ...(check.status === "failed" ? ["transcript", "timings", "flow"] : [])])
    for (const kind of required) {
      const artifact = check.artifacts.find((entry) => entry.kind === kind)
      if (!artifact?.uploaded || !artifact.redacted) local.push("Missing retained, redacted artifact: " + kind)
    }
    if (!check.attested) local.push("Maintainer must attest reported evidence")
    return { id: item.id, ready: !local.length, issues: local, reused: check.tree !== run.output }
  })
  return { ready: !issues.length && cells.every((item) => item.ready), issues, cells }
}

export {
  MAX,
  fail,
  safe,
  object,
  text,
  timestamp,
  id,
  number,
  pins,
  claim,
  cell,
  evidence,
  stateOf,
  decode,
  human,
  binding,
  currentPins,
  same,
  assessment
}
