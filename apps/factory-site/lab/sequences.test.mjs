import test from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { apply, guard, render } from "./sequences.mjs"
import { contracts } from "../workshop-source.mjs"

const hash = async (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex")
const esc = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]
  )
const fixed = [{ set: { jobs: 2, ceiling: 2 } }]
const task = (id, value = 1, deps = []) => ({ id, value, deps })
const execute = (id, key, expect, jobs) => ({
  id,
  kind: "execute",
  key,
  tasks: [task("compile"), task("lint"), task("bundle", 1, ["compile", "lint"])],
  ...(expect ? { expect } : {}),
  ...(jobs ? { jobs } : {})
})
const rpc = (id, method, expect) => ({ id, kind: "rpc", method, ...(expect === undefined ? {} : { expect }) })

// Executable test harnesses cover scheduling, cache isolation and RPC rollback.
// Production injects the pinned clients through this same interface.
function context(id = "smithers", initial = id === "smithers" ? fixed : [{ set: { stride: 2 } }]) {
  let uid = 0
  const sessions = [],
    history = new Map([["historical", { stack: [] }]])
  const core = {
    contracts,
    current: (book) => book.stack,
    lookup: (book, key) => history.get(key),
    settings(product, rules) {
      return Object.assign(
        Object.fromEntries(Object.entries(contracts[product]).map(([key, [, base]]) => [key, base])),
        ...rules.map((rule) => rule.set)
      )
    }
  }
  const ctx = {
    id,
    core,
    book: { revision: "249ce13f", stack: structuredClone(initial) },
    base: "candidate-a",
    human: true,
    now: "2026-12-27T12:00:00.000Z",
    hash,
    esc,
    get uid() {
      return "action-" + uid
    },
    next() {
      uid++
    },
    sessions,
    client(profile, rules) {
      const settings = core.settings(id, rules),
        original = rules.length === 0
      const session = { profile, rules: structuredClone(rules), calls: [] }
      sessions.push(session)
      if (id === "tevm")
        return {
          createMemoryClient() {
            let height = 0n,
              serial = 0
            const snapshots = new Map()
            return {
              async request({ method, params }) {
                session.calls.push({ method, params })
                if (method === "eth_chainId") return "0x" + settings.chainId.toString(16)
                if (method === "eth_blockNumber") return "0x" + height.toString(16)
                if (method === "evm_mine") {
                  height += BigInt(original ? 1 : settings.stride)
                  return null
                }
                if (method === "evm_snapshot") {
                  const key = "session-" + sessions.length + "-" + ++serial
                  snapshots.set(key, height)
                  return key
                }
                if (method === "evm_revert") {
                  if (!snapshots.has(params[0])) return false
                  height = snapshots.get(params[0])
                  snapshots.delete(params[0])
                  return true
                }
                throw Error("Unsupported RPC")
              }
            }
          }
        }
      const cache = new Map()
      return {
        async execute(tasks, key, options) {
          session.calls.push({ key, options })
          const limit =
            profile === "serial" ? 1 : Math.min(options.jobs ?? settings.jobs, original ? 64 : settings.ceiling)
          const values = {},
            pending = [...tasks]
          let hits = 0
          while (pending.length) {
            const ready = pending.filter((task) => task.deps.every((id) => Object.hasOwn(values, id))).slice(0, limit)
            if (!ready.length) throw Error("Cyclic graph")
            await Promise.all(
              ready.map(async (task) => {
                const cacheKey = JSON.stringify([key, task.id, task.version, task.deps.map((id) => values[id])])
                if (cache.has(cacheKey)) {
                  values[task.id] = cache.get(cacheKey)
                  hits++
                } else {
                  values[task.id] = await task.run(Object.fromEntries(task.deps.map((id) => [id, values[id]])))
                  cache.set(cacheKey, values[task.id])
                }
                pending.splice(pending.indexOf(task), 1)
              })
            )
          }
          return { values, hits }
        }
      }
    }
  }
  return ctx
}
async function act(state, command, ctx) {
  ctx.next()
  const before = structuredClone(state),
    intent = structuredClone(command),
    book = structuredClone(ctx.book)
  const result = await apply(state, command, ctx)
  assert.deepEqual(state, before, "input state mutated")
  assert.deepEqual(command, intent, "command mutated")
  assert.deepEqual(ctx.book, book, "book mutated")
  assert.ok(Buffer.byteLength(JSON.stringify(result.state)) <= 256 * 1024)
  assert.deepEqual(JSON.parse(JSON.stringify(result.state)), result.state)
  return result
}
async function saved(ctx, sequence, extra = {}) {
  const result = await act({}, { op: "save", name: "Scheduling regression", steps: sequence, ...extra }, ctx)
  return { state: result.state, id: result.result.id }
}

