import { effective, bindings } from "./behavior.mjs"
// A proposal, a human ruling and a verified implementation have independent
// lifetimes. Only the reviewer can promote an instruction into an active rule.
const text = (s, n = 240) => {
  if (typeof s !== "string" || !s.trim() || s.length > n || /[\u0000-\u0008\u000b-\u001f]/.test(s))
    throw Error("Enter a short, plain-text value")
  return s.trim()
}
function ledger(state) {
  return structuredClone({ rules: [], uses: [], history: [], ...state })
}
function current(s, key) {
  return s.rules.find((r) => r.key === key && r.status === "approved")
}
function requireHuman(ctx) {
  if (!ctx.human) throw Error("A maintainer must review this decision")
}
function settings(ctx) {
  return ctx.core.settings(ctx.id, ctx.core.current(ctx.book))
}
function dependencies(s, key) {
  return s.uses.filter((u) => u.key === key)
}
function waiting(s) {
  return s.uses.filter((u) => u.version !== (current(s, u.key)?.id ?? null))
}
function contextOf(s, ctx, key) {
  return {
    owner: current(s, key)?.id ?? null,
    values: settings(ctx),
    uses: dependencies(s, key).map((u) => [u.id, u.version])
  }
}
function decision(s, id) {
  const rule = s.rules.find((r) => r.id === id)
  if (!rule) throw Error("Unknown decision")
  return rule
}
async function rehearse(rule, s, ctx) {
  const { core, book, base } = ctx
  const proposal = { op: "change", base, key: rule.key, value: rule.value, reason: rule.reason }
  const draft = core.preview(book, proposal)
  const tested = await core.verify(book, proposal, "Decision rehearsal")
  if (!tested.after.passed) throw Error("The new expectation failed its checks")
  return {
    inputs: await ctx.hash(contextOf(s, ctx, rule.key)),
    files: draft.patches,
    output: tested.output,
    before: tested.before.checks,
    after: tested.after.checks
  }
}
export async function apply(input, command, ctx) {
  const s = ledger(input)
  const c = command
  let result, proposal, message
  const reviewer = ctx.human ? "Maintainer" : "Agent"
  const names = ctx.core.contracts[ctx.id]
  const ruleKey = () => {
    if (typeof c.key !== "string" || !Object.hasOwn(names, c.key)) throw Error("Choose a rule")
    return c.key
  }
  if (c.op === "suggest") {
    const key = ruleKey()
    const value = Number(c.value)
    if (!/^[1-9]\d*$/.test(String(c.value)) || !Number.isSafeInteger(value) || value > names[key][2])
      throw Error("Choose a valid value")
    const reason = text(c.reason)
    if (c.scope === "run") {
      // The temporary correction is returned to this caller only.
      return {
        state: s,
        message: "Temporary instruction. No repository rule saved.",
        result: { key, value, reason, scope: c.scope }
      }
    }
    if (!["branch", "repository"].includes(c.scope)) throw Error("Choose the scope")
    const until = c.until ? text(c.until, 10) : ""
    if (
      until &&
      (!/^\d{4}-\d{2}-\d{2}$/.test(until) ||
        !Number.isFinite(Date.parse(until)) ||
        new Date(until).toISOString().slice(0, 10) !== until ||
        until <= ctx.now.slice(0, 10))
    )
      throw Error("Choose a future review date")
    const rule = {
      id: ctx.uid,
      key,
      value,
      reason,
      scope: c.scope,
      source: text(c.source, 360),
      author: reviewer,
      status: "proposed",
      time: ctx.now,
      until,
      base: ctx.base
    }
    if (c.scope === "repository") rule.preview = await rehearse(rule, s, ctx)
    s.rules.push(rule)
    result = rule
    message = c.scope === "branch" ? "Branch note saved" : "Review the proposed decision"
  } else if (c.op === "cite") {
    const key = ruleKey()
    const label = text(c.label, 120)
    if (s.uses.some((u) => u.key === key && u.label === label)) throw Error("Already linked")
    const rule = current(s, key)
    if (!rule) throw Error("Approve the decision first")
    const use = { key, label, version: rule.id, id: ctx.uid, kind: c.kind }
    if (!["prompt", "skill", "test", "agent", "documentation"].includes(use.kind))
      throw Error("Choose the kind of reference")
    requireHuman(ctx)
    s.uses.push(use)
    result = use
    message = "Reference linked"
  } else if (c.op === "ack") {
    requireHuman(ctx)
    const u = s.uses.find((u) => u.id === c.id)
    if (!u || !waiting(s).includes(u)) throw Error("Choose a stale reference")
    const version = current(s, u.key)?.id ?? null
    if ((c.version || null) !== version) throw Error("The replacement has changed")
    const receipt = text(c.receipt)
    s.history.push({ id: u.id, from: u.version, to: version, receipt, time: ctx.now })
    u.version = version
    message = "Reconciliation recorded"
  } else if (c.op === "inspect") {
    result = {
      active: s.rules.filter((r) => r.status === "approved"),
      bindings: s.rules.filter((r) => r.status === "approved").map((r) => bindings(ctx, r)),
      stale: waiting(s),
      due: s.rules.filter((r) => due(r, ctx)),
      branch: s.rules.filter((r) => r.scope === "branch" && r.base === ctx.base && r.status === "proposed")
    }
    message = "Current guidance"
  } else {
    const rule = decision(s, c.id)
    if (c.op === "rehearse" && rule.status === "proposed" && rule.scope === "repository") {
      rule.preview = await rehearse(rule, s, ctx)
      result = rule.preview
      message = "Comparison updated"
    } else {
      requireHuman(ctx)
      if (c.op === "approve" && rule.status === "proposed" && rule.scope === "repository") {
        if (due(rule, ctx)) throw Error("Review date reached. Propose a new decision.")
        const proof = await rehearse(rule, s, ctx)
        if (proof.inputs !== rule.preview.inputs || proof.output !== rule.preview.output)
          throw Error("Inputs changed. Rehearse and review this decision again.")
        const previous = current(s, rule.key)
        if (previous) {
          previous.status = "superseded"
          previous.successor = rule.id
        }
        rule.status = "approved"
        rule.classification = c.classification
        if (!["protected", "guidance"].includes(c.classification)) throw Error("Choose the authority")
        rule.approvedBy = reviewer
        rule.reviewedAt = ctx.now
        rule.preview = proof
        const values = settings(ctx)
        if (values[rule.key] !== rule.value) proposal = { key: rule.key, value: rule.value, reason: rule.reason }
        message = "Decision approved. Review linked references and the implementation separately."
      } else if (c.op === "retire" && ["approved", "proposed"].includes(rule.status)) {
        rule.retired = { at: ctx.now, reason: text(c.reason), by: reviewer }
        rule.status = "retired"
        message = "Archived with its rationale"
      } else throw Error("Choose a current decision")
    }
  }
  return { state: s, message, result, proposal }
}
function due(rule, ctx) {
  return !!rule.until && rule.until <= ctx.now.slice(0, 10)
}
export function guard(input, run, ctx) {
  const s = ledger(input)
  const before = settings(ctx)
  const after = ctx.core.settings(ctx.id, run.stack)
  for (const key of Object.keys(after)) {
    const rule = current(s, key)
    if (before[key] === after[key] && effective(before, key) === effective(after, key) && run.input.key !== key)
      continue
    if (rule?.classification === "protected" && (rule.value !== effective(after, key) || due(rule, ctx)))
      throw Error("Review protected decision for " + key + " first")
    if (waiting(s).some((u) => u.key === key)) throw Error("Reconcile the outdated references to " + key)
  }
}
export function render(input, ctx) {
  const s = ledger(input),
    e = ctx.esc
  const keys = Object.entries(ctx.core.contracts[ctx.id])
  const choose = `<label>Rule<select name="key">${keys.map(([key, [label]]) => `<option value="${key}">${e(label)}</option>`).join("")}</select></label>`
  const hidden = (id) => `<input type="hidden" name="id" value="${e(id)}">`
  const location = (rule) => {
    const info = bindings(ctx, rule)
    return `<details ${info.review ? "open" : ""}><summary>${info.review ? "Review explanation" : "Generated entry points"} · ${e(rule.key)}</summary>
      <p>Expected ${e(info.expected)} · Current default profile ${e(info.observed)}</p>
      ${info.locations
        .map((l) =>
          l.missing
            ? `<p>${e(l.profile)} · Entry point missing or ambiguous</p>`
            : `<p>${e(l.profile)} · ${e(l.path)}:${l.line} · ${e(l.symbol)}</p><pre>${e(l.declaration)}</pre>`
        )
        .join("")}
      <a class="textlink" href="#${e(ctx.id)}/workshop/lab-outputs">Trace generated values →</a></details>`
  }
  const useCards = waiting(s)
    .map((u) => {
      const old = u.version ? decision(s, u.version) : null
      const next = current(s, u.key)
      return `<section class="box"><div class="bar"><b>${e(u.label)}</b><small>Review ${e(u.kind)}</small></div><div class="draft"><del>${e(old?.reason ?? "Previously retired")}</del><p>${e(next?.reason ?? "Retired")}</p>
    <form data-op="ack">${hidden(u.id)}<input type="hidden" name="version" value="${e(next?.id ?? "")}"><label>Evidence of update<input name="receipt" required maxlength="240"></label><button class="outline">Mark reviewed</button></form></div></section>`
    })
    .join("")
  return (
    useCards +
    `<section class="box"><div class="bar"><b>New decision</b><small>${s.rules.filter((r) => r.status === "approved").length} active</small></div><div class="draft">
  <form data-op="suggest">${choose}<label>Expected value<input name="value" type="number" required min="1"></label>
  <label>Scope<select name="scope"><option value="repository">Repository proposal</option><option value="branch">This revision</option><option value="run">This action only</option></select></label>
  <label>Review on (optional)<input type="date" name="until"></label><label>Reason<textarea required name="reason" maxlength="240"></textarea></label>
  <label>Source<input required name="source" maxlength="360"></label><button class="primary">Preview decision</button></form>
  <details><summary>Link a reference to an approved decision</summary><form data-op="cite">${choose}<label>Type<select name="kind">${["prompt", "test", "agent", "skill", "documentation"].map((v) => `<option>${v}</option>`).join("")}</select></label><label>Name or path<input required name="label"></label><button class="outline">Link</button></form></details></div></section>` +
    s.rules
      .slice()
      .reverse()
      .map(
        (
          r
        ) => `<section class="box"><div class="bar"><b>${e(r.key)} = ${e(r.value)}</b><small>${e(r.status)} · ${e(r.classification ?? r.scope)}${due(r, ctx) ? " · Review due" : ""}</small></div><div class="draft"><p>${e(r.reason)}</p><p>${e(r.author)} · ${e(r.source)}${r.approvedBy ? " · Approved by maintainer" : ""}</p>
  ${r.preview ? `<details><summary>Impact · ${r.preview.files.flat().length} changed files</summary><pre>${e(JSON.stringify({ files: r.preview.files, before: r.preview.before, after: r.preview.after }, null, 2))}</pre></details>` : ""}
  ${r.status === "proposed" && r.scope === "repository" ? `<form data-op="rehearse">${hidden(r.id)}<button class="outline">Rehearse again</button></form><form data-op="approve">${hidden(r.id)}<label>Authority<select name="classification"><option value="protected">Require my review</option><option value="guidance">Guidance</option></select></label><button class="primary">Approve decision</button></form>` : ""}
  ${
    r.status === "approved"
      ? location(r) +
        dependencies(s, r.key)
          .map((u) => `<p>${e(u.kind)} · ${e(u.label)}</p>`)
          .join("")
      : ""
  }
  ${["proposed", "approved"].includes(r.status) ? `<details><summary>Archive</summary><form data-op="retire">${hidden(r.id)}<label>Reason<input name="reason" required></label><button class="outline">Archive decision</button></form></details>` : ""}
  </div></section>`
      )
      .join("")
  )
}
