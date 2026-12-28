const LIMIT = 256 * 1024
const TTL = 10 * 60 * 1000
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SHA = /^[0-9a-f]{64}$/
const BAD = new Set(["__proto__", "prototype", "constructor"])
const PURPOSES = ["maintenance", "review", "reproduction"]
const STATUSES = ["available", "busy", "offline"]
const OPS = {
  inspect: [],
  register: ["name", "purpose", "status"],
  refresh: ["environment", "status"],
  select: ["environment"],
  removeEnvironment: ["environment"],
  capture: ["name", "run", "phase"],
  import: ["json"],
  export: ["snapshot"],
  removeSnapshot: ["snapshot"],
  restore: ["snapshot", "name"],
  edit: ["draft", "key", "value", "reason"],
  rerun: ["draft"],
  terminate: ["draft"],
  attach: ["draft"],
  removeDraft: ["draft"],
  propose: ["draft"]
}
const AGENT = new Set(["inspect", "capture", "export", "edit", "rerun"])

function fail(message) {
  throw Error(message)
}
function check(ok, message) {
  if (!ok) fail(message)
}
function json(value) {
  let nodes = 0
  function walk(v, depth) {
    check(++nodes <= 40000 && depth <= 24, "Data is too complex")
    if (v === null || typeof v === "boolean" || typeof v === "string") return
    if (typeof v === "number") return check(Number.isFinite(v), "Invalid number")
    check(v && typeof v === "object", "Use JSON data only")
    check(Array.isArray(v) || Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null, "Invalid object")
    for (const key of Reflect.ownKeys(v)) {
      check(typeof key === "string" && !BAD.has(key), "Unsafe field")
      if (Array.isArray(v) && key === "length") continue
      const d = Object.getOwnPropertyDescriptor(v, key)
      check(d.enumerable && Object.hasOwn(d, "value"), "Invalid data field")
      walk(d.value, depth + 1)
    }
    if (Array.isArray(v))
      check(Object.keys(v).length === v.length && Object.keys(v).every((key, i) => key === String(i)), "Use dense arrays only")
  }
  walk(value, 0)
  const text = JSON.stringify(value)
  check(new TextEncoder().encode(text).length <= LIMIT, "Storage limit reached; export and remove old items")
  return JSON.parse(text)
}
function shape(v, keys, required = keys) {
  check(v && !Array.isArray(v) && typeof v === "object", "Expected an object")
  check(Object.keys(v).every((k) => keys.includes(k)) && required.every((k) => Object.hasOwn(v, k)), "Unexpected or missing field")
}
function text(v, max = 80) {
  check(typeof v === "string" && v.trim().length > 0 && v.length <= max && !/[\u0000-\u001f\u007f]/u.test(v), "Invalid text")
  check(!/(?:-----BEGIN|Bearer\s+|(?:password|token|secret|api[_ -]?key|authorization)\s*[:=])/i.test(v), "Remove credentials from text")
  return v.trim()
}
function uuid(v) {
  check(typeof v === "string" && UUID.test(v), "Invalid identifier")
  return v
}
function digest(v) {
  check(typeof v === "string" && SHA.test(v), "Invalid digest")
  return v
}
function pin(v) {
  check(typeof v === "string" && /^[0-9a-f]{7,64}$/.test(v), "Invalid revision pin")
  return v
}
function time(v) {
  check(typeof v === "string" && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v, "Invalid time")
  return v
}
function choice(v, options) {
  check(options.includes(v), "Invalid choice")
  return v
}
function integer(v, min, max) {
  check(typeof v === "number" ? Number.isSafeInteger(v) : typeof v === "string" && /^[1-9][0-9]*$/.test(v), "Use a whole number")
  const n = Number(v)
  check(Number.isSafeInteger(n) && n >= min && n <= max, "Number is out of range")
  return n
}
function input(v, ctx) {
  shape(v, ["base", "op", "reason", "key", "value", "index", "issue", "steps"], ["base", "op", "reason"])
  pin(v.base)
  text(v.reason, 240)
  choice(v.op, ["change", "restore", "fold", "split", "up", "remove"])
  const keys = ["base", "op", "reason", "issue"]
  if (v.op === "change") {
    keys.push("key", "value", "steps")
    const contract = ctx.core.contracts[ctx.id]
    check(typeof v.key === "string" && !BAD.has(v.key) && Object.hasOwn(contract, v.key), "Unknown rule")
    check(typeof v.value === "number", "Rule value must be numeric")
    integer(v.value, 1, contract[v.key][2])
  } else if (["restore", "split", "up", "remove"].includes(v.op)) {
    keys.push("index")
    check(Number.isInteger(v.index) && v.index >= 0 && v.index <= 512, "Invalid rule index")
  }
  check(
    Object.keys(v).every((k) => keys.includes(k)),
    "Unexpected intent field"
  )
  if (Object.hasOwn(v, "issue")) {
    check(typeof v.issue === "number", "Invalid issue")
    integer(v.issue, 1, 999999999)
  }
  if (Object.hasOwn(v, "steps")) {
    check(Array.isArray(v.steps) && v.steps.length <= 32, "Invalid assignments")
    for (const step of v.steps) {
      shape(step, ["action", "agent"])
      choice(step.action, ctx.core.actions)
      choice(step.agent, ctx.core.agents)
    }
  }
}
function manifest(v, ctx) {
  shape(v, ["schema", "id", "revision", "name", "createdAt", "recipe", "files", "failure", "digest"])
  check(v.schema === "smithers/environments/1" && v.id === ctx.id, "Wrong snapshot product or version")
  pin(v.revision)
  check(v.revision === ctx.book.revision, "Generator pin differs; open the matching workshop revision")
  text(v.name)
  time(v.createdAt)
  digest(v.digest)
  shape(v.recipe, ["schema", "id", "revision", "decisions"])
  check(v.recipe.schema === "smithers/rules/1" && v.recipe.id === v.id && v.recipe.revision === v.revision, "Wrong recipe pin")
  check(Array.isArray(v.recipe.decisions) && v.recipe.decisions.length <= 512, "Too many decisions")
  for (const decision of v.recipe.decisions) {
    shape(decision, ["input", "output"])
    input(decision.input, ctx)
    digest(decision.output)
  }
  check(Array.isArray(v.files) && v.files.length >= 1 && v.files.length <= 4, "Invalid source profiles")
  for (const group of v.files) {
    check(Array.isArray(group) && group.length > 0 && group.length <= 64, "Invalid source pins")
    const seen = new Set()
    for (const file of group) {
      shape(file, ["path", "sha"])
      text(file.path, 240)
      digest(file.sha)
      check(
        !/[:\\]/.test(file.path) &&
          !file.path.startsWith("/") &&
          file.path.split("/").every((p) => p && p !== "." && p !== "..") &&
          !seen.has(file.path),
        "Unsafe or duplicate source path"
      )
      seen.add(file.path)
    }
  }
  if (v.failure !== null) {
    shape(v.failure, ["input", "key", "output", "phase"])
    choice(v.failure.phase, ["before", "after"])
    input(v.failure.input, ctx)
    digest(v.failure.key)
    digest(v.failure.output)
  }
}
function readState(raw, ctx) {
  const s = json(raw)
  check(s && !Array.isArray(s) && typeof s === "object", "Expected environment state")
  if (!Object.keys(s).length) return { version: 1, environments: [], snapshots: [], drafts: [], selected: null }
  shape(s, ["version", "environments", "snapshots", "drafts", "selected"])
  check(s.version === 1, "Unknown environment state version")
  const ids = new Set()
  for (const [key, max] of [
    ["environments", 12],
    ["snapshots", 16],
    ["drafts", 12]
  ]) {
    check(Array.isArray(s[key]) && s[key].length <= max, "Too many " + key)
    for (const entry of s[key]) {
      uuid(entry.id)
      check(!ids.has(entry.id), "Duplicate identifier")
      ids.add(entry.id)
      if (key === "environments") {
        shape(entry, ["id", "name", "purpose", "status", "checkedAt", "base"])
        text(entry.name)
        choice(entry.purpose, PURPOSES)
        choice(entry.status, STATUSES)
        time(entry.checkedAt)
        pin(entry.base)
      } else if (key === "snapshots") {
        shape(entry, ["id", "manifest"])
        manifest(entry.manifest, ctx)
      } else {
        shape(entry, ["id", "name", "snapshot", "input", "worker", "environment", "last"])
        text(entry.name)
        uuid(entry.snapshot)
        uuid(entry.environment)
        choice(entry.worker, ["attached", "terminated"])
        if (entry.input !== null) input(entry.input, ctx)
        if (entry.last !== null) {
          shape(entry.last, ["time", "inputDigest", "key", "output", "passed", "reproduced"])
          time(entry.last.time)
          digest(entry.last.inputDigest)
          pin(entry.last.key)
          digest(entry.last.output)
          check(typeof entry.last.passed === "boolean" && [null, true, false].includes(entry.last.reproduced), "Invalid rerun result")
        }
      }
    }
  }
  for (const d of s.drafts) {
    find(s.snapshots, d.snapshot)
    find(s.environments, d.environment)
  }
  if (s.selected !== null) {
    shape(s.selected, ["id", "checkedAt", "base"])
    find(s.environments, uuid(s.selected.id))
    time(s.selected.checkedAt)
    pin(s.selected.base)
  }
  return s
}
function find(list, id) {
  const v = list.find((v) => v.id === id)
  check(v, "Item not found")
  return v
}
function fresh(e, ctx) {
  const age = Date.parse(ctx.now) - Date.parse(e.checkedAt)
  return e.status === "available" && e.base === ctx.base && age >= 0 && age < TTL
}
function selected(s, ctx) {
  check(s.selected, "Choose an environment first")
  const e = find(s.environments, s.selected.id)
  check(
    fresh(e, ctx) && e.checkedAt === s.selected.checkedAt && e.base === s.selected.base,
    "Environment choice is stale or unavailable; refresh and select it again"
  )
  return e
}
function attached(s, d, ctx) {
  check(d.worker === "attached", "Worker attachment is terminated; select an environment and attach again")
  check(fresh(find(s.environments, d.environment), ctx), "Environment is stale or unavailable; refresh it before rerunning")
}
async function pins(book, ctx) {
  const stack = ctx.core.current(book)
  return Promise.all(
    ctx.core
      .files(ctx.id, stack, !stack.length)
      .map((group) => Promise.all(group.map(async (f) => ({ path: f.path, sha: await ctx.hash(f.text) }))))
  )
}
async function seal(m, ctx) {
  const { digest: ignored, ...body } = m
  return ctx.hash(body)
}
async function replay(m, ctx) {
  check((await seal(m, ctx)) === m.digest, "Snapshot digest mismatch")
  const book = await ctx.core.replay(json(m.recipe))
  const actual = await pins(book, ctx)
  check(
    actual.length === m.files.length &&
      actual.every(
        (group, i) =>
          group.length === m.files[i].length && group.every((f, j) => f.path === m.files[i][j].path && f.sha === m.files[i][j].sha)
      ),
    "Source pins differ; use the matching generator and dependencies"
  )
  if (m.failure) {
    check(m.failure.input.base === ctx.core.head(book), "Failure base differs from saved decisions")
    const run = await ctx.core.verify(
      { ...book, runs: book.runs.filter((r) => r.key !== m.failure.key) },
      json(m.failure.input),
      "environment-restore"
    )
    check(
      run.key === m.failure.key && run.output === m.failure.output && run[m.failure.phase]?.passed === false,
      "Pinned failure did not reproduce"
    )
  }
  return book
}
function capacity(list, max) {
  check(list.length < max, "Item limit reached; remove an old item first")
}
function newId(s, ctx) {
  uuid(ctx.uid)
  check(![...s.environments, ...s.snapshots, ...s.drafts].some((e) => e.id === ctx.uid), "Identifier already used")
  return ctx.uid
}

