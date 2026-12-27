const LIMIT = 256 * 1024
const BAD = new Set(["__proto__", "prototype", "constructor"])
const PROFILES = { smithers: ["default", "serial"], tevm: ["default", "effect"] }
const fail = (message) => {
  throw Error(message)
}
const bytes = (value) => new TextEncoder().encode(JSON.stringify(value)).length
function json(value, depth = 0) {
  if (depth > 18) fail("JSON is too deep")
  if (value === null || typeof value === "boolean") return value
  if (typeof value === "string" && value.length <= LIMIT) return value
  if (typeof value === "number" && Number.isFinite(value)) return value
  if (
    typeof value !== "object" ||
    !value ||
    (Array.isArray(value)
      ? Object.getPrototypeOf(value) !== Array.prototype
      : ![Object.prototype, null].includes(Object.getPrototypeOf(value)))
  )
    fail("Use plain JSON values")
  if (Reflect.ownKeys(value).length > 2048) fail("Too many JSON entries")
  for (const key of Reflect.ownKeys(value)) {
    if (Array.isArray(value) && key === "length") continue
    if (Array.isArray(value) && (typeof key !== "string" || !/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= value.length))
      fail("Unexpected array property")
    if (typeof key !== "string" || BAD.has(key) || /[\u0000-\u001f]/.test(key)) fail("Unsafe JSON key")
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (!descriptor.enumerable || !Object.hasOwn(descriptor, "value")) fail("Use plain JSON properties")
    json(descriptor.value, depth + 1)
  }
  if (Array.isArray(value) && Object.keys(value).length !== value.length) fail("Use dense JSON arrays")
  return value
}
function clone(value) {
  json(value)
  if (bytes(value) > LIMIT) fail("JSON exceeds 256 KiB")
  return JSON.parse(JSON.stringify(value))
}
function object(value, allowed, required = []) {
  if (!value || Array.isArray(value) || typeof value !== "object") fail("Expected an object")
  if (Object.keys(value).some((key) => !allowed.includes(key)) || required.some((key) => !Object.hasOwn(value, key)))
    fail("Missing or unknown fields")
  return value
}
function text(value, max = 120) {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\u0000-\u001f]/.test(value)) fail("Invalid text")
  return value
}
function ident(value) {
  text(value, 100)
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(value) || BAD.has(value)) fail("Invalid identifier")
  return value
}
function integer(value, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max) fail("Integer out of range")
  return value
}
function list(value, max, min = 0) {
  if (!Array.isArray(value) || value.length < min || value.length > max) fail("List limit exceeded")
  return value
}
function parse(value) {
  if (typeof value !== "string") return value
  if (value.length > LIMIT) fail("JSON is too large")
  try {
    return clone(JSON.parse(value))
  } catch {
    fail("Invalid or unsafe JSON")
  }
}
function profile(value, ctx) {
  if (!Object.hasOwn(PROFILES, ctx.id) || !PROFILES[ctx.id].includes(value)) fail("Unknown profile")
  return value
}
function stack(value, ctx) {
  return list(value, 32).map((rule) => {
    object(rule, ["set", "sources"], ["set"])
    object(rule.set, Object.keys(ctx.core.contracts[ctx.id]))
    if (!Object.keys(rule.set).length) fail("Empty rule")
    for (const [key, value] of Object.entries(rule.set)) integer(value, 1, ctx.core.contracts[ctx.id][key][2])
    if (rule.sources !== undefined) list(rule.sources, 512).forEach((n) => integer(n, 1, 512))
    return rule
  })
}
function rpcValue(method, value) {
  const quantity = typeof value === "string" && value.length <= 66 && /^0x(?:0|[1-9a-f][0-9a-f]*)$/.test(value)
  if (
    method === "evm_revert"
      ? typeof value !== "boolean"
      : method === "evm_mine"
        ? value !== null && typeof value !== "boolean" && !quantity
        : !quantity
  )
    fail("Invalid RPC value")
  return value
}
function steps(value, ctx) {
  const bindings = new Set(),
    ids = new Set(),
    source = parse(value)
  if (bytes(source) > 64 * 1024) fail("Steps exceed 64 KiB")
  return list(source, 32, 1).map((step) => {
    ident(step.id)
    if (ids.has(step.id)) fail("Duplicate step ID")
    ids.add(step.id)
    if (ctx.id === "tevm") {
      object(step, ["id", "kind", "method", "as", "snapshot", "expect"], ["id", "kind", "method"])
      if (step.kind !== "rpc" || !["eth_chainId", "eth_blockNumber", "evm_mine", "evm_snapshot", "evm_revert"].includes(step.method))
        fail("Unsupported RPC")
      if (step.method === "evm_snapshot") {
        ident(step.as)
        if (bindings.has(step.as) || step.snapshot !== undefined || step.expect !== undefined) fail("Invalid snapshot binding")
        bindings.add(step.as)
      } else {
        if (step.as !== undefined) fail("Only snapshots can bind names")
        if (step.method === "evm_revert") {
          if (!bindings.has(step.snapshot)) fail("Snapshot must be defined earlier")
        } else if (step.snapshot !== undefined) fail("Unexpected snapshot")
        if (Object.hasOwn(step, "expect")) rpcValue(step.method, step.expect)
      }
    } else {
      object(step, ["id", "kind", "key", "tasks", "jobs", "expect"], ["id", "kind", "key", "tasks"])
      if (step.kind !== "execute") fail("Expected execute step")
      ident(step.key)
      if (step.jobs !== undefined) integer(step.jobs, 1, 64)
      const nodes = new Map()
      for (const task of list(step.tasks, 64, 1)) {
        object(task, ["id", "deps", "value"], ["id", "deps", "value"])
        ident(task.id)
        integer(task.value, -1000000, 1000000)
        list(task.deps, 64).forEach(ident)
        if (nodes.has(task.id) || new Set(task.deps).size !== task.deps.length) fail("Duplicate task or dependency")
        nodes.set(task.id, task)
      }
      const done = new Set(),
        visiting = new Set()
      function visit(id) {
        if (!nodes.has(id) || visiting.has(id)) fail("Missing dependency or cycle")
        if (done.has(id)) return
        visiting.add(id)
        nodes.get(id).deps.forEach(visit)
        visiting.delete(id)
        done.add(id)
      }
      nodes.forEach((task) => visit(task.id))
      if (step.expect !== undefined) {
        object(step.expect, ["values", "hits", "peak"])
        if (!Object.keys(step.expect).length) fail("Empty expectation")
        for (const key of ["hits", "peak"]) if (step.expect[key] !== undefined) integer(step.expect[key], 0, step.tasks.length)
        if (step.expect.values !== undefined) {
          object(step.expect.values, [...nodes.keys()], [...nodes.keys()])
          Object.values(step.expect.values).forEach((n) => integer(n, -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER))
        }
      }
    }
    return step
  })
}
function reference(ref, ctx) {
  object(ref, ["id", "label", "profile", "stack", "revision"], ["id", "label", "profile", "stack", "revision"])
  ident(ref.id)
  text(ref.label)
  profile(ref.profile, ctx)
  stack(ref.stack, ctx)
  if (ref.revision !== ctx.book.revision) fail("Reference generator revision differs; use its original workshop")
  return ref
}
function caseCheck(item, refs, ctx) {
  object(item, ["id", "name", "profile", "steps", "reference", "exceptions"], ["id", "name", "profile", "steps", "reference", "exceptions"])
  ident(item.id)
  text(item.name)
  profile(item.profile, ctx)
  list(item.steps, 32, 1)
  steps(item.steps, ctx)
  if (item.reference !== null && !refs.some((ref) => ref.id === item.reference)) fail("Unknown reference")
  if (item.reference === null && !item.steps.some((step) => Object.hasOwn(step, "expect"))) fail("Add an expectation or a pinned reference")
  const seen = new Set()
  for (const entry of list(item.exceptions, 96)) {
    object(entry, ["signature", "reason"], ["signature", "reason"])
    if (!/^[a-f0-9]{64}$/.test(entry.signature) || seen.has(entry.signature)) fail("Invalid exception")
    text(entry.reason, 240)
    seen.add(entry.signature)
  }
  return item
}
function stateCheck(input, ctx) {
  const value = clone(input)
  object(value, ["version", "product", "cases", "references", "reports", "policy"])
  if (!Object.hasOwn(PROFILES, ctx.id)) fail("Unknown product")
  if (!Object.keys(value).length) return { version: 1, product: ctx.id, cases: [], references: [], reports: [], policy: false }
  object(
    value,
    ["version", "product", "cases", "references", "reports", "policy"],
    ["version", "product", "cases", "references", "reports", "policy"]
  )
  if (value.version !== 1 || value.product !== ctx.id || typeof value.policy !== "boolean") fail("Wrong sequence state")
  list(value.references, 8).forEach((ref) => reference(ref, ctx))
  list(value.cases, 24).forEach((item) => caseCheck(item, value.references, ctx))
  for (const items of [value.cases, value.references]) if (new Set(items.map((item) => item.id)).size !== items.length) fail("Duplicate ID")
  for (const report of list(value.reports, 8)) {
    object(
      report,
      ["id", "caseId", "base", "kind", "time", "status", "assertions", "failures", "error"],
      ["id", "caseId", "base", "kind", "time", "status", "assertions", "failures", "error"]
    )
    ident(report.id)
    ident(report.caseId)
    text(report.base, 160)
    text(report.time, 40)
    if (
      !["run", "orders", "minimize", "mutate"].includes(report.kind) ||
      !["pass", "fail", "error", "caught", "unproven"].includes(report.status)
    )
      fail("Invalid report")
    integer(report.assertions, 0, 10000)
    if (typeof report.error !== "string" || report.error.length > 120) fail("Invalid report error")
    for (const f of list(report.failures, 96)) {
      object(
        f,
        ["step", "field", "source", "actual", "expected", "signature"],
        ["step", "field", "source", "actual", "expected", "signature"]
      )
      ident(f.step)
      if (
        !["value", "values", "hits", "peak"].includes(f.field) ||
        !["reference", "expectation"].includes(f.source) ||
        !/^[a-f0-9]{64}$/.test(f.signature)
      )
        fail("Invalid assertion")
    }
  }
  return value
}
function runtime() {
  let calls = 0
  const deadline = Date.now() + 15000
  return async (fn) => {
    if (++calls > 4096 || Date.now() >= deadline) fail("Sequence execution budget exhausted")
    let timer
    try {
      return await Promise.race([
        Promise.resolve().then(fn),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error("Client timed out")), Math.min(1000, deadline - Date.now()))
        })
      ])
    } finally {
      clearTimeout(timer)
    }
  }
}
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical(value[key])])
    )
  return value
}
const equal = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b))
async function replay(item, selected, ctx, call) {
  const observations = [],
    snapshots = new Map()
  try {
    const harness = await call(() => ctx.client(selected.profile, clone(selected.stack)))
    const node = ctx.id === "tevm" ? await call(() => harness.createMemoryClient()) : harness
    for (const step of item.steps) {
      let observation
      if (ctx.id === "tevm") {
        const params = step.method === "evm_revert" ? [snapshots.get(step.snapshot)] : []
        const value = await call(() => node.request({ method: step.method, params }))
        if (step.method === "evm_snapshot") {
          if (!((typeof value === "string" && value.length <= 120) || Number.isSafeInteger(value))) fail("Invalid snapshot response")
          snapshots.set(step.as, value)
          observation = { value: step.as }
        } else observation = { value: rpcValue(step.method, clone(value)) }
      } else {
        let active = 0,
          peak = 0
        const tasks = step.tasks.map((task) => ({
          id: task.id,
          version: "sequences/1:" + JSON.stringify(task),
          deps: [...task.deps],
          run: async (values) => {
            peak = Math.max(peak, ++active)
            try {
              await Promise.resolve()
              return integer(
                task.value + Object.values(values ?? {}).reduce((a, b) => a + b, 0),
                -Number.MAX_SAFE_INTEGER,
                Number.MAX_SAFE_INTEGER
              )
            } finally {
              active--
            }
          }
        }))
        const result = await call(() => node.execute(tasks, step.key, step.jobs === undefined ? {} : { jobs: step.jobs }))
        const values = clone(result.values)
        object(
          values,
          step.tasks.map((task) => task.id),
          step.tasks.map((task) => task.id)
        )
        Object.values(values).forEach((n) => integer(n, -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER))
        observation = { values, hits: integer(result.hits, 0, tasks.length), peak }
      }
      if (bytes(observation) > 8192) fail("Client response is too large")
      observations.push({ step: step.id, ...observation })
    }
    return { observations, error: "" }
  } catch {
    return { observations, error: "Client replay failed or exceeded its budget; check the harness and retry" }
  }
}
async function check(item, state, ctx, call, candidate = ctx.core.current(ctx.book)) {
  const actual = await replay(item, { profile: item.profile, stack: candidate }, ctx, call)
  const pin = state.references.find((ref) => ref.id === item.reference)
  const expected = pin ? await replay(item, pin, ctx, call) : null
  const failures = []
  let assertions = 0
  for (let index = 0; index < actual.observations.length; index++) {
    const row = actual.observations[index],
      step = item.steps[index]
    const contracts = []
    if (expected?.observations[index]) contracts.push(["reference", expected.observations[index]])
    if (Object.hasOwn(step, "expect")) contracts.push(["expectation", ctx.id === "tevm" ? { value: step.expect } : step.expect])
    for (const [source, contract] of contracts)
      for (const field of Object.keys(contract).filter((key) => key !== "step")) {
        assertions++
        if (!equal(row[field], contract[field])) {
          const signature = await ctx.hash([step.id, field, source, canonical(row[field]), canonical(contract[field])])
          if (source !== "reference" || !item.exceptions.some((entry) => entry.signature === signature))
            failures.push({ step: step.id, field, source, actual: row[field], expected: contract[field], signature })
        }
      }
  }
  const error = actual.error || expected?.error || ""
  return {
    status: error || !assertions ? "error" : failures.length ? "fail" : "pass",
    assertions,
    failures,
    error: error || (!assertions ? "No assertions executed" : ""),
    actual: actual.observations,
    reference: expected?.observations ?? []
  }
}
function human(ctx) {
  if (ctx.human !== true) fail("A maintainer must perform this action")
}
function fixture(item, state, ctx) {
  const ref = state.references.find((ref) => ref.id === item.reference)
  return {
    schema: "factory/sequences/1",
    product: ctx.id,
    case: { name: item.name, profile: item.profile, steps: item.steps },
    reference: ref ? { label: ref.label, profile: ref.profile, stack: ref.stack, revision: ref.revision } : null
  }
}
function selectedStack(revision, ctx) {
  text(revision, 160)
  const selected =
    revision === ctx.base ? ctx.core.current(ctx.book) : revision === ctx.book.revision ? [] : ctx.core.lookup(ctx.book, revision)?.stack
  if (!selected) fail("Unknown revision")
  return stack(clone(selected), ctx)
}
function report(state, item, result, kind, ctx, base) {
  state.reports.push({
    id: ident(ctx.uid),
    caseId: item.id,
    base: text(base, 160),
    kind,
    time: text(ctx.now, 40),
    status: result.status,
    assertions: result.assertions,
    failures: result.failures.slice(0, 96),
    error: result.error
  })
  state.reports = state.reports.slice(-8)
}

export {
  LIMIT,
  PROFILES,
  fail,
  bytes,
  clone,
  object,
  text,
  ident,
  integer,
  parse,
  profile,
  stack,
  steps,
  reference,
  caseCheck,
  stateCheck,
  runtime,
  check,
  human,
  fixture,
  selectedStack,
  report
}
