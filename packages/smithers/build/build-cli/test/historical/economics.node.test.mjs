import assert from "node:assert/strict"
import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  truncate,
  writeFile
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import {
  defaultAdaptiveRestoreOptions as defaults,
  openEconomicsStore
} from "../../src/internal/RemoteCacheEconomics.ts"

const fixture = async (body) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "buildcli-history-economics-")))
  const base = join(root, "cache")
  await mkdir(base)
  const open = (overrides = {}, measurements) =>
    openEconomicsStore({
      cacheBase: base,
      boundary: root,
      endpointKey: "e".repeat(32),
      policy: { ...defaults, ...overrides },
      measurements
    })
  try {
    await body({ root, base, open })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
const hints = { expectedExecutionMs: 100, target: "Vitest", label: "//test:units" }

test("changing content keys still probe recovery once per action after eight skips", async () =>
  fixture(async ({ open }) => {
    const store = await open({ persist: false })
    store.recordMetadataLatency(1000)
    store.recordMetadataLatency(1000)
    for (let round = 0; round < 4; round++) {
      for (let i = 0; i < 8; i++) {
        const decision = store.planPreMetadata(`key-${round}-${i}`, hints, 2)
        assert.equal(decision.action, "skip_slow_restore")
        assert.equal(decision.probe, false)
        assert.equal(decision.budgetMs, 85)
      }
      const probe = store.planPreMetadata(`probe-${round}`, hints, 2)
      assert.equal(probe.action, "proceed")
      assert.equal(probe.probe, true)
      const hydration = store.planHydration(`probe-${round}`, "Vitest", "//test:units", 1, 5, {
        ...hints,
        alreadyProbed: true
      }, 2)
      assert.equal(hydration.action, "proceed")
      assert.equal(hydration.probe, true)
      assert.equal(hydration.budgetMs, 80)
    }
  }))

test("recovery counters survive disk reopen and remain independent between action labels", async () =>
  fixture(async ({ open, base }) => {
    let store = await open()
    store.recordMetadataLatency(1000)
    store.recordMetadataLatency(1000)
    for (let i = 0; i < 8; i++) assert.equal(store.planPreMetadata(`old-${i}`, hints, 2).action, "skip_slow_restore")
    await store.flush()
    assert.deepEqual((await readdir(base)).sort(), ["economics.json"])
    store = await open()
    assert.equal(store.planPreMetadata("new-commit", hints, 2).probe, true)
    assert.equal(store.planPreMetadata("other-key", { ...hints, label: "//other:units" }, 2).probe, false)
    assert.equal(store.planPreMetadata("newer-commit", hints, 2).action, "skip_slow_restore")
    const persisted = await readFile(join(base, "economics.json"), "utf8")
    assert.ok(!persisted.includes("old-0"))
    assert.ok(!persisted.includes("//test:units"))
  }))

test("adaptive wait budgets are clamped, explicit ceilings win, spent budgets refuse hydration", async () =>
  fixture(async ({ open }) => {
    const store = await open({ persist: false })
    for (const exec of [0.1, 1, 50, 100, 1000, 1e10]) {
      const h = { expectedExecutionMs: exec, maxRestoreWaitMs: 73 }
      const expected = Math.min(
        73,
        Math.max(defaults.minWaitMs, Math.min(defaults.maxWaitMs, Math.round(exec * defaults.waitBudgetRatio)))
      )
      const plan = store.planPreMetadata("key", h, 2)
      assert.equal(plan.budgetMs, expected)
      const result = store.planHydration("key", "T", "L", 1, expected, h, 2)
      assert.equal(result.action, "budget_exceeded")
      assert.equal(result.budgetMs, 0)
    }
    for (const mode of ["observe", "off"]) {
      const passive = await open({ persist: false, mode })
      passive.recordMetadataLatency(10000)
      passive.recordMetadataLatency(10000)
      assert.equal(passive.planPreMetadata("k", hints, 2).action, "proceed")
    }
  }))

test("single-use pending misses and invalid duration observations cannot poison execution estimates", async () =>
  fixture(async ({ open }) => {
    const store = await open({ persist: false })
    store.recordPendingMiss("a", 10)
    assert.equal(store.consumePendingMiss("a", 40), 30)
    assert.equal(store.consumePendingMiss("a", 60), undefined)
    store.recordPendingMiss("b", 20)
    assert.equal(store.consumePendingMiss("b", 10), undefined)
    for (const durationMs of [0, -1, NaN, Infinity]) store.recordExecution({ key: "key", durationMs })
    assert.equal(store.expectedExecutionMs("key"), undefined)
    store.recordExecution({ key: "key", target: "T", label: "L", durationMs: 200 })
    assert.equal(store.expectedExecutionMs("key"), 200)
    assert.equal(store.expectedExecutionMs("new-key", "T", "L"), 200)
    assert.equal(store.expectedExecutionMs("key", "T", "L", 5), 5)
  }))

test("real filesystem rejects symlink, hardlink, malformed and oversized economics input", async () =>
  fixture(async ({ root, base, open }) => {
    let store = await open()
    store.recordExecution({ key: "key", durationMs: 200 })
    await store.flush()
    const file = join(base, "economics.json"), valid = await readFile(file)
    const outside = join(root, "outside.json")
    await writeFile(outside, valid)
    await rm(file)
    await symlink(outside, file)
    store = await open()
    assert.equal(store.expectedExecutionMs("key"), undefined)
    store.recordExecution({ key: "other", durationMs: 10 })
    await store.flush()
    assert.deepEqual(await readFile(outside), valid)
    await rm(file, { force: true })
    await link(outside, file)
    assert.equal((await open()).expectedExecutionMs("key"), undefined)
    await rm(file)
    for (const corrupt of ["{", "null", "[]", JSON.stringify({ version: 2 }), " ".repeat(512 * 1024 + 1)]) {
      await writeFile(file, corrupt)
      assert.equal((await open()).expectedExecutionMs("key"), undefined)
    }
    await writeFile(file, valid)
    assert.equal((await open()).expectedExecutionMs("key"), 200)
  }))

test("seed 0xec02026: adaptive budgets agree with independent arithmetic across 2000 cases", async () =>
  fixture(async ({ open }) => {
    const store = await open({ persist: false })
    let state = 0xec02026
    const next = (n) => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      return state % n
    }
    for (let i = 0; i < 2000; i++) {
      const execution = (next(100000) + 1) / 10, ceiling = next(10000), elapsed = next(10000)
      const hints = { expectedExecutionMs: execution, maxRestoreWaitMs: ceiling }
      const budget = Math.min(ceiling, Math.max(50, Math.min(60000, Math.round(execution * 0.85))))
      assert.equal(store.planPreMetadata("key", hints, 2).budgetMs, budget)
      const result = store.planHydration("key", "T", "L", 1, elapsed, hints, 2)
      assert.equal(result.budgetMs, Math.max(0, budget - elapsed), `seed=0xec02026 iteration=${i}`)
      assert.equal(result.action, elapsed >= budget ? "budget_exceeded" : "proceed")
    }
  }))