export async function apply(state, command, ctx) {
  const s = readState(state, ctx)
  const c = json(command)
  check(c && !Array.isArray(c) && typeof c === "object", "Expected a command")
  check(typeof c.op === "string" && Object.hasOwn(OPS, c.op), "Unknown environment action")
  shape(c, ["op", ...OPS[c.op]], ["op", ...OPS[c.op].filter((k) => !(c.op === "capture" && ["run", "phase"].includes(k)))])
  check(ctx.human === true || AGENT.has(c.op), "This action requires a human maintainer")
  time(ctx.now)
  pin(ctx.base)
  let message = "Updated",
    result
  const extra = {}
  if (c.op === "inspect") {
    result = json(s)
    message = "Environment records"
  } else if (c.op === "register") {
    capacity(s.environments, 12)
    const e = {
      id: newId(s, ctx),
      name: text(c.name),
      purpose: choice(c.purpose, PURPOSES),
      status: choice(c.status, STATUSES),
      checkedAt: ctx.now,
      base: ctx.base
    }
    s.environments.push(e)
    result = json(e)
    message = "Environment recorded"
  } else if (["refresh", "select", "removeEnvironment"].includes(c.op)) {
    const e = find(s.environments, uuid(c.environment))
    if (c.op === "refresh") {
      e.status = choice(c.status, STATUSES)
      e.checkedAt = ctx.now
      e.base = ctx.base
      if (s.selected?.id === e.id) s.selected = null
      message = "Availability refreshed; select again"
    }
    if (c.op === "select") {
      check(fresh(e, ctx), "Refresh an available environment first")
      s.selected = { id: e.id, checkedAt: e.checkedAt, base: e.base }
      message = "Environment selected"
    }
    if (c.op === "removeEnvironment") {
      check(!s.drafts.some((d) => d.environment === e.id), "Remove this environment’s drafts first")
      s.environments = s.environments.filter((v) => v.id !== e.id)
      if (s.selected?.id === e.id) s.selected = null
      message = "Environment removed"
    }
  } else if (c.op === "capture") {
    capacity(s.snapshots, 16)
    let book = ctx.book,
      failure = null
    const phase = choice(c.phase ?? "after", ["before", "after"])
    if (c.run !== undefined && c.run !== "") {
      digest(c.run)
      const run = ctx.core.lookup(book, c.run)
      check(run?.[phase]?.passed === false, "Choose an actual failure on that side of the candidate")
      const index = run.input.base === book.revision ? 0 : book.accepted.indexOf(run.input.base) + 1
      check(index > 0 || run.input.base === book.revision, "Failure base is not in the decision log")
      book = { ...book, accepted: book.accepted.slice(0, index) }
      failure = { input: json(run.input), key: run.key, output: run.output, phase }
    }
    const m = {
      schema: "smithers/environments/1",
      id: ctx.id,
      revision: book.revision,
      name: text(c.name),
      createdAt: ctx.now,
      recipe: json(ctx.core.exportRecipe(book)),
      files: await pins(book, ctx),
      failure,
      digest: ""
    }
    m.digest = await seal(m, ctx)
    manifest(m, ctx)
    const entry = { id: newId(s, ctx), manifest: m }
    s.snapshots.push(entry)
    result = json(entry)
    message = failure ? "Failure inputs pinned" : "Snapshot saved"
  } else if (c.op === "import") {
    capacity(s.snapshots, 16)
    check(typeof c.json === "string" && new TextEncoder().encode(c.json).length <= LIMIT, "Snapshot JSON is too large")
    let m
    try {
      m = json(JSON.parse(c.json))
    } catch {
      fail("Invalid snapshot JSON")
    }
    manifest(m, ctx)
    check((await seal(m, ctx)) === m.digest, "Snapshot digest mismatch")
    const entry = { id: newId(s, ctx), manifest: m }
    s.snapshots.push(entry)
    result = json(entry)
    message = "Imported; restore to verify pins"
  } else if (["export", "removeSnapshot", "restore"].includes(c.op)) {
    const snap = find(s.snapshots, uuid(c.snapshot))
    if (c.op === "export") {
      extra.download = { name: "environment-" + snap.id + ".json", text: JSON.stringify(snap.manifest, null, 2) }
      result = json(snap.manifest)
      message = "Snapshot exported"
    } else if (c.op === "removeSnapshot") {
      check(!s.drafts.some((d) => d.snapshot === snap.id), "Remove this snapshot’s drafts first")
      s.snapshots = s.snapshots.filter((v) => v.id !== snap.id)
      message = "Snapshot removed"
    } else {
      capacity(s.drafts, 12)
      const e = selected(s, ctx),
        name = text(c.name),
        id = newId(s, ctx)
      await replay(snap.manifest, ctx)
      const d = {
        id,
        name,
        snapshot: snap.id,
        input: json(snap.manifest.failure?.input ?? null),
        worker: "attached",
        environment: e.id,
        last: null
      }
      s.drafts.push(d)
      result = json(d)
      message = "Isolated draft restored; inputs verified"
    }
  } else {
    const d = find(s.drafts, uuid(c.draft)),
      m = find(s.snapshots, d.snapshot).manifest
    if (c.op === "edit") {
      attached(s, d, ctx)
      const contract = ctx.core.contracts[ctx.id]
      check(typeof c.key === "string" && !BAD.has(c.key) && Object.hasOwn(contract, c.key), "Unknown rule")
      const intent = {
        base: m.revision,
        op: "change",
        key: c.key,
        value: integer(c.value, 1, contract[c.key][2]),
        reason: text(c.reason, 240)
      }
      const book = await replay(m, ctx)
      intent.base = ctx.core.head(book)
      ctx.core.preview(book, intent)
      d.input = intent
      d.last = null
      message = "Draft changed; rerun to check"
    } else if (c.op === "rerun") {
      attached(s, d, ctx)
      const book = await replay(m, ctx)
      const run = d.input
        ? await ctx.core.verify({ ...book, runs: book.runs.filter((r) => r.key !== m.failure?.key) }, json(d.input), "environment-rerun")
        : ctx.core.lookup(book, ctx.core.head(book))
      if (!run) {
        result = { checked: false, decisions: 0 }
        message = "Inputs verified; change the draft to run checks"
      } else {
        const sameFailure = m.failure !== null && JSON.stringify(d.input) === JSON.stringify(m.failure.input)
        if (sameFailure) check(run.key === m.failure.key && run.output === m.failure.output, "Pinned candidate output differs")
        d.last = {
          time: ctx.now,
          inputDigest: await ctx.hash(d.input),
          key: run.key,
          output: run.output,
          passed: run.after.passed === true,
          reproduced: sameFailure ? run[m.failure.phase]?.passed === false : null
        }
        result = json(d.last)
        message = d.last.reproduced ? "Failure reproduced" : d.last.passed ? "Replay passed" : "Candidate failed"
      }
    } else if (c.op === "terminate") {
      d.worker = "terminated"
      message = "Worker attachment terminated; draft retained"
    } else if (c.op === "attach") {
      const e = selected(s, ctx)
      d.environment = e.id
      d.worker = "attached"
      message = "Draft attached to selected environment"
    } else if (c.op === "removeDraft") {
      s.drafts = s.drafts.filter((v) => v.id !== d.id)
      message = "Draft removed"
    } else if (c.op === "propose") {
      attached(s, d, ctx)
      check(
        d.input?.op === "change" && d.last?.passed && d.last.inputDigest === (await ctx.hash(d.input)),
        "Rerun a passing draft change first"
      )
      check(d.input.base === ctx.base, "Draft base is stale; capture the current decision log and restore a new draft")
      extra.proposal = { key: d.input.key, value: d.input.value, reason: d.input.reason }
      if (d.input.issue !== undefined) extra.proposal.issue = d.input.issue
      message = "Change sent for fresh verification and review"
    }
  }
  return { state: json(s), message, ...(result === undefined ? {} : { result }), ...extra }
}

