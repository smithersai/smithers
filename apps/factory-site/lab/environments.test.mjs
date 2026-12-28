import test from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { apply, render } from "./environments.mjs"

// A deterministic core contract double: assertions below check every replay and
// verification boundary. The supplied production core needs external packages.
const hash = async (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex")
const revision = "249ce13f"
const esc = (value) =>
  String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c])
function fixture() {
  let sequence = 1
  const calls = { replay: 0, verify: 0, preview: 0 }
  const core = {
    contracts: { smithers: { jobs: ["Default workers", 4, 64], ceiling: ["Maximum workers", 64, 64] } },
    actions: ["inspect", "edit", "test"],
    agents: ["Codex", "Claude Code"],
    head: (b) => b.accepted.at(-1) ?? b.revision,
    lookup: (b, key) => b.runs.find((r) => r.key === key),
    current: (b) => core.lookup(b, core.head(b))?.stack ?? [],
    files: (id, stack) => [
      [
        { path: "package.json", text: JSON.stringify({ name: "@smthrs/engine", engines: { node: ">=22" } }) },
        { path: "src/scheduler.mjs", text: JSON.stringify(stack) },
        { path: "bun.lock", text: "pinned offline dependency input" }
      ]
    ],
    preview(b, input) {
      calls.preview++
      assert.equal(input.base, core.head(b))
      if (input.key === "jobs" && input.value > 32) throw Error("Approved test ceiling is 32")
      return { input }
    },
    async verify(b, input, host) {
      calls.verify++
      core.preview(b, input)
      const existing = core.lookup(b, await hash([input]))
      if (existing) return existing
      const key = await hash([input])
      const stack = [...core.current(b), { set: { [input.key]: input.value } }]
      return {
        key,
        input: structuredClone(input),
        output: await hash(stack),
        stack,
        host,
        after: { passed: input.value <= 8 },
        before: { passed: input.value !== 7 }
      }
    },
    exportRecipe(b) {
      return {
        schema: "smithers/rules/1",
        id: b.id,
        revision: b.revision,
        decisions: b.accepted.map((key) => {
          const r = core.lookup(b, key)
          return { input: r.input, output: r.output }
        })
      }
    },
    async replay(recipe) {
      calls.replay++
      let b = { id: recipe.id, revision, accepted: [], runs: [] }
      for (const d of recipe.decisions) {
        const r = await core.verify(b, d.input, "replay")
        if (!r.after.passed || r.output !== d.output) throw Error("Output mismatch during replay")
        b = { ...b, accepted: [...b.accepted, r.key], runs: [...b.runs, r] }
      }
      return b
    }
  }
  const ctx = {
    core,
    id: "smithers",
    book: { id: "smithers", revision, accepted: [], runs: [] },
    base: revision,
    human: true,
    now: "2026-12-27T20:00:00.000Z",
    hash,
    esc
  }
  let state = {}
  const next = () => ({ ...ctx, uid: `10000000-0000-4000-8000-${String(sequence++).padStart(12, "0")}` })
  async function act(command, overrides = {}) {
    const outcome = await apply(state, command, { ...next(), ...overrides })
    state = outcome.state
    return outcome
  }
  async function environment(name = "Maintenance") {
    await act({ op: "register", name, purpose: "maintenance", status: "available" })
    const id = state.environments.at(-1).id
    await act({ op: "select", environment: id })
    return id
  }
  async function captureFailure() {
    const r = await core.verify(
      ctx.book,
      { base: revision, op: "change", key: "jobs", value: 12, reason: "Reproduce the excessive worker budget" },
      "test"
    )
    ctx.book.runs.push(r)
    await act({ op: "capture", name: "Worker budget investigation", run: r.key })
    return state.snapshots.at(-1).id
  }
  async function draft(snapshot, name = "Investigation") {
    await act({ op: "restore", snapshot, name })
    return state.drafts.at(-1).id
  }
  return {
    ctx,
    core,
    calls,
    act,
    next,
    environment,
    captureFailure,
    draft,
    get state() {
      return state
    }
  }
}

