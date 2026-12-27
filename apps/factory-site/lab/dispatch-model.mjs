const LIMIT = 64
const forbidden = new Set(["__proto__", "prototype", "constructor"])
const statuses = ["queued", "running", "verified", "failed", "stale", "done"]
const operations = {
  enqueue: ["title", "key", "value", "reason", "issue", "deps", "effect", "compensation"],
  pause: [],
  release: [],
  start: ["id"],
  checkpoint: ["id", "token"],
  recover: [],
  review: ["id", "decision"],
  replay: ["id"],
  plan: [],
  propose: ["id"],
  sync: [],
  authorizeEffect: ["id"],
  beginEffect: ["id"],
  reconcileEffect: ["id", "outcome", "receipt"],
  compensate: ["id", "receipt"],
  resolveProposal: ["id"],
  export: []
}
function need(ok, message) {
  if (!ok) throw Error(message)
}
function text(value, max = 240, empty = false) {
  need(
    typeof value === "string" && value.length <= max && (empty || value.trim().length > 0) && !/[\u0000-\u001f\u007f]/u.test(value),
    "Invalid text"
  )
  return value
}
function integer(value, max) {
  if (typeof value === "string" && /^[1-9]\d*$/.test(value)) value = Number(value)
  need(Number.isSafeInteger(value) && value > 0 && value <= max, "Invalid positive integer")
  return value
}
function object(value, allowed, required = allowed) {
  need(value && typeof value === "object" && !Array.isArray(value), "Expected an object")
  need(Object.keys(value).every((k) => allowed.includes(k)) && required.every((k) => Object.hasOwn(value, k)), "Unknown or missing field")
}
function safe(value) {
  let nodes = 0
  const seen = new Set()
  function walk(v, depth) {
    need(++nodes <= 20000 && depth <= 16, "Data is too complex")
    if (v === null || typeof v === "boolean") return
    if (typeof v === "string") {
      need(v.length <= 262144, "Text is too large")
      return
    }
    if (typeof v === "number") {
      need(Number.isFinite(v), "Invalid number")
      return
    }
    need(typeof v === "object" && !seen.has(v), "Expected JSON data")
    seen.add(v)
    need(Array.isArray(v) || [Object.prototype, null].includes(Object.getPrototypeOf(v)), "Expected plain data")
    need(
      Reflect.ownKeys(v).every((k) => typeof k === "string" && !forbidden.has(k)),
      "Unsafe key"
    )
    for (const [key, d] of Object.entries(Object.getOwnPropertyDescriptors(v))) {
      need(Object.hasOwn(d, "value") && (d.enumerable || (Array.isArray(v) && key === "length")), "Expected plain fields")
      if (key !== "length" || !Array.isArray(v)) walk(d.value, depth + 1)
    }
    if (Array.isArray(v))
      need(v.length <= 1024 && Object.keys(v).length === v.length && Object.keys(v).every((k, i) => k === String(i)), "Invalid array")
    seen.delete(v)
  }
  walk(value, 0)
  need(new TextEncoder().encode(JSON.stringify(value)).length <= 262144, "State exceeds 256 KiB")
}
function contract(ctx, key, value) {
  text(key, 80)
  need(!forbidden.has(key) && Object.hasOwn(ctx.core.contracts[ctx.id], key), "Unknown contract")
  return integer(value, ctx.core.contracts[ctx.id][key][2])
}
function intent(value, ctx) {
  object(value, ["key", "value", "reason", "issue"], ["key", "value", "reason"])
  need(typeof value.value === "number", "Invalid contract value")
  contract(ctx, value.key, value.value)
  text(value.reason)
  if (Object.hasOwn(value, "issue")) {
    need(typeof value.issue === "number", "Invalid issue")
    integer(value.issue, 999999999)
  }
}
function stateOf(input, ctx) {
  safe(input)
  object(input, ["version", "paused", "hold", "jobs"], [])
  if (!Object.keys(input).length) return { version: 1, paused: false, hold: "", jobs: [] }
  object(input, ["version", "paused", "hold", "jobs"])
  need(input.version === 1 && typeof input.paused === "boolean", "Unsupported queue state")
  text(input.hold, 240, true)
  need(Array.isArray(input.jobs) && input.jobs.length <= LIMIT, "Queue limit is 64 jobs")
  const ids = new Set()
  for (const j of input.jobs) {
    object(j, [
      "id",
      "title",
      "intent",
      "deps",
      "status",
      "base",
      "token",
      "checkpoint",
      "error",
      "review",
      "evidence",
      "candidate",
      "effect"
    ])
    text(j.id, 80)
    need(/^[a-zA-Z0-9_-]{1,80}$/.test(j.id) && !ids.has(j.id), "Invalid or duplicate job ID")
    text(j.title, 120)
    intent(j.intent, ctx)
    need(Array.isArray(j.deps) && j.deps.length <= 8, "Choose up to eight providers")
    const deps = new Set()
    for (const d of j.deps) {
      object(d, ["id", "key", "value"], ["id"])
      need(ids.has(d.id) && !deps.has(d.id), "Providers must be unique earlier jobs")
      deps.add(d.id)
      need(Object.hasOwn(d, "key") === Object.hasOwn(d, "value"), "Provider test needs key and value")
      if (Object.hasOwn(d, "key")) {
        need(typeof d.value === "number", "Invalid provider value")
        contract(ctx, d.key, d.value)
      }
    }
    ids.add(j.id)
    need(statuses.includes(j.status) && ["pending", "approved", "rejected"].includes(j.review), "Invalid job status")
    for (const k of ["base", "token", "checkpoint", "error"]) text(j[k], k === "error" ? 240 : 160, true)
    need((j.status === "running") === Boolean(j.token), "Invalid worker claim")
    if (j.evidence !== null) {
      object(j.evidence, ["base", "key", "output", "receipt", "settings"])
      for (const k of ["base", "key", "output", "receipt"]) text(j.evidence[k], 160)
      object(j.evidence.settings, Object.keys(ctx.core.contracts[ctx.id]))
      for (const [key, value] of Object.entries(j.evidence.settings)) {
        need(typeof value === "number", "Invalid setting")
        contract(ctx, key, value)
      }
    }
    need(!["verified", "done"].includes(j.status) || j.evidence !== null, "Missing verification checkpoint")
    if (j.candidate !== null) {
      object(j.candidate, ["status", "base", "key", "receipt"])
      need(["uncertain", "recorded", "accepted"].includes(j.candidate.status), "Invalid proposal status")
      for (const k of ["base", "key", "receipt"]) text(j.candidate[k], 160, k !== "base")
      need(j.candidate.status === "uncertain" || Boolean(j.candidate.key && j.candidate.receipt), "Missing proposal receipt")
    }
    if (j.effect !== null) {
      object(j.effect, ["intent", "compensation", "status", "receipt", "compensationReceipt", "attempts", "approval"])
      text(j.effect.intent)
      text(j.effect.compensation, 240, true)
      if (j.effect.approval !== null) {
        object(j.effect.approval, ["base", "at"])
        text(j.effect.approval.base, 160)
        text(j.effect.approval.at, 40)
        need(
          /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(j.effect.approval.at) &&
            Number.isFinite(Date.parse(j.effect.approval.at)) &&
            new Date(j.effect.approval.at).toISOString().replace(".000Z", "Z") === j.effect.approval.at.replace(".000Z", "Z"),
          "Invalid approval time"
        )
      }
      need(j.effect.status === "planned" || j.effect.approval !== null, "Missing effect approval")
      need(["planned", "approved", "uncertain", "committed", "compensated"].includes(j.effect.status), "Invalid effect status")
      text(j.effect.receipt, 240, true)
      text(j.effect.compensationReceipt, 240, true)
      need(Number.isSafeInteger(j.effect.attempts) && j.effect.attempts >= 0 && j.effect.attempts <= 16, "Invalid effect attempts")
      need(!["committed", "compensated"].includes(j.effect.status) || Boolean(j.effect.receipt), "Missing external receipt")
      need(
        j.effect.status !== "compensated" || Boolean(j.effect.compensation && j.effect.compensationReceipt),
        "Missing compensation receipt"
      )
    }
  }
  return JSON.parse(JSON.stringify(input))
}
function human(ctx) {
  need(ctx.human === true, "A maintainer must perform this action")
}
function accepted(j, ctx) {
  return Boolean(j.candidate?.key && ctx.book.accepted.includes(j.candidate.key))
}
function providerBlock(s, j, ctx, promotion) {
  for (const d of j.deps) {
    const p = s.jobs.find((p) => p.id === d.id)
    if (p.review === "rejected" || ["stale", "failed"].includes(p.status)) return "Repair provider: " + p.title
    if (promotion && (!accepted(p, ctx) || p.review !== "approved")) return "Accept provider review and proposal: " + p.title
    if (!accepted(p, ctx) && (!p.evidence || p.evidence.base !== ctx.base)) return "Verify provider: " + p.title
    if (d.key) {
      const settings = accepted(p, ctx) ? ctx.core.settings(ctx.id, ctx.core.current(ctx.book)) : p.evidence.settings
      if (settings[d.key] !== d.value) return "Provider test failed: " + d.key + " must equal " + d.value
    }
  }
  return ""
}
function ready(s, j, ctx) {
  need(j.status === "verified" && j.evidence?.base === ctx.base, "Verify this job on the current base first")
  need(j.review === "approved", "Resolve this job’s review first")
  need(!providerBlock(s, j, ctx, true), providerBlock(s, j, ctx, true))
}
function matches(j, run, base) {
  return (
    run?.input?.op === "change" && run.input.base === base && ["key", "value", "reason", "issue"].every((k) => run.input[k] === j.intent[k])
  )
}
function reconcile(s, ctx) {
  for (const j of s.jobs)
    if (j.candidate) {
      const run = ctx.book.runs.find((r) => matches(j, r, j.candidate.base))
      if (run) {
        j.candidate = {
          status: ctx.book.accepted.includes(run.key) ? "accepted" : "recorded",
          base: j.candidate.base,
          key: run.key,
          receipt: run.receipt
        }
        if (j.candidate.status === "accepted" && j.status === "verified" && j.review === "approved") j.status = "done"
      } else if (j.candidate.status !== "uncertain") j.candidate.status = "uncertain"
    }
}
function invalidate(s, id) {
  const stale = new Set([id])
  for (const j of s.jobs)
    if (j.deps.some((d) => stale.has(d.id))) {
      stale.add(j.id)
      j.status = "stale"
      j.token = ""
      j.error = "Provider review rejected. Repair and replay."
    }
}
function plan(s, ctx) {
  return s.jobs.map((j) => ({
    id: j.id,
    title: j.title,
    checkpoint: j.checkpoint,
    review: j.review,
    steps: [
      {
        step: "Verification",
        status: providerBlock(s, j, ctx, false)
          ? "blocked"
          : j.evidence?.base === ctx.base && !["stale", "failed"].includes(j.status)
            ? "reused"
            : s.paused && j.status !== "running"
              ? "blocked"
              : "recomputed"
      },
      { step: "Review", status: j.review === "approved" ? "reused" : "blocked" },
      { step: "Workshop proposal", status: accepted(j, ctx) ? "reused" : j.candidate ? "blocked" : "recomputed" },
      ...(j.effect
        ? [
            {
              step: j.effect.intent,
              status: ["committed", "compensated"].includes(j.effect.status) ? "externally committed" : "blocked",
              compensation: j.effect.compensation,
              receipt: j.effect.receipt
            }
          ]
        : [])
    ],
    blocker: providerBlock(s, j, ctx, true)
  }))
}
async function verify(ctx, proposal) {
  // Exclude unaccepted candidates so a release/proposal check cannot reuse saved flags.
  const book = { ...ctx.book, runs: ctx.book.runs.filter((r) => ctx.book.accepted.includes(r.key)) }
  const run = await ctx.core.verify(book, { base: ctx.base, op: "change", ...proposal }, "dispatch")
  need(run?.after?.passed === true && matches({ intent: proposal }, run, ctx.base), "Required checks failed")
  for (const key of ["key", "output", "receipt"]) text(run[key], 160)
  const settings = ctx.core.settings(ctx.id, run.stack)
  return { base: ctx.base, key: run.key, output: run.output, receipt: run.receipt, settings }
}
function failure(error) {
  return (
    String(error?.message || error)
      .replace(/[\u0000-\u001f\u007f]/gu, " ")
      .slice(0, 240) || "Verification failed"
  )
}

export {
  LIMIT,
  operations,
  need,
  text,
  integer,
  object,
  safe,
  contract,
  intent,
  stateOf,
  human,
  accepted,
  providerBlock,
  ready,
  matches,
  reconcile,
  invalidate,
  plan,
  verify,
  failure
}
