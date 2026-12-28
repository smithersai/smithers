import { updates } from "./attention.mjs"
import {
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
} from "./dispatch-model.mjs"

export async function apply(input, command, ctx) {
  const s = stateOf(input, ctx)
  safe(command)
  need(command && typeof command.op === "string" && Object.hasOwn(operations, command.op), "Unknown dispatch operation")
  object(command, ["op", ...operations[command.op]], ["op"])
  text(ctx.base, 160)
  for (const k of ["id", "token", "title", "key", "reason", "effect", "compensation", "receipt", "decision", "outcome"]) {
    if (Object.hasOwn(command, k)) text(command[k], k === "title" ? 120 : 240, ["effect", "compensation", "receipt"].includes(k))
  }
  let message = "Queue updated",
    result,
    proposal,
    download
  const job = () => {
    text(command.id, 80)
    const j = s.jobs.find((j) => j.id === command.id)
    need(j, "Unknown job")
    return j
  }
  reconcile(s, ctx)
  switch (command.op) {
    case "enqueue": {
      need(s.jobs.length < LIMIT, "Queue is full. Export it and start a separate workshop.")
      text(ctx.uid, 80)
      need(!s.jobs.some((j) => j.id === ctx.uid), "Duplicate action ID")
      const p = { key: text(command.key, 80), value: contract(ctx, command.key, command.value), reason: text(command.reason).trim() }
      if (command.issue !== undefined && command.issue !== "") p.issue = integer(command.issue, 999999999)
      let deps = Object.hasOwn(command, "deps") ? command.deps : []
      if (typeof deps === "string") {
        text(deps, 4096, true)
        deps = deps.trim() ? JSON.parse(deps) : []
      }
      safe(deps)
      need(Array.isArray(deps), "Providers must be a JSON array")
      deps = deps.map((d) => (typeof d === "string" ? { id: d } : d))
      const effect = command.effect
        ? {
            intent: text(command.effect),
            compensation: text(command.compensation ?? "", 240, true),
            status: "planned",
            receipt: "",
            compensationReceipt: "",
            attempts: 0,
            approval: null
          }
        : null
      need(effect || !command.compensation, "A compensation needs an effect")
      s.jobs.push({
        id: ctx.uid,
        title: text(command.title, 120),
        intent: p,
        deps,
        status: "queued",
        base: "",
        token: "",
        checkpoint: "Queued",
        error: "",
        review: "pending",
        evidence: null,
        candidate: null,
        effect
      })
      result = { id: ctx.uid }
      message = "Job queued"
      break
    }
    case "pause":
      human(ctx)
      s.paused = true
      s.hold = "Finish active work; repair the base before release"
      message = "Queued jobs parked. Active workers may finish."
      break
    case "release": {
      human(ctx)
      need(!s.jobs.some((job) => job.status === "running"), "Wait for active jobs or recover interrupted claims first.")
      const values = ctx.core.settings(ctx.id, ctx.core.current(ctx.book))
      const key = Object.hasOwn(values, "ceiling") ? "ceiling" : Object.keys(values)[0]
      await verify(ctx, { key, value: values[key], reason: "Dispatch release: check current base" })
      s.paused = false
      s.hold = ""
      message = "Base checks passed. Queued jobs may start."
      break
    }
    case "start": {
      need(!s.paused, "Queue is paused. A maintainer must check and release the base.")
      const j = command.id ? job() : s.jobs.find((j) => j.status === "queued" && !providerBlock(s, j, ctx, false))
      need(j && j.status === "queued", "No eligible queued job")
      need(!providerBlock(s, j, ctx, false), providerBlock(s, j, ctx, false))
      text(ctx.uid, 80)
      j.status = "running"
      j.token = ctx.uid
      j.base = ctx.base
      j.error = ""
      result = { id: j.id, token: j.token, base: j.base }
      message = "Worker claimed job"
      break
    }
    case "checkpoint": {
      const j = job()
      need(j.status === "running" && command.token === j.token, "Worker claim is missing or expired")
      need(j.base === ctx.base, "Base changed. Recover and replay this computation.")
      try {
        j.evidence = await verify(ctx, j.intent)
        j.status = "verified"
        j.checkpoint = "Verification completed"
        j.error = ""
        message = "Checks passed. Review is waiting."
      } catch (error) {
        j.status = "failed"
        j.error = failure(error)
        s.paused = true
        s.hold = "Repair failed checks and release the base"
        message = "Checks failed. Queue paused."
      }
      j.token = ""
      result = { id: j.id, status: j.status, error: j.error }
      break
    }
    case "recover": {
      human(ctx)
      const resumed = []
      for (const j of s.jobs)
        if (j.status === "running") {
          j.status = "queued"
          j.token = ""
          resumed.push(j.id)
        }
      result = {
        resumed,
        waitingReviews: s.jobs.filter((j) => j.review === "pending").map((j) => j.id),
        uncertainEffects: s.jobs.filter((j) => j.effect?.status === "uncertain").map((j) => j.id)
      }
      message = "Interrupted computations queued. Reviews and effects retained."
      break
    }
    case "review": {
      human(ctx)
      const j = job()
      need(["approved", "rejected"].includes(command.decision), "Choose approved or rejected")
      need(
        j.evidence && (command.decision === "rejected" || (j.status === "verified" && j.evidence.base === ctx.base)),
        "Verify on the current base before approval"
      )
      j.review = command.decision
      if (j.review === "rejected") {
        invalidate(s, j.id)
        s.paused = true
        s.hold = "Repair rejected work before release"
      }
      j.checkpoint = "Review " + j.review
      message = "Review recorded"
      break
    }
    case "replay": {
      human(ctx)
      const j = job()
      need(j.status !== "running", "Recover an interrupted worker first")
      need(
        j.effect?.status !== "uncertain" && j.candidate?.status !== "uncertain",
        "Reconcile uncertain effects and proposals before replay"
      )
      j.status = "queued"
      j.evidence = null
      j.review = "pending"
      j.error = ""
      message = "Computation queued. Recorded effects remain intact."
      break
    }
    case "plan":
      result = plan(s, ctx)
      message = "Replay plan ready"
      break
    case "propose": {
      human(ctx)
      const j = job()
      ready(s, j, ctx)
      need(
        !j.candidate || (j.candidate.status === "recorded" && j.candidate.base !== ctx.base),
        "Proposal already attempted. Sync its receipt; do not submit twice."
      )
      need(!j.effect || j.effect.status === "committed", "Resolve the external effect before promotion")
      j.evidence = await verify(ctx, j.intent)
      j.candidate = { status: "uncertain", base: ctx.base, key: "", receipt: "" }
      proposal = { ...j.intent }
      message = "Proposal requested. Sync to recover its receipt."
      break
    }
    case "resolveProposal": {
      human(ctx)
      const j = job()
      need(j.candidate?.status === "uncertain", "Sync the existing proposal receipt instead")
      need(!ctx.book.runs.some((r) => matches(j, r, j.candidate.base)), "Proposal exists. Sync its receipt.")
      j.candidate = null
      message = "Maintainer confirmed missing proposal. Submission may be retried."
      break
    }
    case "sync":
      result = s.jobs.map((j) => ({ id: j.id, proposal: j.candidate, review: j.review }))
      message = "Proposal receipts reconciled with this branch"
      break
    case "authorizeEffect": {
      human(ctx)
      const j = job()
      ready(s, j, ctx)
      need(j.effect && ["planned", "approved"].includes(j.effect.status), "Choose a planned or retryable effect")
      j.effect.approval = { base: ctx.base, at: ctx.now }
      j.effect.status = "approved"
      message = "Effect approved. No external action was performed."
      break
    }
    case "beginEffect": {
      human(ctx)
      const j = job()
      ready(s, j, ctx)
      need(
        j.effect?.status === "approved" && j.effect.approval?.base === ctx.base && j.effect.attempts < 16,
        "Approve or reconcile the effect first; at most 16 attempts"
      )
      j.effect.status = "uncertain"
      j.effect.attempts++
      result = { idempotencyKey: j.id, intent: j.effect.intent, attempt: j.effect.attempts }
      message = "Intent saved. Perform externally, then reconcile the receipt."
      break
    }
    case "reconcileEffect": {
      human(ctx)
      const j = job()
      need(j.effect?.status === "uncertain", "No uncertain effect")
      need(["receipt", "absent"].includes(command.outcome), "Choose receipt or confirmed absent")
      if (command.outcome === "receipt") {
        j.effect.receipt = text(command.receipt)
        j.effect.status = "committed"
      } else {
        need(!command.receipt, "Absence cannot have a receipt")
        j.effect.status = "approved"
      }
      message = "External outcome recorded from maintainer evidence"
      break
    }
    case "compensate": {
      human(ctx)
      const j = job()
      need(j.effect?.status === "committed" && j.effect.compensation, "No supported compensation")
      j.effect.compensationReceipt = text(command.receipt)
      j.effect.status = "compensated"
      message = "Compensation receipt recorded. No external action was performed."
      break
    }
    case "export":
      download = { name: "dispatch.json", text: JSON.stringify(s, null, 2) }
      message = "Queue snapshot ready"
      break
  }
  stateOf(s, ctx)
  const response = { state: s, message }
  if (result !== undefined) response.result = result
  if (proposal) response.proposal = proposal
  if (download) response.download = download
  safe(response.state)
  return response
}

