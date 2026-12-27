import test from "node:test"
import assert from "node:assert/strict"
import { apply, guard, render } from "./coverage.mjs"

const A = "a".repeat(64),
  B = "b".repeat(64),
  C = "c".repeat(64),
  D = "d".repeat(64)
const candidate = (key = A, base = "249ce13f", changed = false) => ({
  key,
  input: { base, issue: 82, key: "jobs", value: 8 },
  output: changed ? C : B,
  receipt: key === A ? C : D,
  after: { passed: true },
  digests: [
    [
      { path: "src/scheduler.ts", sha: changed ? D : A },
      { path: "README.md", sha: B }
    ]
  ]
})
function context() {
  let count = 0
  return {
    book: { revision: "249ce13f", accepted: [], runs: [candidate()] },
    core: { head: (book) => book.accepted.at(-1) ?? book.revision },
    human: true,
    now: "2026-12-27T15:00:00.000Z",
    get uid() {
      return "action-" + ++count
    },
    esc: (value) =>
      String(value)
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#39;")
  }
}
const requirement = (overrides = {}) => ({
  kind: "example",
  workload: "Execute a 64-task join with a warm cache",
  samples: 2,
  users: 1,
  environment: "Node 22, clean consumer workspace",
  metric: "incorrect sums",
  operator: "eq",
  threshold: 0,
  inputs: ["0:src/scheduler.ts"],
  dependencies: [{ name: "node", digest: D }],
  artifacts: ["report"],
  ...overrides
})
const assignment = (overrides = {}) => ({
  id: "cache-rollback",
  feature: "Task cache rollback",
  layer: "Persistence",
  owner: "runtime-maintainer",
  na: "",
  claim: requirement(),
  ...overrides
})
const report = (overrides = {}) => ({
  cell: "cache-rollback",
  tree: B,
  inputs: [{ path: "0:src/scheduler.ts", digest: A }],
  dependencies: [{ name: "node", digest: D }],
  samples: 2,
  users: 1,
  observed: 0,
  status: "passed",
  diagnostic: "",
  artifacts: [{ kind: "report", ref: "artifacts/82/consumer-report.json", uploaded: true, redacted: true }],
  ...overrides
})
async function setup(ctx = context(), cellValue = assignment()) {
  let answer = await apply(
    {},
    {
      op: "open",
      run: A,
      ticket: "82",
      title: "Review scheduler cache invalidation",
      assumptions: "Rollback preserves the join result after persistence changes"
    },
    ctx
  )
  const review = answer.state.reviews[0].id
  answer = await apply(answer.state, { op: "cell", review, cell: JSON.stringify(cellValue) }, ctx)
  return { ctx, state: answer.state, review }
}
async function ready() {
  let value = await setup()
  value.state = (
    await apply(value.state, { op: "evidence", review: value.review, evidence: report() }, value.ctx)
  ).state
  value.state = (
    await apply(
      value.state,
      {
        op: "decide",
        review: value.review,
        decision: "approved",
        note: "Reviewed ticket, ancestor commits and retained consumer report"
      },
      value.ctx
    )
  ).state
  return value
}
const inspect = async (value) => (await apply(value.state, { op: "inspect" }, value.ctx)).result.reviews[0]

test("opens a real book review, keeps inputs immutable, approves under an opt-in policy", async () => {
  const value = await ready(),
    original = structuredClone(value.state)
  guard({}, candidate(), value.ctx)
  const enabled = await apply(value.state, { op: "policy", required: "true" }, value.ctx)
  assert.deepEqual(value.state, original)
  assert.equal(enabled.state.policy.required, true)
  assert.equal((await inspect(value)).ready, true)
  guard(enabled.state, candidate(), value.ctx)
  assert.equal(JSON.stringify(enabled.state).includes("undefined"), false)
})

