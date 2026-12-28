import test from "node:test"
import assert from "node:assert/strict"
import { apply, render } from "./catalog.mjs"

const assignment = [{ action: "inspect", agent: "Codex" }]
const changed = [{ action: "reproduce", agent: "Claude Code" }]
const esc = (value) =>
  String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c])
const context = (human = true) => ({
  human,
  id: "smithers",
  base: "249ce13f",
  book: { id: "smithers" },
  esc,
  core: {
    contracts: { smithers: { jobs: ["Workers", 4, 64], ceiling: ["Ceiling", 64, 64] } },
    preview(book, proposal) {
      assert.equal(proposal.base, "249ce13f")
      assert.equal(proposal.op, "change")
    }
  }
})
const component = (revision = "1", steps = assignment) => ({
  scope: "shared",
  name: "observe",
  revision,
  owner: "platform",
  steps
})
const fixture = (steps = assignment) => [{ input: 2, expected: { key: "jobs", value: 2, steps } }]
const workflow = (name = "investigate", scope = "repository") => ({
  scope,
  name,
  revision: "1",
  owner: "runtime",
  interface: { key: "jobs", min: 1, max: 64, default: 4 },
  permissions: ["human", "agent"],
  components: [{ scope: "shared", name: "observe", revision: "1" }],
  steps: [],
  tests: fixture()
})
async function populated() {
  let { state } = await apply({}, { op: "component", json: component() }, context())
  return (await apply(state, { op: "workflow", json: workflow() }, context())).state
}
const invoke = (state, command, human = true) => apply(state, command, context(human))

test("shared API normalizes form strings, CLI numbers and permitted MCP input identically", async () => {
  const state = await populated(),
    before = structuredClone(state)
  const command = {
    op: "run",
    name: "investigate",
    value: "2",
    reason: "Reproduce the scheduling failure",
    issue: "58"
  }
  const browser = await invoke(state, command)
  const cli = await invoke(state, { ...command, value: 2, issue: 58 })
  const mcp = await invoke(state, command, false)
  assert.deepEqual(browser.proposal, { key: "jobs", value: 2, steps: assignment, reason: command.reason, issue: 58 })
  assert.deepEqual(browser.result.normalized, cli.result.normalized)
  assert.deepEqual(cli.result.normalized, mcp.result.normalized)
  assert.deepEqual(state, before)
  assert.equal(command.value, "2")
  assert.equal((await invoke(state, { op: "test", name: "investigate" })).result.tests[0].passed, true)
})

test("scope precedence, publication order, immutable revisions and explicit pins", async () => {
  let state = await populated()
  for (const scope of ["system", "shared"])
    state = (await invoke(state, { op: "workflow", json: workflow("investigate", scope) })).state
  const newer = { ...workflow(), revision: "2", owner: "<img src=x onerror=alert(1)>" }
  state = (await invoke(state, { op: "workflow", json: newer })).state
  const selected = await invoke(state, { op: "resolve", name: "investigate" }, false)
  assert.equal(selected.result.definition.revision, "2")
  assert.equal(selected.result.shadowed.length, 3)
  await assert.rejects(invoke(state, { op: "workflow", json: { ...newer, owner: "other" } }), /already exists/)
  state = (await invoke(state, { op: "override", scope: "shared", name: "investigate", revision: "1" })).state
  assert.equal((await invoke(state, { op: "resolve", name: "investigate" }, false)).result.definition.scope, "shared")
  state = (await invoke(state, { op: "unpin", name: "investigate" })).state
  assert.equal((await invoke(state, { op: "resolve", name: "investigate" })).result.definition.revision, "2")
})

test("selective upgrade reports every dependent, preserves B and requires reviewed changed fixtures", async () => {
  let state = await populated()
  state = (await invoke(state, { op: "workflow", json: workflow("release") })).state
  state = (await invoke(state, { op: "component", json: component("2", changed) })).state
  const impact = await invoke(state, { op: "impact", scope: "shared", name: "observe" })
  assert.deepEqual(
    impact.result.map((w) => w.name),
    ["investigate", "release"]
  )
  const command = {
    op: "upgrade",
    scope: "shared",
    name: "observe",
    from: "1",
    to: "2",
    revision: "2",
    workflows: [{ scope: "repository", name: "investigate", revision: "1" }]
  }
  await assert.rejects(invoke(state, command), /fixture output/)
  const before = structuredClone(state)
  command.workflows[0].tests = fixture(changed)
  state = (await invoke(state, command)).state
  assert.equal(state.workflows.find((w) => w.name === "release").components[0].revision, "1")
  assert.deepEqual(
    (await invoke(state, { op: "run", name: "investigate", reason: "Observe upgraded trace" })).proposal.steps,
    changed
  )
  assert.equal(before.workflows.length, 2)
  await assert.rejects(
    invoke(state, { ...command, workflows: [...command.workflows, ...command.workflows] }),
    /one revision/
  )
})

