import test from "node:test"
import assert from "node:assert/strict"
import { apply, render, guard } from "./steering.mjs"
import { contracts } from "../workshop-source.mjs"

const esc = (value) =>
  String(value).replace(
    /[&<>"']/gu,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]
  )
function freeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.values(value).forEach(freeze)
    Object.freeze(value)
  }
  return value
}
function harness(id = "smithers") {
  let sequence = 0,
    state = {}
  const calls = []
  const run = (key, value) => ({
    key,
    input: { op: "change", base: "revision", key: "jobs", value, reason: "Fixture" },
    steps: [{ action: "test", agent: "Codex" }],
    output: "output-" + key,
    after: { passed: true, checks: [[["workers", value, value]]] },
    digests: [[{ path: "src/rules.json", sha: "digest-" + key, changed: true }]],
    stack: []
  })
  const book = freeze({
    id,
    revision: "revision",
    accepted: ["iteration-12"],
    runs: [run("iteration-12", 2), run("iteration-47", 4)]
  })
  const core = {
    contracts,
    current: () => [],
    settings: () => (id === "smithers" ? { jobs: 4, ceiling: 64 } : { chainId: 31337, stride: 1 }),
    preview(book, c) {
      calls.push(["preview", structuredClone(c)])
      assert.equal(c.base, "iteration-12")
      if (
        !Object.hasOwn(contracts[id], c.key) ||
        !Number.isSafeInteger(c.value) ||
        c.value < 1 ||
        c.value > contracts[id][c.key][2]
      )
        throw Error("Invalid contract")
      if (id === "smithers" && c.key === "ceiling" && c.value < 4) throw Error("Workers exceed ceiling")
      return { next: { ...core.settings(), [c.key]: c.value } }
    },
    async verify(book, c, host) {
      calls.push(["verify", structuredClone(c), host])
      return { key: "practice-candidate", after: { passed: true } }
    },
    async recheck(c) {
      calls.push(["recheck", structuredClone(c)])
      return {
        output: "fixture-output",
        executionId: "fixture-execution",
        checks: [[["default", 2, 2]], [["explicit", 64, 64]]]
      }
    }
  }
  const ctx = {
    book,
    base: "iteration-12",
    id,
    core,
    esc,
    human: true,
    now: "2026-12-27T20:00:00.000Z",
    uid: "initial"
  }
  return {
    ctx,
    calls,
    get state() {
      return state
    },
    set state(value) {
      state = value
    },
    async call(command, human = true) {
      ctx.human = human
      ctx.uid = "action-" + ++sequence
      const reply = await apply(freeze(state), freeze(command), ctx)
      state = reply.state
      assert.ok(Buffer.byteLength(JSON.stringify(state)) <= 256 * 1024)
      assert.deepEqual(JSON.parse(JSON.stringify(state)), state)
      return reply
    }
  }
}
async function started() {
  const h = harness()
  await h.call({ op: "handoff", agent: "Codex", task: "Repair concurrency budget" })
  return h
}

test("empty state renders useful controls and all output is escaped", async () => {
  const h = harness()
  const html = render({}, h.ctx)
  assert.match(html, /Teach me this repair/u)
  assert.match(html, /data-op="stop"/u)
  assert.doesNotMatch(html, /<script|\son\w+=|style=/iu)
  const payload = '\"><img src=x onerror="alert(1)">'
  await h.call({ op: "handoff", agent: payload, task: payload })
  await h.call({ op: "confirm", text: payload })
  await h.call({ op: "focus", run: "iteration-12", rule: "jobs", path: "src/rules.json", question: payload })
  await h.call({ op: "pin", run: "iteration-12" })
  const populated = render(h.state, h.ctx)
  assert.ok(populated.includes(esc(payload)))
  assert.ok(!populated.includes(payload))
  assert.match(populated, /Selected evidence/u)
  const forms = [...populated.matchAll(/<\/?form\b[^>]*>/gu)].map(([tag]) => (tag.startsWith("</") ? -1 : 1))
  let depth = 0
  for (const delta of forms) {
    depth += delta
    assert.ok(depth >= 0 && depth <= 1)
  }
  assert.equal(depth, 0)
})

