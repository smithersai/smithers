import assert from "node:assert/strict"
import { test } from "node:test"
import * as S from "../../src/Scheduler.ts"

// An independent exact-integer LPT oracle; intentionally no production hash,
// sort comparator, median, or selection helper is reused.
export function oracle(roots, measured, bins) {
  const labels = [...new Set(roots)]
  const known = labels.filter((x) => measured.has(x)).map((x) => measured.get(x)).sort((a, b) => a - b)
  const median = known.length ? known[Math.floor((known.length - 1) / 2)] : 1
  const weight = (x) => Math.max(1, measured.get(x) ?? median)
  const ordered = [...labels].sort((a, b) => weight(b) - weight(a) || (a < b ? -1 : a > b ? 1 : 0))
  const loads = Array(bins).fill(0n), owners = new Map()
  for (const x of ordered) {
    let best = 0
    for (let i = 1; i < bins; i++) if (loads[i] < loads[best]) best = i
    loads[best] += BigInt(weight(x))
    owners.set(x, best)
  }
  return Array.from({ length: bins }, (_, i) => labels.filter((x) => owners.get(x) === i))
}
export function closureOracle(targets, owned) {
  const reachable = new Set(owned)
  // Fixed-point scans differ from production's insertion-ordered Set walk.
  let changed = true
  while (changed) {
    changed = false
    for (const t of targets) {
      if (reachable.has(t.label)) {
        for (const d of t.dependencies) {
          if (!reachable.has(d)) {
            reachable.add(d)
            changed = true
          }
        }
      }
    }
  }
  return [...reachable].sort()
}
let state = 0x71a2b339
const random = (n) => {
  state = (Math.imul(state, 1664525) + 1013904223) >>> 0
  return state % n
}

test("split differential: lower median, zero floor, ties, duplicates, plan order (seed 71a2b339)", () => {
  for (let trial = 0; trial < 1500; trial++) {
    const roots = Array.from({ length: 1 + random(45) }, (_, i) => `//p${random(7)}:t${i}`)
    const times = new Map(roots.filter(() => random(3) !== 0).map((x) => [x, random(120)]))
    const bins = 1 + random(12), input = [...roots, ...roots.slice(0, random(8))]
    assert.deepEqual(S.split(input, times, bins), oracle(input, times, bins), `trial ${trial}`)
    assert.deepEqual(S.split(input, times, bins), S.split(input, new Map([...times].reverse()), bins))
  }
})
test("partition integration: unique ownership and exact cyclic dependency closure (seed continues)", () => {
  for (let trial = 0; trial < 400; trial++) {
    const labels = Array.from({ length: 1 + random(35) }, (_, i) => `//p:t${i}`)
    const targets = labels.map((label) => ({
      label,
      dependencies: Array.from({ length: random(6) }, () => labels[random(labels.length)])
    }))
    const bins = 1 + random(8), times = new Map(labels.filter(() => random(2)).map((x) => [x, random(100)]))
    for (const measured of [undefined, new Map(), times]) {
      const plan = S.partition(targets, bins, measured), all = []
      for (let i = 0; i < bins; i++) {
        const selected = plan.select(i)
        all.push(...selected.owned)
        assert.deepEqual([...selected.closure].sort(), closureOracle(targets, selected.owned))
        assert.deepEqual(selected.owned, labels.filter((x) => plan.owners.get(x) === i))
      }
      assert.deepEqual(all.sort(), [...labels].sort())
    }
  }
})
test("sparse modulus, UTF-16 hashing, inherited timings and numeric overflow regressions", () => {
  const hash = (x) => {
    let h = 2166136261n
    for (let i = 0; i < x.length; i++) h = ((h ^ BigInt(x.charCodeAt(i))) * 16777619n) % 4294967296n
    return Number(h)
  }
  for (const x of ["", "a", "😀", "\ud800", "//å:Z", "constructor", "__proto__"]) {
    assert.equal(S.fnv1a32(x), hash(x))
    assert.equal(S.shardOf(x, 2 ** 32), hash(x))
  }
  const inherited = Object.create({ a: 999 })
  inherited.b = 1
  assert.equal(S.assign(["a", "b"], 2, inherited).get("a"), hash("a") % 2)
  for (const tiny of [Number.MAX_VALUE, .125, Number.MIN_VALUE]) {
    assert.deepEqual([
      ...S.assign(["a", "b", "c", "d"], 2, { a: Number.MAX_VALUE, b: Number.MAX_VALUE, c: tiny, d: tiny }).values()
    ], [0, 1, 0, 1])
  }
  const p = S.partition([{ label: "a", dependencies: [] }], 2 ** 32)
  assert.deepEqual(p.select(hash("a")).owned, ["a"])
})
test("graph snapshot isolation, invalid counts/graphs/durations, and indices", () => {
  const deps = ["b"], targets = [{ label: "a", dependencies: deps }, { label: "b", dependencies: [] }]
  const p = S.partition(targets, 1)
  deps.push("missing")
  targets.length = 0
  assert.deepEqual([...p.select(0).closure], ["a", "b"])
  for (const n of [0, -1, .5, NaN, Infinity]) {
    for (
      const f of [() => S.split([], new Map(), n), () => S.partition([], n), () => S.assign([], n, {})]
    ) assert.throws(f)
  }
  assert.throws(() => S.split([], new Map(), 1025), RangeError)
  for (const n of [-1, .1, NaN, Infinity, 1]) assert.throws(() => p.select(n), RangeError)
  assert.throws(() => S.partition([{ label: "x", dependencies: ["missing"] }], 2), /Missing dependency/)
  assert.throws(
    () => S.partition([{ label: "x", dependencies: [] }, { label: "x", dependencies: [] }], 2),
    /Duplicate target/
  )
  for (const n of [-1, NaN, Infinity]) assert.throws(() => S.split(["a"], new Map([["a", n]]), 2), /Invalid duration/)
})
test("shared prerequisites: measured closure costs avoid duplicate expensive tool acquisition", () => {
  const targets = [["tool"], ["lib", "tool"], ["b", "lib"], ["a", "lib"], ["c"], ["d"]].map((
    [label, ...dependencies]
  ) => ({ label, dependencies }))
  const times = new Map([["tool", 30], ["a", 5], ["b", 5], ["c", 40], ["d", 20]])
  const p = S.partition(targets, 2, times)
  assert.deepEqual(p.select(1).owned, ["tool", "lib", "b", "a"])
  const cost = (p) =>
    Array.from({ length: 2 }, (_, i) => [...p.select(i).closure].reduce((s, x) => s + (times.get(x) ?? 1), 0))
  assert.deepEqual(cost(p), [60, 41])
  // Negative control: flat LPT ignores replicated prerequisite cost.
  const flat = S.split(targets.map((x) => x.label), times, 2)
  const flatCosts = flat.map((xs) => closureOracle(targets, xs).reduce((s, x) => s + (times.get(x) ?? 1), 0))
  assert.ok(flatCosts.reduce((a, b) => a + b, 0) > 101)
})
