import {
  fields,
  fail,
  json,
  object,
  text,
  integer,
  setup,
  values,
  read,
  view,
  maps,
  diff,
  preview,
  response,
  human
} from "./outputs-model.mjs"

export async function apply(input, command, ctx) {
  json(command)
  if (!command || typeof command.op !== "string" || !Object.hasOwn(fields, command.op)) fail("Unknown output operation")
  object(command, ["op", ...fields[command.op]], ["op"])
  const state = read(input, ctx),
    env = setup(ctx)
  if (command.op === "select") {
    if (!Object.hasOwn(command, "revision") && !Object.hasOwn(command, "span")) fail("Select a revision or span")
    if (command.revision !== undefined) {
      text(command.revision, 160, "revision")
      view(state, ctx, command.revision)
      state.selected = command.revision
      state.span = ""
    }
    if (command.span !== undefined) {
      const mapped = maps(ctx, view(state, ctx))
      if (typeof command.span !== "string" || !mapped.spans.some((s) => s.id === command.span)) fail("Unknown generated span")
      state.span = command.span
    }
    return response(state, "Selection updated", { result: preview(state, ctx) })
  }
  if (command.op === "discard") {
    human(ctx)
    state.selected = env.head
    state.span = ""
    state.drafts = []
    state.inspections = []
    return response(state, "Drafts cleared")
  }
  if (command.op === "stage" || command.op === "import") {
    let current = view(state, ctx),
      key,
      value,
      reason
    if (command.op === "import") {
      human(ctx)
      if (typeof command.json !== "string" || command.json.length > 8192) fail("Import a draft JSON document up to 8 KiB")
      let data
      try {
        data = JSON.parse(command.json)
      } catch {
        fail("Invalid draft JSON")
      }
      json(data)
      object(data, ["schema", "product", "base", "key", "value", "reason"])
      if (data.schema !== "smithers/outputs/1" || data.product !== ctx.id || data.base !== env.head)
        fail("Wrong product, format, or stale draft base")
      if (typeof data.value !== "number") fail("Imported rule values must be numbers")
      current = view(state, ctx, env.head)
      ;({ key, value, reason } = data)
    } else {
      const span = maps(ctx, current).spans.find((s) => s.id === command.span)
      if (!span) fail("Select a mapped output value")
      if (span.keys.length !== 1) fail("Ambiguous mapping; inspect the candidate source rules")
      key = span.keys[0]
      value = command.value
      reason = command.reason
    }
    if (!env.keys.includes(key)) fail("Unknown rule")
    value = integer(value, env.rules[key][2])
    reason = text(reason, 240, "reason")
    const next = { ...current.values, [key]: value }
    if (value === current.values[key]) fail("Choose a different value")
    if (ctx.id === "smithers" && key === "jobs" && next.jobs > next.ceiling)
      fail("Raise the maximum workers before increasing default workers")
    if (state.drafts.length === 12) fail("Draft history is full; export or clear drafts")
    const id = "draft:" + text(ctx.uid, 120, "action id")
    if (state.drafts.some((d) => d.id === id)) fail("Duplicate action id")
    if (typeof ctx.now !== "string" || !Number.isFinite(Date.parse(ctx.now))) fail("Invalid action time")
    state.drafts.push({ id, base: current.base, values: next, key, reason, time: ctx.now })
    state.selected = id
    state.span = ""
    const result = preview(state, ctx)
    return response(state, "Edit staged; inspect the affected files", { result })
  }
  const result = preview(state, ctx)
  if (command.op === "export" || command.op === "propose") {
    const draft = result.selected.draft
    if (!draft) fail("Stage an output edit first")
    if (draft.base !== env.head) fail("Draft base changed; select the current revision and restage")
    const baseline = ctx.core.settings(ctx.id, ctx.core.current(ctx.book))
    const changed = env.keys.filter((k) => draft.values[k] !== baseline[k])
    if (changed.length !== 1) fail("Propose one rule at a time; restage from the current revision")
    const key = changed[0],
      proposal = { key, value: draft.values[key], reason: draft.reason }
    if (command.op === "propose") {
      human(ctx)
      ctx.core.preview(ctx.book, { ...proposal, op: "change", base: env.head })
      return response(state, "Rule ready for verification and review", { proposal, result })
    }
    const data = { schema: "smithers/outputs/1", product: ctx.id, base: draft.base, ...proposal }
    return response(state, "Draft exported", {
      result: data,
      download: { name: ctx.id + "-output-rule.json", text: JSON.stringify(data, null, 2) + "\n" }
    })
  }
  if (command.op === "check") {
    const previous = state.inspections.at(-1)
    const nodes = []
    for (const [profile, group] of result.output.entries())
      for (const file of group) {
        const spans = result.spans.filter((s) => s.profile === profile && s.path === file.path)
        const hash = await ctx.hash([file.text, spans.map((s) => [s.start, s.end, s.keys])])
        const cached = previous?.nodes.find((n) => n.profile === profile && n.path === file.path && n.hash === hash)
        if (!cached)
          for (const s of spans) if (file.text.slice(s.start, s.end) !== s.text || !s.keys.length) fail("Generated range no longer matches")
        nodes.push({ profile, path: file.path, hash, reused: Boolean(cached), mappings: cached?.mappings ?? spans.length })
      }
    const measured = await ctx.core.recheck({ id: ctx.id, settings: result.selected.values, original: result.selected.original })
    const inspection = { revision: state.selected, executionId: measured.executionId, nodes, checks: measured.checks }
    state.inspections = [...state.inspections, inspection].slice(-6)
    // Validate returned evidence too; imported state never substitutes for a runtime check.
    read(state, ctx)
    return response(state, "Runtime checks completed; unchanged file inspections reused", { result: inspection })
  }
  fail("Unknown output operation")
}