test("Smithers executes dependency graphs and isolates caches between runs", async () => {
  const ctx = context()
  const values = { compile: 1, lint: 1, bundle: 3 }
  const { state, id } = await saved(ctx, [
    execute("cold", "build", { values, hits: 0, peak: 2 }),
    execute("warm", "build", { values, hits: 3, peak: 0 })
  ])
  for (let i = 0; i < 2; i++) {
    const run = await act(state, { op: "run", id }, ctx)
    assert.equal(run.result.status, "pass")
    assert.equal(run.result.assertions, 6)
    assert.equal(run.result.actual[1].hits, 3)
  }
  assert.equal(ctx.sessions.length, 2)
  assert.equal(ctx.sessions[0].calls.length, 2)
})

test("TEVM binds opaque snapshots, restores height and normalizes IDs", async () => {
  const ctx = context("tevm")
  const pinned = await act({}, { op: "pin", label: "Pinned mining behavior", profile: "effect" }, ctx)
  const sequence = [
    rpc("network", "eth_chainId", "0x7a69"),
    { id: "checkpoint", kind: "rpc", method: "evm_snapshot", as: "beforeMine" },
    rpc("mine", "evm_mine", null),
    rpc("height", "eth_blockNumber", "0x2"),
    { id: "rollback", kind: "rpc", method: "evm_revert", snapshot: "beforeMine", expect: true },
    rpc("restored", "eth_blockNumber", "0x0")
  ]
  const added = await act(
    pinned.state,
    { op: "save", name: "Mine and roll back", steps: JSON.stringify(sequence), reference: pinned.result.id },
    ctx
  )
  const run = await act(added.state, { op: "run", id: added.result.id }, ctx)
  assert.equal(run.result.status, "pass")
  assert.equal(run.result.actual[1].value, "beforeMine")
  assert.equal(ctx.sessions.length, 2)
  assert.notEqual(ctx.sessions[0].calls[4].params[0], ctx.sessions[1].calls[4].params[0])
})

test("original-build mutation proves the exact concurrency assertion", async () => {
  const ctx = context()
  const sequence = [
    {
      id: "requested-workers",
      kind: "execute",
      key: "budget",
      jobs: 64,
      tasks: Array.from({ length: 8 }, (_, i) => task("worker" + i)),
      expect: { peak: 2, hits: 0 }
    }
  ]
  const { state, id } = await saved(ctx, sequence)
  const result = await act(state, { op: "mutate", id, original: "true" }, ctx)
  assert.equal(result.result.status, "caught")
  assert.equal(result.result.control.status, "pass")
  assert.equal(result.result.mutant.status, "fail")
  assert.deepEqual(
    result.result.failures.map(({ step, field, actual, expected }) => ({ step, field, actual, expected })),
    [{ step: "requested-workers", field: "peak", actual: 8, expected: 2 }]
  )
  assert.equal(ctx.sessions[1].rules.length, 0)
  assert.deepEqual(ctx.book.stack, fixed)
})