test("empty state, strict commands and JSON-only inputs", async () => {
  const f = fixture()
  const out = await f.act({ op: "inspect" }, { human: false })
  assert.equal(out.result.version, 1)
  assert.deepEqual(out.result.drafts, [])
  for (const command of [
    null,
    [],
    { op: "unknown" },
    { op: "inspect", extra: true },
    JSON.parse('{"op":"inspect","__proto__":{"polluted":true}}'),
    { op: "inspect", hidden: undefined },
    { op: "inspect", number: NaN },
    { op: "inspect", date: new Date() }
  ]) {
    await assert.rejects(() => apply({}, command, f.next()), Error)
  }
  const accessor = { op: "inspect" }
  Object.defineProperty(accessor, "danger", {
    enumerable: true,
    get() {
      throw Error("getter executed")
    }
  })
  await assert.rejects(() => apply({}, accessor, f.next()), /Invalid data field/)
  const circular = {}
  circular.loop = circular
  await assert.rejects(() => apply(circular, { op: "inspect" }, f.next()), /complex/)
  assert.equal({}.polluted, undefined)
})

test("immutable environment records, availability, stale choices, and limits", async () => {
  const f = fixture(),
    initial = {}
  const first = await apply(initial, { op: "register", name: "Review", purpose: "review", status: "busy" }, f.next())
  assert.deepEqual(initial, {})
  const id = first.state.environments[0].id
  await assert.rejects(() => apply(first.state, { op: "select", environment: id }, f.next()), /Refresh/)
  const active = await f.environment()
  const saved = structuredClone(f.state)
  await assert.rejects(
    () => f.act({ op: "select", environment: active }, { now: "2026-12-27T20:10:00.000Z" }),
    /Refresh/
  )
  await assert.rejects(
    () => f.act({ op: "select", environment: active }, { now: "2026-12-27T19:59:59.000Z" }),
    /Refresh/
  )
  await assert.rejects(() => f.act({ op: "select", environment: active }, { base: "a".repeat(64) }), /Refresh/)
  assert.deepEqual(f.state, saved)
  await f.act({ op: "refresh", environment: active, status: "available" })
  assert.equal(f.state.selected, null)
  await f.act({ op: "select", environment: active })
  for (let n = 1; n < 12; n++)
    await f.act({ op: "register", name: "Worker " + n, purpose: "reproduction", status: "offline" })
  await assert.rejects(
    () => f.act({ op: "register", name: "Overflow", purpose: "review", status: "available" }),
    /limit/
  )
  for (const c of [
    { op: "register", name: "", purpose: "review", status: "available" },
    { op: "register", name: "x", purpose: "unknown", status: "available" },
    { op: "refresh", environment: active, status: "running" },
    { op: "refresh", environment: "__proto__", status: "available" }
  ])
    await assert.rejects(() => fixture().act(c), Error)
})

test("portable current snapshot, restore, export and import on a fresh state", async () => {
  const f = fixture()
  await f.environment()
  await f.act({ op: "capture", name: "Before maintenance" })
  const snapshot = f.state.snapshots[0].id
  const exported = await f.act({ op: "export", snapshot }, { human: false })
  assert.equal(exported.result.revision, revision)
  assert.equal(exported.result.files[0][0].path, "package.json")
  assert.equal(exported.result.files[0][2].path, "bun.lock")
  assert.deepEqual(JSON.parse(exported.download.text), exported.result)
  assert.match(exported.download.name, /^environment-.*\.json$/)
  const other = fixture()
  await other.environment("Replacement worker")
  await other.act({ op: "import", json: exported.download.text })
  const id = await other.draft(other.state.snapshots[0].id)
  const r = await other.act({ op: "rerun", draft: id })
  assert.deepEqual(r.result, { checked: false, decisions: 0 })
  assert.equal(other.state.drafts[0].last, null)
  assert.ok(other.calls.replay >= 2)
  assert.deepEqual(other.ctx.book.accepted, [])
})