test("empty and incomplete configured coverage blocks with remediation", async () => {
  const ctx = context()
  const enabled = await apply({}, { op: "policy", required: true }, ctx)
  assert.throws(() => guard(enabled.state, candidate(), ctx), /complete and approve/)
  const value = await setup(ctx)
  await assert.rejects(
    apply(value.state, { op: "decide", review: value.review, decision: "approved", note: "Looks ready" }, ctx),
    /Untested/
  )
  await assert.rejects(
    apply({}, { op: "open", run: "missing", ticket: 82, title: "Review", assumptions: "Preserve behavior" }, ctx),
    /missing/
  )
  await assert.rejects(
    apply({}, { op: "open", run: A, ticket: 83, title: "Review", assumptions: "Preserve behavior" }, ctx),
    /ticket/
  )
})

test("single-user smoke evidence cannot satisfy a 100-user capacity claim", async () => {
  const value = await setup(
    context(),
    assignment({
      claim: requirement({
        kind: "capacity",
        users: 100,
        samples: 1000,
        metric: "p95 latency ms",
        operator: "lte",
        threshold: 150
      })
    })
  )
  const response = await apply(
    value.state,
    { op: "evidence", review: value.review, evidence: report({ observed: 12 }) },
    value.ctx
  )
  assert.match(response.result.cells[0].issues.join(" "), /user count is insufficient/)
  assert.equal(response.result.ready, false)
  const passed = await apply(
    response.state,
    { op: "evidence", review: value.review, evidence: report({ users: 100, samples: 1000, observed: 120 }) },
    value.ctx
  )
  assert.equal(passed.result.ready, true)
  const slow = await apply(
    passed.state,
    { op: "evidence", review: value.review, evidence: report({ users: 100, samples: 1000, observed: 151 }) },
    value.ctx
  )
  assert.match(slow.result.cells[0].issues.join(" "), /threshold/)
})

test("keeps failure diagnostics, flags missing artifacts separately, and accepts a later rerun", async () => {
  const value = await setup()
  let response = await apply(
    value.state,
    {
      op: "evidence",
      review: value.review,
      evidence: report({ status: "failed", diagnostic: "Packaged runner exited before flow state upload", observed: 1 })
    },
    value.ctx
  )
  const issues = response.result.cells[0].issues
  assert.ok(issues.includes("Failed: Packaged runner exited before flow state upload"))
  for (const kind of ["transcript", "timings", "flow"])
    assert.ok(issues.includes("Missing retained, redacted artifact: " + kind))
  response = await apply(
    response.state,
    {
      op: "decide",
      review: value.review,
      decision: "returned",
      note: "Attach runner teardown failure and repair artifact retention"
    },
    value.ctx
  )
  assert.equal(response.state.reviews[0].decision, "returned")
  response = await apply(response.state, { op: "evidence", review: value.review, evidence: report() }, value.ctx)
  assert.equal(response.result.ready, true)
  assert.equal(response.state.reviews[0].evidence.length, 2)
  assert.match(response.state.reviews[0].evidence[0].diagnostic, /runner exited/)
  assert.equal(response.state.reviews[0].decision, "pending")
})

test("downstream consumer claims require an upgrade task, own checks, and retained report", async () => {
  const consumer = requirement({
    kind: "consumer",
    consumer: "billing-worker",
    task: "Upgrade scheduler and import execute from the package entry",
    checks: ["node --test test/upgrade.test.mjs"]
  })
  const value = await setup(context(), assignment({ claim: consumer }))
  const response = await apply(
    value.state,
    {
      op: "evidence",
      review: value.review,
      evidence: report({ status: "failed", diagnostic: "ERR_PACKAGE_PATH_NOT_EXPORTED importing execute" })
    },
    value.ctx
  )
  assert.equal(response.result.ready, false)
  assert.match(response.result.cells[0].issues.join(" "), /ERR_PACKAGE_PATH_NOT_EXPORTED/)
  await assert.rejects(setup(context(), assignment({ claim: { ...consumer, checks: [] } })), /checks and report/)
  await assert.rejects(setup(context(), assignment({ claim: { ...consumer, artifacts: [] } })), /checks and report/)
})