test("green mutants and setup failures leave protection unproven", async () => {
  const ctx = context()
  const { state, id } = await saved(ctx, [execute("budget", "build", { peak: 2 })])
  const green = await act(state, { op: "mutate", id, key: "ceiling", value: "2" }, ctx)
  assert.equal(green.result.status, "unproven")
  assert.equal(green.result.mutant.status, "pass")
  const normal = ctx.client.bind(ctx)
  ctx.client = (profile, rules) =>
    rules.length
      ? normal(profile, rules)
      : {
          execute() {
            throw Error("secret-token-do-not-log")
          }
        }
  const broken = await act(state, { op: "mutate", id, original: true }, ctx)
  assert.equal(broken.result.status, "unproven")
  assert.equal(broken.result.mutant.status, "error")
  assert.doesNotMatch(JSON.stringify(broken), /secret-token/)
  await assert.rejects(act(state, { op: "mutate", id, original: true, key: "jobs", value: 1 }, ctx))
  await assert.rejects(
    act(
      state,
      { op: "minimize", id },
      {
        ...ctx,
        client() {
          throw Error("no harness")
        }
      }
    ),
    /repeatable assertion/
  )
})

test("exact reference differences can be reviewed; upgrading forks the baseline", async () => {
  const ctx = context()
  const pinned = await act({}, { op: "pin", label: "Serial reference", profile: "serial" }, ctx)
  const wide = { id: "build", kind: "execute", key: "dist", tasks: [task("a"), task("b"), task("c")] }
  const added = await act(
    pinned.state,
    { op: "save", name: "Shared task contract", steps: [wide], reference: pinned.result.id },
    ctx
  )
  let run = await act(added.state, { op: "run", id: added.result.id }, ctx)
  assert.equal(run.result.status, "fail")
  const difference = run.result.failures[0]
  assert.equal(difference.field, "peak")
  assert.equal(difference.actual, 2)
  assert.equal(difference.expected, 1)
  const reviewed = await act(
    run.state,
    {
      op: "review",
      id: added.result.id,
      signature: difference.signature,
      reason: "Parallel profile intentionally overlaps independent tasks"
    },
    ctx
  )
  run = await act(reviewed.state, { op: "run", id: added.result.id }, ctx)
  assert.equal(run.result.status, "pass")
  const changed = { ...ctx, book: { ...ctx.book, stack: [{ set: { jobs: 3, ceiling: 3 } }] } }
  assert.equal((await act(run.state, { op: "run", id: added.result.id }, changed)).result.status, "fail")
  const updated = await act(run.state, { op: "pin", label: "Parallel reference" }, changed)
  const forked = await act(
    updated.state,
    { op: "fork", id: added.result.id, name: "Parallel baseline", reference: updated.result.id },
    changed
  )
  assert.equal(forked.state.cases.length, 2)
  assert.deepEqual(forked.state.cases[0], run.state.cases[0])
  assert.equal(forked.result.exceptions.length, 0)
  await assert.rejects(act(forked.state, { op: "unpin", reference: pinned.result.id }, ctx), /dependent cases/)
})

test("reviewed exceptions never waive explicit expectations or stale evidence", async () => {
  const ctx = context()
  const pin = await act({}, { op: "pin", label: "Serial", profile: "serial" }, ctx)
  const added = await act(
    pin.state,
    { op: "save", name: "Budget", steps: [execute("compile", "build", { peak: 1 })], reference: pin.result.id },
    ctx
  )
  const run = await act(added.state, { op: "run", id: added.result.id }, ctx)
  assert.equal(run.result.failures.length, 2)
  const assertion = run.result.failures.find((f) => f.source === "expectation")
  await assert.rejects(
    act(
      run.state,
      { op: "review", id: added.result.id, signature: assertion.signature, reason: "Do not suppress" },
      ctx
    ),
    /reference difference/
  )
  const diff = run.result.failures.find((f) => f.source === "reference")
  await assert.rejects(
    act(
      run.state,
      { op: "review", id: added.result.id, signature: diff.signature, reason: "Changed" },
      { ...ctx, base: "new-base" }
    ),
    /current base/
  )
  const review = await act(
    run.state,
    { op: "review", id: added.result.id, signature: diff.signature, reason: "Different scheduler" },
    ctx
  )
  const rerun = await act(review.state, { op: "run", id: added.result.id }, ctx)
  assert.equal(rerun.result.status, "fail")
  assert.equal(rerun.result.failures[0].source, "expectation")
})

