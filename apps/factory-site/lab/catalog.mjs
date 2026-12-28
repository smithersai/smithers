const SCHEMA = "smithers/catalog/1"
const SCOPES = ["repository", "system", "shared"]
const ACTIONS = ["inspect", "search", "reproduce", "edit", "test", "review", "document"]
const AGENTS = ["Codex", "Claude Code", "Gemini", "Other MCP"]
const BAD = new Set(["__proto__", "constructor", "prototype"])
const LIMITS = { jobs: 64, ceiling: 64, chainId: 2147483647, stride: 1000 }
const fail = (message) => {
  throw Error(message)
}
const bytes = (value) => new TextEncoder().encode(JSON.stringify(value)).length
function safe(value, depth = 0, budget = { n: 0 }) {
  if (++budget.n > 18000 || depth > 18) fail("JSON is too complex")
  if (value === null || typeof value === "boolean" || typeof value === "string") return
  if (typeof value === "number" && Number.isFinite(value)) return
  if (!value || typeof value !== "object") fail("Use plain JSON values")
  const array = Array.isArray(value)
  if (Object.getPrototypeOf(value) !== (array ? Array.prototype : Object.prototype) && Object.getPrototypeOf(value) !== null)
    fail("Use plain JSON objects")
  if (Reflect.ownKeys(value).some((k) => typeof k !== "string" || BAD.has(k))) fail("Unsafe JSON key")
  for (const [key, d] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
    if (array && key === "length") continue
    if (!d.enumerable || !Object.hasOwn(d, "value") || (array && !/^(0|[1-9][0-9]*)$/.test(key))) fail("Use plain JSON properties")
    safe(d.value, depth + 1, budget)
  }
  if (array && Object.keys(value).length !== value.length) fail("Sparse arrays are not supported")
}
function object(value, keys, required = keys) {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("Expected an object")
  if (Object.keys(value).some((k) => !keys.includes(k)) || required.some((k) => !Object.hasOwn(value, k)))
    fail("Missing or unknown fields: " + keys.join(", "))
  return value
}
function text(value, label, max = 240) {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value !== value.trim() ||
    value.length > max ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)
  )
    fail("Invalid " + label)
  return value
}
function id(value) {
  text(value, "identifier", 80)
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(value) || BAD.has(value)) fail("Invalid identifier")
  return value
}
function integer(value, min = 1, max = 999999999) {
  if (typeof value === "string" && /^(0|[1-9][0-9]*)$/.test(value)) value = Number(value)
  if (!Number.isSafeInteger(value) || value < min || value > max) fail("Invalid integer")
  return value
}
function list(value, max, min = 0) {
  if (!Array.isArray(value) || value.length < min || value.length > max) fail("Invalid list length")
  return value
}
function one(value, values) {
  if (!values.includes(value)) fail("Choose one of: " + values.join(", "))
  return value
}
function parse(value) {
  if (typeof value !== "string") return value
  if (value.length > 262144) fail("JSON exceeds 256 KiB")
  try {
    return JSON.parse(value)
  } catch {
    fail("Invalid JSON")
  }
}
const clone = (value) => JSON.parse(JSON.stringify(value))
const stable = (value) =>
  JSON.stringify(value, function (key, v) {
    return v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v
  })