test("a rebase retains failures, shows ancestor commits and identifies the first changed input", async () => {
  const value = await ready()
  value.ctx.book.accepted.push(A)
  const next = candidate(D, A, true)
  value.ctx.book.runs.push(next)
  assert.match((await inspect(value)).issues.join(" "), /Base changed/)
  const response = await apply(
    value.state,
    {
      op: "rebase",
      review: value.review,
      run: D,
      assumptions: "The new default changes persistence ordering; rerun rollback"
    },
    value.ctx
  )
  assert.deepEqual(response.state.reviews[0].commits, [A])
  assert.equal(response.state.reviews[0].decision, "pending")
  assert.equal(response.state.reviews[0].evidence.length, 1)
  assert.match(response.result.cells[0].issues.join(" "), /Input changed: 0:src\/scheduler.ts/)
  assert.equal(response.result.ready, false)
})

test("an unrelated change reuses pinned inputs; absent pins are unknown", async () => {
  const value = await ready()
  value.ctx.book.accepted.push(A)
  const next = candidate(D, A)
  next.output = C
  next.digests[0][1].sha = D
  value.ctx.book.runs.push(next)
  let response = await apply(
    value.state,
    {
      op: "rebase",
      review: value.review,
      run: D,
      assumptions: "Only documentation changed; scheduler pins are identical"
    },
    value.ctx
  )
  assert.equal(response.result.ready, true)
  assert.equal(response.result.cells[0].reused, true)
  next.digests = []
  response = await apply(response.state, { op: "inspect" }, value.ctx)
  assert.equal(response.result.reviews[0].ready, false)
  assert.match(response.result.reviews[0].issues.join(" "), /Pinned tree is unknown/)
})

test("dependency changes, unknown trees, and unredacted artifacts prevent approval", async () => {
  for (const [change, pattern] of [
    [{ dependencies: [{ name: "node", digest: C }] }, /Dependency changed/],
    [{ tree: null }, /Pinned tree unknown/],
    [
      { artifacts: [{ kind: "report", ref: "reports/test.json", uploaded: true, redacted: false }] },
      /redacted artifact/
    ],
    [{ inputs: [] }, /Unknown input/]
  ]) {
    const value = await setup()
    const response = await apply(
      value.state,
      { op: "evidence", review: value.review, evidence: report(change) },
      value.ctx
    )
    assert.equal(response.result.ready, false)
    assert.match(response.result.cells[0].issues.join(" "), pattern)
  }
})

test("MCP can contribute evidence but cannot approve, attest, change policy, import or archive", async () => {
  const value = await setup()
  value.ctx.human = false
  const response = await apply(value.state, { op: "evidence", review: value.review, evidence: report() }, value.ctx)
  assert.equal(response.state.reviews[0].evidence[0].attested, false)
  assert.equal(response.result.ready, false)
  const recordId = response.state.reviews[0].evidence[0].id
  for (const command of [
    { op: "policy", required: true },
    { op: "decide", review: value.review, decision: "approved", note: "Ready" },
    { op: "attest", review: value.review, evidence: recordId },
    { op: "archive", review: value.review },
    { op: "import", json: "{}" }
  ])
    await assert.rejects(apply(response.state, command, value.ctx), /maintainer/)
  value.ctx.human = true
  const attested = await apply(response.state, { op: "attest", review: value.review, evidence: recordId }, value.ctx)
  assert.equal(attested.result.ready, true)
})

test("imports reset approval and attestation and cannot change policy", async () => {
  const value = await ready()
  const exported = await apply(value.state, { op: "export" }, value.ctx)
  const active = await apply({}, { op: "policy", required: true }, value.ctx)
  const imported = await apply(active.state, { op: "import", json: exported.download.text }, value.ctx)
  assert.equal(imported.state.policy.required, true)
  assert.equal(imported.state.reviews[0].decision, "pending")
  assert.equal(imported.state.reviews[0].evidence[0].attested, false)
  assert.throws(() => guard(imported.state, candidate(), value.ctx), /attest/)
  const archive = await apply(imported.state, { op: "archive", review: value.review }, value.ctx)
  assert.equal(archive.state.reviews.length, 0)
  assert.equal(JSON.parse(archive.download.text).reviews.length, 1)
})

