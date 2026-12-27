import {effective} from "./behavior.mjs"
import {
  LIMIT,
  byteSize,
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
} from "./intake-model.mjs"

export async function apply(input, command, ctx) {
  const c = clean(command)
  object(c, ["op"], Object.values(fields).flat())
  if (typeof c.op !== "string" || !Object.hasOwn(fields, c.op)) fail("Unknown intake operation")
  object(c, ["op", ...fields[c.op].filter((k) => !(c.op === "promote" && k === "issue"))], c.op === "promote" ? ["issue"] : [])
  if (privileged.has(c.op) && ctx.human !== true) fail("A maintainer must perform this action")
  const s = stateOf(input, ctx)
  let result = null,
    download,
    proposal,
    message = "Saved"
  if (c.op === "author" || c.op === "import") {
    let raw
    if (c.op === "author")
      raw = {
        schema: SCHEMA,
        product: ctx.id,
        revision: ctx.book.revision,
        reporter: c.reporter,
        origin: c.origin,
        title: c.title,
        example: { key: c.key, value: contract(ctx, c.key, c.value), observed: c.observed }
      }
    else {
      if (typeof c.json !== "string" || byteSize(c.json) > 16384) fail("Suggestion file must be at most 16 KiB")
      try {
        raw = clean(JSON.parse(c.json))
      } catch (e) {
        fail("Invalid suggestion JSON: " + e.message)
      }
    }
    const file = suggestion(raw, ctx)
    if (c.op === "author") {
      download = { name: "suggestion.json", text: JSON.stringify(file, null, 2) + "\n" }
      message = "Suggestion file ready"
    } else {
      const caseId = digest(await ctx.hash([ctx.id, ctx.book.revision, file.example]))
      const sourceId = digest(await ctx.hash(file))
      const existing = s.sources.find((src) => src.id === sourceId)
      let r = s.reports.find((r) => r.status !== "folded" && r.caseIds.includes(caseId))
      if (existing) {
        r = s.reports.find((r) => r.status !== "folded" && r.sourceIds.includes(sourceId))
        message = "Already imported"
      } else {
        if (!s.cases.some((x) => x.id === caseId)) s.cases.push({ id: caseId, ...file.example })
        s.sources.push({ id: sourceId, caseId, reporter: file.reporter, origin: file.origin, title: file.title })
        if (!r) {
          r = {
            id: id(ctx.uid),
            caseIds: [caseId],
            sourceIds: [],
            status: "pending",
            target: "",
            decisions: [],
            preview: null,
            confirmations: [],
            questioned: [],
            worker: worker()
          }
          s.reports.push(r)
        }
        r.sourceIds.push(sourceId)
        r.preview = null
        message = "Imported as an untrusted request"
      }
      result = { id: r.id, source: sourceId, case: caseId, status: r.status }
    }
  } else if (c.op === "export") {
    const src = s.sources.find((x) => x.id === id(c.source))
    if (!src) fail("Unknown source")
    const example = s.cases.find((x) => x.id === src.caseId)
    const file = {
      schema: SCHEMA,
      product: ctx.id,
      revision: ctx.book.revision,
      reporter: src.reporter,
      origin: src.origin,
      title: src.title,
      example: { key: example.key, value: example.value, observed: example.observed }
    }
    download = { name: "suggestion.json", text: JSON.stringify(file, null, 2) + "\n" }
    message = "Source file ready"
  } else if (c.op === "inspect") {
    result = s
    message = "Intake state"
  } else if (c.op === "policy") {
    const next = { protect: bool(c.protect), autoReplies: bool(c.autoReplies), retries: number(c.retries, 3, 0) }
    if (next.autoReplies && (!s.tests.incomplete || !s.tests.unavailable)) fail("Run both response policy checks first")
    s.policy = next
    message = "Policy saved"
  } else if (c.op === "testPolicy") {
    if (!["incomplete", "unavailable"].includes(c.scenario)) fail("Unknown response policy check")
    if (c.scenario === "incomplete") {
      const first = response(false, true, 0, s.policy.retries)
      if (first !== "question" || response(false, true, 0, s.policy.retries, true) !== "already-questioned")
        fail("Incomplete report policy failed")
      result = { scenario: c.scenario, outcome: first, recipients: "first reporter only", runnerCalled: false }
    } else {
      const outcomes = Array.from({ length: s.policy.retries + 1 }, (_, n) => response(true, false, n + 1, s.policy.retries))
      if (outcomes.at(-1) !== "escalate" || outcomes.slice(0, -1).some((x) => x !== "retry")) fail("Unavailable runner policy failed")
      result = { scenario: c.scenario, outcomes, reporterQuestion: false, audience: "maintainers" }
    }
    s.tests[c.scenario] = true
    message = "Response policy check passed"
  } else if (c.op === "replace") {
    s.replacements.push({ from: id(c.from), to: id(c.to), ...decision(c.reason, ctx) })
    message = "Protected example explicitly replaced"
  } else {
    const r = report(s, c.id)
    if (c.op === "confirm") {
      active(r)
      if (!r.preview || r.preview.base !== ctx.base) fail("Preview the current base first")
      if (!r.sourceIds.includes(c.source)) fail("Choose a reporter attached to this request")
      const note = text(c.note, 500, "confirmation")
      const prior = r.confirmations.find((x) => x.source === c.source && x.run === r.preview.key)
      if (prior) fail("This reporter already confirmed this preview")
      r.confirmations.push({ source: c.source, run: r.preview.key, note, at: text(ctx.now, 40, "time") })
      message = "Reporter statement saved. Identity is unverified."
    } else if (c.op === "fold") {
      active(r)
      const into = report(s, c.into)
      active(into)
      if (r.id === into.id) fail("Choose a different request")
      const a = casesFor(s, r)[0],
        b = casesFor(s, into)[0]
      if (a.key !== b.key || a.value !== b.value) fail("Only requests proposing the same rule value can share an interaction")
      const why = decision(c.reason, ctx)
      for (const key of ["caseIds", "sourceIds", "questioned"]) into[key] = [...new Set([...into[key], ...r[key]])]
      into.confirmations = [...into.confirmations, ...r.confirmations].filter(
        (x, i, all) => all.findIndex((y) => y.source === x.source && y.run === x.run) === i
      )
      into.preview = null
      r.status = "folded"
      r.target = into.id
      r.decisions.push({ action: "fold", ...why })
      message = "Requests folded; examples, origins and fixtures preserved"
    } else if (c.op === "reject") {
      active(r)
      r.decisions.push({ action: "reject", ...decision(c.reason, ctx) })
      r.status = "rejected"
      message = "Request declined; evidence preserved"
    } else if (c.op === "preview" || c.op === "process") {
      active(r)
      if (c.op === "process" && !casesFor(s, r).some((x) => x.observed)) {
        if (!s.policy.autoReplies) fail("Enable the tested local response policy first")
        const recipient = r.sourceIds[0]
        const repeated = r.questioned.includes(recipient)
        if (!repeated) r.questioned.push(recipient)
        result = {
          outcome: response(false, true, 0, s.policy.retries, repeated),
          source: recipient,
          text: "What did you observe? Include the command, actual result and expected result.",
          delivery: "local draft only"
        }
      } else result = await preview(s, r, ctx)
      message =
        result.outcome === "preview"
          ? "Contract preview finished"
          : result.outcome === "retry"
            ? "Runner failed; retry available"
            : result.outcome === "escalate"
              ? "Runner failure escalated internally"
              : "Local response prepared"
    } else if (c.op === "promote") {
      active(r)
      const why = decision(c.reason, ctx),
        p = r.preview
      if (!p || p.base !== ctx.base || !p.passed) fail("Run a passing preview on the current base first")
      const example = casesFor(s, r)[0]
      const issue = c.issue === undefined || c.issue === "" ? null : number(c.issue, 999999999)
      const fixtureId = digest(await ctx.hash(["fixture", r.id, r.caseIds, r.sourceIds, p.key]))
      if (s.fixtures.some((f) => f.id === fixtureId)) fail("This interaction was already promoted")
      s.fixtures.push({
        id: fixtureId,
        report: r.id,
        caseIds: [...r.caseIds],
        sourceIds: [...r.sourceIds],
        key: example.key,
        value: example.value,
        run: p.key,
        base: p.base,
        output: p.output,
        checks: structuredClone(p.checks),
        before: structuredClone(p.before)
      })
      r.status = "promoted"
      r.decisions.push({ action: "promote", ...why })
      const attribution = " [intake " + r.id + "]"
      proposal = { key: example.key, value: example.value, reason: why.reason.slice(0, 240 - attribution.length) + attribution }
      if (issue !== null) proposal.issue = issue
      result = {
        fixture: fixtureId,
        sources: r.sourceIds,
        origins: r.sourceIds.map((k) => s.sources.find((x) => x.id === k)),
        cases: r.caseIds,
        approval: "maintainer review required"
      }
      message = "Promoted for review; source and interaction saved"
    }
  }
  stateOf(s, ctx)
  if (byteSize(JSON.stringify(s)) > LIMIT) fail("Intake is full; export evidence before starting a fresh workshop")
  const out = { state: s, message, result }
  if (download) out.download = download
  if (proposal) out.proposal = proposal
  return out
}