test("orders tests singles, both directions, then both directions in one session", async () => {
  const ctx = context()
  const original = ctx.client.bind(ctx)
  ctx.client = (profile, rules) => {
    const harness = original(profile, rules)
    let calls = 0
    return {
      async execute(...args) {
        const result = await harness.execute(...args)
        if (rules.length === 0 && ++calls > 1) result.values.bundle = -1
        return result
      }
    }
  }
  const values = { compile: 1, lint: 1, bundle: 3 }
  const { state, id } = await saved(ctx, [
    execute("issues", "issues", { values }),
    execute("pulls", "pulls", { values })
  ])
  const old = await act(state, { op: "orders", id }, { ...ctx, book: { ...ctx.book, stack: [] } })
  assert.deepEqual(
    old.result.trials.map((t) => t.status),
    ["pass", "pass", "fail", "fail", "fail"]
  )
  const candidate = await act(old.state, { op: "orders", id }, ctx)
  assert.deepEqual(
    candidate.result.trials.map((t) => t.status),
    ["pass", "pass", "pass", "pass", "pass"]
  )
  assert.equal(ctx.sessions.length, 10)
  assert.deepEqual(
    ctx.sessions.slice(-5).map((s) => s.calls.length),
    [1, 1, 2, 2, 4]
  )
})

test("minimization preserves the original and exports a repeatable shortest found fixture", async () => {
  const ctx = context("tevm", [])
  const sequence = [
    rpc("network", "eth_chainId", "0x7a69"),
    rpc("mine", "evm_mine", null),
    rpc("height", "eth_blockNumber", "0x2"),
    rpc("network-again", "eth_chainId", "0x7a69")
  ]
  const { state, id } = await saved(ctx, sequence)
  const minimized = await act(state, { op: "minimize", id, trials: 32 }, ctx)
  assert.equal(minimized.result.status, "fail")
  assert.deepEqual(
    minimized.result.steps.map((s) => s.id),
    ["mine", "height"]
  )
  assert.equal(minimized.result.oneMinimal, true)
  assert.match(minimized.download.name, /^sequence-[a-zA-Z0-9_.-]+\.json$/)
  assert.equal(minimized.state.cases.length, 2)
  assert.deepEqual(minimized.state.cases[0].steps, sequence)
  assert.equal(minimized.result.failures[0].actual, "0x1")
  const imported = await act({}, { op: "import", fixture: minimized.download.text }, ctx)
  const repeated = await act(imported.state, { op: "run", id: imported.result.id }, ctx)
  assert.equal(repeated.result.status, "fail")
  assert.equal(repeated.result.failures[0].signature, minimized.result.failures[0].signature)
})

test("minimization respects trial limits and refuses nonrepeatable failures", async () => {
  const ctx = context("tevm", [])
  const { state, id } = await saved(ctx, [rpc("mine", "evm_mine", null), rpc("height", "eth_blockNumber", "0x2")])
  const bounded = await act(state, { op: "minimize", id, trials: "2" }, ctx)
  assert.equal(bounded.result.trials, 2)
  assert.equal(bounded.result.exhausted, true)
  assert.deepEqual(bounded.result.steps, state.cases[0].steps)
  let session = 0
  const normal = ctx.client.bind(ctx)
  ctx.client = (p, rules) => normal(p, ++session % 2 ? [] : [{ set: { stride: 2 } }])
  await assert.rejects(act(state, { op: "minimize", id }, ctx), /repeatable assertion/)
})

test("snapshot dependencies are never repaired during minimization or reversal", async () => {
  const ctx = context("tevm", [])
  const seq = [
    { id: "save", kind: "rpc", method: "evm_snapshot", as: "checkpoint" },
    { id: "restore", kind: "rpc", method: "evm_revert", snapshot: "checkpoint", expect: false }
  ]
  const { state, id } = await saved(ctx, seq)
  const minimized = await act(state, { op: "minimize", id }, ctx)
  assert.equal(minimized.result.steps.length, 2)
  const count = ctx.sessions.length
  await assert.rejects(act(state, { op: "orders", id }, ctx), /defined earlier/)
  assert.equal(ctx.sessions.length, count)
})