test("actual failures fork twice; isolated edits use replay and real verification", async () => {
  const f = fixture()
  await f.environment()
  const snapshot = await f.captureFailure()
  const original = structuredClone(f.ctx.book)
  const a = await f.draft(snapshot, "Investigator A"),
    b = await f.draft(snapshot, "Investigator B")
  const reproduced = await f.act({ op: "rerun", draft: a }, { human: false })
  assert.equal(reproduced.result.passed, false)
  assert.equal(reproduced.result.reproduced, true)
  await f.act({ op: "edit", draft: a, key: "jobs", value: "6", reason: "Keep six independent tasks" }, { human: false })
  await assert.rejects(() => f.act({ op: "propose", draft: a }), /Rerun/)
  const verified = await f.act({ op: "rerun", draft: a }, { human: false })
  assert.equal(verified.result.passed, true)
  assert.equal(verified.result.reproduced, null)
  const proposed = await f.act({ op: "propose", draft: a })
  assert.deepEqual(proposed.proposal, { key: "jobs", value: 6, reason: "Keep six independent tasks" })
  assert.equal(f.state.drafts.find((d) => d.id === b).input.value, 12)
  assert.equal(f.state.snapshots[0].manifest.failure.input.value, 12)
  assert.deepEqual(f.ctx.book, original)
  await assert.rejects(() => f.act({ op: "propose", draft: a }, { base: "a".repeat(64) }), /stale/)
  assert.ok(f.calls.verify >= 8)
})

test("terminate retains draft, replacement attachment needs fresh explicit selection", async () => {
  const f = fixture(),
    environment = await f.environment()
  const snapshot = await f.captureFailure(),
    draft = await f.draft(snapshot)
  await f.act({ op: "terminate", draft })
  assert.equal(f.state.drafts[0].worker, "terminated")
  await assert.rejects(() => f.act({ op: "rerun", draft }), /terminated/)
  await assert.rejects(() => f.act({ op: "edit", draft, key: "jobs", value: 6, reason: "Detached" }), /terminated/)
  await f.act({ op: "refresh", environment, status: "available" })
  await assert.rejects(() => f.act({ op: "attach", draft }), /Choose/)
  const replacement = await f.environment("Replacement")
  await f.act({ op: "attach", draft })
  assert.equal(f.state.drafts[0].environment, replacement)
  assert.equal(f.state.drafts[0].input.value, 12)
  await f.act({ op: "rerun", draft })
  await assert.rejects(() => f.act({ op: "rerun", draft }, { now: "2026-12-27T20:10:00.000Z" }), /stale/)
  await assert.rejects(() => f.act({ op: "removeEnvironment", environment: replacement }), /drafts/)
  await assert.rejects(() => f.act({ op: "removeSnapshot", snapshot }), /drafts/)
  await f.act({ op: "removeDraft", draft })
  await f.act({ op: "removeSnapshot", snapshot })
  await f.act({ op: "removeEnvironment", environment: replacement })
  assert.equal(f.state.selected, null)
})

test("every privileged action denies MCP agents before side effects", async () => {
  const f = fixture()
  const denied = {
    register: { name: "Agent worker", purpose: "review", status: "available" },
    refresh: { environment: "x", status: "available" },
    select: { environment: "x" },
    removeEnvironment: { environment: "x" },
    import: { json: "{}" },
    removeSnapshot: { snapshot: "x" },
    restore: { snapshot: "x", name: "Agent" },
    terminate: { draft: "x" },
    attach: { draft: "x" },
    removeDraft: { draft: "x" },
    propose: { draft: "x" }
  }
  for (const [op, fields] of Object.entries(denied)) {
    await assert.rejects(() => f.act({ op, ...fields }, { human: false }), /human maintainer/)
  }
  assert.equal(f.calls.replay, 0)
  assert.equal(f.calls.verify, 0)
  assert.deepEqual(f.state, {})
})