test("a real concurrent truncation after open cannot admit a complete JSON prefix from an incomplete read", async () =>
  fixture(async ({ open, base }) => {
    const store = await open()
    store.recordExecution({ key: "key", durationMs: 200 })
    await store.flush()
    const file = join(base, "economics.json"), valid = await readFile(file)
    await writeFile(file, Buffer.concat([valid, Buffer.alloc(300, 32)]))
    let raced = false
    const measured = {
      beforeOpen: (path) => lstat(path, { bigint: true }),
      afterOpen: async (handle) => {
        const stat = await handle.stat({ bigint: true })
        await truncate(file, valid.length)
        raced = true
        return stat
      }
    }
    const reread = await open({}, measured)
    assert.equal(raced, true)
    assert.equal(reread.expectedExecutionMs("key"), undefined)
    // The surviving bytes are valid data: rejection was due to the incomplete read.
    assert.equal((await open()).expectedExecutionMs("key"), 200)
  }))

test("hardlink creation between lstat and open is refused using actual post-open link count", async () =>
  fixture(async ({ open, base, root }) => {
    const store = await open()
    store.recordExecution({ key: "key", durationMs: 200 })
    await store.flush()
    let raced = false
    const measured = {
      beforeOpen: async (path) => {
        const stat = await lstat(path, { bigint: true })
        await link(path, join(root, "concurrent-hardlink"))
        raced = true
        return stat
      },
      afterOpen: (handle) => handle.stat({ bigint: true })
    }
    const reread = await open({}, measured)
    assert.equal(raced, true)
    assert.equal(reread.expectedExecutionMs("key"), undefined)
    assert.equal((await lstat(join(base, "economics.json"))).nlink, 2)
  }))