test("handoff preserves selected diff, question and last confirmed action; stale agents lose control", async () => {
  const h = await started(),
    epoch = h.state.focus.epoch
  await h.call(
    {
      op: "focus",
      run: "iteration-12",
      rule: "jobs",
      path: "src/rules.json",
      question: "Raise the ceiling first?",
      explanation: "The selected output controls the worker budget",
      epoch
    },
    false
  )
  await h.call({ op: "confirm", text: "Kept four workers" })
  await h.call({ op: "handoff", agent: "Claude Code", task: h.state.task })
  const result = (await h.call({ op: "inspect" }, false)).result
  assert.equal(result.live, "iteration-47")
  assert.equal(result.focus.run, "iteration-12")
  assert.equal(result.focus.question, "Raise the ceiling first?")
  assert.equal(result.focus.confirmed, "Kept four workers")
  assert.equal(result.focus.explanation, "The selected output controls the worker budget")
  await assert.rejects(h.call({ op: "checkpoint", epoch }, false), /Control changed/u)
  await h.call({ op: "checkpoint", epoch: h.state.focus.epoch }, false)
  await assert.rejects(
    h.call({ op: "focus", run: "iteration-47", rule: "constructor", path: "", question: "" }),
    /Unknown rule/u
  )
  await assert.rejects(
    h.call({ op: "focus", run: "iteration-47", rule: "", path: "invented", question: "" }),
    /recorded/u
  )
})

test("pin compares actual recorded evidence while the live run and inputs remain intact", async () => {
  const h = await started(),
    before = JSON.stringify(h.ctx.book)
  const reply = await h.call({ op: "pin", run: "iteration-12" })
  assert.equal(reply.result.pinned.key, "iteration-12")
  assert.equal(reply.result.live.key, "iteration-47")
  assert.ok(reply.result.changed.includes("input"))
  assert.ok(reply.result.changed.includes("checks"))
  assert.equal(reply.result.live.observedToolCalls, null)
  assert.deepEqual((await h.call({ op: "compare" }, false)).result, reply.result)
  assert.equal(JSON.stringify(h.ctx.book), before)
  await assert.rejects(h.call({ op: "pin", run: "missing" }), /available/u)
})

test("routine corrections deliver once at a boundary and require explicit proposal", async () => {
  const h = await started()
  const queued = await h.call({ op: "correct", key: "jobs", value: "6", reason: "Use six workers" })
  const id = queued.result.id
  assert.equal(queued.proposal, undefined)
  await assert.rejects(h.call({ op: "propose", id }), /boundary/u)
  await assert.rejects(h.call({ op: "boundary", run: "iteration-12" }), /latest/u)
  await assert.rejects(h.call({ op: "handoff", agent: "Other MCP", task: "Another task" }), /queued/u)
  const first = await h.call({ op: "boundary", run: "iteration-47", epoch: h.state.focus.epoch }, false)
  assert.equal(first.result.messages.length, 1)
  assert.equal((await h.call({ op: "boundary", run: "iteration-47" })).result.messages.length, 0)
  const reply = await h.call({ op: "propose", id })
  assert.deepEqual(reply.proposal, { key: "jobs", value: 6, reason: "Use six workers" })
  assert.equal(h.calls.filter(([kind]) => kind === "verify").length, 0)
  await assert.rejects(h.call({ op: "propose", id }), /boundary/u)
})

test("stop and urgent decisions block write checkpoints and approval until maintainer remediation", async () => {
  const h = await started()
  await h.call({ op: "stop" })
  assert.throws(() => guard(h.state, {}, h.ctx), /resume/u)
  await assert.rejects(h.call({ op: "boundary", run: "iteration-47" }), /Stopped/u)
  await h.call({ op: "resume" })
  guard(h.state, {}, h.ctx)
  const {
    result: { id }
  } = await h.call({ op: "urgent", text: "The caller budget changed; wait for a decision" })
  await assert.rejects(h.call({ op: "checkpoint" }), /urgent decision/u)
  assert.throws(() => guard(h.state, {}, h.ctx), /urgent decision/u)
  await h.call({ op: "resolve", id, text: "Keep the approved ceiling" })
  guard(h.state, {}, h.ctx)
  await h.call({ op: "checkpoint", epoch: h.state.focus.epoch }, false)
})

