import test from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { apply, render } from "./outputs.mjs"
import { contracts, generate } from "../workshop-source.mjs"

// A bounded adapter exercises the real pinned generator without installing the engine.
function fixture(id = "smithers") {
  const graph = id === "smithers"
  const variants = (graph ? ["default", "serial"] : ["default", "effect"]).map((profile) => ({
    profile,
    steps: [
      {
        id: "rules",
        path: "settings.json",
        text:
          JSON.stringify(Object.fromEntries(Object.entries(contracts[id]).map(([k, v]) => [k, v[1]])), null, 2) + "\n"
      },
      ...(graph
        ? []
        : [
            {
              id: "state",
              path: "state.mjs",
              text: "export function state(){let height=0n;return {mine(){height++}}}\n"
            }
          ]),
      {
        id: "integration",
        path: "index.mjs",
        text: graph
          ? "export function execute(tasks,root,options={}){\n const jobs=options.jobs??settings.jobs\n return jobs\n}\n"
          : "const db=state()\nexport const chain=()=>settings.chainId\n"
      },
      { id: "integration-doc", path: "README.md", text: "# Public contract\n" },
      { id: "integration-test", path: "contract.test.mjs", text: "// Contract assertions\n" },
      { id: "helper", path: "identity.mjs", text: "export const identity = value => value\n" }
    ]
  }))
  const book = { id, revision: "249ce13f", accepted: [], runs: [] }
  const core = {
    contracts,
    head: (b) => b.accepted.at(-1) ?? b.revision,
    lookup: (b, key) => b.runs.find((r) => r.key === key),
    current(b) {
      return this.lookup(b, this.head(b))?.stack ?? []
    },
    settings(product, stack) {
      return Object.assign(
        Object.fromEntries(Object.entries(contracts[product]).map(([k, v]) => [k, v[1]])),
        ...stack.map((r) => r.set)
      )
    },
    files(product, stack, original) {
      return variants.map((v) =>
        original ? v.steps.map((s) => ({ ...s })) : generate(product, v, this.settings(product, stack))
      )
    },
    preview(b, proposal) {
      assert.equal(proposal.base, this.head(b))
      return proposal
    },
    calls: [],
    async recheck(args) {
      this.calls.push(structuredClone(args))
      // Deliberate mismatch proves the UI displays evidence rather than invented success.
      return {
        executionId: "test-execution-" + this.calls.length,
        checks: [[["fixture observation", 1, 2]], [["fixture observation", 2, 2]]]
      }
    }
  }
  let sequence = 0
  return {
    ctx: {
      id,
      book,
      core,
      human: true,
      now: "2026-12-27T12:00:00.000Z",
      uid: "action-0",
      hash: async (v) => createHash("sha256").update(JSON.stringify(v)).digest("hex"),
      esc: (v) => String(v).replace(/[&<>\"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c])
    },
    async run(state, command, override = {}) {
      return apply(state, command, { ...this.ctx, uid: "action-" + ++sequence, ...override })
    }
  }
}
async function inspect(f, state = {}, revision = f.ctx.core.head(f.ctx.book)) {
  return f.run(state, { op: "select", revision })
}
async function stage(f, state, key, value, reason = "Fit the local runner budget") {
  const selected = state.selected ?? f.ctx.core.head(f.ctx.book)
  const opened = await inspect(f, state, selected)
  const span = opened.result.spans.find((s) => s.node === "rules" && s.keys.length === 1 && s.keys[0] === key)
  assert.ok(span)
  return f.run(opened.state, { op: "stage", span: span.id, value, reason })
}

test("both products map real generated ranges, copies, and transformation evidence", async () => {
  for (const id of ["smithers", "tevm"]) {
    const f = fixture(id),
      key = id === "smithers" ? "jobs" : "chainId"
    const staged = await stage(f, {}, key, id === "smithers" ? "8" : "1337")
    const copies = staged.result.spans.filter((s) => s.keys.includes(key))
    assert.ok(copies.length >= 4)
    for (const s of copies) assert.equal(staged.result.output[s.profile][s.file].text.slice(s.start, s.end), s.text)
    if (id === "tevm") assert.ok(copies.some((s) => s.text === "0x539" && s.evidence.length))
    assert.ok(staged.result.impact.some((n) => n.node === "integration-test" && n.changed))
    assert.ok(staged.result.impact.some((n) => n.node === "helper" && !n.changed))
    const proposal = await f.run(staged.state, { op: "propose" })
    assert.equal(proposal.proposal.key, key)
    assert.equal(f.ctx.core.calls.length, 0)
    const html = render(staged.state, f.ctx)
    assert.match(html, /Proposed generator diff/)
    assert.match(html, /Source rule and every copy/)
    assert.match(html, /Transformation evidence/)
    assert.ok((html.match(/<mark>/g) ?? []).length >= 4)
  }
})

test("revision navigation preserves superseded nodes and does not mutate inputs", async () => {
  const f = fixture(),
    initial = {},
    saved = structuredClone(initial)
  const opened = await inspect(f)
  assert.deepEqual(opened.result, JSON.parse(JSON.stringify(opened.result)))
  const first = await stage(f, initial, "jobs", 8)
  const snapshot = structuredClone(first.state)
  const second = await stage(f, first.state, "jobs", 16)
  assert.deepEqual(initial, saved)
  assert.deepEqual(first.state, snapshot)
  const earlier = await inspect(f, second.state, first.state.selected)
  assert.equal(earlier.result.selected.values.jobs, 8)
  assert.match(earlier.result.output[0].find((s) => s.id === "integration-doc").text, /Run 8 tasks/)
  const original = await inspect(f, second.state)
  assert.equal(original.result.selected.values.jobs, 4)
  assert.equal(original.state.drafts.length, 2)
})

test("incremental file inspections reuse siblings while runtime evidence is always fresh", async () => {
  const f = fixture()
  const first = await stage(f, {}, "jobs", 8)
  const checked = await f.run(first.state, { op: "check" })
  assert.ok(checked.result.nodes.every((n) => !n.reused))
  const second = await stage(f, checked.state, "jobs", 16)
  const checkedAgain = await f.run(second.state, { op: "check" })
  assert.equal(f.ctx.core.calls.length, 2)
  assert.equal(f.ctx.core.calls[1].settings.jobs, 16)
  assert.ok(checkedAgain.result.nodes.some((n) => n.path === "identity.mjs" && n.reused))
  assert.ok(checkedAgain.result.nodes.some((n) => n.path === "contract.test.mjs" && !n.reused))
  assert.match(render(checkedAgain.state, f.ctx), /mismatch/)
  assert.notEqual(checked.result.executionId, checkedAgain.result.executionId)
})

test("ambiguous mappings expose candidates and prohibit automatic writes", async () => {
  const f = fixture(),
    staged = await stage(f, {}, "ceiling", 4)
  const ambiguous = staged.result.spans.find((s) => s.keys.length === 2)
  assert.ok(ambiguous)
  const selected = await f.run(staged.state, { op: "select", span: ambiguous.id })
  assert.match(render(selected.state, f.ctx), /Automatic edits are disabled/)
  await assert.rejects(
    f.run(selected.state, { op: "stage", span: ambiguous.id, value: 3, reason: "Reduce work" }),
    /Ambiguous/
  )
})

test("exports and imports are bounded intent only; agents cannot propose or import", async () => {
  const f = fixture(),
    staged = await stage(f, {}, "jobs", 8)
  const exported = await f.run(staged.state, { op: "export" })
  const data = JSON.parse(exported.download.text)
  assert.deepEqual(Object.keys(data).sort(), ["schema", "product", "base", "key", "value", "reason"].sort())
  const imported = await f.run({}, { op: "import", json: exported.download.text })
  assert.equal(imported.result.selected.values.jobs, 8)
  await assert.rejects(f.run(staged.state, { op: "propose" }, { human: false }), /maintainer/)
  await assert.rejects(f.run({}, { op: "import", json: exported.download.text }, { human: false }), /maintainer/)
  await assert.rejects(f.run(staged.state, { op: "discard" }, { human: false }), /maintainer/)
  assert.ok((await stage(f, {}, "jobs", 8)).state.drafts.length)
  const agent = await f.run({}, { op: "select", revision: "249ce13f" }, { human: false })
  const span = agent.result.spans.find((s) => s.keys[0] === "jobs")
  assert.ok(
    (await f.run(agent.state, { op: "stage", span: span.id, value: 8, reason: "Bounded suggestion" }, { human: false }))
      .state.drafts.length
  )
  assert.doesNotMatch(render(staged.state, { ...f.ctx, human: false }), /data-op="(?:propose|import|discard)"/)
  for (const patch of [
    { schema: "other" },
    { product: "tevm" },
    { base: "old" },
    { key: "constructor" },
    { value: 65 },
    { value: "8" },
    { checks: [] }
  ]) {
    await assert.rejects(f.run({}, { op: "import", json: JSON.stringify({ ...data, ...patch }) }))
  }
})

test("stale, multi-rule, unknown revisions, no-op edits, and full history fail safely", async () => {
  const f = fixture(),
    first = await stage(f, {}, "jobs", 8)
  const combined = await stage(f, first.state, "ceiling", 32)
  await assert.rejects(f.run(combined.state, { op: "propose" }), /one rule/)
  await assert.rejects(stage(f, first.state, "jobs", 8), /different/)
  await assert.rejects(stage(f, {}, "jobs", 65), /integer/)
  const capped = await stage(f, {}, "ceiling", 3)
  assert.equal(capped.result.selected.values.ceiling, 3)
  await assert.rejects(stage(f, capped.state, "jobs", 5), /maximum workers/)
  await assert.rejects(inspect(f, first.state, "missing"), /unavailable/)
  f.ctx.book.runs.push({ key: "accepted-next", stack: [{ set: { jobs: 6 } }] })
  f.ctx.book.accepted.push("accepted-next")
  await assert.rejects(f.run(first.state, { op: "propose" }), /base changed/)
  const cleared = await f.run(first.state, { op: "discard" })
  assert.equal(cleared.state.selected, "accepted-next")
  assert.equal(cleared.state.drafts.length, 0)
  let state = {}
  for (let i = 0; i < 12; i++) state = (await stage(f, state, "jobs", i % 2 ? 8 : 7)).state
  await assert.rejects(stage(f, state, "jobs", 9), /history is full/)
  assert.ok(Buffer.byteLength(JSON.stringify(state)) < 256 * 1024)
})

test("strict JSON validation rejects hostile keys, accessors, excess fields, and oversized data", async () => {
  const f = fixture(),
    opened = await inspect(f)
  const badCommands = [
    null,
    [],
    { op: "approve" },
    { op: "constructor" },
    { op: "check", extra: true },
    { op: "select" },
    { op: "select", span: "0:0:0:0" },
    { op: "import", json: "{" },
    { op: "import", json: "x".repeat(8193) },
    JSON.parse('{"op":"check","__proto__":{"polluted":true}}'),
    {
      op: "check",
      get injected() {
        throw Error("Accessor executed")
      }
    }
  ]
  for (const command of badCommands) await assert.rejects(f.run({}, command))
  const badStates = [
    null,
    [],
    1,
    { ...opened.state, extra: true },
    { ...opened.state, product: "tevm" },
    { ...opened.state, span: "x".repeat(300000) },
    JSON.parse('{"constructor":{}}'),
    { ...opened.state, inspections: [{ checks: [] }] }
  ]
  for (const state of badStates) await assert.rejects(f.run(state, { op: "check" }))
  assert.equal({}.polluted, undefined)
  for (const value of [0, -1, 1.5, "08", "1e1", "8px", Infinity, {}, " 8"])
    await assert.rejects(stage(f, {}, "jobs", value))
  const data = {
    schema: "smithers/outputs/1",
    product: "smithers",
    base: "249ce13f",
    key: "jobs",
    value: 8,
    reason: "Safe"
  }
  await assert.rejects(f.run({}, { op: "import", json: JSON.stringify(data).replace('"Safe"', '{"prototype":1}') }))
})

test("HTML escapes dynamic content and every form uses the shared action contract", async () => {
  const f = fixture(),
    staged = await stage(f, {}, "jobs", 8, '<img src=x onerror="attack()">')
  const html = render(staged.state, f.ctx)
  assert.match(html, /&lt;img/)
  assert.doesNotMatch(html, /<img|<script/i)
  for (const tag of html.match(/<[^>]+>/g)) assert.doesNotMatch(tag, /\son\w+=|\sstyle=/i)
  assert.equal((html.match(/<form /g) ?? []).length, (html.match(/<\/form>/g) ?? []).length)
  assert.ok([...html.matchAll(/<form\b[^>]*>([\s\S]*?)<\/form>/g)].every((m) => !m[1].includes("<form")))
  for (const op of ["select", "stage", "check", "propose", "export", "import", "discard"])
    assert.ok(html.includes('data-op="' + op + '"'))
})

test("runtime failure is atomic and inspection receipts remain bounded", async () => {
  const f = fixture("tevm"),
    staged = await stage(f, {}, "stride", 2)
  const saved = structuredClone(staged.state)
  const failing = {
    ...f.ctx.core,
    recheck: async () => {
      throw Error("Runtime unavailable")
    }
  }
  await assert.rejects(f.run(staged.state, { op: "check" }, { core: failing }), /Runtime unavailable/)
  assert.deepEqual(staged.state, saved)
  let state = staged.state
  for (let i = 0; i < 7; i++) state = (await f.run(state, { op: "check" })).state
  assert.equal(state.inspections.length, 6)
  assert.equal(f.ctx.core.calls.length, 7)
  assert.ok(state.inspections.at(-1).nodes.every((n) => n.reused))
  assert.deepEqual(state, JSON.parse(JSON.stringify(state)))
})
