const LIMIT = 256 * 1024
const forbidden = new Set(["__proto__", "prototype", "constructor"])
const fail = (message) => {
  throw Error(message)
}
const text =
  (max = 1000) =>
  (v) =>
    typeof v === "string" && v.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(v)
const choice =
  (...values) =>
  (v) =>
    values.includes(v)
const integer = (v) => Number.isSafeInteger(v) && v >= 0
const list = (schema, max) => (v) => Array.isArray(v) && v.length <= max && v.every(schema)
const nullable = (schema) => (v) => v === null || schema(v)
const shape = (fields) => (v) =>
  v &&
  !Array.isArray(v) &&
  typeof v === "object" &&
  Object.keys(v).length === Object.keys(fields).length &&
  Object.entries(fields).every(([k, check]) => Object.hasOwn(v, k) && check(v[k]))
const correction = shape({ key: text(80), value: integer, reason: text(240) })
const messageSchema = shape({
  id: text(100),
  task: text(160),
  kind: choice("update", "correction", "decision"),
  text: text(2000),
  at: text(40),
  run: text(128),
  status: choice("queued", "delivered", "resolved"),
  delivery: choice("boundary", "immediate"),
  correction: nullable(correction)
})
const helperSchema = shape({
  id: text(100),
  ids: list(text(100), 32),
  status: choice("open", "closed"),
  result: text(3000),
  source: text(1000),
  request: text(1000)
})
const eventSchema = shape({
  id: text(100),
  seq: integer,
  kind: choice("decision", "finished", "conflict"),
  text: text(2000),
  run: text(128),
  draft: text(100)
})
const teachSchema = shape({
  key: text(80),
  value: integer,
  reason: text(240),
  base: text(128),
  owner: choice("agent", "learner"),
  token: text(100),
  step: integer,
  draft: text(4000),
  explanation: text(2000),
  result: nullable(
    shape({
      passed: choice(true, false),
      run: text(128),
      checks: list(
        list(
          list((v) => typeof v === "string" || typeof v === "number" || typeof v === "boolean" || v === null, 4),
          64
        ),
        8
      ),
      fixture: text(4000)
    })
  )
})
const stateSchema = shape({
  version: choice(1),
  task: text(160),
  pinned: text(128),
  stopped: choice(true, false),
  boundary: text(128),
  focus: shape({
    run: text(128),
    rule: text(80),
    path: text(500),
    question: text(2000),
    explanation: text(2000),
    confirmed: text(1000),
    agent: text(100),
    epoch: text(100)
  }),
  messages: list(messageSchema, 64),
  helpers: list(helperSchema, 16),
  events: list(eventSchema, 128),
  cursor: integer,
  drafts: list(shape({ id: text(100), text: text(4000) }), 16),
  teach: nullable(teachSchema)
})