export function render(input, ctx) {
  const state = read(input, ctx),
    env = setup(ctx),
    data = preview(state, ctx),
    e = ctx.esc
  const selected = data.spans.find((s) => s.id === state.span) ?? data.spans.find((s) => s.node === "rules") ?? data.spans[0]
  const keys = selected?.keys ?? []
  const form = (op, body) => '<form data-op="' + e(op) + '">' + body + "</form>"
  const hidden = (name, value) => '<input type="hidden" name="' + e(name) + '" value="' + e(value) + '">'
  const button = (label, primary = false) => '<button class="' + (primary ? "primary" : "outline") + '">' + e(label) + "</button>"
  const revisions = [ctx.book.revision, ...ctx.book.accepted, ...state.drafts.map((d) => d.id)]
  const position = revisions.indexOf(state.selected)
  const nav = (offset) =>
    revisions[position + offset]
      ? form("select", hidden("revision", revisions[position + offset]) + button(offset < 0 ? "Earlier" : "Later"))
      : ""
  let html =
    '<section class="box"><div class="bar"><b>Output workshop</b><small>' +
    e(revisions.length) +
    (revisions.length === 1 ? " version" : " versions") +
    ' </small></div><div class="draft">'
  html +=
    "<p>" +
    e(
      ctx.id === "smithers" ? "Keep independent tasks moving within the runner’s budget." : "Keep wallet identity and local mining in sync."
    ) +
    "</p>"
  html +=
    "<p>" +
    e(
      ctx.id === "smithers"
        ? "Promise: " +
            Math.min(data.selected.values.jobs, data.selected.values.ceiling) +
            " default workers; at most " +
            data.selected.values.ceiling +
            ". Example: request 64 → " +
            data.selected.values.ceiling +
            "."
        : "Promise: chain " +
            data.selected.values.chainId +
            "; " +
            data.selected.values.stride +
            " blocks per mine. Example: two mines → " +
            2 * data.selected.values.stride +
            " blocks."
    ) +
    "</p>"
  for (const [p, group] of data.output.entries()) {
    const contract = group.find((f) => f.id === "integration-doc")?.text.split("\n## Release contract\n\n")[1]
    if (contract) html += "<p>" + e("Profile " + (p + 1) + ": " + contract.trim()) + "</p>"
  }
  html +=
    form(
      "select",
      '<label>Version<select name="revision">' +
        revisions
          .map(
            (r, i) =>
              '<option value="' +
              e(r) +
              '"' +
              (r === state.selected ? " selected" : "") +
              ">" +
              e((r.startsWith("draft:") ? "Draft " : "Accepted ") + (i + 1) + " · " + r) +
              "</option>"
          )
          .join("") +
        "</select></label>" +
        button("Open")
    ) +
    nav(-1) +
    nav(1)
  if (selected) {
    html += "<p>" + e(selected.path + ":" + selected.line) + " · " + e(keys.map((k) => env.rules[k][0]).join(" or ")) + "</p>"
    if (keys.length === 1)
      html += form(
        "stage",
        hidden("span", selected.id) +
          '<label>Suggest a rule<input name="value" inputmode="numeric" required value="' +
          e(data.selected.values[keys[0]]) +
          '"></label><label>Why<input name="reason" maxlength="240" required></label>' +
          button("Preview edit", true)
      )
    else html += "<p>Several rules affect this value. Automatic edits are disabled.</p>"
    html += "<details><summary>Source rule and every copy</summary>"
    for (const key of keys) {
      const origins = data.spans.filter((s) => s.node === "rules" && s.keys.includes(key))
      html += "<p>" + e(env.rules[key][0] + " → generator settings → profile transformation → generated ranges") + "</p><ul>"
      html +=
        origins
          .map(
            (s) =>
              '<li><a href="#output-' +
              e(s.profile + "-" + s.file) +
              '">' +
              e(s.path + ":" + s.line + " [" + s.start + ", " + s.end + ")") +
              "</a></li>"
          )
          .join("") + "</ul>"
    }
    html +=
      "<ul>" +
      data.spans
        .filter((s) => s.keys.some((k) => keys.includes(k)))
        .map(
          (s) =>
            "<li>" +
            e(
              "Profile " +
                (s.profile + 1) +
                " · " +
                s.path +
                ":" +
                s.line +
                " · " +
                s.text +
                (s.text.toLowerCase().startsWith("0x") ? " (hex encoding)" : " (numeric output)")
            ) +
            "<details><summary>Transformation evidence</summary><code>" +
            e(
              JSON.stringify({
                current: Object.fromEntries(s.keys.map((k) => [k, data.selected.values[k]])),
                output: s.text,
                probes: s.evidence
              })
            ) +
            "</code></details></li>"
        )
        .join("") +
      "</ul></details>"
  } else html += "<p>No exact editable mappings in this revision.</p>"
  const changed = data.impact.filter((n) => n.changed)
  html += "<p>" + e(changed.length + " affected files · " + (data.impact.length - changed.length) + " unchanged") + "</p>"
  html +=
    "<details><summary>Impact by output</summary><ul>" +
    data.impact
      .map(
        (n) =>
          "<li>" + e("Profile " + (n.profile + 1) + " · " + n.node + " · " + n.path + (n.changed ? " · changed" : " · unchanged")) + "</li>"
      )
      .join("") +
    "</ul></details>"
  if (data.selected.draft) {
    html += "<p>" + e(data.selected.draft.reason) + "</p><details><summary>Proposed generator diff</summary>"
    for (const n of changed) {
      const before = data.source[n.profile].find((f) => f.path === n.path)?.text ?? ""
      const after = data.output[n.profile].find((f) => f.path === n.path).text
      html += "<p>" + e("Profile " + (n.profile + 1) + " · " + n.path) + "</p><pre><code>" + e(diff(before, after)) + "</code></pre>"
    }
    html += "</details>" + form("export", button("Export rule"))
    if (ctx.human === true) html += form("propose", button("Verify for review", true))
  }
  html += form("check", button("Run checks"))
  const audit = state.inspections.filter((a) => a.revision === state.selected).at(-1)
  if (audit) {
    html +=
      "<details open><summary>Latest checks</summary><p>" +
      e(audit.nodes.filter((n) => n.reused).length + " file inspections reused; runtime checks ran for both profiles.") +
      "</p><code>" +
      e(audit.executionId) +
      "</code><ul>"
    for (const [p, group] of audit.checks.entries())
      for (const [name, actual, expected] of group)
        html +=
          "<li>" +
          e(
            "Profile " +
              (p + 1) +
              " · " +
              name +
              ": " +
              actual +
              " / expected " +
              expected +
              (actual === expected ? " · matched" : " · mismatch")
          ) +
          "</li>"
    html +=
      "</ul><details><summary>File inspections</summary><ul>" +
      audit.nodes
        .map((n) => "<li>" + e("Profile " + (n.profile + 1) + " · " + n.path + (n.reused ? " · reused" : " · checked")) + "</li>")
        .join("") +
      "</ul></details></details>"
  }
  html +=
    "<details><summary>Exact inputs and generated files</summary><pre><code>" +
    e(
      JSON.stringify(
        { product: ctx.id, base: data.selected.base, settings: data.selected.values, original: data.selected.original },
        null,
        2
      )
    ) +
    "</code></pre>"
  for (const [p, group] of data.output.entries())
    for (const [f, file] of group.entries()) {
      const spans = data.spans.filter((s) => s.profile === p && s.file === f)
      let end = 0,
        code = ""
      for (const span of spans) {
        code += e(file.text.slice(end, span.start))
        code += span.keys.some((k) => keys.includes(k)) ? "<mark>" + e(span.text) + "</mark>" : e(span.text)
        end = span.end
      }
      code += e(file.text.slice(end))
      html +=
        '<details id="output-' +
        e(p + "-" + f) +
        '"><summary>' +
        e("Profile " + (p + 1) + " · " + file.path) +
        "</summary><pre><code>" +
        code +
        "</code></pre>"
      for (const span of spans) html += form("select", hidden("span", span.id) + button("Inspect " + span.text + " · line " + span.line))
      html += "</details>"
    }
  html += "</details>"
  if (ctx.human === true)
    html +=
      "<details><summary>Import a rule</summary>" +
      form("import", '<label>Draft JSON<textarea name="json" maxlength="8192" required></textarea></label>' + button("Import")) +
      "</details>"
  if (ctx.human === true) html += form("discard", button("Clear drafts"))
  html += "</div></section>"
  return html
}
