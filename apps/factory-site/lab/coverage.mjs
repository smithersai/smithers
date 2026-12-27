import {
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
} from "./coverage-model.mjs"

export function guard(state, run, ctx) {
  const data = stateOf(state)
  if (!data.policy.required) return
  const reviews = data.reviews.filter((review) => review.run === run.key)
  const actual = ctx.book.runs.find((entry) => entry.key === run.key)
  if (!actual || !same(actual, run)) fail("Coverage: candidate differs from book; verify again")
  if (reviews.length && reviews.every((review) => review.decision === "approved" && assessment(review, ctx).ready)) return
  const reasons = reviews.flatMap((review) => {
    const result = assessment(review, ctx)
    return [...result.issues, ...result.cells.flatMap((cell) => cell.issues)]
  })
  fail("Coverage: complete and approve a current ticket review. " + [...new Set(reasons)].slice(0, 6).join("; "))
}
export async function apply(state, command, ctx) {
  safe(command)
  const data = stateOf(state)
  object(command, ["op", "review", "run", "ticket", "title", "assumptions", "cell", "evidence", "decision", "note", "required", "json"])
  const fields = {
    inspect: [],
    measure: ["review"],
    archive: ["review"],
    policy: ["required"],
    open: ["run", "ticket", "title", "assumptions"],
    cell: ["review", "cell"],
    evidence: ["review", "evidence"],
    attest: ["review", "evidence"],
    decide: ["review", "decision", "note"],
    rebase: ["review", "run", "assumptions"],
    export: [],
    import: ["json"]
  }
  if (typeof command.op !== "string" || !Object.hasOwn(fields, command.op)) fail("Unknown coverage operation")
  object(command, ["op", ...fields[command.op]])
  let message = "Coverage inspected",
    result,
    download
  const now = () => timestamp(ctx.now)
  const reset = (review) => {
    review.decision = "pending"
    review.note = ""
    review.time = now()
  }
  const find = () => data.reviews.find((review) => review.id === id(command.review)) ?? fail("Unknown review")
  if (command.op === "measure") {
    human(ctx)
    const review = find()
    const { run } = binding(ctx, review.run)
    const inputs = currentPins(run)
    if (!inputs || run.input.base !== ctx.base || run.receipt !== review.receipt) fail("Refresh this review before measuring")
    const checks = await ctx.core.verify(
      { ...ctx.book, runs: ctx.book.runs.filter((r) => r.key !== run.key) },
      run.input,
      "Review measurement"
    )
    if (checks.output !== run.output || !checks.after.passed) fail("Reproduction failed. Inspect the proposal before approving.")
    const rows = checks.after.checks.flat()
    const group = "built-in-" + ctx.id
    const target = {
      id: group,
      feature: ctx.id === "tevm" ? "Mining and rollback" : "Task scheduling",
      layer: "Public client",
      owner: "Maintainer",
      na: "",
      claim: {
        kind: "example",
        workload: "Both bundled profiles",
        samples: 1,
        users: 1,
        environment: checks.after.workspaces.some(Boolean) ? "Local runner" : "Browser",
        metric: "Failed assertions",
        operator: "eq",
        threshold: 0,
        inputs: inputs.map((i) => i.path),
        dependencies: [],
        artifacts: []
      }
    }
    const existing = review.cells.find((c) => c.id === group)
    if (existing && !same(existing.claim, target.claim)) fail("The built-in cell has changed. Review it separately.")
    const updated = existing ? data : (await apply(data, { op: "cell", review: review.id, cell: target }, ctx)).state
    const measured = await apply(
      updated,
      {
        op: "evidence",
        review: review.id,
        evidence: {
          cell: group,
          tree: checks.output,
          inputs,
          dependencies: [],
          samples: 1,
          users: 1,
          observed: rows.filter(([, got, want]) => got !== want).length,
          status: "passed",
          diagnostic: "",
          artifacts: []
        }
      },
      ctx
    )
    return {
      ...measured,
      message: "Rebuilt both profiles. " + rows.length + " checks passed.",
      result: { ...measured.result, executionId: checks.after.executionId, checks: checks.after.checks }
    }
  }
  if (command.op === "policy") {
    human(ctx)
    if (![true, false, "true", "false"].includes(command.required)) fail("Required must be true or false")
    data.policy.required = command.required === true || command.required === "true"
    message = data.policy.required ? "Reviews required for approval" : "Review requirement disabled"
  } else if (command.op === "open") {
    const { run, commits } = binding(ctx, command.run)
    const ticket = typeof command.ticket === "string" && /^[1-9][0-9]{0,8}$/.test(command.ticket) ? Number(command.ticket) : command.ticket
    number(ticket, true)
    if (run.input.issue !== undefined && run.input.issue !== ticket) fail("Use the candidate ticket")
    if (run.input.base !== ctx.core.head(ctx.book)) fail("Candidate base changed; verify a new candidate")
    data.reviews.push({
      id: id(ctx.uid),
      run: run.key,
      ticket,
      title: text(command.title, "title", 160),
      assumptions: text(command.assumptions, "assumptions", 2000),
      base: run.input.base,
      output: run.output,
      receipt: run.receipt,
      commits,
      cells: [],
      evidence: [],
      decision: "pending",
      note: "",
      time: now()
    })
    result = { review: data.reviews.at(-1).id, inputs: currentPins(run) }
    message = "Review opened"
  } else if (["cell", "evidence", "attest", "decide", "rebase"].includes(command.op)) {
    const review = find()
    if (command.op === "cell") {
      const value = decode(command.cell)
      safe(value)
      cell(value)
      const index = review.cells.findIndex((entry) => entry.id === value.id)
      if (index < 0) review.cells.push(structuredClone(value))
      else review.cells[index] = structuredClone(value)
      reset(review)
      message = "Review cell assigned"
    } else if (command.op === "evidence") {
      const value = decode(command.evidence)
      safe(value)
      object(value, ["cell", "tree", "inputs", "dependencies", "samples", "users", "observed", "status", "diagnostic", "artifacts"])
      const item = review.cells.find((entry) => entry.id === value.cell)
      if (!item || item.na) fail("Choose an applicable review cell")
      const record = {
        ...structuredClone(value),
        id: id(ctx.uid),
        time: now(),
        claim: structuredClone(item.claim),
        attested: ctx.human === true
      }
      evidence(record)
      review.evidence.push(record)
      reset(review)
      message = "Reported evidence retained"
    } else if (command.op === "attest") {
      human(ctx)
      const entry = review.evidence.find((item) => item.id === id(command.evidence))
      if (!entry) fail("Unknown evidence")
      entry.attested = true
      reset(review)
      message = "Reported evidence attested"
    } else if (command.op === "decide") {
      human(ctx)
      if (!["approved", "returned"].includes(command.decision)) fail("Choose approved or returned")
      text(command.note, "review reasoning", 2000)
      const check = assessment(review, ctx)
      if (command.decision === "approved" && !check.ready)
        fail([...check.issues, ...check.cells.flatMap((entry) => entry.issues)].join("; "))
      review.decision = command.decision
      review.note = command.note
      review.time = now()
      message = command.decision === "approved" ? "Review approved" : "Returned with evidence"
    } else {
      const { run, commits } = binding(ctx, command.run)
      if (run.input.base !== ctx.core.head(ctx.book)) fail("Verify against the current base first")
      if (run.input.issue !== undefined && run.input.issue !== review.ticket) fail("Rebase must retain the ticket")
      review.run = run.key
      review.base = run.input.base
      review.output = run.output
      review.receipt = run.receipt
      review.commits = commits
      review.assumptions = text(command.assumptions, "changed assumptions", 2000)
      reset(review)
      message = "Review reopened; evidence retained"
    }
    result = assessment(review, ctx)
  } else if (command.op === "archive") {
    human(ctx)
    const review = find()
    download = {
      name: "coverage-" + review.id.replace(/[^a-zA-Z0-9._-]/g, "-") + ".json",
      text: JSON.stringify({ version: 1, policy: data.policy, reviews: [review] })
    }
    data.reviews = data.reviews.filter((entry) => entry.id !== review.id)
    message = "Review archived to download"
  } else if (command.op === "import") {
    human(ctx)
    const imported = stateOf(decode(command.json))
    imported.policy.required = data.policy.required
    for (const review of imported.reviews) {
      reset(review)
      for (const entry of review.evidence) entry.attested = false
    }
    data.reviews = imported.reviews
    message = "Imported; review and attest evidence again"
  } else if (command.op === "export") {
    download = { name: "coverage.json", text: JSON.stringify(data) }
    message = "Coverage exported"
  } else
    result = {
      required: data.policy.required,
      reviews: data.reviews.map((review) => ({ id: review.id, decision: review.decision, ...assessment(review, ctx) }))
    }
  const checked = stateOf(data)
  if (new TextEncoder().encode(JSON.stringify(checked)).length > MAX) fail("Coverage state exceeds 256 KiB; export and remove old records")
  return { state: checked, message, ...(result === undefined ? {} : { result }), ...(download ? { download } : {}) }
}
export function render(state, ctx) {
  const data = stateOf(state),
    esc = ctx.esc
  const field = (name, label, value = "", type = "text") =>
    `<label>${esc(label)}<input name="${esc(name)}" type="${esc(type)}" value="${esc(value)}" required></label>`
  const json = (name, label, value) =>
    `<label>${esc(label)}<textarea name="${esc(name)}" rows="8" required>${esc(JSON.stringify(value, null, 2))}</textarea></label>`
  const form = (op, content, label, review = "") =>
    `<form data-op="${esc(op)}">${review ? `<input type="hidden" name="review" value="${esc(review)}">` : ""}${content}<button class="${esc(["decide", "open"].includes(op) ? "primary" : "outline")}">${esc(label)}</button></form>`
  const selectRun = () =>
    `<label>Candidate<select name="run" required><option value="">Choose a candidate</option>${ctx.book.runs.map((run) => `<option value="${esc(run.key)}">${esc(run.key)} · ticket ${esc(run.input.issue ?? "unlinked")}</option>`).join("")}</select></label>`
  const claimTemplate = {
    kind: "example",
    workload: "",
    samples: 1,
    users: 1,
    environment: "",
    metric: "",
    operator: "eq",
    threshold: 0,
    inputs: [],
    dependencies: [],
    artifacts: []
  }
  let html = `<section class="box"><div class="bar"><b>Coverage reviews</b><small>${esc(data.reviews.length)} reviews</small></div><div class="draft"><p>${esc(data.policy.required ? "Ticket reviews required for approval." : "Reviews are optional.")} Evidence is reported; candidate checks come from the book.</p>`
  if (ctx.human === true)
    html += form(
      "policy",
      `<label>Approval policy<select name="required"><option value="true"${data.policy.required ? " selected" : ""}>Require reviews</option><option value="false"${!data.policy.required ? " selected" : ""}>Optional reviews</option></select></label>`,
      "Save policy"
    )
  html += `<details><summary>Open a ticket review</summary>${form("open", selectRun() + field("ticket", "Ticket", "", "number") + field("title", "Review title") + field("assumptions", "Assumptions to check"), "Open review")}</details>`
  for (const review of data.reviews) {
    const status = assessment(review, ctx)
    const issues = [...status.issues, ...status.cells.flatMap((entry) => entry.issues.map((issue) => entry.id + ": " + issue))]
    html += `<details><summary>${esc(review.title)} · #${esc(review.ticket)} · ${esc(review.decision)}</summary><p>${esc(review.assumptions)}</p><p>Base <code>${esc(review.base)}</code> · tree <code>${esc(review.output)}</code></p><p>Commits underneath: ${esc(review.commits.length ? review.commits.join(", ") : "pinned revision")}</p><p>${esc(review.note)}</p>`
    html += `<ul>${issues.map((issue) => `<li>${esc(issue)}</li>`).join("")}</ul><ul>${review.cells.map((item) => `<li><b>${esc(item.feature)} / ${esc(item.layer)}</b> · ${esc(item.na || item.owner)}${item.claim ? `<p>${esc(item.claim.kind)} · ${esc(item.claim.workload)} · ${esc(item.claim.users)} users / ${esc(item.claim.samples)} samples · ${esc(item.claim.environment)} · ${esc(item.claim.metric)} ${esc(item.claim.operator)} ${esc(item.claim.threshold)}</p>` : ""}</li>`).join("")}</ul>`
    if (ctx.human) html += form("measure", "", "Rebuild and attach profile checks", review.id)
    html += `<details><summary>Assign or update a cell</summary>${form("cell", json("cell", "Cell JSON · use an existing cell id to update", { id: "", feature: review.title, layer: "", owner: "", na: "", claim: claimTemplate }), "Save cell", review.id)}</details>`
    html += `<details><summary>Attach evidence</summary><p>Record the actual workload. Failed checks also require transcript, timings and flow artifacts. Keep secrets out of reports.</p>${form("evidence", json("evidence", "Evidence JSON", { cell: "", tree: null, inputs: [], dependencies: [], samples: null, users: null, observed: null, status: "passed", diagnostic: "", artifacts: [] }), "Retain evidence", review.id)}</details>`
    html += `<details><summary>Evidence and failures (${esc(review.evidence.length)})</summary>${review.evidence.map((entry) => `<details><summary>${esc(entry.cell)} · ${esc(entry.status)} · ${esc(entry.time)}</summary><p>${esc(entry.diagnostic)}</p><pre><code>${esc(JSON.stringify(entry, null, 2))}</code></pre>${ctx.human === true && !entry.attested ? form("attest", `<input type="hidden" name="evidence" value="${esc(entry.id)}">`, "Attest reported evidence", review.id) : ""}</details>`).join("")}</details>`
    html += `<details><summary>Rebase review</summary><p>Check changed assumptions. Prior evidence stays; approval reopens.</p>${form("rebase", selectRun() + field("assumptions", "Changed assumptions"), "Reopen on candidate", review.id)}</details>`
    if (ctx.human === true) {
      html += form(
        "decide",
        `<label>Decision<select name="decision"><option value="returned">Return to implementation</option><option value="approved">Approve review</option></select></label>` +
          field("note", "Reason"),
        "Record decision",
        review.id
      )
      html += form("archive", "<p>Download this review and remove it from active coverage.</p>", "Archive review", review.id)
    }
    html += "</details>"
  }
  html += form("inspect", "", "Inspect coverage") + form("export", "", "Export coverage")
  if (ctx.human === true)
    html += `<details><summary>Import coverage</summary><p>Replaces active reviews. Policy stays; approvals and attestations reset.</p>${form("import", `<label>Coverage JSON<textarea name="json" rows="8" required></textarea></label>`, "Import reviews")}</details>`
  const pins = ctx.book.runs.map((run) => ({ run: run.key, tree: run.output, inputs: currentPins(run) }))
  html += `<details><summary>Pinned candidate inputs</summary><pre><code>${esc(JSON.stringify(pins, null, 2))}</code></pre></details></div></section>`
  return html
}
