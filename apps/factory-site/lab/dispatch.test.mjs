import test from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { apply, render, guard } from "./dispatch.mjs"
import { contracts } from "../workshop-source.mjs"

// Production calls ctx.core.verify; these tests exercise queue transitions and policy.
const hash = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex")
const esc = (value) =>
  String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c])
function workshop(id = "smithers") {
  const h = { state: {}, seq: 0, calls: [], broken: false, book: { id, revision: "249ce13f", accepted: [], runs: [] } }
  const core = {
    contracts,
    head: (book) => book.accepted.at(-1) ?? book.revision,
    current: (book) => book.runs.find((r) => r.key === core.head(book))?.stack ?? [],
    settings: (product, stack) =>
      Object.assign(
        Object.fromEntries(Object.entries(contracts[product]).map(([k, v]) => [k, v[1]])),
        ...stack.map((r) => r.set)
      ),
    async verify(book, input, host) {
      assert.equal(input.base, core.head(book))
      assert.equal(input.op, "change")
      assert.ok(Object.hasOwn(contracts[id], input.key))
      assert.ok(Number.isSafeInteger(input.value) && input.value >= 1 && input.value <= contracts[id][input.key][2])
      h.calls.push({ input: structuredClone(input), host, saved: book.runs.map((r) => r.key) })
      if (h.broken === "throw") throw Error("Runner disconnected")
      const stack = [...core.current(book), { set: { [input.key]: input.value } }]
      const values = core.settings(id, stack)
      const key = hash(input),
        output = hash(values)
      return {
        key,
        input: structuredClone(input),
        stack,
        output,
        receipt: hash([key, output]),
        after: { passed: !h.broken }
      }
    }
  }
  h.ctx = (human = true) => ({
    core,
    book: h.book,
    base: core.head(h.book),
    id,
    human,
    uid: `action-${++h.seq}`,
    now: "2026-12-27T20:00:00Z",
    esc,
    hash
  })
  h.do = async (command, human = true) => {
    const before = structuredClone(h.state),
      commandBefore = structuredClone(command)
    const out = await apply(h.state, command, h.ctx(human))
    assert.deepEqual(h.state, before, "input state must not mutate")
    assert.deepEqual(command, commandBefore, "command must not mutate")
    assert.ok(Buffer.byteLength(JSON.stringify(out.state)) <= 262144)
    h.state = JSON.parse(JSON.stringify(out.state))
    return out
  }
  h.enqueue = async (extra = {}) =>
    (
      await h.do({
        op: "enqueue",
        title: "Bound worker concurrency",
        key: id === "smithers" ? "jobs" : "stride",
        value: "8",
        reason: "Keep the runner within its tested capacity",
        ...extra
      })
    ).result.id
  h.check = async (job) => {
    const { result } = await h.do({ op: "start", id: job }, false)
    return h.do({ op: "checkpoint", id: job, token: result.token }, false)
  }
  h.approve = (job) => h.do({ op: "review", id: job, decision: "approved" })
  h.record = async (job) => {
    const out = await h.do({ op: "propose", id: job })
    const input = { base: core.head(h.book), op: "change", ...out.proposal }
    const run = await core.verify(h.book, input, "coordinator")
    h.book = { ...h.book, runs: [...h.book.runs, run] }
    await h.do({ op: "sync" })
    return run
  }
  h.accept = async (job) => {
    const run = await h.record(job)
    guard(h.state, run, h.ctx())
    h.book = { ...h.book, accepted: [...h.book.accepted, run.key] }
    await h.do({ op: "sync" })
    return run
  }
  return h
}

test("empty queue renders and exports, unknown actions cannot inherit Object methods", async () => {
  const h = workshop()
  assert.match(render({}, h.ctx()), /0 \/ 64 jobs/)
  const out = await h.do({ op: "export" })
  assert.deepEqual(JSON.parse(out.download.text), out.state)
  for (const op of ["constructor", "toString", "__proto__", "import", "approve", ["pause"], null, {}])
    await assert.rejects(h.do({ op }))
})