test("every active review must pass; a second approval cannot hide a returned review", async () => {
  const value = await ready()
  let response = await apply(
    value.state,
    {
      op: "open",
      run: A,
      ticket: 82,
      title: "Persistence interaction",
      assumptions: "The rollback cell still needs a review"
    },
    value.ctx
  )
  response = await apply(response.state, { op: "policy", required: true }, value.ctx)
  assert.throws(() => guard(response.state, candidate(), value.ctx), /complete and approve/)
  const altered = { ...candidate(), receipt: D }
  assert.throws(() => guard(response.state, altered, value.ctx), /differs from book/)
})

test("hostile keys, non-JSON values, unknown fields, malformed schemas, and bounds reject atomically", async () => {
  const ctx = context()
  const hostile = [
    JSON.parse('{"op":"inspect","__proto__":{"polluted":true}}'),
    { op: "inspect", constructor: {} },
    { op: "toString" },
    { op: "inspect", extra: 1 },
    { op: "policy", required: "yes" },
    { op: "inspect", extra: NaN },
    { op: "inspect", extra: undefined },
    { op: "inspect", extra: new Date() },
    { op: "inspect", extra: Array(2) }
  ]
  const getter = { op: "inspect" }
  Object.defineProperty(getter, "evil", {
    enumerable: true,
    get() {
      throw Error("Getter executed")
    }
  })
  hostile.push(getter)
  for (const command of hostile) await assert.rejects(apply({}, command, ctx))
  assert.equal({}.polluted, undefined)
  const value = await setup(ctx),
    original = structuredClone(value.state)
  for (const cell of [
    assignment({ owner: "" }),
    assignment({ claim: requirement({ users: 1.5 }) }),
    assignment({ claim: requirement({ inputs: [] }) }),
    assignment({ id: "__proto__" })
  ]) {
    await assert.rejects(apply(value.state, { op: "cell", review: value.review, cell }, ctx))
  }
  await assert.rejects(
    apply(
      value.state,
      { op: "import", json: '{"version":1,"policy":{"required":false},"reviews":[{"constructor":{}}]}' },
      ctx
    ),
    /Unsafe key/
  )
  await assert.rejects(apply(value.state, { op: "import", json: "[" }, ctx), /Invalid JSON/)
  await assert.rejects(apply(value.state, { op: "import", json: " ".repeat(256 * 1024 + 1) }, ctx), /exceeds/)
  const huge = structuredClone(value.state)
  huge.reviews = Array.from({ length: 25 }, (_, index) => ({
    ...structuredClone(value.state.reviews[0]),
    id: "review-" + index
  }))
  await assert.rejects(apply(huge, { op: "inspect" }, ctx), /Invalid list/)
  const duplicate = structuredClone(value.state)
  duplicate.reviews.push(structuredClone(duplicate.reviews[0]))
  await assert.rejects(apply(duplicate, { op: "inspect" }, ctx), /Duplicate/)
  assert.deepEqual(value.state, original)
})

test("not-applicable cells require reasons and at least one relevant cell is mandatory", async () => {
  const value = await setup(
    context(),
    assignment({ na: "No package boundaries change in this ticket", claim: null, owner: "" })
  )
  assert.equal((await inspect(value)).ready, false)
  await assert.rejects(
    apply(value.state, { op: "cell", review: value.review, cell: assignment({ na: "No change" }) }, value.ctx),
    /cannot claim/
  )
})

test("HTML escapes hostile content and exposes operations without scripts or nested forms", async () => {
  const value = await ready()
  value.state.reviews[0].title = '<img src=x onerror="alert(1)">'
  const html = render(value.state, value.ctx)
  assert.ok(html.includes("&lt;img"))
  assert.equal(html.includes("<img"), false)
  assert.equal(
    (html.match(/<[^>]*>/g) ?? []).some((tag) => /<script|\sstyle=|\son[a-z]+=/.test(tag)),
    false
  )
  for (const op of ["inspect", "policy", "open", "cell", "evidence", "decide", "rebase", "export", "import", "archive"])
    assert.ok(html.includes(`data-op="${op}"`), op)
  assert.equal(/<form\b(?:(?!<\/form>)[\s\S])*<form\b/.test(html), false)
  value.ctx.human = false
  const agentHtml = render(value.state, value.ctx)
  for (const op of ["policy", "decide", "attest", "import", "archive"])
    assert.equal(agentHtml.includes(`data-op="${op}"`), false)
})