test("approval replays candidate stacks across folds and never trusts saved reports", async () => {
  const ctx = context()
  const { state, id } = await saved(ctx, [
    {
      id: "budget",
      kind: "execute",
      key: "build",
      jobs: 64,
      tasks: [task("a"), task("b"), task("c"), task("d")],
      expect: { peak: 2 }
    }
  ])
  const green = await act(state, { op: "run", id }, ctx)
  await guard(green.state, { stack: [] }, ctx)
  const enabled = await act(green.state, { op: "policy", enabled: "true" }, ctx)
  await assert.rejects(guard(enabled.state, { stack: [] }, ctx), /approval blocked/)
  await guard(
    enabled.state,
    {
      stack: [
        { set: { jobs: 2 }, sources: [1] },
        { set: { ceiling: 2 }, sources: [2] }
      ]
    },
    ctx
  )
  await guard(enabled.state, { stack: [{ set: { jobs: 2, ceiling: 2 }, sources: [1, 2] }] }, ctx)
  assert.deepEqual(enabled.state.cases[0], state.cases[0])
  await assert.rejects(act(enabled.state, { op: "remove", id }, ctx), /Disable approval/)
  await assert.rejects(act({}, { op: "policy", enabled: true }, ctx), /Save a case/)
})

test("MCP can test and export but cannot change approval authority", async () => {
  const ctx = context()
  const { state, id } = await saved(ctx, [execute("budget", "build", { peak: 2 })])
  const agent = { ...ctx, human: false }
  for (const command of [
    { op: "pin", label: "Pinned" },
    { op: "unpin", reference: "unknown" },
    { op: "fork", id, reference: "unknown", name: "Fork" },
    { op: "review", id, signature: "a".repeat(64), reason: "Review" },
    { op: "policy", enabled: false },
    { op: "remove", id }
  ]) {
    await assert.rejects(act(state, command, agent), /maintainer/)
  }
  assert.equal((await act(state, { op: "run", id }, agent)).result.status, "pass")
  const exported = await act(state, { op: "export", id }, agent)
  const imported = await act({}, { op: "import", fixture: exported.result }, agent)
  assert.equal(imported.state.cases.length, 1)
  const pin = await act({}, { op: "pin", label: "Pinned" }, ctx)
  const recording = await act(
    pin.state,
    { op: "save", name: "Comparison", steps: [execute("build", "build")], reference: pin.result.id },
    ctx
  )
  const fixture = await act(recording.state, { op: "export", id: recording.result.id }, ctx)
  await assert.rejects(act({}, { op: "import", fixture: fixture.result }, agent), /maintainer/)
})

test("reference fixtures contain pins but no trusted results or exceptions", async () => {
  const ctx = context()
  const pin = await act({}, { op: "pin", label: "Original", revision: "249ce13f" }, ctx)
  assert.deepEqual(pin.result.stack, [])
  const added = await act(
    pin.state,
    { op: "save", name: "Reference contract", steps: [execute("build", "build")], reference: pin.result.id },
    ctx
  )
  const output = await act(added.state, { op: "export", id: added.result.id }, ctx)
  const imported = await act({}, { op: "import", fixture: output.download.text }, ctx)
  assert.deepEqual(imported.state.references[0].stack, [])
  assert.deepEqual(imported.result.exceptions, [])
  assert.deepEqual(imported.state.reports, [])
  assert.deepEqual((await act(imported.state, { op: "export", id: imported.result.id }, ctx)).result, output.result)
  const changed = structuredClone(output.result)
  changed.reference.revision = "different-generator"
  await assert.rejects(act({}, { op: "import", fixture: changed }, ctx), /revision differs/)
  changed.reference.revision = ctx.book.revision
  changed.case.exceptions = [{ signature: "a".repeat(64), reason: "Injected review" }]
  await assert.rejects(act({}, { op: "import", fixture: changed }, ctx), /unknown fields/)
})

