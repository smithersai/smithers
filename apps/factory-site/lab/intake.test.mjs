import test from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { apply, guard, render } from "./intake.mjs"

// Contract-shaped test double: orchestration assertions, not execution of the pinned worker.
const hash = async (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex")
const contracts = {
  smithers: { jobs: ["Default workers", 4, 64], ceiling: ["Maximum workers", 64, 64] },
  tevm: { chainId: ["Chain ID", 31337, 2147483647], stride: ["Blocks per mine", 1, 1000] }
}
function setup(product = "smithers") {
  let seq = 0
  const calls = []
  const ctx = {
    id: product,
    human: true,
    now: "2026-12-27T12:00:00.000Z",
    uid: "",
    base: "249ce13f",
    book: { revision: "249ce13f" },
    hash,
    esc: (value) =>
      String(value).replace(
        /[&<>"']/g,
        (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]
      ),
    core: {
      contracts,
      settings: (id, stack) =>
        Object.assign(
          Object.fromEntries(Object.entries(contracts[id]).map(([k, v]) => [k, v[1]])),
          ...stack.map((r) => r.set)
        ),
      preview: (book, p) => {
        calls.push(["validate", p])
        if (p.key === "jobs" && p.value > 64) throw Error("ceiling")
      },
      verify: async (book, p, host) => {
        calls.push(["verify", p, host])
        return {
          key: await hash(p),
          output: await hash([p.key, p.value]),
          receipt: await hash([p, "receipt"]),
          before: { checks: [[["workers", 1, p.value]]] },
          after: { passed: true, checks: [[["workers", p.value, p.value]]] }
        }
      }
    }
  }
  let state = {}
  const act = async (command) => {
    ctx.uid = "request-" + ++seq
    const out = await apply(state, command, ctx)
    state = out.state
    return out
  }
  return {
    ctx,
    calls,
    act,
    get state() {
      return state
    }
  }
}
const file = (extra = {}) => ({
  schema: "smithers/intake/1",
  product: "smithers",
  revision: "249ce13f",
  reporter: "casey",
  origin: "https://github.com/acme/runner/discussions/42",
  title: "Eight independent tasks on the workshop runner",
  example: {
    key: "jobs",
    value: 8,
    observed: "execute(nodes, root): peak=4; expected eight concurrent tasks on an eight-slot runner."
  },
  ...extra
})
const importFile = (h, data = file()) => h.act({ op: "import", json: JSON.stringify(data) })
async function promoted(h, data = file()) {
  const r = await importFile(h, data)
  await h.act({ op: "preview", id: r.result.id })
  return {
    imported: r,
    out: await h.act({ op: "promote", id: r.result.id, reason: "Use the measured runner budget", issue: "42" })
  }
}

test("portable author / import / export round trip starts no worker or issue", async () => {
  const h = setup()
  const authored = await h.act({
    op: "author",
    reporter: "casey",
    origin: file().origin,
    title: file().title,
    key: "jobs",
    value: "8",
    observed: file().example.observed
  })
  assert.deepEqual(JSON.parse(authored.download.text), file())
  assert.equal(h.state.reports.length, 0)
  const imported = await h.act({ op: "import", json: authored.download.text })
  assert.equal(imported.result.status, "pending")
  assert.equal(imported.proposal, undefined)
  assert.deepEqual(h.calls, [])
  const exported = await h.act({ op: "export", source: imported.result.source })
  assert.equal(exported.download.text, authored.download.text)
  assert.equal(JSON.stringify(h.state).includes("undefined"), false)
})

test("exact duplicates are idempotent; independent reporters share one example", async () => {
  const h = setup(),
    first = await importFile(h)
  const snap = structuredClone(h.state)
  const duplicate = await importFile(h)
  assert.equal(duplicate.result.id, first.result.id)
  assert.deepEqual(h.state, snap)
  const other = await importFile(h, file({ reporter: "lee", origin: "https://example.org/report/9" }))
  assert.equal(other.result.id, first.result.id)
  assert.equal(h.state.sources.length, 2)
  assert.equal(h.state.cases.length, 1)
  assert.equal(h.state.reports.length, 1)
})

test("preview uses real core API shape and preserves measured comparisons", async () => {
  const h = setup(),
    r = await importFile(h)
  const out = await h.act({ op: "preview", id: r.result.id })
  assert.equal(h.calls[1][0], "verify")
  assert.deepEqual(h.calls[1][1], {
    op: "change",
    base: h.ctx.base,
    key: "jobs",
    value: 8,
    reason: "Intake preview: " + r.result.id
  })
  assert.equal(out.result.evidence.passed, true)
  assert.deepEqual(out.result.checks, [[["workers", 8, 8]]])
  assert.deepEqual(out.result.before, [[["workers", 1, 8]]])
  assert.equal(out.proposal, undefined)
})

test("confirmation is a bound unverified statement and never a proposal", async () => {
  const h = setup(),
    r = await importFile(h)
  await assert.rejects(h.act({ op: "confirm", id: r.result.id, source: r.result.source, note: "Matches" }), /Preview/)
  await h.act({ op: "preview", id: r.result.id })
  h.ctx.human = false
  const out = await h.act({
    op: "confirm",
    id: r.result.id,
    source: r.result.source,
    note: "The measured value matches my report"
  })
  assert.equal(out.proposal, undefined)
  assert.equal(h.state.reports[0].status, "pending")
  assert.match(out.message, /unverified/)
  await assert.rejects(h.act({ op: "confirm", id: r.result.id, source: r.result.source, note: "Again" }), /already/)
  h.ctx.base = "new-head"
  await assert.rejects(
    h.act({ op: "confirm", id: r.result.id, source: r.result.source, note: "Stale" }),
    /current base/
  )
})

test("all privileged operations deny MCP before any worker or state writes", async () => {
  const h = setup(),
    r = await importFile(h)
  h.ctx.human = false
  const commands = [
    { op: "preview", id: r.result.id },
    { op: "promote", id: r.result.id, reason: "ok" },
    { op: "reject", id: r.result.id, reason: "ok" },
    { op: "fold", id: r.result.id, into: "x", reason: "ok" },
    { op: "policy", protect: true, autoReplies: false, retries: 2 },
    { op: "testPolicy", scenario: "incomplete" },
    { op: "process", id: r.result.id },
    { op: "replace", from: "a", to: "b", reason: "ok" }
  ]
  const prior = structuredClone(h.state)
  for (const c of commands) await assert.rejects(h.act(c), /maintainer/)
  assert.deepEqual(h.state, prior)
  assert.deepEqual(h.calls, [])
  assert.equal((await h.act({ op: "inspect" })).result.reports.length, 1)
  await importFile(h, file({ reporter: "outsider" }))
  assert.equal(h.state.sources.length, 2)
})

test("only fresh passing previews promote; proposal references preserved attribution", async () => {
  const h = setup(),
    r = await importFile(h)
  await assert.rejects(h.act({ op: "promote", id: r.result.id, reason: "Use eight slots" }), /passing preview/)
  await h.act({ op: "preview", id: r.result.id })
  h.ctx.base = "changed"
  await assert.rejects(h.act({ op: "promote", id: r.result.id, reason: "Use eight slots" }), /current base/)
  h.ctx.base = "249ce13f"
  const out = await h.act({ op: "promote", id: r.result.id, reason: "Use eight slots", issue: "42" })
  assert.equal(out.proposal.issue, 42)
  assert.match(out.proposal.reason, new RegExp(r.result.id))
  assert.deepEqual(h.state.fixtures[0].sourceIds, [r.result.source])
  assert.equal(h.state.fixtures[0].output, h.state.reports[0].preview.output)
  await assert.rejects(h.act({ op: "promote", id: r.result.id, reason: "Repeat" }), /already promoted/)
})

test("new attribution invalidates preview and failed checks cannot promote", async () => {
  const h = setup(),
    r = await importFile(h)
  await h.act({ op: "preview", id: r.result.id })
  await importFile(h, file({ reporter: "another" }))
  assert.equal(h.state.reports[0].preview, null)
  h.ctx.core.verify = async () => ({
    key: await hash("x"),
    output: await hash("y"),
    receipt: await hash("z"),
    before: { checks: [] },
    after: { passed: false, checks: [[["x", 1, 2]]] }
  })
  const out = await h.act({ op: "preview", id: r.result.id })
  assert.equal(out.result.evidence.passed, false)
  await assert.rejects(h.act({ op: "promote", id: r.result.id, reason: "Ignore failures" }), /passing/)
})

test("fold preserves all cases, decisions, confirmations, sources and existing fixtures", async () => {
  const h = setup(),
    a = await promoted(h)
  const b = await importFile(
    h,
    file({
      reporter: "lee",
      example: { ...file().example, observed: "A second runnable observation: peak=4 on eight independent nodes." }
    })
  )
  await h.act({ op: "preview", id: b.result.id })
  await h.act({ op: "confirm", id: b.result.id, source: b.result.source, note: "Matches" })
  await h.act({ op: "promote", id: b.result.id, reason: "Accept the second observation too" })
  const fixtures = structuredClone(h.state.fixtures)
  await h.act({
    op: "fold",
    id: b.result.id,
    into: a.imported.result.id,
    reason: "Same scheduling contract; retain both observations"
  })
  const target = h.state.reports[0]
  assert.equal(target.caseIds.length, 2)
  assert.equal(target.sourceIds.length, 2)
  assert.equal(target.confirmations.length, 1)
  assert.equal(target.preview, null)
  assert.deepEqual(h.state.fixtures, fixtures)
  assert.deepEqual(
    h.state.reports[1].decisions.map((d) => d.action),
    ["promote", "fold"]
  )
  assert.equal(h.state.reports[1].status, "folded")
  assert.match(h.state.reports[1].decisions.at(-1).reason, /both observations/)
  await h.act({ op: "preview", id: target.id })
  const out = await h.act({ op: "promote", id: target.id, reason: "Accept shared interaction" })
  assert.equal(out.result.cases.length, 2)
  assert.equal(h.state.fixtures.at(-1).sourceIds.length, 2)
})

test("fold rejects incompatible targets and self; rejection preserves evidence", async () => {
  const h = setup(),
    a = await importFile(h)
  const b = await importFile(h, file({ example: { ...file().example, value: 6 } }))
  await assert.rejects(
    h.act({ op: "fold", id: a.result.id, into: b.result.id, reason: "different" }),
    /same rule value/
  )
  await assert.rejects(h.act({ op: "fold", id: a.result.id, into: a.result.id, reason: "self" }), /different request/)
  await h.act({ op: "reject", id: a.result.id, reason: "Observation does not justify the change" })
  assert.equal(h.state.cases.length, 2)
  assert.equal(h.state.sources.length, 2)
  await assert.rejects(h.act({ op: "preview", id: a.result.id }), /open or promoted/)
})

test("express protection survives rewrites and requires explicit replacement", async () => {
  const h = setup(),
    a = await promoted(h)
  const run = { stack: [{ set: { jobs: 4 } }] }
  assert.doesNotThrow(() => guard(h.state, run, h.ctx))
  await h.act({ op: "policy", protect: "true", autoReplies: "false", retries: "2" })
  h.ctx.book.lab = { promotions: { [a.out.result.fixture]: "first" } }
  h.ctx.book.accepted = []
  assert.doesNotThrow(() => guard(h.state, run, h.ctx))
  h.ctx.book.accepted.push("first")
  assert.throws(() => guard(h.state, run, h.ctx), /explicitly replace/)
  assert.doesNotThrow(() => guard(h.state, { stack: [{ set: { jobs: 8, ceiling: 64 } }] }, h.ctx))
  assert.throws(() => guard(h.state, { stack: [{ set: { jobs: 8, ceiling: 2 } }] }, h.ctx), /Protected/)
  const b = await promoted(h, file({ example: { ...file().example, value: 6 } }))
  await h.act({
    op: "replace",
    from: a.out.result.fixture,
    to: b.out.result.fixture,
    reason: "New measured six-slot runner replaces the previous eight-slot example"
  })
  h.ctx.book.lab.promotions[b.out.result.fixture] = "second"
  assert.throws(() => guard(h.state, run, h.ctx), /Protected/)
  assert.doesNotThrow(() => guard(h.state, { key: "second", stack: [{ set: { jobs: 6 } }] }, h.ctx))
  h.ctx.book.accepted.push("second")
  assert.throws(() => guard(h.state, { stack: [{ set: { jobs: 8 } }] }, h.ctx), /Protected/)
  await assert.rejects(
    h.act({ op: "replace", from: b.out.result.fixture, to: a.out.result.fixture, reason: "cycle" }),
    /cycle/
  )
  await assert.rejects(
    h.act({ op: "replace", from: a.out.result.fixture, to: b.out.result.fixture, reason: "again" }),
    /already replaced/
  )
})

test("response policy checks precede enabling; only first reporter gets one local question", async () => {
  const h = setup()
  await assert.rejects(h.act({ op: "policy", protect: false, autoReplies: true, retries: 2 }), /both/)
  const a = await h.act({ op: "testPolicy", scenario: "incomplete" })
  const b = await h.act({ op: "testPolicy", scenario: "unavailable" })
  assert.equal(a.result.runnerCalled, false)
  assert.deepEqual(b.result.outcomes, ["retry", "retry", "escalate"])
  await h.act({ op: "policy", protect: false, autoReplies: true, retries: 2 })
  const data = file({ example: { ...file().example, observed: "" } })
  const r = await importFile(h, data)
  await importFile(h, { ...data, reporter: "second" })
  const out = await h.act({ op: "process", id: r.result.id })
  assert.equal(out.result.source, r.result.source)
  assert.equal(out.result.delivery, "local draft only")
  assert.equal((await h.act({ op: "process", id: r.result.id })).result.outcome, "already-questioned")
  assert.deepEqual(h.state.reports[0].questioned, [r.result.source])
  assert.equal(h.calls.length, 0)
})

test("runner failures retry within budget and escalate internally without questioning reporters", async () => {
  const h = setup(),
    r = await importFile(h)
  let attempts = 0
  h.ctx.core.verify = async () => {
    attempts++
    throw Error("runner socket unavailable")
  }
  for (const outcome of ["retry", "retry", "escalate"]) {
    const out = await h.act({ op: "process", id: r.result.id })
    assert.equal(out.result.outcome, outcome)
    assert.equal(out.result.audience, "maintainers")
    assert.equal(out.proposal, undefined)
  }
  assert.equal(attempts, 3)
  assert.deepEqual(h.state.reports[0].questioned, [])
  await assert.rejects(h.act({ op: "process", id: r.result.id }), /budget exhausted/)
  h.ctx.base = "new-head"
  assert.equal((await h.act({ op: "process", id: r.result.id })).result.outcome, "retry")
})

test("invalid core intent throws rather than being classified as a broken worker", async () => {
  const h = setup(),
    r = await importFile(h)
  h.ctx.core.preview = () => {
    throw Error("Approved ceiling is six")
  }
  await assert.rejects(h.act({ op: "preview", id: r.result.id }), /ceiling/)
  assert.equal(h.state.reports[0].worker.attempts, 0)
})

test("strict command and portable file validation rejects hostile and ambiguous data", async () => {
  const h = setup()
  const invalid = [
    null,
    [],
    { op: "unknown" },
    { op: "inspect", extra: true },
    { op: "__proto__" },
    JSON.parse('{"op":"inspect","__proto__":{"polluted":true}}'),
    { op: "inspect", unused: undefined }
  ]
  for (const c of invalid) await assert.rejects(h.act(c))
  const wrong = [
    file({ product: "tevm" }),
    file({ revision: "other" }),
    file({ schema: "other" }),
    file({ reporter: "" }),
    file({ origin: "javascript:alert(1)" }),
    file({ origin: "https://user:secret@example.org" }),
    file({ extra: true }),
    file({ example: { ...file().example, value: "8" } }),
    file({ example: { ...file().example, key: "__proto__" } }),
    file({ example: { ...file().example, value: 0 } }),
    file({ example: { ...file().example, value: 65 } }),
    file({ example: { ...file().example, value: 1.2 } }),
    file({ example: { ...file().example, observed: "x".repeat(4001) } })
  ]
  for (const f of wrong) await assert.rejects(importFile(h, f))
  await assert.rejects(h.act({ op: "import", json: '{"constructor":{}}' }), /Unsafe/)
  await assert.rejects(h.act({ op: "import", json: "{" }), /JSON/)
  await assert.rejects(h.act({ op: "import", json: "x".repeat(16385) }), /16 KiB/)
  assert.equal({}.polluted, undefined)
  assert.deepEqual(h.state, {})
})

test("malicious in-memory state is rejected without mutation or getter execution", async () => {
  const h = setup(),
    r = await importFile(h),
    state = structuredClone(h.state)
  const snap = structuredClone(state)
  await apply(state, { op: "preview", id: r.result.id }, h.ctx)
  assert.deepEqual(state, snap)
  const bad = [Object.assign(Object.create({ inherited: true }), {}), { x: NaN }, { x: undefined }, { x: 1n }]
  const cycle = {}
  cycle.x = cycle
  bad.push(cycle)
  const getter = {}
  Object.defineProperty(getter, "version", {
    enumerable: true,
    get() {
      throw Error("executed")
    }
  })
  bad.push(getter)
  bad.push({ reports: [, 1] })
  for (const value of bad)
    await assert.rejects(apply(value, { op: "inspect" }, h.ctx), (e) => !/executed/.test(e.message))
  const invalidRefs = structuredClone(h.state)
  invalidRefs.reports[0].caseIds = ["missing"]
  await assert.rejects(apply(invalidRefs, { op: "inspect" }, h.ctx), /references/)
})

test("bounded collections and UTF-8 state size fail atomically", async () => {
  const h = setup()
  for (let n = 0; n < 64; n++) await importFile(h, file({ reporter: "reporter-" + n }))
  const snap = structuredClone(h.state)
  await assert.rejects(importFile(h, file({ reporter: "too-many" })), /limit/)
  assert.deepEqual(h.state, snap)
  const big = setup()
  let bounded = false
  for (let n = 0; n < 64; n++) {
    try {
      await importFile(big, file({ example: { ...file().example, observed: "界".repeat(3900) + n } }))
    } catch (e) {
      assert.match(e.message, /large|256 KiB|full/)
      bounded = true
      break
    }
  }
  assert.equal(bounded, true)
  assert.ok(new TextEncoder().encode(JSON.stringify(big.state)).length <= 256 * 1024)
})

test("accessible HTML escapes hostile text and exposes actions without executable markup", async () => {
  const h = setup(),
    hostile = '<img src=x onerror="alert(1)">'
  await importFile(h, file({ reporter: hostile, title: hostile, example: { ...file().example, observed: hostile } }))
  const html = render(h.state, h.ctx)
  assert.ok(html.startsWith('<section class="box">'))
  assert.match(html, /&lt;img/)
  for (const tag of html.matchAll(/<[^>]+>/g)) assert.doesNotMatch(tag[0], /<img|<script|\sstyle=|\son\w+=/)
  for (const op of ["author", "import", "export", "preview", "process", "promote", "reject", "policy", "testPolicy"])
    assert.ok(html.includes(`data-op="${op}"`), op)
  let depth = 0
  for (const tag of html.matchAll(/<\/?form\b[^>]*>/g)) {
    depth += tag[0].startsWith("</") ? -1 : 1
    assert.ok(depth >= 0 && depth <= 1)
  }
  assert.equal(depth, 0)
  h.ctx.human = false
  const agent = render(h.state, h.ctx)
  assert.doesNotMatch(agent, /data-op="(?:preview|process|promote|reject|policy|testPolicy)"/)
})

test("portable format also supports the alternate product contract", async () => {
  const h = setup("tevm")
  const r = await importFile(
    h,
    file({
      product: "tevm",
      example: { key: "stride", value: 2, observed: "evm_mine advances one block; this caller needs two." }
    })
  )
  const out = await h.act({ op: "preview", id: r.result.id })
  assert.equal(out.result.evidence.passed, true)
  assert.equal(h.calls[1][1].key, "stride")
})

test("an incomplete report can gain evidence through a maintainer fold", async () => {
  const h = setup()
  const a = await importFile(h, file({ example: { ...file().example, observed: "" } }))
  await assert.rejects(h.act({ op: "preview", id: a.result.id }), /complete example/)
  const b = await importFile(h)
  await h.act({ op: "fold", id: b.result.id, into: a.result.id, reason: "Reporter supplied the missing observation" })
  const out = await h.act({ op: "preview", id: a.result.id })
  assert.equal(out.result.evidence.passed, true)
  const accepted = await h.act({ op: "promote", id: a.result.id, reason: "Accept the completed interaction" })
  assert.equal(accepted.result.cases.length, 2)
  const html = render(h.state, h.ctx)
  assert.match(html, /Measured contract/)
  assert.match(html, /Accepted measurements/)
  assert.match(html, /data-op="confirm"/)
})

test("malformed verifier evidence leaves no promotable preview", async () => {
  const h = setup(),
    a = await importFile(h)
  h.ctx.core.verify = async () => ({
    key: await hash("k"),
    output: await hash("o"),
    receipt: await hash("r"),
    after: { passed: true, checks: [[["x", {}, 8]]] },
    before: { checks: [] }
  })
  assert.equal((await h.act({ op: "preview", id: a.result.id })).result.outcome, "retry")
  assert.equal(h.state.reports[0].preview, null)
  await assert.rejects(h.act({ op: "promote", id: a.result.id, reason: "Try" }), /passing preview/)
})

test("zero retries and a reduced budget stop jobs; import cannot smuggle privileged fields", async () => {
  const h = setup(),
    a = await importFile(h)
  h.ctx.core.verify = async () => {
    throw Error("offline")
  }
  await h.act({ op: "policy", protect: false, autoReplies: false, retries: 0 })
  assert.equal((await h.act({ op: "process", id: a.result.id })).result.outcome, "escalate")
  await assert.rejects(h.act({ op: "preview", id: a.result.id }), /budget/)
  await assert.rejects(importFile(h, file({ status: "promoted", preview: { passed: true } })), /unknown fields/)
  await assert.rejects(h.act({ op: "policy", protect: "yes", autoReplies: false, retries: 2 }), /true or false/)
  await assert.rejects(h.act({ op: "policy", protect: false, autoReplies: false, retries: 4 }), /integer/)
  await assert.rejects(h.act({ op: "promote", id: "missing", reason: "Try" }), /Unknown request/)
})