function safe(value) {
  let nodes = 0
  function visit(v, depth) {
    if (++nodes > 30000 || depth > 16) fail("Input is too complex")
    if (typeof v === "string" && v.length > LIMIT) fail("Input text is too large")
    if (v === null || typeof v === "boolean" || typeof v === "string") return
    if (typeof v === "number" && Number.isFinite(v)) return
    if (!v || typeof v !== "object" || ![Object.prototype, Array.prototype, null].includes(Object.getPrototypeOf(v)))
      fail("Use plain JSON data")
    if (
      Array.isArray(v) &&
      (v.length > 30000 || Reflect.ownKeys(v).length !== v.length + 1 || Object.keys(v).some((k, i) => k !== String(i)))
    )
      fail("Use dense JSON arrays")
    for (const key of Reflect.ownKeys(v)) {
      if (typeof key !== "string" || forbidden.has(key)) fail("Unsafe input key")
      const descriptor = Object.getOwnPropertyDescriptor(v, key)
      if (descriptor.get || descriptor.set || (!descriptor.enumerable && !(Array.isArray(v) && key === "length")))
        fail("Use plain JSON data")
      visit(descriptor.value, depth + 1)
    }
  }
  visit(value, 0)
  if (new TextEncoder().encode(JSON.stringify(value)).length > LIMIT) fail("State or input exceeds 256 KiB; clear completed items")
  return value
}
function initial() {
  return {
    version: 1,
    task: "",
    pinned: "",
    stopped: false,
    boundary: "",
    focus: { run: "", rule: "", path: "", question: "", explanation: "", confirmed: "", agent: "", epoch: "" },
    messages: [],
    helpers: [],
    events: [],
    cursor: 0,
    drafts: [],
    teach: null
  }
}
function read(state) {
  safe(state)
  if (state && typeof state === "object" && !Array.isArray(state) && Object.keys(state).length === 0) return initial()
  if (!stateSchema(state)) fail("Invalid steering state")
  for (const items of [state.messages, state.helpers, state.events, state.drafts])
    if (new Set(items.map((v) => v.id)).size !== items.length || items.some((v) => !v.id.trim())) fail("Invalid duplicate or empty ID")
  if (
    new Set(state.events.map((e) => e.seq)).size !== state.events.length ||
    state.events.some((e) => e.seq <= state.cursor || e.seq > state.cursor + 128)
  )
    fail("Invalid event sequence")
  if (state.helpers.some((h) => h.ids.some((id) => !state.messages.some((m) => m.id === id)))) fail("Helper references a missing message")
  if (
    state.messages.some(
      (m) =>
        (m.kind === "correction") !== (m.correction !== null) ||
        (m.kind === "decision") !== (m.delivery === "immediate") ||
        (m.kind === "decision" && m.status === "queued")
    )
  )
    fail("Invalid message delivery state")
  if (
    state.helpers.some(
      (h) =>
        !h.ids.length ||
        new Set(h.ids).size !== h.ids.length ||
        h.ids.some((id) => !state.messages.some((m) => m.id === id && m.kind === "update"))
    )
  )
    fail("Invalid helper messages")
  const assigned = state.helpers.flatMap((h) => h.ids)
  if (new Set(assigned).size !== assigned.length) fail("A message belongs to multiple helpers")
  return structuredClone(state)
}
function fields(command, required = [], optional = []) {
  if (!command || Array.isArray(command) || typeof command !== "object") fail("Use a command object")
  if (Object.keys(command).some((k) => !["op", ...required, ...optional].includes(k)) || required.some((k) => !Object.hasOwn(command, k)))
    fail("Unexpected or missing command fields")
  for (const key of ["id", "epoch", "token"]) if (Object.hasOwn(command, key)) string(command[key], key, 100)
}
function string(v, label, max = 1000, empty = false, trim = true) {
  if (!text(max)(v) || (!empty && !v.trim())) fail("Invalid " + label)
  return trim ? v.trim() : v
}
function number(v, label) {
  if (typeof v === "string" && /^[0-9]{1,16}$/u.test(v)) v = Number(v)
  if (!integer(v)) fail("Invalid " + label)
  return v
}
function human(ctx) {
  if (ctx.human !== true) fail("A maintainer must perform this action")
}
function token(ctx) {
  return string(ctx.uid, "action ID", 100)
}
function live(ctx) {
  return ctx.book.runs.at(-1)?.key ?? ""
}
function run(ctx, key) {
  string(key, "run", 128)
  return ctx.book.runs.find((r) => r.key === key) ?? fail("Run is no longer available; select a recorded run")
}
function control(s, c, ctx) {
  if (ctx.human !== true && (!s.focus.epoch || c.epoch !== s.focus.epoch))
    fail("Control changed; read the handoff and use its current epoch")
}
function blocked(s) {
  if (s.stopped) fail("Stopped. A maintainer must resume before the next write or approval")
  if (s.messages.some((m) => m.kind === "decision" && m.status !== "resolved"))
    fail("An urgent decision is pending. A maintainer must resolve it before the next write or approval")
}
function intent(ctx, c) {
  const key = string(c.key, "rule", 80),
    value = number(c.value, "value"),
    reason = string(c.reason, "reason", 240)
  ctx.core.preview(ctx.book, { op: "change", base: ctx.base, key, value, reason })
  return { key, value, reason }
}
function projection(r) {
  return {
    key: r.key,
    input: r.input,
    assignedSteps: r.steps ?? [],
    checks: r.after?.checks ?? [],
    output: r.output,
    files: r.digests ?? [],
    observedToolCalls: null
  }
}
function compare(ctx, old) {
  const a = projection(run(ctx, old)),
    b = projection(run(ctx, live(ctx)))
  return {
    pinned: a,
    live: b,
    changed: ["input", "assignedSteps", "checks", "output", "files"].filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]))
  }
}
function catchup(s) {
  const groups = { decisions: [], finished: [], conflicts: [] }
  for (const e of [...s.events].sort((a, b) => a.seq - b.seq)) {
    const conflict = e.draft && s.drafts.some((d) => d.id === e.draft)
    groups[conflict || e.kind === "conflict" ? "conflicts" : e.kind === "decision" ? "decisions" : "finished"].push(e)
  }
  return groups
}
function snapshot(s, ctx) {
  return {
    task: s.task,
    live: live(ctx),
    focus: s.focus,
    pinned: s.pinned,
    stopped: s.stopped,
    pending: s.messages.filter((m) => m.status !== "resolved"),
    helpers: s.helpers,
    catchup: catchup(s),
    drafts: s.drafts,
    teach: s.teach
  }
}
function parse(value) {
  if (typeof value === "string") {
    if (value.length > LIMIT) fail("JSON input is too large")
    try {
      value = JSON.parse(value)
    } catch {
      fail("Invalid JSON")
    }
  }
  return safe(value)
}

export {
  fail,
  text,
  integer,
  list,
  correction,
  eventSchema,
  safe,
  read,
  fields,
  string,
  number,
  human,
  token,
  live,
  run,
  control,
  blocked,
  intent,
  projection,
  compare,
  catchup,
  snapshot,
  parse
}