test("malicious keys, prototypes, accessors and malformed JSON are rejected", async () => {
  const ctx = context()
  const bad = [
    JSON.parse('{"op":"save","__proto__":{"polluted":true}}'),
    { op: "save", steps: [{ constructor: "unsafe" }] },
    Object.assign(Object.create({ inherited: 1 }), { op: "run" }),
    { op: "save", steps: "{" },
    { op: "policy", enabled: "yes" },
    { op: "run", surprise: true }
  ]
  for (const value of bad) await assert.rejects(apply({}, value, ctx))
  const accessor = { op: "save" }
  Object.defineProperty(accessor, "name", {
    enumerable: true,
    get() {
      throw Error("Accessor executed")
    }
  })
  await assert.rejects(apply({}, accessor, ctx), /plain JSON properties/)
  const cyclic = { op: "save" }
  cyclic.steps = cyclic
  await assert.rejects(apply({}, cyclic, ctx), /too deep/)
  await assert.rejects(apply([], { op: "run" }, ctx), /Expected an object/)
  assert.equal(Object.prototype.polluted, undefined)
})

test("invalid graphs, identifiers, numbers and expectations never reach clients", async () => {
  const ctx = context()
  const base = execute("build", "build", { peak: 1 })
  const examples = [
    { ...base, jobs: "2" },
    { ...base, jobs: 65 },
    { ...base, key: "../secrets" },
    { ...base, tasks: [task("__proto__")] },
    { ...base, tasks: [task("x", 1, ["missing"])] },
    { ...base, tasks: [task("x", 1, ["y"]), task("y", 1, ["x"])] },
    { ...base, tasks: [task("x"), task("x")] },
    { ...base, tasks: [task("x", Infinity)] },
    { ...base, expect: { peak: -1 } },
    { ...base, expect: {} },
    { ...base, expect: { values: { compile: 1 } } },
    { ...base, arbitraryCode: "return 1" }
  ]
  for (const step of examples) await assert.rejects(apply({}, { op: "save", name: "Invalid", steps: [step] }, ctx))
  await assert.rejects(apply({}, { op: "save", name: "Duplicate", steps: [base, base] }, ctx), /Duplicate step/)
  await assert.rejects(
    apply({}, { op: "save", name: "No assertions", steps: [execute("build", "build")] }, ctx),
    /expectation or/
  )
  assert.equal(ctx.sessions.length, 0)
})

test("RPC input allows only supported methods and prior snapshot bindings", async () => {
  const ctx = context("tevm")
  for (const step of [
    rpc("send", "eth_sendTransaction", true),
    { ...rpc("read", "eth_chainId", "0x1"), params: ["secret"] },
    { id: "restore", kind: "rpc", method: "evm_revert", snapshot: "missing", expect: true },
    { ...rpc("snap", "evm_snapshot", "opaque"), as: "snap" }
  ]) {
    await assert.rejects(apply({}, { op: "save", name: "Invalid", steps: [step] }, ctx))
  }
  assert.equal(ctx.sessions.length, 0)
})

test("limits bound cases, references, steps, imports and rolling reports", async () => {
  const ctx = context()
  let { state, id } = await saved(ctx, [execute("build", "build", { peak: 2 })])
  for (let i = 0; i < 10; i++) state = (await act(state, { op: "run", id }, ctx)).state
  assert.equal(state.reports.length, 8)
  for (let i = 1; i < 24; i++)
    state = (
      await act(state, { op: "save", name: "Contract " + i, steps: [execute("build", "key" + i, { peak: 2 })] }, ctx)
    ).state
  await assert.rejects(
    act(state, { op: "save", name: "Overflow", steps: [execute("build", "build", { peak: 2 })] }, ctx),
    /Case limit/
  )
  let refs = {}
  for (let i = 0; i < 8; i++) refs = (await act(refs, { op: "pin", label: "Reference " + i }, ctx)).state
  await assert.rejects(act(refs, { op: "pin", label: "Overflow" }, ctx), /Reference limit/)
  await assert.rejects(
    apply(
      {},
      {
        op: "save",
        name: "Too long",
        steps: Array.from({ length: 33 }, (_, i) => execute("s" + i, "k" + i, { hits: 0 }))
      },
      ctx
    ),
    /List limit/
  )
  await assert.rejects(apply({}, { op: "import", fixture: "x".repeat(256 * 1024 + 1) }, ctx))
  await assert.rejects(act(state, { op: "minimize", id, trials: 65 }, ctx))
  const invalid = structuredClone(state)
  invalid.cases[0].steps[0].tasks[0].value = 1n
  await assert.rejects(apply(invalid, { op: "run", id }, ctx), /plain JSON/)
})