test("hostile and malformed imported snapshots never reach core", async () => {
  const f = fixture()
  await f.act({ op: "capture", name: "Portable" })
  const m = structuredClone(f.state.snapshots[0].manifest)
  const mutations = [
    (v) => {
      v.schema = "other/1"
    },
    (v) => {
      v.id = "tevm"
    },
    (v) => {
      v.revision = "deadbeef"
    },
    (v) => {
      v.recipe.revision = "deadbeef"
    },
    (v) => {
      v.recipe.decisions = {}
    },
    (v) => {
      v.files[0][0].path = "../../.ssh/id_rsa"
    },
    (v) => {
      v.files[0][0].path = "C:\\vault"
    },
    (v) => {
      v.files[0].push(v.files[0][0])
    },
    (v) => {
      v.files[0][0].sha = "not a hash"
    },
    (v) => {
      v.credentials = { token: "secret" }
    },
    (v) => {
      v.name = "token=abcdef"
    },
    (v) => {
      v.createdAt = "tomorrow"
    },
    (v) => {
      v.digest = "0".repeat(64)
    },
    (v) => {
      v.failure = {
        input: { base: revision, op: "change", key: "__proto__", value: 1, reason: "x" },
        key: "a".repeat(64),
        output: "b".repeat(64)
      }
    }
  ]
  for (const change of mutations) {
    const bad = structuredClone(m)
    change(bad)
    await assert.rejects(() => f.act({ op: "import", json: JSON.stringify(bad) }), Error)
  }
  for (const raw of ['{"__proto__":{}}', '{"constructor":{}}', "null", "[]", "{broken", "x".repeat(262145)]) {
    await assert.rejects(() => f.act({ op: "import", json: raw }), Error)
  }
  assert.equal(f.calls.replay, 0)
})

test("sealed but false source, history and failure claims fail during restore", async () => {
  for (const mode of ["source", "history", "passing failure"]) {
    const f = fixture()
    await f.environment()
    const snapshot = await f.captureFailure()
    const m = structuredClone(f.state.snapshots[0].manifest)
    if (mode === "source") m.files[0][0].sha = "f".repeat(64)
    if (mode === "history")
      m.recipe.decisions.push({
        input: { base: revision, op: "change", key: "jobs", value: 6, reason: "History" },
        output: "f".repeat(64)
      })
    if (mode === "passing failure") {
      const r = await f.core.verify(
        f.ctx.book,
        { base: revision, op: "change", key: "jobs", value: 6, reason: "Passing" },
        "test"
      )
      m.failure = { input: r.input, key: r.key, output: r.output, phase: "after" }
    }
    const { digest: ignored, ...body } = m
    m.digest = await hash(body)
    await f.act({ op: "import", json: JSON.stringify(m) })
    const imported = f.state.snapshots.at(-1).id
    const before = structuredClone(f.state)
    await assert.rejects(() => f.draft(imported), /pins differ|Output mismatch|did not reproduce/)
    assert.deepEqual(f.state, before)
    assert.notEqual(snapshot, imported)
  }
})