test("three active jobs finish while two remain parked, release checks repaired base", async () => {
  const h = workshop(),
    ids = [],
    claims = []
  for (let i = 0; i < 5; i++) ids.push(await h.enqueue({ title: `Capacity change ${i}`, value: i + 5 }))
  for (const id of ids.slice(0, 3)) claims.push((await h.do({ op: "start", id }, false)).result)
  await h.do({ op: "pause" })
  await assert.rejects(h.do({ op: "release" }), /active jobs/)
  for (const { id, token } of claims) await h.do({ op: "checkpoint", id, token }, false)
  assert.deepEqual(
    h.state.jobs.map((j) => j.status),
    ["verified", "verified", "verified", "queued", "queued"]
  )
  await assert.rejects(h.do({ op: "start", id: ids[3] }, false), /paused/)
  h.broken = true
  await assert.rejects(h.do({ op: "release" }), /checks failed/)
  assert.equal(h.state.paused, true)
  h.broken = false
  await h.approve(ids[0])
  await h.accept(ids[0])
  const repaired = h.ctx().base
  await h.do({ op: "release" })
  assert.equal(h.calls.at(-1).input.base, repaired)
  for (const id of ids.slice(3)) assert.equal((await h.do({ op: "start", id }, false)).result.base, repaired)
})

test("crash recovery resumes claims as a group and preserves waiting review and completed effects", async () => {
  const h = workshop(),
    reviewed = await h.enqueue({ effect: "Publish release manifest", compensation: "Withdraw manifest" })
  await h.check(reviewed)
  await h.approve(reviewed)
  await h.do({ op: "authorizeEffect", id: reviewed })
  await h.do({ op: "beginEffect", id: reviewed })
  await h.do({ op: "reconcileEffect", id: reviewed, outcome: "receipt", receipt: "manifest/2026-12-27#sha256:abc" })
  const waiting = await h.enqueue(),
    interrupted = await h.enqueue()
  await h.check(waiting)
  const claim = (await h.do({ op: "start", id: interrupted }, false)).result
  h.state = JSON.parse(JSON.stringify(h.state))
  const calls = h.calls.length,
    out = await h.do({ op: "recover" })
  assert.deepEqual(out.result.resumed, [interrupted])
  assert.ok(out.result.waitingReviews.includes(waiting))
  assert.equal(h.state.jobs[0].effect.status, "committed")
  assert.equal(h.calls.length, calls)
  await assert.rejects(h.do({ op: "checkpoint", id: interrupted, token: claim.token }, false), /expired/)
  await h.check(interrupted)
  assert.equal(h.calls.length, calls + 1)
})

test("uncertain writes require a receipt or confirmed absence before retry; compensation is recorded", async () => {
  const h = workshop(),
    id = await h.enqueue({ effect: "Write release metadata to registry", compensation: "Mark release withdrawn" })
  await h.check(id)
  await h.approve(id)
  await h.do({ op: "authorizeEffect", id })
  const first = await h.do({ op: "beginEffect", id })
  assert.equal(first.result.idempotencyKey, id)
  for (const op of ["beginEffect", "replay", "propose"]) await assert.rejects(h.do({ op, id }))
  await h.do({ op: "recover" })
  assert.equal(h.state.jobs[0].effect.status, "uncertain")
  await assert.rejects(h.do({ op: "reconcileEffect", id, outcome: "receipt", receipt: "" }))
  await h.do({ op: "reconcileEffect", id, outcome: "absent" })
  const next = await h.do({ op: "beginEffect", id })
  assert.equal(next.result.idempotencyKey, first.result.idempotencyKey)
  assert.equal(next.result.attempt, 2)
  await h.do({ op: "reconcileEffect", id, outcome: "receipt", receipt: "registry/releases/2026.12:etag-123" })
  await assert.rejects(h.do({ op: "beginEffect", id }))
  await h.do({ op: "replay", id })
  const p = (await h.do({ op: "plan" })).result[0]
  assert.equal(p.steps[0].status, "recomputed")
  assert.equal(p.steps.at(-1).status, "externally committed")
  await h.do({ op: "compensate", id, receipt: "registry/withdrawals/987" })
  assert.equal(h.state.jobs[0].effect.receipt, "registry/releases/2026.12:etag-123")
  assert.equal(h.state.jobs[0].effect.status, "compensated")
})