test("timeouts produce incomplete evidence and release their timers", async () => {
  const ctx = context()
  const { state, id } = await saved(ctx, [execute("build", "build", { peak: 2 })])
  ctx.client = () => ({ execute: () => new Promise(() => {}) })
  const run = await act(state, { op: "run", id }, ctx)
  assert.equal(run.result.status, "error")
  assert.equal(run.result.assertions, 0)
  assert.deepEqual(run.result.failures, [])
})

test("render escapes user values and exposes forms without executable markup", async () => {
  const ctx = context()
  const { state } = await saved(ctx, [execute("build", "build", { peak: 2 })], {
    name: '<img src=x onerror="alert(1)">'
  })
  const html = render(state, ctx)
  assert.match(html, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/)
  assert.doesNotMatch(html, /<script|<img|<[^>]*\son\w+=|\sstyle=/)
  for (const op of [
    "save",
    "pin",
    "import",
    "run",
    "orders",
    "minimize",
    "export",
    "remove",
    "mutate",
    "fork",
    "policy"
  ])
    assert.ok(html.includes('data-op="' + op + '"'), op)
  assert.match(render({}, ctx), /No saved cases/)
})

test("historical pins and deletion preserve dependent cases", async () => {
  const ctx = context()
  await assert.rejects(act({}, { op: "pin", label: "Unknown", revision: "missing" }, ctx), /Unknown revision/)
  const pin = await act({}, { op: "pin", label: "Earlier revision", revision: "historical" }, ctx)
  assert.deepEqual(pin.result.stack, [])
  const added = await act(
    pin.state,
    { op: "save", name: "Comparison", steps: [execute("build", "build")], reference: pin.result.id },
    ctx
  )
  const removed = await act(added.state, { op: "remove", id: added.result.id }, ctx)
  const unpinned = await act(removed.state, { op: "unpin", reference: pin.result.id }, ctx)
  assert.deepEqual(unpinned.state.cases, [])
  assert.deepEqual(unpinned.state.references, [])
})

test("revisions select real original or historical stacks without moving the book", async () => {
  const ctx = context()
  const sequence = ["api", "worker"].map((id) => ({
    id,
    kind: "execute",
    key: id,
    jobs: 64,
    tasks: [task("a"), task("b"), task("c")],
    expect: { peak: 2 }
  }))
  const { state, id } = await saved(ctx, sequence)
  const before = structuredClone(ctx.book)
  const old = await act(state, { op: "orders", id, revision: "249ce13f" }, ctx)
  assert.equal(old.result.status, "fail")
  assert.equal(old.state.reports[0].base, "249ce13f")
  assert.equal(old.result.revision, "249ce13f")
  const candidate = await act(old.state, { op: "run", id }, ctx)
  assert.equal(candidate.result.status, "pass")
  const historical = await act(state, { op: "run", id, revision: "historical" }, ctx)
  assert.equal(historical.result.status, "fail")
  await assert.rejects(act(state, { op: "run", id, revision: "missing" }, ctx), /Unknown revision/)
  assert.deepEqual(ctx.book, before)
})

test("array extensions and subclass serialization hooks cannot smuggle input", async () => {
  const ctx = context()
  const sparse = Array(1)
  sparse.extra = { id: "unsafe" }
  const subclass = new (class extends Array {
    toJSON() {
      throw Error("Executed hook")
    }
  })()
  for (const steps of [sparse, subclass, [undefined]])
    await assert.rejects(apply({}, { op: "save", name: "Unsafe", steps }, ctx))
  const extension = [execute("build", "build", { peak: 2 })]
  extension.extra = true
  await assert.rejects(apply({}, { op: "save", name: "Unsafe", steps: extension }, ctx), /array property/)
})