export function render(state, ctx) {
  const s = readState(state, ctx),
    esc = (v) => ctx.esc(String(v))
  const hidden = (name, value) => `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`
  const button = (op, fields, label, primary = false) =>
    `<form data-op="${esc(op)}">${Object.entries(fields)
      .map(([k, v]) => hidden(k, v))
      .join("")}<button class="${primary ? "primary" : "outline"}">${esc(label)}</button></form>`
  const options = (values, current) =>
    values.map((v) => `<option value="${esc(v)}"${v === current ? " selected" : ""}>${esc(v)}</option>`).join("")
  const box = (title, count, body) =>
    `<section class="box"><div class="bar"><b>${esc(title)}</b><small>${esc(count)}</small></div><div class="draft">${body}</div></section>`
  const human = ctx.human === true
  const selectedName = s.selected ? find(s.environments, s.selected.id).name : "None"
  const environments = s.environments
    .map(
      (e) =>
        `<li><b>${esc(e.name)}</b> · ${esc(e.purpose)} · ${esc(e.status)}<p>Checked ${esc(e.checkedAt)} · ${esc(fresh(e, ctx) ? "fresh" : "refresh required")}${s.selected?.id === e.id ? " · selected" : ""}</p>${human ? button("select", { environment: e.id }, "Select") + `<form data-op="refresh">${hidden("environment", e.id)}<label>Declared availability<select name="status">${options(STATUSES, e.status)}</select></label><button class="outline">Refresh</button></form>` + button("removeEnvironment", { environment: e.id }, "Remove") : ""}</li>`
    )
    .join("")
  const failed = (ctx.book.runs ?? []).filter((r) => r.after?.passed === false || r.before?.passed === false)
  const snapshots = s.snapshots
    .map(
      (v) =>
        `<li><b>${esc(v.manifest.name)}</b> · ${esc(v.manifest.failure ? (v.manifest.failure.phase === "before" ? "source failure" : "candidate failure") : "decision log")}<p><code>${esc(v.manifest.revision)}</code> · ${esc(v.manifest.createdAt)}</p>${button("export", { snapshot: v.id }, "Export")}${human ? `<form data-op="restore">${hidden("snapshot", v.id)}<label>Draft name<input name="name" maxlength="80" required></label><button class="primary">Restore to ${esc(selectedName)}</button></form>` + button("removeSnapshot", { snapshot: v.id }, "Remove") : ""}</li>`
    )
    .join("")
  const drafts = s.drafts
    .map((d) => {
      const e = find(s.environments, d.environment),
        rules = ctx.core.contracts[ctx.id]
      const rule = d.input?.key ?? Object.keys(rules)[0]
      const command = `node ${ctx.id === "tevm" ? "tevm" : "smithers"}-factory.mjs lab environments '${JSON.stringify({ op: "rerun", draft: d.id })}'`
      const status = d.last
        ? d.last.reproduced
          ? "Failure reproduced"
          : d.last.passed
            ? "Replay passed"
            : "Candidate failed"
        : "Not checked"
      return `<li><b>${esc(d.name)}</b><p>${esc(e.name)} · ${esc(d.worker)} · ${esc(status)}</p>${d.last ? `<p>Checked ${esc(d.last.time)} · <code>${esc(d.last.key)}</code></p>` : ""}<details><summary>Change isolated draft</summary><form data-op="edit">${hidden("draft", d.id)}<label>Rule<select name="key">${Object.keys(
        ctx.core.contracts[ctx.id]
      )
        .map((k) => `<option value="${esc(k)}"${k === rule ? " selected" : ""}>${esc(rules[k][0])}</option>`)
        .join(
          ""
        )}</select></label><label>Value<input name="value" type="number" min="1" step="1" value="${esc(d.input?.value ?? rules[rule][1])}" required></label><label>Reason<input name="reason" maxlength="240" value="${esc(d.input?.reason ?? "")}" required></label><button class="outline">Save draft</button></form></details>${button("rerun", { draft: d.id }, "Rerun", true)}<details><summary>Reproduce from CLI</summary><code>${esc(command)}</code></details>${human ? button("propose", { draft: d.id }, "Request review") + button("terminate", { draft: d.id }, "Terminate attachment") + button("attach", { draft: d.id }, "Attach to " + selectedName) + button("removeDraft", { draft: d.id }, "Remove draft") : ""}</li>`
    })
    .join("")
  return (
    box(
      "Environments",
      `${s.environments.length}/12`,
      `<p>Selected: ${esc(selectedName)}. Availability is declared locally; refresh after ten minutes.</p>${button("inspect", {}, "Inspect records")}<ul>${environments}</ul>${human ? `<details><summary>Add environment</summary><form data-op="register"><label>Name<input name="name" maxlength="80" required></label><label>Purpose<select name="purpose">${options(PURPOSES)}</select></label><label>Declared availability<select name="status">${options(STATUSES)}</select></label><button class="primary">Add</button></form></details>` : ""}`
    ) +
    box(
      "Snapshots",
      `${s.snapshots.length}/16`,
      `<p>Save pinned sources and decisions. Keep credentials outside snapshots.</p><form data-op="capture"><label>Name<input name="name" maxlength="80" required></label><label>Inputs<select name="run"><option value="">Current decision log</option>${failed.map((r) => `<option value="${esc(r.key)}">${esc(r.input.reason)} · ${esc(r.key.slice(0, 12))}</option>`).join("")}</select></label><label>Failure side<select name="phase"><option value="after">Candidate</option><option value="before">Source</option></select></label><button class="primary">Save snapshot</button></form><ul>${snapshots}</ul>${human ? `<details><summary>Import snapshot</summary><form data-op="import"><label>Snapshot JSON<textarea name="json" maxlength="262144" required></textarea></label><button class="outline">Import</button></form></details>` : ""}`
    ) +
    box(
      "Isolated drafts",
      `${s.drafts.length}/12`,
      `<p>Replay runs workshop checks. Attachments are records, not machine controls.</p><ul>${drafts}</ul>`
    )
  )
}