test("agent workers compute and plan but cannot perform privileged actions", async () => {
  const h = workshop(),
    id = await h.enqueue()
  await h.check(id)
  for (const command of [
    { op: "pause" },
    { op: "release" },
    { op: "replay", id },
    { op: "recover" },
    { op: "review", id, decision: "approved" },
    { op: "propose", id },
    { op: "authorizeEffect", id },
    { op: "beginEffect", id },
    { op: "reconcileEffect", id, outcome: "absent" },
    { op: "compensate", id, receipt: "receipt" },
    { op: "resolveProposal", id }
  ])
    await assert.rejects(h.do(command, false), /maintainer/)
  assert.equal((await h.do({ op: "plan" }, false)).result[0].review, "pending")
})

test("proposal request is explicit, fresh, and reconciles after coordinator disconnect", async () => {
  const h = workshop(),
    id = await h.enqueue({ reason: "  Enforce capacity  " })
  await h.check(id)
  await assert.rejects(h.do({ op: "propose", id }), /review/)
  await h.approve(id)
  const before = h.calls.length,
    out = await h.do({ op: "propose", id })
  assert.equal(out.proposal.reason, "Enforce capacity")
  assert.equal(h.calls.length, before + 1)
  assert.equal(h.state.jobs[0].candidate.status, "uncertain")
  await assert.rejects(h.do({ op: "propose", id }), /already attempted/)
  await assert.rejects(h.do({ op: "replay", id }), /Reconcile/)
  await h.do({ op: "sync" })
  assert.equal(h.state.jobs[0].candidate.status, "uncertain")
  await h.do({ op: "resolveProposal", id })
  const run = await h.record(id)
  assert.equal(h.state.jobs[0].candidate.receipt, run.receipt)
  await assert.rejects(h.do({ op: "resolveProposal", id }), /Sync/)
})

test("speculative descendants retain provider reviews and rejection marks all descendants stale", async () => {
  const h = workshop(),
    provider = await h.enqueue({ value: 8 }),
    consumer = await h.enqueue({ key: "ceiling", value: 32, deps: [{ id: provider, key: "jobs", value: 8 }] })
  await assert.rejects(h.check(consumer), /Verify provider/)
  await h.check(provider)
  await h.check(consumer)
  await h.approve(consumer)
  await assert.rejects(h.do({ op: "propose", id: consumer }), /provider review/)
  const grandchild = await h.enqueue({ deps: [consumer] })
  await h.check(grandchild)
  await h.do({ op: "review", id: provider, decision: "rejected" })
  assert.deepEqual(
    h.state.jobs.map((j) => j.status),
    ["verified", "stale", "stale"]
  )
  assert.equal(h.state.jobs[1].review, "approved")
  assert.equal(h.state.jobs[2].review, "pending")
})

test("provider landing reruns contract test, blocks dependent promotion only", async () => {
  const h = workshop(),
    provider = await h.enqueue(),
    consumer = await h.enqueue({
      key: "ceiling",
      value: 32,
      deps: JSON.stringify([{ id: provider, key: "jobs", value: 8 }])
    })
  await h.check(provider)
  await h.check(consumer)
  await h.approve(provider)
  await h.accept(provider)
  await assert.rejects(h.approve(consumer), /current base/)
  await h.do({ op: "replay", id: consumer })
  await h.check(consumer)
  await h.approve(consumer)
  const unrelated = await h.enqueue({ value: 7 })
  await h.check(unrelated)
  await h.approve(unrelated)
  await h.accept(unrelated)
  await h.do({ op: "replay", id: consumer })
  await assert.rejects(h.check(consumer), /Provider test failed/)
  const other = await h.enqueue({ value: 6 })
  await h.check(other)
  await h.approve(other)
  assert.ok((await h.do({ op: "propose", id: other })).proposal)
})