test("agent API denies privileged actions even with a current epoch", async () => {
  const h = await started()
  const denied = [
    { op: "handoff", agent: "Other MCP", task: h.state.task },
    { op: "confirm", text: "Approve" },
    { op: "pin", run: "iteration-12" },
    { op: "correct", key: "jobs", value: 2, reason: "Change" },
    { op: "urgent", text: "Wait" },
    { op: "propose", id: "x" },
    { op: "stop" },
    { op: "resume" },
    { op: "resolve", id: "x", text: "Done" },
    { op: "helperResolve", id: "x", text: "Done" },
    { op: "draft", id: "x", text: "Draft" },
    { op: "discard", id: "x" },
    { op: "ack", through: 0 },
    { op: "teach", key: "jobs", value: 2, reason: "Repair" },
    { op: "takeover" },
    { op: "practice", draft: "{}" },
    { op: "tidy" }
  ]
  for (const command of denied) await assert.rejects(h.call(command, false), /maintainer/u)
  assert.throws(() => guard(h.state, {}, h.ctx), /maintainer/u)
  await h.call({ op: "message", text: "Routine observation" }, false)
})

test("ten routine notifications return one helper summary and keep an unresolved request actionable", async () => {
  const h = await started(),
    ids = []
  for (let i = 0; i < 10; i++) ids.push((await h.call({ op: "message", text: "Observation " + i }, false)).result.id)
  await assert.rejects(h.call({ op: "helperOpen", ids }), /delivered/u)
  await h.call({ op: "boundary", run: "iteration-47" })
  const {
    result: { id }
  } = await h.call({ op: "helperOpen", ids: JSON.stringify(ids), epoch: h.state.focus.epoch }, false)
  await assert.rejects(h.call({ op: "helperOpen", ids }), /existing/u)
  await h.call(
    {
      op: "helperClose",
      id,
      result: "All ten notices concern one pending ceiling decision",
      source: "Run iteration-47, worker checks",
      request: "Confirm the runner budget",
      epoch: h.state.focus.epoch
    },
    false
  )
  await h.call({ op: "tidy" })
  assert.equal(h.state.helpers.length, 1)
  assert.equal(h.state.helpers[0].request, "Confirm the runner budget")
  assert.equal(h.state.messages.filter((m) => m.status === "queued").length, 0)
  // Helper requests remain visible but cannot silently install an approval policy.
  guard(h.state, {}, h.ctx)
  await h.call({ op: "helperResolve", id, text: "The runner allows 64 workers" })
  await h.call({ op: "tidy" })
  assert.equal(h.state.helpers.length, 0)
  assert.equal(h.state.messages.length, 0)
})

const event = (seq, extra = {}) => ({
  id: "event-" + seq,
  seq,
  kind: "finished",
  text: "Recorded work " + seq,
  run: "iteration-47",
  draft: "",
  ...extra
})
test("out-of-order duplicate reconnect events group once and preserve local drafts", async () => {
  const h = await started()
  const draft = "  Unsent local edit\n"
  await h.call({ op: "draft", id: "budget", text: draft })
  const a = event(1, { kind: "decision" }),
    b = event(2, { draft: "budget" }),
    c = event(3)
  const reversedKeys = Object.fromEntries(Object.entries(a).reverse())
  const reply = await h.call({ op: "events", events: JSON.stringify([c, a, b, reversedKeys, b]) }, false)
  assert.equal(reply.result.decisions.length, 1)
  assert.equal(reply.result.finished.length, 1)
  assert.equal(reply.result.conflicts.length, 1)
  assert.equal(h.state.drafts[0].text, draft)
  await h.call({ op: "ack", through: "3" })
  assert.equal(h.state.cursor, 3)
  await h.call({ op: "events", events: [a, b, c] }, false)
  assert.equal(h.state.events.length, 0)
  assert.equal(h.state.drafts[0].text, draft)
  await h.call({ op: "discard", id: "budget" })
  assert.equal(h.state.drafts.length, 0)
})

test("event identity conflicts, gaps, overflows, invalid references and extra fields reject atomically", async () => {
  const h = await started()
  await h.call({ op: "events", events: [event(2)] })
  const before = structuredClone(h.state)
  for (const events of [
    [event(1), event(2, { text: "Different" })],
    [event(3, { id: "event-2" })],
    [event(129)],
    [event(0)],
    [event(1, { run: "unknown" })],
    [event(1, { surprise: 1 })]
  ]) {
    await assert.rejects(h.call({ op: "events", events }))
    assert.deepEqual(h.state, before)
  }
  await assert.rejects(h.call({ op: "ack", through: 2 }), /Missing/u)
  await h.call({ op: "events", events: [event(1)] })
  await h.call({ op: "ack", through: 2 })
})