export function guard(input, run, ctx) {
  const s = stateOf(input, ctx)
  for (const j of s.jobs)
    if (
      (j.candidate && matches(j, run, j.candidate.base)) ||
      (j.evidence && j.evidence.output === run?.output && (!accepted(j, ctx) || j.review !== "approved" || j.status === "stale"))
    ) {
      need(!updates(ctx.book).some((u) => u.job === j.id), "Ruling changed. Replay and review the affected job.")
      need(j.review === "approved", "Dispatch review is unresolved. Review this job before approval.")
      need(
        j.evidence?.base === ctx.base && !["stale", "failed", "queued", "running"].includes(j.status),
        "Dispatch computation is stale. Replay and review on this base."
      )
      need(!providerBlock(s, j, ctx, true), providerBlock(s, j, ctx, true))
      need(!j.effect || j.effect.status === "committed", "Reconcile the external effect before approval")
    }
}

export function render(input, ctx) {
  const s = stateOf(input, ctx),
    e = ctx.esc
  const form = (op, label, fields = "", id = "", primary = false) =>
    `<form data-op="${e(op)}">${id ? `<input type="hidden" name="id" value="${e(id)}">` : ""}${fields}<button class="${primary ? "primary" : "outline"}">${e(label)}</button></form>`
  const hidden = (key, value) => `<input type="hidden" name="${e(key)}" value="${e(value)}">`
  const field = (label, name, value = "", extra = "") => `<label>${e(label)}<input name="${e(name)}" value="${e(value)}" ${extra}></label>`
  const plans = plan(s, ctx)
  return `<section class="box"><div class="bar"><b>Dispatch</b><small>${e(s.jobs.length)} / ${e(LIMIT)} jobs</small></div><div class="draft">
    <p role="status">${e(s.paused ? "Paused · " + s.hold : "Queue open · active workers finish at checkpoints")}</p>
    ${form("pause", "Pause after current work")}${form("release", "Check base and release")}${form("recover", "Resume interrupted jobs")}${form("sync", "Find proposal receipts")}${form("plan", "Inspect replay plan")}${form("export", "Export queue")}
    <details><summary>Queue a change</summary><form data-op="enqueue">
    ${field("Title", "title", "", 'required maxlength="120"')}
    <label>Setting<select name="key">${Object.entries(ctx.core.contracts[ctx.id])
      .map(([k, v]) => `<option value="${e(k)}">${e(v[0])}</option>`)
      .join("")}</select></label>
    ${field("Value", "value", "", 'type="number" min="1" required')}${field("Reason", "reason", "", 'required maxlength="240"')}${field("Issue (optional)", "issue", "", 'type="number" min="1"')}
    ${field("Providers (JSON IDs or tests)", "deps", "[]")}${field("External intent (optional)", "effect")}${field("Compensation (optional)", "compensation")}
    <button class="primary">Queue change</button></form></details>
    <ol>${s.jobs
      .map(
        (j, i) => `<li><b>${e(j.title)}</b> <small>${e(j.status)} · review ${e(j.review)}</small>
      <p><code>${e(j.id)}</code> · ${e(j.intent.key)} = ${e(j.intent.value)} · ${e(j.checkpoint)}</p>
      ${j.error ? `<p>${e(j.error)}</p>` : ""}${plans[i].blocker ? `<p>${e(plans[i].blocker)}</p>` : ""}
      <details><summary>Checkpoints and effects</summary><ul>${plans[i].steps.map((p) => `<li>${e(p.step)}: ${e(p.status)}</li>`).join("")}</ul>
      <p>${e(j.intent.reason)}</p><p>Base: <code>${e(j.evidence?.base || j.base || "Not started")}</code></p>
      ${j.candidate ? `<p>Proposal: ${e(j.candidate.status)} <code>${e(j.candidate.key)}</code></p>${j.candidate.status === "uncertain" ? form("resolveProposal", "Confirm proposal absent", "", j.id) : ""}` : ""}
      ${
        j.effect
          ? `<p>External: ${e(j.effect.status)} · ${e(j.effect.intent)}</p><p>Approval base: <code>${e(j.effect.approval?.base || "Not approved")}</code> ${e(j.effect.approval?.at || "")}</p><p>Receipt: <code>${e(j.effect.receipt || "None")}</code></p><p>Compensation: ${e(j.effect.compensation || "Unavailable")} <code>${e(j.effect.compensationReceipt)}</code></p>
        ${["planned", "approved"].includes(j.effect.status) ? form("authorizeEffect", "Approve external intent", "", j.id) : ""}
        ${j.effect.status === "approved" ? form("beginEffect", "Save intent before external action", "", j.id) : ""}
        ${j.effect.status === "uncertain" ? form("reconcileEffect", "Record external receipt", hidden("outcome", "receipt") + field("Receipt", "receipt", "", "required"), j.id) + form("reconcileEffect", "Confirm external write absent", hidden("outcome", "absent"), j.id) : ""}
        ${j.effect.status === "committed" && j.effect.compensation ? form("compensate", "Record compensation receipt", field("Receipt", "receipt", "", "required"), j.id) : ""}`
          : ""
      }</details>
      ${j.status === "queued" ? form("start", "Start", "", j.id, true) : ""}
      ${j.status === "running" ? form("checkpoint", "Run checks", hidden("token", j.token), j.id, true) : ""}
      ${j.evidence ? form("review", "Approve review", hidden("decision", "approved"), j.id) + form("review", "Reject review", hidden("decision", "rejected"), j.id) : ""}
      ${j.status === "verified" ? form("propose", "Propose for release", "", j.id, true) : ""}
      ${j.status !== "running" ? form("replay", "Replay computation", "", j.id) : ""}</li>`
      )
      .join("")}</ol>
    </div></section>`
}