test("guard carries unresolved review across fold output and branch changes without blocking unrelated work", async () => {
  const h = workshop(),
    id = await h.enqueue()
  await h.check(id)
  const output = h.state.jobs[0].evidence.output
  assert.throws(() => guard(h.state, { input: { op: "fold" }, output }, h.ctx()), /review/)
  assert.doesNotThrow(() => guard(h.state, { input: { op: "fold" }, output: "different-output" }, h.ctx()))
  await h.approve(id)
  const run = await h.record(id)
  h.book = { ...h.book, revision: "other-branch" }
  assert.throws(() => guard(h.state, run, h.ctx()), /stale/)
  assert.equal(h.state.jobs[0].review, "approved")
})

test("accepted proposal replay keeps receipts and requires a new local review", async () => {
  const h = workshop(),
    id = await h.enqueue()
  await h.check(id)
  await h.approve(id)
  const run = await h.accept(id)
  assert.equal(h.state.jobs[0].status, "done")
  await h.do({ op: "replay", id })
  await h.check(id)
  assert.equal((await h.do({ op: "plan" })).result[0].review, "pending")
  assert.equal(h.state.jobs[0].status, "verified")
  await h.approve(id)
  await h.do({ op: "sync" })
  assert.equal(h.state.jobs[0].status, "done")
  assert.equal(h.state.jobs[0].candidate.receipt, run.receipt)
  await assert.rejects(h.do({ op: "propose", id }))
})

test("failed checks pause the queue and stale worker claims never execute", async () => {
  const h = workshop(),
    id = await h.enqueue()
  let claim = (await h.do({ op: "start", id }, false)).result
  await assert.rejects(h.do({ op: "checkpoint", id, token: "wrong" }, false), /expired/)
  assert.equal(h.calls.length, 0)
  h.broken = "throw"
  await h.do({ op: "checkpoint", id, token: claim.token }, false)
  assert.equal(h.state.jobs[0].status, "failed")
  assert.equal(h.state.jobs[0].error, "Runner disconnected")
  assert.equal(h.state.paused, true)
  h.broken = false
  await h.do({ op: "replay", id })
  await h.do({ op: "release" })
  claim = (await h.do({ op: "start", id }, false)).result
  h.book = { ...h.book, revision: "new-head" }
  await assert.rejects(h.do({ op: "checkpoint", id, token: claim.token }, false), /Base changed/)
})

test("malicious and malformed commands, state, IDs and dependency graphs are rejected", async () => {
  const h = workshop(),
    id = await h.enqueue()
  for (const patch of [
    { value: 0 },
    { value: "1e1" },
    { value: 1.5 },
    { value: 65 },
    { value: true },
    { key: "constructor" },
    { title: "" },
    { reason: "\n" },
    { issue: "01" },
    { deps: null },
    { deps: "{}" },
    { deps: [{ id, value: 8 }] },
    { deps: [id, id] },
    { deps: ["future-job"] },
    { deps: [id], extra: 1 },
    { effect: false },
    { compensation: "Undo" },
    { deps: '[{"id":"x","__proto__":{"polluted":true}}]' }
  ])
    await assert.rejects(h.enqueue(patch), JSON.stringify(patch))
  const hostile = JSON.parse('{"op":"export","__proto__":{"polluted":true}}')
  await assert.rejects(apply(h.state, hostile, h.ctx()), /Unsafe/)
  assert.equal({}.polluted, undefined)
  for (const mutate of [
    (s) => {
      s.jobs[0].intent.value = "8"
    },
    (s) => {
      s.jobs[0].review = "yes"
    },
    (s) => {
      s.jobs[0].token = "unexpected"
    },
    (s) => {
      s.jobs.push(s.jobs[0])
    },
    (s) => {
      s.jobs[0].deps = [{ id: s.jobs[0].id }]
    },
    (s) => {
      s.unexpected = true
    }
  ]) {
    const s = structuredClone(h.state)
    mutate(s)
    await assert.rejects(apply(s, { op: "export" }, h.ctx()))
  }
  const oversized = { a: "😀".repeat(70000) }
  await assert.rejects(apply(oversized, { op: "export" }, h.ctx()), /256 KiB/)
  let deep = {}
  for (let i = 0; i < 20; i++) deep = { next: deep }
  await assert.rejects(apply(deep, { op: "export" }, h.ctx()), /complex/)
  const cycle = {}
  cycle.self = cycle
  const sparse = Array(1)
  sparse.extra = 1
  const getter = {}
  Object.defineProperty(getter, "jobs", {
    enumerable: true,
    get() {
      throw Error("Getter executed")
    }
  })
  for (const s of [
    cycle,
    { a: undefined },
    { a: Infinity },
    { a: BigInt(1) },
    { a: sparse },
    getter,
    { a: new Date() },
    { a: Symbol() },
    { a: "x".repeat(262145) }
  ]) {
    await assert.rejects(apply(s, { op: "export" }, h.ctx()))
  }
})