export function guard(input, run, ctx) {
  const s = stateOf(input, ctx)
  if (!s.policy.protect) return
  const values = ctx.core.settings(ctx.id, run.stack)
  // Approval of an unrelated proposal must not activate a pending fixture.
  // Retire the previous example atomically with the replacement approval.
  const active = (id) => {
    const key = ctx.book.lab?.promotions?.[id]
    return !!key && (ctx.book.accepted.includes(key) || key === run.key)
  }
  const replaced = new Set(s.replacements.filter((x) => active(x.to)).map((x) => x.from))
  const broken = s.fixtures.filter((f) => active(f.id) && !replaced.has(f.id) && effective(values,f.key) !== f.value)
  if (broken.length)
    fail(
      "Protected examples would change: " +
        broken.map((f) => f.id).join(", ") +
        ". Keep their rule values, or preview and promote replacement interactions, then explicitly replace each fixture with a reason."
    )
}

export function render(input, ctx) {
  const s = stateOf(input, ctx),
    e = ctx.esc
  const hidden = (name, value) => `<input type="hidden" name="${e(name)}" value="${e(value)}">`
  const field = (label, name, value = "", required = true) =>
    `<label>${e(label)}<input name="${e(name)}" value="${e(value)}"${required ? " required" : ""}></label>`
  const form = (op, content, button, primary = false) =>
    `<form data-op="${e(op)}">${content}<button class="${primary ? "primary" : "outline"}">${e(button)}</button></form>`
  const toggle = (label, name, value) => `<label>${e(label)}<select name="${e(name)}">
    <option value="${e(String(value))}">${e(value ? "On" : "Off")}</option>
    <option value="${e(String(!value))}">${e(value ? "Off" : "On")}</option></select></label>`
  const comparisons = (p) => `<table><caption>Measured contract</caption>
    <thead><tr><th scope="col">Run</th><th scope="col">Check</th>
    <th scope="col">Actual</th><th scope="col">Expected</th></tr></thead>
    <tbody>${[
      ["Before", p.before],
      ["Proposed", p.checks]
    ]
      .map(([label, groups]) =>
        groups
          .map((group, i) =>
            group
              .map(
                (row) => `<tr><th scope="row">${e(label)} ${e(i + 1)}</th>
        <td>${e(row[0])}</td><td>${e(String(row[1]))}</td><td>${e(String(row[2]))}</td></tr>`
              )
              .join("")
          )
          .join("")
      )
      .join("")}</tbody></table>`
  const options = Object.entries(ctx.core.contracts[ctx.id])
    .map(([key, v]) => `<option value="${e(key)}">${e(v[0])}</option>`)
    .join("")
  const rows = s.reports
    .map((r) => {
      const sources = r.sourceIds.map((k) => s.sources.find((x) => x.id === k))
      const examples = casesFor(s, r),
        p = r.preview
      const open = !["folded", "rejected"].includes(r.status)
      const details = `<p>${e(r.status)} · ${e(r.id)}</p>
      ${r.decisions.map((d) => `<p>${e(d.action)} · ${e(d.reason)} · ${e(d.at)}</p>`).join("")}
      ${r.target ? `<p>Folded into <code>${e(r.target)}</code></p>` : ""}
      <ul>${sources
        .map(
          (src) => `<li>${e(src.reporter)} · ${e(src.title)}
        <p>${e(src.origin)}</p><code>${e(src.id)}</code>
        ${form("export", hidden("source", src.id), "Download source")}</li>`
        )
        .join("")}</ul>
      <ul>${examples
        .map(
          (c) => `<li><code>${e(c.key)} = ${e(c.value)}</code>
        <p>${e(c.observed || "Observation needed")}</p></li>`
        )
        .join("")}</ul>`
      const proof = p
        ? `<p>Contract preview: ${e(p.passed ? "passed" : "failed")} ·
      base <code>${e(p.base)}</code></p><p>Output <code>${e(p.output)}</code></p>
      <p>${e(p.base === ctx.base ? "Current base" : "Preview is stale")}</p>${comparisons(p)}`
        : "<p>No current preview</p>"
      const confirmations = `<ul>${r.confirmations
        .map(
          (c) => `<li>Unverified reporter statement ·
      ${e(s.sources.find((x) => x.id === c.source).reporter)}<p>${e(c.note)}</p>
      <code>${e(c.run)}</code></li>`
        )
        .join("")}</ul>`
      let controls = ""
      if (open && p)
        controls += form(
          "confirm",
          hidden("id", r.id) +
            `<label>Reporter<select name="source">${sources
              .map((x) => `<option value="${e(x.id)}">${e(x.reporter)}</option>`)
              .join("")}</select></label>` +
            field("What matched?", "note"),
          "Confirm preview"
        )
      if (ctx.human === true && open) {
        controls += form("preview", hidden("id", r.id), "Preview contract", true)
        controls += form("process", hidden("id", r.id), "Triage once")
        controls += form(
          "promote",
          hidden("id", r.id) + field("Decision", "reason") + field("Existing issue number (optional)", "issue", "", false),
          "Promote for review",
          true
        )
        controls += form("reject", hidden("id", r.id) + field("Reason", "reason"), "Decline")
        const targets = s.reports.filter(
          (x) =>
            x.id !== r.id &&
            !["folded", "rejected"].includes(x.status) &&
            casesFor(s, x)[0].key === examples[0].key &&
            casesFor(s, x)[0].value === examples[0].value
        )
        if (targets.length)
          controls += form(
            "fold",
            hidden("id", r.id) +
              `<label>Related request<select name="into">${targets
                .map((x) => `<option value="${e(x.id)}">${e(s.sources.find((src) => src.id === x.sourceIds[0]).title)}</option>`)
                .join("")}</select></label>` +
              field("Reason", "reason"),
            "Fold together"
          )
      }
      const failure = r.worker.error
        ? `<p>Runner: ${e(r.worker.error)} · ${e(r.worker.attempts)} failed attempts ·
      ${e(r.worker.escalated ? "internal escalation" : "retry within budget")}</p>`
        : ""
      return `<details><summary>${e(sources[0].title)} · ${e(sources.length)} sources</summary>
      ${details}${proof}${failure}${confirmations}${controls}</details>`
    })
    .join("")
  const fixtures = s.fixtures
    .map(
      (f) => `<li><code>${e(f.id)}</code>
    <p>${e(f.key)} = ${e(f.value)} · ${e(f.caseIds.length)} examples · ${e(f.sourceIds.length)} sources ·
    ${e(s.replacements.some((x) => x.from === f.id) ? "replaced" : "current")}</p>
    <details><summary>Accepted measurements</summary>${comparisons(f)}</details></li>`
    )
    .join("")
  let policy = `<p>Protect accepted examples: ${e(s.policy.protect ? "on" : "off")}.
    Local response drafts: ${e(s.policy.autoReplies ? "on" : "off")}. Retries: ${e(s.policy.retries)}.</p>`
  if (ctx.human === true) {
    policy += form("testPolicy", hidden("scenario", "incomplete"), "Check incomplete report")
    policy += form("testPolicy", hidden("scenario", "unavailable"), "Check unavailable runner")
    policy += `<p>Policy checks: incomplete ${e(s.tests.incomplete ? "passed" : "pending")};
      unavailable ${e(s.tests.unavailable ? "passed" : "pending")}</p>`
    policy += form(
      "policy",
      toggle("Protect examples", "protect", s.policy.protect) +
        toggle("Local reply drafts", "autoReplies", s.policy.autoReplies) +
        field("Retry budget (0–3)", "retries", s.policy.retries),
      "Save policy"
    )
    if (s.fixtures.length > 1)
      policy += form(
        "replace",
        field("Old fixture ID", "from") + field("Replacement fixture ID", "to") + field("Reason", "reason"),
        "Replace protected example"
      )
  }
  const author = form(
    "author",
    field("Reporter", "reporter") +
      field("Source URL", "origin") +
      field("Title", "title") +
      `<label>Rule<select name="key">${options}</select></label>` +
      field("Proposed integer", "value") +
      `<label>Observed command and result<textarea name="observed" maxlength="4000"></textarea></label>`,
    "Download suggestion",
    true
  )
  const importer = form(
    "import",
    `<label>Suggestion JSON<textarea name="json" required maxlength="16384"></textarea></label>`,
    "Import request",
    true
  )
  return `<section class="box"><div class="bar"><b>Suggest</b>
    <small>${e(s.reports.filter((r) => r.status === "pending").length)} pending</small></div>
    <div class="draft"><p>Share an example. A maintainer chooses what enters review.</p>
    <details><summary>Write a portable suggestion</summary>${author}</details>
    <details><summary>Import a suggestion</summary>${importer}</details>
    <p>Imports run no jobs and create no issues. Confirmations do not authorize release.</p>
    ${rows || "<p>No requests yet</p>"}${form("inspect", "", "Inspect saved records")}
    <details><summary>Promoted examples</summary>
    <p>Examples retain source text. Previews exercise the selected settings. Protection begins on acceptance.</p>
    <ul>${fixtures}</ul><ul>${s.replacements
      .map(
        (x) => `<li>${e(x.from)} → ${e(x.to)}
      <p>${e(x.reason)} · ${e(x.at)}</p></li>`
      )
      .join("")}</ul></details>
    <details><summary>Response and example policy</summary>
    <p>Replies are local drafts. Failed runners retry within budget, then escalate internally.</p>
    ${policy}</details></div></section>`
}
