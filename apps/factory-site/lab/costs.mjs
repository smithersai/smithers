import {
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
} from "./costs-model.mjs"

export async function apply(state, command, ctx) {
  let s = stateCheck(state)
  const c = json(command)
  if (!c || Array.isArray(c) || typeof c !== "object") fail("Expected command object")
  const actions = {
    method: ["data"],
    approve: [],
    policy: ["enabled"],
    import: ["data"],
    review: ["id"],
    remove: ["id"],
    compare: ["kind", "left", "right", "mix"],
    turns: ["milestone"],
    propose: ["id", "key", "value", "reason"],
    export: [],
    inspect: []
  }
  if (typeof c.op !== "string" || !Object.hasOwn(actions, c.op)) fail("Unknown costs operation")
  commandCheck(c, actions[c.op])
  let result,
    proposal,
    download,
    message = "Updated"
  if (c.op === "method") {
    const method = methodCheck(json(c.data))
    if (method.target) validateTarget(method.target, ctx)
    const hash = digest(await ctx.hash(method))
    s = { ...s, method, hash, approval: null, binding: null, selection: null }
    message = "Method saved; approval required"
  } else if (c.op === "approve") {
    human(ctx)
    if (!s.method) fail("Save a method first")
    if (digest(await ctx.hash(s.method)) !== s.hash) fail("Method digest mismatch")
    s = { ...s, approval: { id: id(ctx.uid), hash: s.hash, base: text(160)(ctx.base), at: date(ctx.now) }, binding: null }
    message = "Method approved for this base"
  } else if (c.op === "policy") {
    human(ctx)
    s = { ...s, policy: choice("on", "off")(c.enabled) === "on" }
    message = s.policy ? "Measured promotion gate enabled" : "Measured promotion gate disabled"
  } else if (c.op === "import") {
    const run = runCheck(json(c.data))
    const e = { run, method: s.method, approval: s.approval, reviewed: false }
    boundRun(s, e, ctx)
    if (Date.parse(run.startedAt) > Date.parse(date(ctx.now))) fail("Run timestamp is in the future")
    if (s.entries.some((x) => x.run.id === run.id)) fail("Run identifier already exists")
    if (s.entries.length >= 24) fail("Remove a run before importing another")
    s = { ...s, entries: [...s.entries, e] }
    message = "Measurements imported; human review required"
  } else if (c.op === "review") {
    human(ctx)
    const e = find(s, id(c.id))
    boundRun(s, e, ctx)
    if (!e.run.passed) fail("Cannot review failed evidence for promotion")
    s = { ...s, entries: s.entries.map((x) => (x === e ? { ...e, reviewed: true } : x)) }
    message = "Evidence reviewed; imported claims remain source-reported"
  } else if (c.op === "remove") {
    human(ctx)
    find(s, id(c.id))
    s = { ...s, entries: s.entries.filter((e) => e.run.id !== c.id), selection: null, binding: null }
    message = "Measurements removed"
  } else if (c.op === "compare") {
    if (!s.method) fail("Save a method first")
    const selection = {
      kind: choice("cost", "guidance")(c.kind),
      left: id(c.left),
      right: id(c.right),
      distribution: mix(json(c.mix)),
      milestone: null
    }
    result = comparison(s, selection)
    s = { ...s, selection }
    message = "Comparison ready"
  } else if (c.op === "turns") {
    if (!s.selection) fail("Compare two runs first")
    const selection = { ...s.selection, milestone: text(120)(c.milestone) }
    result = comparison(s, selection)
    s = { ...s, selection }
    message = "Milestone turns opened"
  } else if (c.op === "propose") {
    human(ctx)
    const e = find(s, id(c.id))
    eligible(s, e, ctx)
    const key = text(80)(c.key),
      reason = text(240)(c.reason)
    const value = typeof c.value === "string" && /^[1-9]\d{0,9}$/.test(c.value) ? Number(c.value) : c.value
    integer(2147483647)(value)
    validateTarget({ key, value }, ctx)
    if (!s.method.target || s.method.target.key !== key || s.method.target.value !== value)
      fail("Setting must match the reviewed method target; revise the method and rerun")
    proposal = { key, value, reason, issue: e.run.issue.number }
    s = { ...s, binding: { base: ctx.base, key, value, evidence: e.run.id, hash: s.hash } }
    result = {
      evidence: summary(e.run, s.method.mix),
      artifacts: e.run.artifacts,
      comparison: s.selection && [s.selection.left, s.selection.right].includes(e.run.id) ? comparison(s, s.selection) : null,
      dependencies: e.run.issue.dependencies,
      leftFactory: e.run.issue.steps.filter((x) => x.leftFactory)
    }
    message = "Review requested; core verification still required"
  } else if (c.op === "export") {
    download = { name: "factory-costs.json", text: JSON.stringify(s, null, 2) }
    message = "Measurements exported"
  } else {
    result = s
    message = "Current costs evidence"
  }
  safe(s)
  return {
    state: s,
    message,
    ...(result !== undefined ? { result } : {}),
    ...(proposal ? { proposal } : {}),
    ...(download ? { download } : {})
  }
}
export function guard(state, run, ctx) {
  const s = stateCheck(state)
  if (!s.policy) return
  const b = s.binding
  if (
    !b ||
    b.base !== ctx.base ||
    b.hash !== s.hash ||
    run?.input?.base !== b.base ||
    run.input.op !== "change" ||
    run.input.key !== b.key ||
    run.input.value !== b.value
  )
    fail("Costs policy: request review from measured evidence for this exact setting and base")
  eligible(s, find(s, b.evidence), ctx)
  if (!s.method.target || s.method.target.key !== b.key || s.method.target.value !== b.value)
    fail("Costs policy: review and measure the target setting first")
  if (run.input.issue !== find(s, b.evidence).run.issue.number) fail("Costs policy: candidate must reference the measured issue")
}
export function render(state, ctx) {
  const s = stateCheck(state),
    esc = (v) => ctx.esc(String(v))
  const code = (v) => "<pre><code>" + esc(JSON.stringify(v, null, 2)) + "</code></pre>"
  const hidden = (name, value) => '<input type="hidden" name="' + esc(name) + '" value="' + esc(value) + '">'
  const form = (op, body, label, primary = false) =>
    '<form data-op="' +
    esc(op) +
    '">' +
    body +
    '<button class="' +
    (primary ? "primary" : "outline") +
    '">' +
    esc(label) +
    "</button></form>"
  const area = (name, label, value) =>
    "<label>" + esc(label) + '<textarea name="' + esc(name) + '" required rows="5">' + esc(value) + "</textarea></label>"
  const select = (name, label) =>
    "<label>" +
    esc(label) +
    '<select name="' +
    esc(name) +
    '" required>' +
    s.entries.map((e) => '<option value="' + esc(e.run.id) + '">' + esc(e.run.id) + "</option>").join("") +
    "</select></label>"
  const section = (title, count, body) =>
    '<section class="box"><div class="bar"><b>' +
    esc(title) +
    "</b><small>" +
    esc(count) +
    '</small></div><div class="draft">' +
    body +
    "</div></section>"
  const can = ctx.human === true
  let method = "<p>Review the workload before execution. Changes require new approval.</p>"
  method += form("method", area("data", "Method JSON", s.method ? JSON.stringify(s.method, null, 2) : ""), "Save method", true)
  if (s.method) {
    method +=
      "<p>Estimated charge: " +
      esc(s.method.estimateUsd === null ? "unknown" : "$" + s.method.estimateUsd) +
      ". Scoring: " +
      esc(s.method.scoring) +
      ".</p>"
    method +=
      "<p>Approval: " +
      esc(s.approval ? (s.approval.base === ctx.base ? "reviewed on this base" : "stale base; review again") : "required") +
      "</p>"
    if (s.approval) method += code(s.approval)
    if (can) method += form("approve", "", "Approve method")
  }
  method += "<p>Promotion gate: " + esc(s.policy ? "enabled" : "disabled") + "</p>"
  if (can)
    method += form(
      "policy",
      '<label>Measured evidence required<select name="enabled"><option value="on">Enabled</option><option value="off">Disabled</option></select></label>',
      "Set gate"
    )
  let measurements = form("import", area("data", "Measured run JSON", ""), "Import measurements", true)
  for (const e of s.entries) {
    const r = e.run
    measurements +=
      "<details><summary>" +
      esc(r.id) +
      " · " +
      esc(r.passed ? "passed" : "failed") +
      " · " +
      esc(e.reviewed ? "reviewed" : "unreviewed") +
      "</summary>"
    const totals = summary(r, e.method.mix)
    measurements +=
      "<p>Unpriced tokens: " + esc(totals.recorded.unpricedTokens) + ". Usability failures: " + esc(r.usabilityFailures) + ".</p>"
    if (r.issue) {
      measurements += "<p>Issue " + esc(r.issue.number) + " · " + esc(r.issue.completed ? "completed" : "incomplete") + "</p>"
      measurements +=
        "<ul>" +
        r.issue.steps
          .map(
            (step) =>
              "<li>" +
              esc(step.name) +
              " · " +
              esc(step.simulated ? "simulated" : "real") +
              " · " +
              esc(step.leftFactory ? "outside Factory" : "in Factory") +
              "</li>"
          )
          .join("") +
        "</ul>"
      measurements += "<p>Remaining dependencies</p><ul>" + r.issue.dependencies.map((d) => "<li>" + esc(d) + "</li>").join("") + "</ul>"
    }
    measurements +=
      "<details><summary>Measured totals</summary>" + code({ source: r.source, methodHash: r.methodHash, ...totals }) + "</details>"
    measurements +=
      "<details><summary>Preparation, cache and turns</summary>" + code({ method: e.method, approval: e.approval, ...r }) + "</details>"
    if (can) {
      measurements += form("review", hidden("id", r.id), "Review evidence")
      const contract = ctx.core?.contracts?.[ctx.id] ?? {}
      const settings = Object.entries(contract)
        .map(([key, definition]) => '<option value="' + esc(key) + '">' + esc(definition[0]) + "</option>")
        .join("")
      measurements += form(
        "propose",
        hidden("id", r.id) +
          '<label>Setting<select name="key" required>' +
          settings +
          '</select></label><label>Value<input name="value" type="number" min="1" step="1" value="' +
          esc(s.method?.target?.value ?? "") +
          '" required></label><label>Reason<input name="reason" maxlength="240" required></label>',
        "Request promotion review"
      )
      measurements += form("remove", hidden("id", r.id), "Remove measurements")
    }
    measurements += "</details>"
  }
  measurements += form("export", "", "Export evidence") + form("inspect", "", "Inspect state")
  let compare = form(
    "compare",
    '<label>Compare<select name="kind"><option value="cost">Cost</option><option value="guidance">Guidance on unseen tasks</option></select></label>' +
      select("left", "First run") +
      select("right", "Second run") +
      area("mix", "Cold/warm percentages JSON", JSON.stringify(s.method?.mix ?? { cold: 50, warm: 50 })),
    "Compare",
    true
  )
  if (s.selection) {
    const result = comparison(s, s.selection)
    const rows = [
      ["Modeled mix charge (USD)", result.left.modeledMix.chargeUsd, result.right.modeledMix.chargeUsd],
      ["Modeled mix wall time (ms)", result.left.modeledMix.elapsedMs, result.right.modeledMix.elapsedMs],
      ...["inputTokens", "outputTokens", "contextTokens", "retries", "tools", "unpricedTokens"].map((k) => [
        k,
        result.left.recorded[k],
        result.right.recorded[k]
      ]),
      ["First attempt passed", result.left.firstAttemptPassed, result.right.firstAttemptPassed],
      ["Usability failures", result.left.usabilityFailures, result.right.usabilityFailures]
    ]
    compare +=
      '<table><caption>Recorded comparison</caption><thead><tr><th scope="col">Measure</th><th scope="col">' +
      esc(s.selection.left) +
      '</th><th scope="col">' +
      esc(s.selection.right) +
      "</th></tr></thead><tbody>"
    compare +=
      rows
        .map(
          ([label, a, b]) =>
            '<tr><th scope="row">' +
            esc(label) +
            "</th><td>" +
            esc(a === null ? "unknown" : a) +
            "</td><td>" +
            esc(b === null ? "unknown" : b) +
            "</td></tr>"
        )
        .join("") + "</tbody></table>"
    compare += "<p>" + esc(result.note) + "</p>"
    const first = result.firstDifference
    const measure = result.scoreMetric === "chargeUsd" ? "estimated charge" : "estimated turn time"
    if (first.status === "changed") {
      compare += "<p>First change in " + measure + "</p>"
      compare += form("turns", hidden("milestone", first.milestone), first.milestone + " · inspect the first change", true)
    } else if (first.status === "equal") compare += "<p>Every milestone has the same " + measure + ".</p>"
    else if (first.status === "unaligned") compare += "<p>Milestones repeat or differ in order. Compare them individually.</p>"
    else compare += "<p>Missing measurements prevent identifying the first change.</p>"
    for (const d of result.differences)
      compare += form(
        "turns",
        hidden("milestone", d.milestone),
        d.milestone + ": " + (d.delta === null ? "unmeasured" : d.delta) + " · inspect turns"
      )
    if (result.turns) compare += "<details open><summary>Selected turns</summary>" + code(result.turns) + "</details>"
    compare += "<details><summary>Full comparison</summary>" + code(result) + "</details>"
  }
  let book = "<p>No core run measurements.</p>"
  if (Array.isArray(ctx.book?.runs) && ctx.book.runs.length) {
    book = ctx.book.runs
      .slice(-24)
      .map(
        (r) =>
          "<details><summary>" +
          esc(r.key) +
          "</summary>" +
          code({
            before: {
              ms: r.before?.ms ?? null,
              profileMs: r.before?.durations ?? null,
              reused: r.before?.reused ?? null,
              checks: r.before?.checks ?? null
            },
            after: {
              ms: r.after?.ms ?? null,
              profileMs: r.after?.durations ?? null,
              passed: r.after?.passed ?? null,
              checks: r.after?.checks ?? null
            }
          }) +
          "</details>"
      )
      .join("")
  }
  return (
    section("Benchmark method", s.method?.version ?? "Not configured", method) +
    section("Measured runs", s.entries.length + "/24", measurements) +
    section("Compare attempts", s.selection ? "Selected" : "Choose runs", compare) +
    section("Core measurements", "Latest 24", book)
  )
}