test("exports round trip, imports validate full dependency graph and conflicting pins atomically", async () => {
  const state = await populated()
  const exported = await invoke(state, { op: "export" }, false)
  const imported = await invoke({}, { op: "import", json: exported.download.text })
  assert.deepEqual(imported.state, state)
  const wrong = structuredClone(state)
  wrong.workflows[0].components[0].revision = "missing"
  await assert.rejects(invoke({}, { op: "import", json: wrong }), /Missing component/)
  wrong.workflows[0].components = []
  await assert.rejects(invoke({}, { op: "import", json: wrong }), /list length/)
  let pinned = (await invoke(state, { op: "override", scope: "repository", name: "investigate", revision: "1" })).state
  pinned = (await invoke(pinned, { op: "workflow", json: { ...workflow(), revision: "2" } })).state
  const incoming = structuredClone(pinned)
  incoming.overrides[0].revision = "2"
  await assert.rejects(invoke(pinned, { op: "import", json: incoming }), /Conflicting override/)
})

test("agents cannot write, import, override or run a human-only definition", async () => {
  let state = await populated()
  for (const op of ["component", "workflow", "import", "override", "unpin", "upgrade", "diagnose", "skill", "trial"]) {
    await assert.rejects(invoke(state, { op }, false), /maintainer/)
  }
  state = (await invoke(state, { op: "workflow", json: { ...workflow(), revision: "2", permissions: ["human"] } }))
    .state
  await assert.rejects(invoke(state, { op: "run", name: "investigate", reason: "Inspect" }, false), /maintainer/)
  const html = render(state, context(false))
  assert.doesNotMatch(html, /data-op="(?:run|workflow|import|override|trial)"/)
})

test("invalid settings and failing independent expectations cannot produce proposals", async () => {
  const state = await populated()
  for (const value of [0, 65, 1.5, "2e0", " 2", "02", null, true])
    await assert.rejects(invoke(state, { op: "run", name: "investigate", value, reason: "Inspect" }))
  await assert.rejects(invoke(state, { op: "run", name: "investigate" }), /reason/)
  const broken = {
    ...workflow(),
    revision: "2",
    tests: [{ input: 2, expected: { key: "jobs", value: 3, steps: assignment } }]
  }
  const next = (await invoke(state, { op: "workflow", json: broken })).state
  assert.equal((await invoke(next, { op: "test", name: "investigate" })).result.tests[0].passed, false)
  await assert.rejects(invoke(next, { op: "run", name: "investigate", reason: "Inspect" }), /fixtures failed/)
  await assert.rejects(
    apply(state, { op: "run", name: "investigate", reason: "Inspect" }, { ...context(), id: "tevm" }),
    /product contract/
  )
})

const diagnostic = () => ({
  id: "worker-trace",
  repository: "smithersai/smithers",
  revision: "249ce13f",
  failure: "Default scheduling peak is one worker",
  reproduce: { command: "node --test scheduling.test.mjs", exitCode: 1, output: "Expected peak 4, received 1" },
  verify: { command: "node --test scheduling.test.mjs", exitCode: 0, output: "Scheduling assertion passed after fix" },
  observations: [{ command: "rg -n 'jobs|ceiling' src", exitCode: 0, output: "executor.mjs:12: jobs = 1" }],
  traces: ["execute → scheduler → peak=1"],
  redactions: ["Workspace paths removed; no credentials retained"]
})

test("reported diagnostic produces a skill diff and validates independent trial reports", async () => {
  const d = diagnostic()
  let state = (await invoke({}, { op: "diagnose", json: JSON.stringify(d) })).state
  state = (
    await invoke(state, {
      op: "skill",
      id: "observe-scheduler",
      diagnostic: d.id,
      title: "Observe repository scheduling"
    })
  ).state
  const diff = await invoke(state, { op: "skillDiff", id: "observe-scheduler" }, false)
  assert.match(diff.download.text, /\+name: observe-scheduler/)
  assert.match(diff.result.text, /rg -n/)
  assert.match(diff.result.text, /maintainer-reported/)
  assert.equal(diff.result.trial, "pending")
  const trial = {
    workspace: "/tmp/fresh-scheduler",
    revision: d.revision,
    clean: true,
    withoutChat: true,
    failure: d.failure,
    reproduce: d.reproduce
  }
  await assert.rejects(
    invoke(state, { op: "trial", id: "observe-scheduler", json: { ...trial, withoutChat: false } }),
    /without the original chat/
  )
  state = (await invoke(state, { op: "trial", id: "observe-scheduler", json: trial })).state
  assert.equal((await invoke(state, { op: "skillDiff", id: "observe-scheduler" })).result.trial, "maintainer-reported")
  for (const change of [
    { reproduce: { ...d.reproduce, exitCode: 0 } },
    { traces: ["token=live-secret"] },
    { verify: { ...d.verify, output: "password=live-secret" } }
  ])
    await assert.rejects(invoke({}, { op: "diagnose", json: { ...d, ...change } }))
})