test("a malformed client response produces an error rather than a green comparison", async () => {
  const ctx = context("tevm")
  const pin = await act({}, { op: "pin", label: "Pinned" }, ctx)
  const added = await act(
    pin.state,
    { op: "save", name: "Network", steps: [rpc("network", "eth_chainId")], reference: pin.result.id },
    ctx
  )
  ctx.client = () => ({ createMemoryClient: () => ({ request: async () => ({ unexpected: true }) }) })
  const run = await act(added.state, { op: "run", id: added.result.id }, ctx)
  assert.equal(run.result.status, "error")
  assert.equal(run.result.assertions, 0)
  for (const expected of ["0x00", "31337", 31337, null])
    await assert.rejects(
      apply({}, { op: "save", name: "Invalid", steps: [rpc("network", "eth_chainId", expected)] }, ctx),
      /Invalid RPC value/
    )
})

test("references and review actions are reachable, and forms never nest", async () => {
  const ctx = context()
  const pin = await act({}, { op: "pin", label: '<b title="reference">Serial</b>', profile: "serial" }, ctx)
  const added = await act(
    pin.state,
    { op: "save", name: "Comparison", steps: [execute("build", "build")], reference: pin.result.id },
    ctx
  )
  const run = await act(added.state, { op: "run", id: added.result.id }, ctx)
  const html = render(run.state, ctx)
  assert.ok(html.includes('data-op="unpin"'))
  assert.ok(html.includes('data-op="review"'))
  assert.ok(html.includes('name="revision"'))
  assert.match(html, /&lt;b title=&quot;reference&quot;&gt;Serial&lt;\/b&gt;/)
  let depth = 0
  for (const tag of html.match(/<\/?form\b[^>]*>/g)) {
    depth += tag.startsWith("</") ? -1 : 1
    assert.ok(depth === 0 || depth === 1)
  }
  assert.equal(depth, 0)
})

test("large valid workloads are bounded per case and per state", async () => {
  const ctx = context()
  const workload = (count) =>
    Array.from({ length: count }, (_, i) => ({
      id: "s" + i,
      kind: "execute",
      key: "build" + i,
      tasks: Array.from({ length: 32 }, (_, j) => task("task" + j + "x".repeat(66))),
      expect: { hits: 0 }
    }))
  await assert.rejects(apply({}, { op: "save", name: "Too large", steps: workload(24) }, ctx), /Steps exceed/)
  let state = {},
    rejected = false
  for (let i = 0; i < 10; i++) {
    const before = structuredClone(state)
    try {
      state = (await act(state, { op: "save", name: "Workload " + i, steps: workload(12) }, ctx)).state
    } catch (error) {
      assert.match(error.message, /256 KiB|storage/)
      assert.deepEqual(state, before)
      rejected = true
      break
    }
  }
  assert.equal(rejected, true)
  const exported = await act(state, { op: "export", id: state.cases[0].id }, ctx)
  const imported = await act({}, { op: "import", fixture: exported.download.text }, ctx)
  assert.deepEqual(imported.result.steps, state.cases[0].steps)
})

test("fixtures require actual step arrays and optional fields reject null", async () => {
  const ctx = context()
  const pin = await act({}, { op: "pin", label: "Pinned" }, ctx)
  const added = await act(
    pin.state,
    { op: "save", name: "Comparison", steps: [execute("build", "build")], reference: pin.result.id },
    ctx
  )
  const output = await act(added.state, { op: "export", id: added.result.id }, ctx)
  const encoded = structuredClone(output.result)
  encoded.case.steps = JSON.stringify(encoded.case.steps)
  await assert.rejects(act({}, { op: "import", fixture: encoded }, ctx), /List limit/)
  for (const command of [
    { op: ["run"], id: added.result.id },
    { op: "pin", label: "Invalid", profile: null },
    { op: "run", id: added.result.id, revision: null }
  ])
    await assert.rejects(apply(added.state, command, ctx))
})
