import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { setImmediate as yieldTurn } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import { createSharedOperationGroup } from "../../src/internal/RemoteCacheTransport.ts"

// Generate from the legal caller choices, independently of the Lean transition function.
function* schedules(left, live = 0, trace = "") {
  if (left === 0) {
    yield trace
    return
  }
  yield* schedules(left - 1, live + 1, trace + "+")
  if (live === 0) return
  for (let i = 0; i < live; i++) yield* schedules(left - 1, live - 1, trace + i)
  for (const outcome of ["S", "F"]) yield* schedules(left - 1, 0, trace + outcome)
}

function reference(traces) {
  const out = mkdtempSync(join(tmpdir(), "operation-group-"))
  const model = fileURLToPath(new URL("../../spec/lean/remote_cache/", import.meta.url))
  const proof = fileURLToPath(new URL("OperationGroupAccounting.lean", import.meta.url))
  const lean = (args, input) =>
    execFileSync("lean", ["-j1", "-DwarningAsError=true", ...args], {
      cwd: model,
      env: { ...process.env, LEAN_PATH: out },
      encoding: "utf8",
      timeout: 60_000,
      input
    })
  try {
    lean(["-o", join(out, "OperationGroup.olean"), "OperationGroup.lean"])
    const lines = lean(["--run", proof], traces.join("\n") + "\n").trim().split("\n")
    for (const name of ["counts_run", "accepted_exactly_once", "detached_and_active_bounded"]) {
      const receipt = lines.shift()
      assert.ok(receipt.startsWith(`'OperationGroup.${name}' `), receipt)
      if (receipt.endsWith("does not depend on any axioms")) continue
      const axioms = receipt.match(/depends on axioms: \[(.*)\]$/)?.[1].split(", ")
      assert.ok(axioms?.every((a) => ["propext", "Classical.choice", "Quot.sound"].includes(a)), receipt)
    }
    assert.equal(lines.length, traces.length)
    return lines.map((line) => JSON.parse(line))
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
}

async function exercise(trace, expected) {
  const group = createSharedOperationGroup()
  const operations = []
  const callers = []
  let joined = 0
  let pending = 0

  const settle = async (success, prefix) => {
    const { gate } = operations.at(-1)
    const failure = new Error(prefix)
    if (success) gate.resolve(prefix)
    else gate.reject(failure)
    for (const { result, coalesced } of callers.splice(0)) {
      if (!success) await assert.rejects(result, (error) => error === failure, prefix)
      else assert.deepEqual(await result, { _tag: "resolved", value: prefix, coalesced }, prefix)
    }
  }

  try {
    for (const [index, action] of [...trace].entries()) {
      const prefix = trace.slice(0, index + 1)
      if (action === "+") {
        const attached = Promise.withResolvers()
        const controller = new AbortController()
        const start = (signal) => {
          const gate = Promise.withResolvers()
          operations.push({ signal, gate })
          attached.resolve()
          return gate.promise
        }
        const onJoin = () => {
          joined++
          attached.resolve()
        }
        pending++
        const result = group.runOrJoin("key", start, { signal: controller.signal, onJoin }).finally(() => pending--)
        callers.push({ controller, result, coalesced: callers.length > 0 })
        await attached.promise
      } else if (action === "S" || action === "F") {
        await settle(action === "S", prefix)
      } else {
        const [caller] = callers.splice(Number(action), 1)
        caller.controller.abort(prefix)
        assert.deepEqual(await caller.result, { _tag: "cancelled", reason: prefix }, prefix)
      }
      // Detached gates stay pending, so their aborted signals count outstanding orphans.
      const aborted = operations.filter(({ signal }) => signal.aborted).length
      assert.deepEqual([pending, operations.length, joined, aborted], expected[index], prefix)
    }
    // Check deliveries even for schedules that end with a live transfer.
    if (callers.length > 0) await settle(true, trace + ":finish")
    assert.equal(pending, 0, trace)
  } finally {
    for (const { gate } of operations) gate.resolve("cleanup")
    await Promise.all(callers.map(({ result }) => result))
    await group.drain()
  }
}

test("Lean matches all seven-step single-key schedules of joins, cancellations, fulfillments and rejections", async () => {
  const traces = [...schedules(7)]
  assert.equal(traces.length, 726)
  assert.equal(new Set(traces).size, traces.length)
  const rows = reference(traces)
  for (const [i, trace] of traces.entries()) await exercise(trace, rows[i])
})

test("a replacement started by an abort listener survives late failure of the detached transfer", async () => {
  const group = createSharedOperationGroup()
  const controller = new AbortController()
  const started = Promise.withResolvers()
  const old = Promise.withResolvers()
  const fresh = Promise.withResolvers()
  let replacement
  const original = group.runOrJoin("key", (signal) => {
    signal.addEventListener("abort", () => {
      replacement = group.runOrJoin("key", () => fresh.promise)
    }, { once: true })
    started.resolve()
    return old.promise
  }, { signal: controller.signal })

  await started.promise
  try {
    controller.abort("leave")
    assert.deepEqual(await original, { _tag: "cancelled", reason: "leave" })
    assert.ok(replacement)
    let drained = false
    const drain = group.drain(60_000).then(() => {
      drained = true
    })
    await yieldTurn()
    assert.equal(drained, false, "drain must wait for the detached transfer")
    old.reject(new Error("late failure"))
    await yieldTurn()
    assert.equal(drained, true, "drain must not wait for the replacement")
    await drain

    const follower = group.runOrJoin("key", async () => "unexpected")
    fresh.resolve("new")
    assert.deepEqual(await replacement, { _tag: "resolved", value: "new", coalesced: false })
    assert.deepEqual(await follower, { _tag: "resolved", value: "new", coalesced: true })
  } finally {
    old.resolve("cleanup")
    fresh.resolve("cleanup")
    await group.drain()
  }
})

test("zero-budget and pre-cancelled joins leave the only active caller in control", async () => {
  const group = createSharedOperationGroup()
  const started = Promise.withResolvers()
  const gate = Promise.withResolvers()
  const controller = new AbortController()
  const reader = group.runOrJoin("key", (signal) => {
    started.resolve(signal)
    return gate.promise
  }, { signal: controller.signal })
  const operation = await started.promise
  try {
    const onJoin = () => assert.fail("refused caller joined")
    const start = async () => assert.fail("refused caller started")
    const expired = await group.runOrJoin("key", start, { budgetMs: 0, onJoin })
    assert.equal(expired._tag, "budget_exceeded")
    assert.equal(expired.budgetMs, 0)
    assert.ok(expired.elapsedMs >= 0)
    const signal = AbortSignal.abort("already gone")
    const both = await group.runOrJoin("key", start, { budgetMs: 0, signal, onJoin })
    assert.deepEqual(both, { _tag: "cancelled", reason: "already gone" })
    assert.equal(operation.aborted, false)
    controller.abort("last")
    assert.deepEqual(await reader, { _tag: "cancelled", reason: "last" })
    assert.equal(operation.aborted, true)
  } finally {
    gate.resolve("cleanup")
    await group.drain()
  }
})