test("practice takeover rejects delayed and out-of-order demonstration commands", async () => {
  const h = await started()
  await h.call({ op: "teach", key: "jobs", value: "2", reason: "Repair scheduling budget" })
  const token = h.state.teach.token
  const step = {
    op: "teachStep",
    token,
    step: "1",
    draft: '{"jobs":2,"ceiling":64}',
    explanation: "The worker rule controls default concurrency"
  }
  await h.call(step, false)
  await assert.rejects(h.call(step, false), /out-of-order/u)
  await h.call({ op: "takeover" })
  await assert.rejects(h.call({ ...step, step: 2 }, false), /paused/u)
  assert.equal(h.state.teach.owner, "learner")
  assert.equal(h.state.teach.step, 1)
})

test("learner practice calls both real-check adapters without recording or proposing a change", async () => {
  const h = await started(),
    bookBefore = JSON.stringify(h.ctx.book)
  await h.call({ op: "teach", key: "jobs", value: 2, reason: "Repair scheduling budget" })
  await h.call({ op: "takeover" })
  await assert.rejects(h.call({ op: "practice", draft: '{"jobs":2,"ceiling":32}' }), /highlighted/u)
  await assert.rejects(h.call({ op: "practice", draft: '{"jobs":4,"ceiling":64}' }), /must set/u)
  const reply = await h.call({ op: "practice", draft: '{"jobs":2,"ceiling":64}' })
  assert.equal(reply.result.passed, true)
  assert.equal(reply.proposal, undefined)
  assert.equal(JSON.stringify(h.ctx.book), bookBefore)
  const verified = h.calls.find(([kind]) => kind === "verify")
  assert.deepEqual(verified.slice(1), [
    { op: "change", base: "iteration-12", key: "jobs", value: 2, reason: "Repair scheduling budget" },
    "steering-practice"
  ])
  const second = h.calls.find(([kind]) => kind === "recheck")[1]
  assert.deepEqual(second, { id: "smithers", settings: { jobs: 2, ceiling: 2 }, original: false })
})

test("practice failures and missing independent evidence never become successful results", async () => {
  const h = await started()
  await h.call({ op: "teach", key: "jobs", value: 2, reason: "Repair" })
  await h.call({ op: "takeover" })
  h.ctx.core.recheck = async () => ({ checks: [[["workers", 8, 2]]] })
  const reply = await h.call({ op: "practice", draft: { jobs: 2, ceiling: 64 } })
  assert.equal(reply.result.passed, false)
  h.ctx.core.recheck = async () => ({ checks: [] })
  await assert.rejects(h.call({ op: "practice", draft: { jobs: 2, ceiling: 64 } }), /missing/u)
  h.ctx.core.recheck = async () => ({ checks: [[["workers", 2, 2]]] })
  h.ctx.core.verify = async () => ({ key: "failed-candidate", after: { passed: false } })
  assert.equal((await h.call({ op: "practice", draft: { jobs: 2, ceiling: 64 } })).result.passed, false)
  h.ctx.base = "new-base"
  await assert.rejects(h.call({ op: "practice", draft: { jobs: 2, ceiling: 64 } }), /current base/u)
})

test("teaching supports TEVM rules and truthfully rejects an unavailable distinct fixture", async () => {
  const t = harness("tevm")
  await t.call({ op: "teach", key: "stride", value: 2, reason: "Advance a batch" })
  await t.call({ op: "takeover" })
  await t.call({ op: "practice", draft: { chainId: 31337, stride: 2 } })
  assert.equal(t.calls.find(([kind]) => kind === "recheck")[1].settings.chainId, 2147483647)
  const h = await started()
  await h.call({ op: "teach", key: "jobs", value: 64, reason: "Use the entire runner" })
  await h.call({ op: "takeover" })
  await assert.rejects(h.call({ op: "practice", draft: { jobs: 64, ceiling: 64 } }), /distinct valid fixture/u)
  assert.equal(h.calls.filter(([kind]) => kind === "verify").length, 0)
})