test("numeric validation, hostile keys, invalid failures, storage and corrupted state", async () => {
  const f = fixture()
  await f.environment()
  const snapshot = await f.captureFailure(),
    draft = await f.draft(snapshot)
  for (const value of ["1e1", " 6", "6.0", "06", "-1", "65", 1.5, null, true]) {
    await assert.rejects(() => f.act({ op: "edit", draft, key: "jobs", value, reason: "Bounded" }), /number|range/)
  }
  await assert.rejects(() => f.act({ op: "edit", draft, key: "constructor", value: 1, reason: "No" }), /Unknown rule/)
  await assert.rejects(() => f.act({ op: "edit", draft, key: "jobs", value: 33, reason: "Over budget" }), /ceiling/)
  await assert.rejects(() => f.act({ op: "capture", name: "Missing", run: "f".repeat(64) }), /actual failure/)
  for (const corrupt of [
    { ...f.state, surprise: true },
    { ...f.state, drafts: [{ ...f.state.drafts[0], worker: "root" }] },
    { ...f.state, drafts: [{ ...f.state.drafts[0], snapshot: "90000000-0000-4000-8000-000000000001" }] },
    { ...f.state, environments: [...f.state.environments, f.state.environments[0]] }
  ])
    await assert.rejects(() => apply(corrupt, { op: "inspect" }, f.next()), Error)
  await assert.rejects(() => apply({ huge: "x".repeat(262144) }, { op: "inspect" }, f.next()), /Storage limit/)
  await assert.rejects(
    () =>
      f.act(
        { op: "register", name: "dup", purpose: "review", status: "available" },
        { uid: f.state.environments[0].id }
      ),
    /already used/
  )
})

test("render escapes dynamic text, exposes every action, uses accessible forms", async () => {
  const f = fixture()
  await f.environment('<img src=x onerror="bad">')
  const snapshot = await f.captureFailure()
  await f.draft(snapshot, 'Draft <svg onload="bad">')
  const html = render(f.state, f.ctx)
  assert.ok(html.includes("&lt;img"))
  assert.ok(html.includes("&lt;svg"))
  assert.ok(!/<(?:img|svg|script)\b/.test(html))
  assert.ok(!/<[^>]+\s(?:on\w+|style)=/.test(html))
  for (const op of [
    "inspect",
    "register",
    "refresh",
    "select",
    "removeEnvironment",
    "capture",
    "import",
    "export",
    "removeSnapshot",
    "restore",
    "edit",
    "rerun",
    "terminate",
    "attach",
    "removeDraft",
    "propose"
  ]) {
    assert.ok(html.includes(`data-op="${op}"`), op)
  }
  let open = 0
  for (const tag of html.matchAll(/<\/?form\b[^>]*>/g)) {
    if (tag[0].startsWith("</")) open--
    else {
      assert.equal(open, 0)
      open++
    }
  }
  assert.equal(open, 0)
  const agentHtml = render(f.state, { ...f.ctx, human: false })
  assert.ok(agentHtml.includes('data-op="rerun"'))
  assert.ok(!agentHtml.includes('data-op="propose"'))
  assert.ok(!agentHtml.includes('data-op="register"'))
})

test("accepted history and historical failures keep their exact independent base", async () => {
  const f = fixture()
  const snapshotBefore = await f.captureFailure()
  const accepted = await f.core.verify(
    f.ctx.book,
    { base: revision, op: "change", key: "jobs", value: 4, reason: "Accept four workers" },
    "test"
  )
  f.ctx.book.runs.push(accepted)
  f.ctx.book.accepted.push(accepted.key)
  f.ctx.base = accepted.key
  await f.environment()
  await f.act({ op: "capture", name: "Accepted maintenance inputs" })
  const current = f.state.snapshots.at(-1)
  assert.equal(current.manifest.recipe.decisions.length, 1)
  assert.equal(current.manifest.recipe.decisions[0].output, accepted.output)
  const d = await f.draft(current.id)
  const replayed = await f.act({ op: "rerun", draft: d })
  assert.equal(replayed.result.key, accepted.key)
  assert.equal(replayed.result.output, accepted.output)
  await f.act({ op: "edit", draft: d, key: "jobs", value: 7, reason: "Review seven workers" })
  assert.equal(f.state.drafts[0].input.base, accepted.key)
  await f.act({ op: "rerun", draft: d })
  assert.ok((await f.act({ op: "propose", draft: d })).proposal)
  const failedKey = f.state.snapshots[0].manifest.failure.key
  await f.act({ op: "capture", name: "Earlier failure", run: failedKey })
  assert.equal(f.state.snapshots.at(-1).manifest.recipe.decisions.length, 0)
  const old = await f.draft(snapshotBefore)
  assert.equal((await f.act({ op: "rerun", draft: old })).result.reproduced, true)
})

