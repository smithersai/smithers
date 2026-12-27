import test from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { apply, render, guard } from "./costs.mjs"

const hash = async (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex")
const esc = (value) =>
  String(value).replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
const ctx = {
  human: true,
  now: "2026-12-27T18:00:00.000Z",
  uid: "approval-1",
  base: "249ce13f",
  id: "smithers",
  hash,
  esc,
  core: { contracts: { smithers: { jobs: ["Default workers", 4, 64] } } },
  book: { runs: [] }
}
const method = {
  version: "scheduler-1",
  workload: "Replay selected CI work on an unchanged revision, same runner and task inputs",
  exclusions: ["Network-dependent tasks"],
  optimizationBudgetMs: 60000,
  scoring: "chargeUsd",
  estimateUsd: 0.5,
  mix: { cold: 40, warm: 60 },
  target: { key: "jobs", value: 8 }
}
const copy = (v) => structuredClone(v)
async function setup() {
  const saved = await apply({}, { op: "method", data: method }, ctx)
  return (await apply(saved.state, { op: "approve" }, ctx)).state
}
function measured(s, name = "first", rate = 1) {
  return {
    id: name,
    methodHash: s.hash,
    approvalId: s.approval.id,
    base: ctx.base,
    startedAt: ctx.now,
    source: "Runner receipt and provider usage export, inspected by maintainer",
    optimizationMs: 12000,
    artifacts: ["receipts/issue-271/ui-review.html"],
    controls: {
      model: "fixed-model",
      environment: "same isolated runner and runtime",
      tools: ["terminal"],
      tasks: ["scheduler-budget"],
      guidance: name,
      unseen: true
    },
    passed: true,
    firstAttemptPassed: true,
    usabilityFailures: 0,
    issue: {
      number: 271,
      completed: true,
      command: "smthrs test //scheduler:budget",
      steps: [{ name: "Execute budget regression", simulated: false, leftFactory: false }],
      dependencies: ["Maintainer must review hosted runner behavior"]
    },
    samples: ["cold", "warm", "mixed"].map((mode) => ({
      mode,
      elapsedMs: 110 * rate,
      preparation:
        mode === "cold"
          ? "New isolated action cache"
          : mode === "warm"
            ? "Replay identical task hashes"
            : "Clear 40 percent of selected task entries",
      distribution:
        mode === "cold" ? { cold: 100, warm: 0 } : mode === "warm" ? { cold: 0, warm: 100 } : copy(method.mix),
      turns: [
        {
          milestone: "implement",
          label: "Implement concurrency bound",
          contextTokens: 100,
          inputTokens: 200,
          outputTokens: 50,
          retries: 0,
          tools: 1,
          elapsedMs: 100 * rate,
          chargeUsd: 0.1 * rate
        },
        {
          milestone: "test",
          label: "Run unchanged tests",
          contextTokens: 50,
          inputTokens: 100,
          outputTokens: 50,
          retries: 0,
          tools: 1,
          elapsedMs: 20 * rate,
          chargeUsd: 0.01 * rate
        }
      ],
      cache: {
        expectedHits: mode === "warm" ? 65 : 0,
        observedHits: mode === "warm" ? 65 : 0,
        selected: ["budget", "sum"],
        criticalPath: ["budget", "sum"],
        optimization: true,
        fallback: null
      }
    }))
  }
}
async function imported(s, run = measured(s)) {
  return (await apply(s, { op: "import", data: JSON.stringify(run) }, ctx)).state
}
async function reviewed(s, run = measured(s)) {
  s = await imported(s, run)
  return (await apply(s, { op: "review", id: run.id }, ctx)).state
}
function candidate() {
  return { input: { op: "change", base: ctx.base, key: "jobs", value: 8, issue: 271 } }
}
const propose = (s) =>
  apply(
    s,
    { op: "propose", id: "first", key: "jobs", value: "8", reason: "Measured scheduler budget on issue 271" },
    ctx
  )
const compare = (s, distribution = method.mix) =>
  apply(s, { op: "compare", kind: "guidance", left: "first", right: "second", mix: distribution }, ctx)

// Fixtures are constructed measurements used only to exercise validation and arithmetic.
test("method approval binds content, base and execution order without mutating inputs", async () => {
  const initial = {},
    m = copy(method)
  const a = await apply(initial, { op: "method", data: m }, ctx)
  assert.deepEqual(initial, {})
  assert.deepEqual(m, method)
  assert.equal(a.state.hash, await hash(method))
  const s = (await apply(a.state, { op: "approve" }, ctx)).state
  const snapshot = await imported(s)
  const changed = await apply(snapshot, { op: "method", data: { ...method, exclusions: ["Different exclusion"] } }, ctx)
  assert.equal(changed.state.approval, null)
  assert.deepEqual(changed.state.entries[0].method, method)
  assert.deepEqual(changed.state.entries[0].approval, s.approval)
  assert.notEqual(changed.state.hash, s.hash)
  await assert.rejects(apply(changed.state, { op: "import", data: measured(s) }, ctx), /approve/)
  await assert.rejects(apply(s, { op: "import", data: measured(s) }, { ...ctx, base: "new-base" }), /base/)
  const old = measured(s)
  old.startedAt = "2026-12-27T17:00:00.000Z"
  await assert.rejects(apply(s, { op: "import", data: old }, ctx), /predates/)
  old.startedAt = "2026-12-27T19:00:00.000Z"
  await assert.rejects(apply(s, { op: "import", data: old }, ctx), /future/)
})

test("agents can author, import and inspect; privileged operations are denied", async () => {
  const s = await setup(),
    agent = { ...ctx, human: false }
  await apply({}, { op: "method", data: method }, agent)
  const importedState = (await apply(s, { op: "import", data: measured(s) }, agent)).state
  assert.equal(importedState.entries[0].reviewed, false)
  for (const command of [
    { op: "approve" },
    { op: "policy", enabled: "off" },
    { op: "review", id: "first" },
    { op: "remove", id: "first" },
    { op: "propose", id: "first", key: "jobs", value: 8, reason: "Review" }
  ])
    await assert.rejects(apply(importedState, command, agent), /Maintainer/)
  assert.equal((await apply(importedState, { op: "inspect" }, agent)).result.entries.length, 1)
})

test("promotion gates bind measured issue and exact setting while core still verifies", async () => {
  let s = await setup()
  s = await reviewed(s)
  s = (await apply(s, { op: "policy", enabled: "on" }, ctx)).state
  assert.throws(() => guard(s, candidate(), ctx), /request review/)
  const before = copy(s),
    proposed = await propose(s)
  assert.deepEqual(s, before)
  assert.deepEqual(proposed.proposal, {
    key: "jobs",
    value: 8,
    reason: "Measured scheduler budget on issue 271",
    issue: 271
  })
  assert.deepEqual(proposed.result.dependencies, ["Maintainer must review hosted runner behavior"])
  guard(proposed.state, candidate(), ctx)
  for (const patch of [{ value: 9 }, { key: "ceiling" }, { issue: 272 }, { op: "restore" }, { base: "stale" }]) {
    assert.throws(() => guard(proposed.state, { input: { ...candidate().input, ...patch } }, ctx), /Costs policy/)
  }
  assert.throws(() => guard(proposed.state, candidate(), { ...ctx, base: "stale" }), /Costs policy/)
  const changed = (await apply(proposed.state, { op: "method", data: { ...method, exclusions: ["Changed"] } }, ctx))
    .state
  assert.throws(() => guard(changed, candidate(), ctx), /Costs policy/)
  assert.doesNotThrow(() => guard({}, null, ctx))
  const disabled = (await apply(proposed.state, { op: "policy", enabled: "off" }, ctx)).state
  assert.doesNotThrow(() => guard(disabled, null, ctx))
})

test("failed, simulated, incomplete, unreviewed and unrepresentative runs cannot promote", async () => {
  const s = await setup()
  const unreviewed = await imported(s)
  await assert.rejects(propose(unreviewed), /review/)
  for (const edit of [
    (r) => {
      r.optimizationMs = method.optimizationBudgetMs + 1
    },
    (r) => {
      r.issue.completed = false
    },
    (r) => {
      r.issue.steps[0].simulated = true
    },
    (r) => {
      r.issue = null
    },
    (r) => {
      r.samples = r.samples.filter((x) => x.mode === "warm")
    },
    (r) => {
      r.samples[2].distribution = { cold: 0, warm: 100 }
    },
    (r) => {
      r.samples[0].turns[0].chargeUsd = null
    }
  ]) {
    const r = measured(s)
    edit(r)
    await assert.rejects(propose(await reviewed(s, r)))
  }
  const failed = measured(s)
  failed.passed = false
  failed.firstAttemptPassed = false
  const f = await imported(s, failed)
  await assert.rejects(apply(f, { op: "review", id: "first" }, ctx), /failed/)
  const exits = measured(s)
  exits.issue.steps[0].leftFactory = true
  const proposed = await propose(await reviewed(s, exits))
  assert.equal(proposed.result.leftFactory.length, 1)
})

test("comparisons align milestones, expose largest delta and preserve unknown charges", async () => {
  let s = await setup()
  const a = measured(s),
    b = measured(s, "second", 2)
  b.firstAttemptPassed = false
  b.usabilityFailures = 2
  s = await imported(await imported(s, a), b)
  const compared = await compare(s)
  assert.equal(compared.result.differences[0].milestone, "implement")
  assert.ok(Math.abs(compared.result.differences[0].delta - 0.1) < 1e-10)
  assert.equal(compared.result.right.modeledMix.elapsedMs, 220)
  assert.equal(compared.result.right.recorded.turnElapsedMs, 720)
  assert.equal(compared.result.right.usabilityFailures, 2)
  assert.equal(compared.result.right.firstAttemptPassed, false)
  assert.equal(compared.result.guidanceChanged, true)
  const turns = await apply(compared.state, { op: "turns", milestone: "implement" }, ctx)
  assert.equal(turns.result.turns[1].samples[0].turns[0].label, "Implement concurrency bound")
  await assert.rejects(apply(compared.state, { op: "turns", milestone: "missing" }, ctx), /Unknown milestone/)
  const unknown = measured(await setup(), "second")
  unknown.samples[0].turns[0].chargeUsd = null
  let u = await setup()
  u = await imported(await imported(u), unknown)
  const c = (await compare(u)).result
  assert.equal(c.right.modeledMix.chargeUsd, null)
  assert.equal(c.right.recorded.unpricedTokens, 250)
  assert.equal(c.right.recorded.unpricedTurns, 1)
  assert.ok(c.right.recorded.knownChargeUsd > 0)
  assert.equal(c.differences.find((x) => x.milestone === "implement").delta, null)
})

test("changing comparison mix recomputes measured means without granting approval", async () => {
  let s = await setup()
  const a = measured(s),
    b = measured(s, "second")
  b.samples[0].turns[0].chargeUsd = 1
  b.samples[1].turns[0].chargeUsd = 0.01
  s = await imported(await imported(s, a), b)
  const cold = await compare(s, { cold: 100, warm: 0 })
  const warm = await compare(s, { cold: 0, warm: 100 })
  assert.ok(cold.result.right.modeledMix.chargeUsd > warm.result.right.modeledMix.chargeUsd)
  assert.deepEqual(cold.state.method.mix, method.mix)
  assert.deepEqual(cold.state.approval, s.approval)
  assert.equal(cold.state.binding, null)
})

test("fixed controls and passing runs are required for comparison", async () => {
  for (const edit of [
    (r) => {
      r.controls.model = "other"
    },
    (r) => {
      r.controls.environment = "larger runner"
    },
    (r) => {
      r.controls.tools.push("browser")
    },
    (r) => {
      r.controls.tasks.push("seen")
    },
    (r) => {
      r.controls.unseen = false
    },
    (r) => {
      r.passed = false
      r.firstAttemptPassed = false
    }
  ]) {
    let s = await setup()
    const b = measured(s, "second")
    edit(b)
    s = await imported(await imported(s), b)
    await assert.rejects(compare(s))
  }
})

test("unchanged rerun exposes disabled optimization, fallback, selected work and path", async () => {
  let s = await setup()
  const b = measured(s, "second")
  b.samples[1].cache.optimization = false
  b.samples[1].cache.observedHits = 0
  await assert.rejects(imported(s, b), /Explain/)
  b.samples[1].cache.fallback = "Fast path explicitly disabled; unchanged inputs rebuilt"
  s = await imported(await imported(s), b)
  const result = await compare(s)
  assert.equal(result.result.right.firstAttemptPassed, true)
  const html = render(result.state, ctx)
  for (const value of ["Fast path explicitly disabled", "criticalPath", "expectedHits", "observedHits", "selected"])
    assert.ok(html.includes(value))
})

test("promotion review includes guidance tradeoffs, artifacts and remaining dependencies", async () => {
  let s = await setup()
  const a = measured(s),
    b = measured(s, "second", 0.5)
  b.firstAttemptPassed = false
  b.usabilityFailures = 2
  s = await reviewed(await reviewed(s, a), b)
  s = (await compare(s)).state
  const promoted = await apply(
    s,
    { op: "propose", id: "second", key: "jobs", value: 8, reason: "Review shorter guidance" },
    ctx
  )
  assert.equal(promoted.result.comparison.right.usabilityFailures, 2)
  assert.equal(promoted.result.comparison.right.firstAttemptPassed, false)
  assert.ok(
    promoted.result.comparison.right.modeledMix.chargeUsd < promoted.result.comparison.left.modeledMix.chargeUsd
  )
  assert.deepEqual(promoted.result.artifacts, b.artifacts)
  assert.equal(promoted.result.dependencies.length, 1)
})

test("strict command, method and run validation rejects hostile keys and invalid values", async () => {
  const s = await setup()
  for (const command of [
    {},
    [],
    null,
    1,
    "not JSON",
    { op: "missing" },
    { op: "inspect", extra: true },
    { op: "method" },
    { op: "inspect", [Symbol("hidden")]: 1 },
    JSON.parse('{"op":"inspect","__proto__":{"polluted":true}}'),
    { op: "method", data: JSON.parse('{"constructor":{"prototype":{"polluted":true}}}') },
    { op: "policy", enabled: true },
    { op: "policy", enabled: "yes" },
    { op: "method", data: { ...method, estimateUsd: -1 } },
    { op: "method", data: { ...method, optimizationBudgetMs: Infinity } },
    { op: "method", data: { ...method, mix: { cold: 40, warm: 40 } } },
    { op: "method", data: { ...method, workload: " ", extra: true } },
    { op: "method", data: { ...method, exclusions: Array(25).fill("x") } },
    { op: "compare", kind: "guidance", left: "first", right: "first", mix: method.mix },
    { op: "remove", id: "unknown" },
    { op: "turns", milestone: "implement" }
  ])
    await assert.rejects(apply(s, command, ctx))
  const access = { op: "inspect" }
  Object.defineProperty(access, "extra", {
    enumerable: true,
    get() {
      throw Error("getter executed")
    }
  })
  await assert.rejects(apply(s, access, ctx), /Accessors/)
  const cycle = { op: "method" }
  cycle.data = cycle
  await assert.rejects(apply(s, cycle, ctx), /complex/)
  const hidden = { op: "inspect" }
  Object.defineProperty(hidden, "secret", { value: "x" })
  await assert.rejects(apply(s, hidden, ctx), /Hidden/)
  await assert.rejects(apply(s, Object.assign(Object.create({ op: "inspect" }), {}), ctx), /plain/)
  for (const state of [[], null, true, { invalid: 1 }, { ...s, entries: [s] }])
    await assert.rejects(apply(state, { op: "inspect" }, ctx))
  assert.equal({}.polluted, undefined)
  for (const edit of [
    (r) => {
      r.id = "../escape"
    },
    (r) => {
      r.methodHash = "bad"
    },
    (r) => {
      r.approvalId = "other-approval"
    },
    (r) => {
      r.methodHash = "0".repeat(64)
    },
    (r) => {
      r.base = "other-base"
    },
    (r) => {
      r.startedAt = "2026-02-30T18:00:00.000Z"
    },
    (r) => {
      r.passed = "true"
    },
    (r) => {
      r.issue.number = 0
    },
    (r) => {
      r.samples[0].turns[0].inputTokens = 1.5
    },
    (r) => {
      r.samples[0].turns[0].inputTokens = -1
    },
    (r) => {
      r.samples[0].turns[0].contextTokens = 201
    },
    (r) => {
      r.samples[0].turns[0].chargeUsd = "0.1"
    },
    (r) => {
      r.samples[0].turns[0].elapsedMs = NaN
    },
    (r) => {
      r.samples[0].distribution = { cold: 0, warm: 100 }
    },
    (r) => {
      r.samples[0].cache.observedHits = -1
    },
    (r) => {
      r.samples[0].turns = []
    },
    (r) => {
      r.samples = Array(13).fill(r.samples[0])
    },
    (r) => {
      r.extra = "unknown"
    },
    (r) => {
      r.issue.steps[0].prototype = {}
    },
    (r) => {
      r.artifacts = ["x".repeat(601)]
    },
    (r) => {
      r.samples[0].turns = Array(2)
    }
  ]) {
    const run = measured(s)
    edit(run)
    await assert.rejects(apply(s, { op: "import", data: run }, ctx))
  }
})

test("run and state bounds, duplicate IDs, removal and export are real operations", async () => {
  let s = await setup()
  await assert.rejects(apply(s, { op: "import", data: "x".repeat(256 * 1024 + 1) }, ctx), /exceeds|too large/)
  s = await imported(s)
  await assert.rejects(imported(s), /already exists/)
  for (let i = 1; i < 24; i++) s = await imported(s, measured(s, "run-" + i))
  const snapshot = copy(s)
  await assert.rejects(imported(s, measured(s, "overflow")), /Remove a run/)
  const out = await apply(s, { op: "export" }, ctx)
  assert.equal(out.download.name, "factory-costs.json")
  assert.deepEqual(JSON.parse(out.download.text), s)
  assert.ok(Buffer.byteLength(JSON.stringify(out.state)) <= 256 * 1024)
  const removed = await apply(s, { op: "remove", id: "first" }, ctx)
  assert.equal(removed.state.entries.length, 23)
  assert.equal(removed.state.selection, null)
  assert.equal(removed.state.binding, null)
  assert.deepEqual(s, snapshot)
  const huge = copy(s)
  for (const e of huge.entries) {
    e.run.samples[0].preparation = "x".repeat(1200)
    e.run.samples = Array.from({ length: 12 }, () => copy(e.run.samples[0]))
  }
  await assert.rejects(apply(huge, { op: "inspect" }, ctx), /complex|exceeds/)
})

test("proposals reject out-of-contract settings and invalid numbers", async () => {
  const s = await reviewed(await setup())
  for (const patch of [
    { key: "constructor" },
    { key: "unknown" },
    { value: "8e0" },
    { value: "08" },
    { value: "8.0" },
    { value: 0 },
    { value: 65 },
    { value: 1.5 },
    { reason: " " }
  ]) {
    await assert.rejects(
      apply(s, { op: "propose", id: "first", key: "jobs", value: 8, reason: "Review", ...patch }, ctx)
    )
  }
})

test("render escapes hostile measurements and core evidence; every operation is reachable", async () => {
  let s = await setup()
  const payload = '\"><img src=x onerror=alert(1)><script>bad</script>'
  const a = measured(s),
    b = measured(s, "second")
  a.source = payload
  a.samples[0].turns[0].milestone = payload
  s = await imported(await imported(s, a), b)
  s = (await compare(s)).state
  const book = {
    runs: [
      {
        key: payload,
        before: { ms: 7, durations: [2, 3], reused: "actual-parent", checks: [["Warm task hits", 65, 65]] },
        after: { ms: 5, passed: true, checks: [["Warm task hits", 0, 65]] }
      }
    ]
  }
  const html = render(s, { ...ctx, book })
  assert.ok(!html.includes("<script>"))
  assert.ok(!html.includes("<img"))
  assert.ok(!html.includes('<form data-op="turns"><input type="hidden" name="milestone" value=""><img'))
  assert.ok(html.includes("&lt;script&gt;"))
  assert.ok(html.includes("actual-parent"))
  assert.ok(html.includes("Warm task hits"))
  assert.ok(!/\sstyle=|<script\b|\son[a-z]+="/.test(html))
  for (const op of [
    "method",
    "approve",
    "policy",
    "import",
    "review",
    "remove",
    "compare",
    "turns",
    "propose",
    "export",
    "inspect"
  ])
    assert.ok(html.includes('data-op="' + op + '"'), op)
  let depth = 0
  for (const tag of html.matchAll(/<\/?form\b[^>]*>/g)) {
    depth += tag[0].startsWith("</") ? -1 : 1
    assert.ok(depth >= 0 && depth <= 1, "no nested forms")
  }
  assert.equal(depth, 0)
  const agentHtml = render(s, { ...ctx, human: false })
  for (const op of ["approve", "policy", "review", "remove", "propose"])
    assert.ok(!agentHtml.includes('data-op="' + op + '"'))
  assert.ok(render({}, ctx).includes("No core run measurements"))
})

test("cost comparisons support different agents while guidance comparisons forbid confounds", async () => {
  let s = await setup()
  const b = measured(s, "second")
  b.controls.model = "other-model"
  b.controls.tools = ["flow-runner"]
  s = await imported(await imported(s), b)
  const cost = await apply(s, { op: "compare", kind: "cost", left: "first", right: "second", mix: method.mix }, ctx)
  assert.deepEqual(cost.result.changedControls, ["model", "tools"])
  assert.equal(cost.result.right.controls.model, "other-model")
  await assert.rejects(compare(s), /Guidance evaluation/)
})

test("method target is binding and supports the full product integer range", async () => {
  let s = await reviewed(await setup())
  await assert.rejects(
    apply(s, { op: "propose", id: "first", key: "jobs", value: 9, reason: "Different setting" }, ctx),
    /reviewed method target/
  )
  await assert.rejects(
    apply({}, { op: "method", data: { ...method, target: { key: "jobs", value: 65 } } }, ctx),
    /valid product setting/
  )
  const tevm = { ...ctx, id: "tevm", core: { contracts: { tevm: { chainId: ["Chain ID", 31337, 2147483647] } } } }
  const m = { ...method, target: { key: "chainId", value: 2147483647 } }
  s = (await apply({}, { op: "method", data: m }, tevm)).state
  s = (await apply(s, { op: "approve" }, tevm)).state
  s = (await apply(s, { op: "import", data: measured(s) }, tevm)).state
  s = (await apply(s, { op: "review", id: "first" }, tevm)).state
  const p = await apply(
    s,
    { op: "propose", id: "first", key: "chainId", value: "2147483647", reason: "Measured network ID" },
    tevm
  )
  assert.equal(p.proposal.value, 2147483647)
})

test("shows the first changed milestone even when a later change costs more", async () => {
  const base = await setup()
  const first = measured(base)
  const second = measured(base, "second")
  for (const sample of second.samples) {
    sample.turns[0].chargeUsd += 0.01
    sample.turns[1].chargeUsd += 1
  }
  const answer = await compare(await imported(await imported(base, first), second))
  assert.equal(answer.result.differences[0].milestone, "test")
  assert.deepEqual(answer.result.firstDifference, { status: "changed", milestone: "implement" })
  const html = render(answer.state, ctx)
  assert.match(html, /First change in estimated charge/)
  assert.match(html, /implement · inspect the first change/)
})

test("does not guess a first change across missing prices or conflicting milestone orders", async () => {
  const base = await setup()
  const current = await imported(base)
  const second = measured(base, "second")
  const read = async (mix) => (await compare(await imported(current, second), mix)).result.firstDifference
  assert.deepEqual(await read(), { status: "equal" })
  second.samples[0].turns[0].chargeUsd = null
  second.samples[1].turns[1].chargeUsd = 2
  assert.deepEqual(await read(), { status: "unmeasured", milestone: "implement" })
  second.samples[0].turns.reverse()
  assert.deepEqual(await read(), { status: "unaligned" })
  assert.deepEqual(await read({ cold: 0, warm: 100 }), { status: "changed", milestone: "test" })
  second.samples[1].turns.push(copy(second.samples[1].turns[0]))
  assert.deepEqual(await read({ cold: 0, warm: 100 }), { status: "unaligned" })
})

test("time comparisons group adjacent turns and ignore mixed-only activity", async () => {
  const saved = await apply({}, { op: "method", data: { ...method, scoring: "elapsedMs" } }, ctx)
  const base = (await apply(saved.state, { op: "approve" }, ctx)).state
  const fresh = measured(base, "second")
  fresh.samples[2].turns.reverse()
  const turns = fresh.samples[1].turns
  turns.unshift({ ...turns[0], elapsedMs: 0, chargeUsd: null })
  turns[2].elapsedMs += 3
  const result = await compare(await imported(await imported(base), fresh))
  assert.deepEqual(result.result.firstDifference, { status: "changed", milestone: "test" })
  assert.match(render(result.state, ctx), /First change in estimated turn time/)
})