test("strict JSON validation rejects hostile keys, getters, sparse arrays and invalid numbers", async () => {
  const h = await started()
  const bad = [
    null,
    [],
    "inspect",
    { op: "unknown" },
    { op: "inspect", extra: 1 },
    { op: "correct", key: "jobs", value: "1e1", reason: "Bad" },
    { op: "correct", key: "jobs", value: -1, reason: "Bad" },
    { op: "correct", key: "jobs", value: Infinity, reason: "Bad" },
    { op: "correct", key: "jobs", value: 1.5, reason: "Bad" },
    JSON.parse('{"op":"inspect","__proto__":{"polluted":true}}'),
    { op: "events", events: '[{"constructor":{}}]' },
    { op: "events", events: new Array(2) },
    {
      op: "inspect",
      get extra() {
        throw Error("Getter ran")
      }
    },
    { op: "message", text: "\u0000" },
    { op: "message", text: "x".repeat(256 * 1024 + 1) },
    { op: "checkpoint", epoch: {} },
    { op: "resolve", id: [], text: "Invalid" }
  ]
  const before = structuredClone(h.state)
  for (const command of bad) {
    await assert.rejects(apply(h.state, command, h.ctx), (err) => err instanceof Error && err.message !== "Getter ran")
    assert.deepEqual(h.state, before)
  }
  assert.equal({}.polluted, undefined)
  await assert.rejects(h.call({ op: "events", events: '{"broken"' }), /Invalid JSON/u)
})

test("state and queues are bounded and imported structural corruption is rejected", async () => {
  const h = await started()
  for (let i = 0; i < 64; i++) await h.call({ op: "message", text: "Notice " + i })
  await assert.rejects(h.call({ op: "message", text: "Overflow" }), /limit/u)
  const malformed = structuredClone(h.state)
  malformed.messages[0].correction = { key: "jobs", value: 2, reason: "Forged" }
  await assert.rejects(apply(malformed, { op: "inspect" }, h.ctx), /delivery state/u)
  const duplicate = structuredClone(h.state)
  duplicate.messages[1].id = duplicate.messages[0].id
  assert.throws(() => render(duplicate, h.ctx), /duplicate/u)
  await assert.rejects(apply({ version: 9 }, { op: "inspect" }, h.ctx), /Invalid steering state/u)
  for (const state of [true, 1, [], null, ""])
    await assert.rejects(apply(state, { op: "inspect" }, h.ctx), /Invalid steering state/u)
  await assert.rejects(apply(new Date(), { op: "inspect" }, h.ctx), /plain JSON/u)
  for (let i = 0; i < 16; i++) await h.call({ op: "draft", id: "draft-" + i, text: "Local" })
  await assert.rejects(h.call({ op: "draft", id: "overflow", text: "Local" }), /limit/u)
  await h.call({ op: "discard", id: "draft-0" })
  await h.call({ op: "draft", id: "replacement", text: "Local" })
  const oversized = structuredClone(h.state)
  oversized.helpers = Array.from({ length: 16 }, (_, i) => ({
    id: "helper-" + i,
    ids: [oversized.messages[i].id],
    status: "closed",
    result: "x".repeat(3000),
    source: "x".repeat(1000),
    request: "x".repeat(1000)
  }))
  oversized.messages.forEach((m) => {
    m.text = "x".repeat(2000)
  })
  oversized.drafts.forEach((d) => {
    d.text = "x".repeat(4000)
  })
  await assert.rejects(apply(oversized, { op: "inspect" }, h.ctx), /256 KiB/u)
})

test("handoff and stop invalidate teaching commands without erasing practice context", async () => {
  const h = await started()
  await h.call({ op: "teach", key: "jobs", value: 2, reason: "Repair" })
  const token = h.state.teach.token
  await h.call({ op: "handoff", agent: "Claude Code", task: h.state.task })
  assert.notEqual(h.state.teach.token, token)
  assert.equal(h.state.teach.key, "jobs")
  await assert.rejects(
    h.call({ op: "teachStep", token, step: 1, draft: { jobs: 2, ceiling: 64 }, explanation: "Old instruction" }, false),
    /paused/u
  )
  await h.call({ op: "teach", key: "jobs", value: 2, reason: "Repair" })
  const next = h.state.teach.token
  await h.call({ op: "stop" })
  await assert.rejects(
    h.call(
      { op: "teachStep", token: next, step: 1, draft: { jobs: 2, ceiling: 64 }, explanation: "Delayed instruction" },
      false
    ),
    /Stopped/u
  )
  await h.call({ op: "resume" })
  await assert.rejects(
    h.call(
      { op: "teachStep", token: next, step: 1, draft: { jobs: 2, ceiling: 64 }, explanation: "Delayed instruction" },
      false
    ),
    /paused/u
  )
})