test("imported intents enforce operation-specific schemas and assignments", async () => {
  const f = fixture()
  const snapshot = await f.captureFailure()
  const m = f.state.snapshots[0].manifest
  const intents = [
    { base: revision, op: "change", key: "jobs", value: "6", reason: "Numeric type" },
    { base: revision, op: "change", key: "jobs", value: 6, reason: "Unknown", index: 1 },
    { base: revision, op: "restore", index: -1, reason: "Negative" },
    { base: revision, op: "fold", value: 1, reason: "Unexpected" },
    { base: revision, op: "split", reason: "Missing index" },
    { base: revision, op: "change", key: "jobs", value: 6, reason: "Invalid issue", issue: 0 },
    {
      base: revision,
      op: "change",
      key: "jobs",
      value: 6,
      reason: "Invalid step",
      steps: [{ action: "execute", agent: "Codex" }]
    },
    {
      base: revision,
      op: "change",
      key: "jobs",
      value: 6,
      reason: "Invalid agent",
      steps: [{ action: "test", agent: "Root" }]
    },
    {
      base: revision,
      op: "change",
      key: "jobs",
      value: 6,
      reason: "Extra step field",
      steps: [{ action: "test", agent: "Codex", env: {} }]
    }
  ]
  for (const intent of intents) {
    const bad = structuredClone(m)
    bad.failure.input = intent
    const { digest: ignored, ...body } = bad
    bad.digest = await hash(body)
    await assert.rejects(() => f.act({ op: "import", json: JSON.stringify(bad) }), Error)
  }
  assert.equal(f.state.snapshots[0].id, snapshot)
  assert.equal(f.calls.replay, 0)
})

test("limits bound snapshots and drafts and reject invalid root state and array properties", async () => {
  const f = fixture()
  await f.environment()
  await f.act({ op: "capture", name: "Source" })
  const snapshot = f.state.snapshots[0].id
  for (let i = 1; i < 16; i++) await f.act({ op: "capture", name: "Source " + i })
  await assert.rejects(() => f.act({ op: "capture", name: "Overflow" }), /limit/)
  for (let i = 0; i < 12; i++) await f.draft(snapshot, "Draft " + i)
  await assert.rejects(() => f.draft(snapshot), /limit/)
  for (const invalid of [null, [], 0, false, ""])
    await assert.rejects(() => apply(invalid, { op: "inspect" }, f.next()), /state/)
  const a = new Array(1)
  a.other = "bad"
  await assert.rejects(() => apply({ array: a }, { op: "inspect" }, f.next()), /dense arrays/)
})

test("source-side failures are reproduced independently of candidate success", async () => {
  const f = fixture()
  await f.environment()
  const r = await f.core.verify(
    f.ctx.book,
    { base: revision, op: "change", key: "jobs", value: 7, reason: "Correct a failing source budget" },
    "test"
  )
  f.ctx.book.runs.push(r)
  await assert.rejects(() => f.act({ op: "capture", name: "Wrong side", run: r.key }), /actual failure/)
  await f.act({ op: "capture", name: "Source failure", run: r.key, phase: "before" })
  const draft = await f.draft(f.state.snapshots[0].id)
  const result = await f.act({ op: "rerun", draft })
  assert.equal(result.result.passed, true)
  assert.equal(result.result.reproduced, true)
  assert.equal((await f.act({ op: "propose", draft })).proposal.value, 7)
  assert.ok(render(f.state, f.ctx).includes("source failure"))
})