const ref = (item) => [item.scope, item.name, item.revision].join("/")
function identity(item) {
  one(item.scope, SCOPES)
  id(item.name)
  id(item.revision)
}
function steps(value) {
  for (const step of list(value, 32, 1)) {
    object(step, ["action", "agent"])
    one(step.action, ACTIONS)
    one(step.agent, AGENTS)
  }
}
function component(item) {
  object(item, ["scope", "name", "revision", "owner", "steps"])
  identity(item)
  text(item.owner, "owner", 100)
  steps(item.steps)
}
function reference(item) {
  object(item, ["scope", "name", "revision"])
  identity(item)
}
function output(item) {
  object(item, ["key", "value", "steps"])
  one(item.key, ["jobs", "ceiling", "chainId", "stride"])
  if (typeof item.value !== "number") fail("Fixture values must be numbers")
  integer(item.value, 1, LIMITS[item.key])
  steps(item.steps)
}
function workflow(item) {
  object(item, ["scope", "name", "revision", "owner", "interface", "permissions", "steps", "components", "tests"])
  identity(item)
  text(item.owner, "owner", 100)
  object(item.interface, ["key", "min", "max", "default"])
  one(item.interface.key, ["jobs", "ceiling", "chainId", "stride"])
  for (const key of ["min", "max", "default"]) {
    if (typeof item.interface[key] !== "number") fail("Interface bounds must be numbers")
    integer(item.interface[key], 1, LIMITS[item.interface.key])
  }
  if (item.interface.min > item.interface.max) fail("Invalid interface range")
  integer(item.interface.default, item.interface.min, item.interface.max)
  list(item.permissions, 2, 1).forEach((p) => one(p, ["human", "agent"]))
  if (!item.permissions.includes("human") || new Set(item.permissions).size !== item.permissions.length)
    fail("Human permission is required; permissions must be unique")
  list(item.steps, 32).forEach((s) => steps([s]))
  list(item.components, 16).forEach(reference)
  if (new Set(item.components.map((c) => c.scope + "/" + c.name)).size !== item.components.length) fail("Duplicate component")
  for (const test of list(item.tests, 12, 1)) {
    object(test, ["input", "expected"])
    if (typeof test.input !== "number") fail("Test inputs must be numbers")
    integer(test.input, item.interface.min, item.interface.max)
    output(test.expected)
  }
}
function evidence(command) {
  object(command, ["command", "exitCode", "output"])
  text(command.command, "observed command", 1000)
  if (typeof command.exitCode !== "number") fail("Exit code must be a number")
  integer(command.exitCode, 0, 255)
  text(command.output, "redacted output", 6000)
  const secret =
    /-----BEGIN .*PRIVATE KEY-----|\b(?:sk-[a-zA-Z0-9_-]{16,}|gh[pousr]_[a-zA-Z0-9]{16,})|\b(?:authorization|password|api[_-]?key|token)\s*[:=]\s*(?!\[REDACTED\])\S+/i
  if (secret.test(command.command + "\n" + command.output)) fail("Redact credentials as [REDACTED]")
}
function diagnostic(item) {
  object(item, ["id", "repository", "revision", "failure", "reproduce", "verify", "observations", "traces", "redactions"])
  id(item.id)
  text(item.repository, "repository", 200)
  text(item.revision, "repository revision", 100)
  text(item.failure, "failure", 500)
  evidence(item.reproduce)
  evidence(item.verify)
  if (item.reproduce.exitCode === 0 || item.verify.exitCode !== 0) fail("Supply a failed reproduction and successful verification")
  list(item.observations, 12).forEach(evidence)
  list(item.traces, 12, 1).forEach((t) => text(t, "trace", 2000))
  list(item.redactions, 12, 1).forEach((t) => text(t, "redaction note", 300))
  for (const value of [item.failure, ...item.traces, ...item.redactions])
    evidence({ command: "redaction review", exitCode: 0, output: value })
}
function compile(state, item, value = item.interface.default) {
  value = integer(value, item.interface.min, item.interface.max)
  const all = item.components
    .flatMap((c) => {
      const found = state.components.find((v) => ref(v) === ref(c))
      if (!found) fail("Missing component " + ref(c))
      return found.steps
    })
    .concat(item.steps)
  steps(all)
  return { key: item.interface.key, value, steps: clone(all) }
}
function normalize(input) {
  safe(input)
  object(input, ["schema", "components", "workflows", "overrides", "diagnostics", "skills"], [])
  if (bytes(input) > 262144) fail("Catalog exceeds 256 KiB")
  const state = Object.keys(input).length
    ? clone(input)
    : { schema: SCHEMA, components: [], workflows: [], overrides: [], diagnostics: [], skills: [] }
  object(state, ["schema", "components", "workflows", "overrides", "diagnostics", "skills"])
  one(state.schema, [SCHEMA])
  list(state.components, 96).forEach(component)
  list(state.workflows, 96).forEach(workflow)
  list(state.diagnostics, 16).forEach(diagnostic)
  for (const key of ["components", "workflows", "diagnostics", "skills", "overrides"]) {
    const keys = state[key].map((v) => (key === "overrides" ? v.name : key === "skills" || key === "diagnostics" ? v.id : ref(v)))
    if (new Set(keys).size !== keys.length) fail("Duplicate " + key)
  }
  for (const item of state.workflows) compile(state, item)
  for (const pin of list(state.overrides, 64)) {
    reference(pin)
    if (!state.workflows.some((w) => ref(w) === ref(pin))) fail("Override references a missing workflow")
  }
  for (const skill of list(state.skills, 16)) {
    object(skill, ["id", "diagnostic", "title", "trial"])
    id(skill.id)
    id(skill.diagnostic)
    text(skill.title, "skill title", 120)
    const d = state.diagnostics.find((d) => d.id === skill.diagnostic)
    if (!d) fail("Missing diagnostic")
    if (skill.trial !== null) validateTrial(skill.trial, d)
  }
  return state
}
function validateTrial(trial, d) {
  object(trial, ["workspace", "revision", "clean", "withoutChat", "failure", "reproduce"])
  text(trial.workspace, "clean workspace", 200)
  if (trial.revision !== d.revision || trial.clean !== true || trial.withoutChat !== true || trial.failure !== d.failure)
    fail("Trial must report the same failure at the same revision in a clean workspace without the original chat")
  evidence(trial.reproduce)
  if (trial.reproduce.exitCode === 0) fail("Trial must reproduce the failure")
}
function resolve(state, name) {
  id(name)
  const candidates = state.workflows.filter((w) => w.name === name)
  const pin = state.overrides.find((p) => p.name === name)
  const winner = pin
    ? candidates.find((w) => ref(w) === ref(pin))
    : SCOPES.map((scope) => candidates.filter((w) => w.scope === scope).at(-1)).find(Boolean)
  if (!winner) fail("Workflow not found")
  return {
    definition: winner,
    pinned: Boolean(pin),
    shadowed: candidates.filter((w) => w !== winner).map((w) => ({ scope: w.scope, owner: w.owner, revision: w.revision }))
  }
}
function tests(state, item) {
  return item.tests.map((test, index) => {
    const actual = compile(state, item, test.input)
    const passed = stable(actual) === stable(test.expected)
    return { index: index + 1, passed, actual, expected: test.expected }
  })
}
function append(items, item, key = ref) {
  const existing = items.find((v) => key(v) === key(item))
  if (existing && stable(existing) !== stable(item)) fail("Revision already exists; choose a new revision")
  if (!existing) items.push(clone(item))
}
function skillText(skill, d) {
  const block = (value) => {
    const fence = "`".repeat(Math.max(3, ...(value.match(/`+/g) || []).map((s) => s.length + 1)))
    return fence + "text\n" + value + "\n" + fence
  }
  const sample = (e) => block(e.command) + "\nReported exit: " + e.exitCode + "\n" + block(e.output)
  return (
    "---\nname: " +
    skill.id +
    "\ndescription: " +
    JSON.stringify(skill.title) +
    "\n---\n\n# " +
    skill.title +
    "\n\nObserve " +
    d.repository +
    " at " +
    d.revision +
    ".\n\nFailure: " +
    d.failure +
    "\n\n## Observe\n\n" +
    d.observations.map(sample).join("\n\n") +
    "\n\n## Reproduce\n\n" +
    sample(d.reproduce) +
    "\n\n## Traces\n\n" +
    d.traces.map(block).join("\n\n") +
    "\n\n## Verify\n\n" +
    sample(d.verify) +
    "\n\n## Redactions\n\n" +
    d.redactions.join("\n") +
    "\n\n## Independent trial\n\nUse a fresh agent in a clean workspace at the pinned revision, without the original chat. Follow these observations and reproduce the stated failure. Record the workspace, command, exit and redacted output with trial. Evidence above is maintainer-reported; commands are never executed by this catalog.\n"
  )
}
const FIELDS = {
  resolve: ["name"],
  test: ["name"],
  run: ["name", "value", "reason", "issue"],
  export: [],
  import: ["json"],
  component: ["json"],
  workflow: ["json"],
  override: ["name", "scope", "revision"],
  unpin: ["name"],
  impact: ["scope", "name"],
  upgrade: ["scope", "name", "from", "to", "workflows", "revision"],
  diagnose: ["json"],
  skill: ["id", "diagnostic", "title"],
  trial: ["id", "json"],
  skillDiff: ["id"]
}
const READ = new Set(["resolve", "test", "export", "impact", "skillDiff", "run"])
export async function apply(input, command, ctx) {
  const state = normalize(input)
  safe(command)
  if (bytes(command) > 262144) fail("Command exceeds 256 KiB")
  if (!command || typeof command.op !== "string") fail("Choose a catalog operation")
  if (!Object.hasOwn(FIELDS, command.op)) fail("Unknown catalog operation")
  object(command, ["op", ...FIELDS[command.op]], ["op"])
  const op = command.op
  if (!READ.has(op) && ctx.human !== true) fail("A maintainer must make catalog changes")
  let result = null,
    proposal,
    download,
    message = "Catalog updated"
  if (["component", "workflow", "diagnose"].includes(op)) {
    const item = parse(command.json)
    safe(item)
    const [key, check] =
      op === "component" ? ["components", component] : op === "workflow" ? ["workflows", workflow] : ["diagnostics", diagnostic]
    check(item)
    append(state[key], item, op === "diagnose" ? (v) => v.id : ref)
  } else if (op === "import") {
    const imported = parse(command.json)
    safe(imported)
    object(imported, ["schema", "components", "workflows", "overrides", "diagnostics", "skills"])
    const incoming = normalize(imported)
    for (const key of ["components", "workflows", "diagnostics", "skills"]) {
      for (const item of incoming[key]) append(state[key], item, ["diagnostics", "skills"].includes(key) ? (v) => v.id : ref)
    }
    for (const pin of incoming.overrides) {
      const old = state.overrides.find((p) => p.name === pin.name)
      if (old && ref(old) !== ref(pin)) fail("Conflicting override; unpin it before import")
      if (!old) state.overrides.push(pin)
    }
    message = "Catalog imported; evidence remains reported"
  } else if (op === "export") {
    result = state
    download = { name: "catalog.json", text: JSON.stringify(state, null, 2) + "\n" }
    message = "Catalog exported"
  } else if (["resolve", "test", "run"].includes(op)) {
    const selected = resolve(state, command.name)
    const item = selected.definition
    result = { ...selected, tests: tests(state, item) }
    message = "Resolved " + ref(item)
    if (op === "run") {
      if (!item.permissions.includes(ctx.human === true ? "human" : "agent")) fail("This workflow requires a maintainer")
      if (result.tests.some((t) => !t.passed)) fail("Workflow fixtures failed; publish a corrected revision")
      const normalized = compile(state, item, command.value === undefined ? item.interface.default : command.value)
      const contract = ctx.core?.contracts?.[ctx.id]?.[normalized.key]
      if (!contract || normalized.value > contract[2]) fail("Workflow setting is outside this product contract")
      proposal = { ...normalized, reason: text(command.reason, "run reason") }
      if (command.issue !== undefined) proposal.issue = integer(command.issue)
      ctx.core.preview(ctx.book, { ...proposal, base: ctx.base, op: "change" })
      result = { ...result, normalized }
      message = "Workflow proposed for verification and review"
    } else if (op === "test") message = result.tests.every((t) => t.passed) ? "All catalog fixtures passed" : "Catalog fixtures failed"
  } else if (op === "override") {
    const pin = { scope: command.scope, name: command.name, revision: command.revision }
    reference(pin)
    state.overrides = state.overrides.filter((p) => p.name !== pin.name).concat(pin)
  } else if (op === "unpin") {
    id(command.name)
    if (!state.overrides.some((p) => p.name === command.name)) fail("No override to remove")
    state.overrides = state.overrides.filter((p) => p.name !== command.name)
  } else if (op === "impact" || op === "upgrade") {
    one(command.scope, SCOPES)
    id(command.name)
    const affected = state.workflows.filter((w) => w.components.some((c) => c.scope === command.scope && c.name === command.name))
    result = affected.map((w) => ({
      scope: w.scope,
      name: w.name,
      revision: w.revision,
      pinned: w.components.find((c) => c.scope === command.scope && c.name === command.name).revision
    }))
    if (!state.components.some((c) => c.scope === command.scope && c.name === command.name)) fail("Component not found")
    message = "Every dependent revision is listed; upgrades create selected revisions only"
    if (op === "upgrade") {
      id(command.from)
      id(command.to)
      id(command.revision)
      if (command.from === command.to) fail("Choose a different component revision")
      for (const revision of [command.from, command.to])
        if (!state.components.some((c) => c.scope === command.scope && c.name === command.name && c.revision === revision))
          fail("Component revision not found")
      const selected = parse(command.workflows)
      safe(selected)
      for (const chosen of list(selected, 32, 1)) {
        object(chosen, ["scope", "name", "revision", "tests"], ["scope", "name", "revision"])
        identity(chosen)
      }
      if (
        new Set(selected.map(ref)).size !== selected.length ||
        new Set(selected.map((w) => w.scope + "/" + w.name)).size !== selected.length
      )
        fail("Choose one revision per workflow")
      for (const chosen of selected) {
        const source = affected.find((w) => ref(w) === ref(chosen))
        if (!source || !source.components.some((c) => c.scope === command.scope && c.name === command.name && c.revision === command.from))
          fail("Selected workflow does not use the source revision")
        const next = clone(source)
        next.revision = command.revision
        next.components.find((c) => c.scope === command.scope && c.name === command.name).revision = command.to
        if (chosen.tests !== undefined) next.tests = clone(chosen.tests)
        workflow(next)
        // Never regenerate expected results from the implementation under test.
        if (tests(state, next).some((t) => !t.passed))
          fail("Upgrade changes fixture output; publish a workflow revision with reviewed tests")
        append(state.workflows, next)
      }
      message = "Selected workflows upgraded; other pins preserved"
    }
  } else if (op === "skill") {
    const skill = { id: id(command.id), diagnostic: id(command.diagnostic), title: text(command.title, "skill title", 120), trial: null }
    append(state.skills, skill, (v) => v.id)
    message = "Skill draft saved from reported evidence"
  } else if (op === "trial") {
    const skill = state.skills.find((s) => s.id === id(command.id))
    if (!skill) fail("Skill not found")
    const trial = parse(command.json)
    safe(trial)
    validateTrial(
      trial,
      state.diagnostics.find((d) => d.id === skill.diagnostic)
    )
    skill.trial = clone(trial)
    message = "Independent trial report recorded"
  } else if (op === "skillDiff") {
    const skill = state.skills.find((s) => s.id === id(command.id))
    if (!skill) fail("Skill not found")
    const body = skillText(
      skill,
      state.diagnostics.find((d) => d.id === skill.diagnostic)
    )
    const path = ".agents/skills/" + skill.id + "/SKILL.md"
    const lines = body.trimEnd().split("\n")
    download = {
      name: skill.id + ".patch",
      text:
        "diff --git a/" +
        path +
        " b/" +
        path +
        "\nnew file mode 100644\n--- /dev/null\n+++ b/" +
        path +
        "\n@@ -0,0 +1," +
        lines.length +
        " @@\n" +
        lines.map((line) => "+" + line).join("\n") +
        "\n"
    }
    result = { path, text: body, trial: skill.trial === null ? "pending" : "maintainer-reported" }
    message = "Skill diff exported"
  }
  const next = normalize(state)
  return {
    state: next,
    message,
    ...(result !== null ? { result: clone(result) } : {}),
    ...(proposal ? { proposal } : {}),
    ...(download ? { download } : {})
  }
}

export function render(input, ctx) {
  const state = normalize(input)
  const e = (value) => ctx.esc(String(value))
  const hidden = (name, value) => `<input type="hidden" name="${e(name)}" value="${e(value)}">`
  const field = (name, label, value = "") => `<label>${e(label)}<input name="${e(name)}" value="${e(value)}" required></label>`
  const area = (name, label) => `<label>${e(label)}<textarea name="${e(name)}" required></textarea></label>`
  const form = (op, body, label, primary = false) =>
    `<form data-op="${e(op)}">${body}<button class="${primary ? "primary" : "outline"}">${e(label)}</button></form>`
  const box = (title, count, body) =>
    `<section class="box"><div class="bar"><b>${e(title)}</b><small>${e(count)}</small></div><div class="draft">${body}</div></section>`
  const maintain = ctx.human === true
  const names = [...new Set(state.workflows.map((w) => w.name))]
  let workflows = "<p>Repository, system, shared. Newest published revision wins within a scope; overrides stay pinned.</p>"
  for (const name of names) {
    const { definition: w, shadowed, pinned } = resolve(state, name)
    workflows += `<details open><summary>${e(name)} · ${e(w.scope)} · ${e(w.revision)}</summary><p>Owner: ${e(w.owner)}. ${e(pinned ? "Override pinned." : "Scope precedence.")} MCP resolves this same revision.</p><p>Shadowed: ${e(shadowed.map((s) => s.scope + "/" + s.revision + " (" + s.owner + ")").join(", ") || "none")}</p><p>${e(w.interface.key)}: ${e(w.interface.min)}–${e(w.interface.max)}. Access: ${e(w.permissions.join(", "))}.</p>`
    workflows += `<ol>${compile(state, w)
      .steps.map((s) => `<li>${e(s.action)} · ${e(s.agent)}</li>`)
      .join("")}</ol><details><summary>Package and fixtures</summary><pre><code>${e(JSON.stringify(w, null, 2))}</code></pre></details>`
    workflows += form("resolve", hidden("name", name), "Inspect package") + form("test", hidden("name", name), "Check fixtures")
    if (maintain || w.permissions.includes("agent"))
      workflows += form(
        "run",
        hidden("name", name) + field("value", "Value", w.interface.default) + field("reason", "Reason"),
        "Propose workflow",
        true
      )
    if (maintain)
      workflows +=
        form(
          "override",
          hidden("name", name) + field("scope", "Scope", w.scope) + field("revision", "Revision", w.revision),
          "Pin revision"
        ) + (pinned ? form("unpin", hidden("name", name), "Use scope precedence") : "")
    workflows += "</details>"
  }
  if (!names.length && maintain) {
    const smithers = ctx.id === "smithers"
    const key = smithers ? "ceiling" : "stride"
    const name = smithers ? "limit-workers" : "mine-batch"
    const steps = [
      { action: "reproduce", agent: "Codex" },
      { action: "test", agent: "Claude Code" }
    ]
    const starter = {
      scope: "repository",
      name,
      revision: "1",
      owner: "maintainers",
      interface: { key, min: 1, max: smithers ? 64 : 1000, default: 2 },
      permissions: ["human", "agent"],
      components: [],
      steps,
      tests: [{ input: 2, expected: { key, value: 2, steps } }]
    }
    workflows += `<p>No workflows yet. Try a two-step workflow. Codex reproduces the problem and Claude Code checks the change. Adding it saves assignments for review. It starts no agents.</p>
      <details><summary>Review ${name}</summary>${form("workflow", '<label>Package and expected plan<textarea name="json" rows="12" required>' + e(JSON.stringify(starter, null, 2)) + "</textarea></label>", "Add starter workflow", true)}</details>`
  }
  let components = "<p>Every workflow pins its components. An upgrade creates only the selected workflow revisions.</p>"
  for (const c of state.components) {
    const users = state.workflows.filter((w) => w.components.some((r) => ref(r) === ref(c)))
    components +=
      `<details><summary>${e(ref(c))} · ${e(c.owner)}</summary><p>Used by: ${e(users.map(ref).join(", ") || "none")}</p>` +
      form("impact", hidden("scope", c.scope) + hidden("name", c.name), "List all dependents")
    if (maintain)
      components += form(
        "upgrade",
        hidden("scope", c.scope) +
          hidden("name", c.name) +
          hidden("from", c.revision) +
          field("to", "Target component revision") +
          field("revision", "New workflow revision") +
          area("workflows", "Selected workflows (JSON array; optional reviewed tests)"),
        "Upgrade selected"
      )
    components += "</details>"
  }
  let skills =
    "<p>Observed commands are stored, never executed. Redact secrets before saving. Independent trials are maintainer reports.</p>"
  for (const s of state.skills) {
    const d = state.diagnostics.find((d) => d.id === s.diagnostic)
    skills +=
      `<details><summary>${e(s.title)} · ${e(s.trial ? "trial reported" : "trial pending")}</summary><p>${e(d.repository)} · ${e(d.revision)}</p><p>${e(d.failure)}</p>` +
      form("skillDiff", hidden("id", s.id), "Export skill diff")
    if (maintain) skills += form("trial", hidden("id", s.id) + area("json", "Clean workspace trial (JSON)"), "Record independent trial")
    skills += "</details>"
  }
  for (const d of state.diagnostics)
    skills += `<details><summary>${e(d.id)} · ${e(d.repository)}</summary><p>${e(d.failure)}</p><pre><code>${e(JSON.stringify(d, null, 2))}</code></pre></details>`
  if (maintain)
    skills += `<details><summary>Record investigation</summary>${form("diagnose", area("json", "Diagnostic evidence (JSON)"), "Save evidence")}${form("skill", field("id", "Skill identifier") + field("diagnostic", "Diagnostic identifier") + field("title", "Title"), "Draft skill")}</details>`
  let exchange = form("export", "", "Export catalog")
  if (maintain)
    exchange += `<details><summary>Add or import</summary>${form("component", area("json", "Versioned component (JSON)"), "Add component")}${form("workflow", area("json", "Workflow package (JSON)"), "Add workflow")}${form("import", area("json", "Catalog (JSON)"), "Import catalog")}</details>`
  return (
    box("Workflows", names.length, workflows) +
    box("Shared components", state.components.length, components) +
    box("Repository skills", state.skills.length, skills) +
    box("Catalog files", state.workflows.length + " revisions", exchange)
  )
}