test("strict JSON boundaries reject hostile keys, accessors, prototypes, excess data and malformed commands", async () => {
  const state = await populated()
  for (const command of [
    null,
    [],
    { op: "constructor" },
    { op: "export", extra: 1 },
    { op: "import", json: "{" },
    { op: "import", json: {} },
    { op: "import", json: '{"__proto__":{"polluted":true}}' },
    { op: "import", json: { ...state, constructor: {} } },
    { op: "workflow", json: { ...workflow(), owner: "x".repeat(101) } }
  ])
    await assert.rejects(invoke(state, command))
  let touched = false
  const accessor = Object.defineProperty({}, "op", {
    enumerable: true,
    get() {
      touched = true
      return "export"
    }
  })
  await assert.rejects(invoke(state, accessor), /plain JSON/)
  assert.equal(touched, false)
  for (const bad of [
    [],
    new Date(),
    { ...state, workflows: Array(2) },
    { ...state, skills: [undefined] },
    { ...state, components: Array.from({ length: 97 }, () => component()) }
  ])
    await assert.rejects(invoke(bad, { op: "export" }))
  await assert.rejects(invoke(state, { op: "import", json: " ".repeat(262145) }), /256 KiB/)
  assert.equal({}.polluted, undefined)
})

test("render escapes dynamic values and exposes every operation with no nested forms or executable markup", async () => {
  let state = await populated()
  state = (
    await invoke(state, { op: "workflow", json: { ...workflow(), revision: "2", owner: '<script>"&</script>' } })
  ).state
  state = (await invoke(state, { op: "diagnose", json: diagnostic() })).state
  state = (await invoke(state, { op: "skill", id: "observe", diagnostic: "worker-trace", title: "Observe" })).state
  state = (await invoke(state, { op: "override", name: "investigate", scope: "repository", revision: "2" })).state
  const html = render(state, context())
  assert.match(html, /&lt;script&gt;&quot;&amp;&lt;\/script&gt;/)
  assert.doesNotMatch(html, /<script|\son\w+=|\sstyle=/)
  for (const op of [
    "resolve",
    "test",
    "run",
    "component",
    "workflow",
    "import",
    "export",
    "override",
    "unpin",
    "impact",
    "upgrade",
    "diagnose",
    "skill",
    "trial",
    "skillDiff"
  ])
    assert.ok(html.includes(`data-op="${op}"`), op)
  let depth = 0
  for (const tag of html.match(/<\/?form\b[^>]*>/g)) {
    depth += tag.startsWith("</") ? -1 : 1
    assert.ok(depth === 0 || depth === 1)
  }
  assert.equal(depth, 0)
  assert.match(render({}, context()), /No workflows/)
})

test("state byte budget and aggregate assignment bounds fail atomically", async () => {
  let state = {},
    limited = false
  for (let i = 0; i < 8; i++) {
    const d = diagnostic()
    d.id = "trace-" + i
    d.observations = Array.from({ length: 12 }, () => ({
      command: "node --test",
      exitCode: 0,
      output: "x".repeat(5000)
    }))
    const before = structuredClone(state)
    try {
      state = (await invoke(state, { op: "diagnose", json: d })).state
    } catch (error) {
      assert.match(error.message, /256 KiB/)
      assert.deepEqual(state, before)
      limited = true
      break
    }
  }
  assert.equal(limited, true)
  assert.ok(new TextEncoder().encode(JSON.stringify(state)).length <= 262144)
  const filled = await populated()
  const tooMany = { ...workflow(), revision: "2", steps: Array.from({ length: 32 }, () => assignment[0]) }
  await assert.rejects(invoke(filled, { op: "workflow", json: tooMany }), /list length/)
  const malicious = JSON.stringify(workflow()).replace('"interface":{', '"interface":{"__proto__":{},')
  await assert.rejects(invoke(filled, { op: "workflow", json: malicious }), /Unsafe JSON key/)
})