test("queue and effect attempt bounds are enforced", async () => {
  const h = workshop()
  for (let i = 0; i < 64; i++) await h.enqueue()
  await assert.rejects(h.enqueue(), /full/)
  const q = workshop(),
    id = await q.enqueue({ effect: "Write registry record" })
  await q.check(id)
  await q.approve(id)
  await q.do({ op: "authorizeEffect", id })
  for (let i = 0; i < 16; i++) {
    await q.do({ op: "beginEffect", id })
    await q.do({ op: "reconcileEffect", id, outcome: "absent" })
  }
  await assert.rejects(q.do({ op: "beginEffect", id }), /16 attempts/)
})

test("all rendered values escape hostile text, forms use hidden commands and no executable markup", async () => {
  const h = workshop(),
    id = await h.enqueue({
      title: '\"><script>alert(1)</script>',
      reason: '<img src=x onerror="x">',
      effect: '<svg onload="x">'
    })
  await h.check(id)
  const html = render(h.state, h.ctx())
  assert.ok(!html.includes("<script>") && !html.includes("<img") && !html.includes("<svg"))
  assert.match(html, /&lt;script&gt;/)
  assert.ok(!/<[^>]+\s(?:style|on\w+)=/i.test(html))
  assert.match(html, /name="decision" value="approved"/)
  assert.match(html, /data-op="pause"/)
  const forms = [...html.matchAll(/<\/?form\b[^>]*>/g)].map((m) => m[0])
  let depth = 0
  for (const tag of forms) {
    depth += tag.startsWith("</") ? -1 : 1
    assert.ok(depth === 0 || depth === 1)
  }
  assert.equal(depth, 0)
})

test("TEVM uses its actual contract keys and maxima", async () => {
  const h = workshop("tevm"),
    id = await h.enqueue({ key: "chainId", value: "1337" })
  await h.check(id)
  await h.approve(id)
  assert.equal((await h.do({ op: "propose", id })).proposal.value, 1337)
  await assert.rejects(h.enqueue({ key: "jobs" }), /Unknown contract/)
  await assert.rejects(h.enqueue({ key: "stride", value: "1001" }))
})

test("external approval remains separate and must be renewed after a base change", async () => {
  const h = workshop(),
    id = await h.enqueue({ effect: "Write registry metadata" })
  await h.check(id)
  await h.approve(id)
  await h.do({ op: "authorizeEffect", id })
  const approval = structuredClone(h.state.jobs[0].effect.approval)
  assert.equal(approval.at, "2026-12-27T20:00:00Z")
  const malformed = structuredClone(h.state)
  malformed.jobs[0].effect.approval.at = "2026-02-30T20:00:00Z"
  await assert.rejects(apply(malformed, { op: "export" }, h.ctx()), /approval time/)
  const unrelated = await h.enqueue({ key: "ceiling", value: 32 })
  await h.check(unrelated)
  await h.approve(unrelated)
  await h.accept(unrelated)
  await h.do({ op: "replay", id })
  await h.check(id)
  await h.approve(id)
  assert.deepEqual(h.state.jobs[0].effect.approval, approval)
  await assert.rejects(h.do({ op: "beginEffect", id }), /Approve or reconcile/)
  await h.do({ op: "authorizeEffect", id })
  await h.do({ op: "beginEffect", id })
  assert.equal(h.state.jobs[0].effect.approval.base, h.ctx().base)
  assert.equal(h.state.jobs[0].effect.status, "uncertain")
})
