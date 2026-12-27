// Cloudflare-only benchmark entry. Reports raw samples and correctness receipts;
// no claim of improvement without a matching historical baseline.
import assert from "node:assert/strict"
import { performance } from "node:perf_hooks"
import * as G from "../../src/internal/analysis/Graph.ts"
import * as S from "../../src/Scheduler.ts"
function measure(name, work) {
  work()
  const samples = []
  let checksum
  for (let i = 0; i < 5; i++) {
    const start = performance.now()
    checksum = work()
    samples.push(performance.now() - start)
  }
  console.log(
    JSON.stringify({
      name,
      samplesMs: samples,
      checksum,
      node: process.version,
      platform: process.platform,
      arch: process.arch
    })
  )
}
const roots = Array.from({ length: 10000 }, (_, i) => `//p:t${i}`),
  times = new Map(roots.map((r, i) => [r, 1 + i % 97]))
measure("scheduler split 10000 roots 1024 materialized bins", () => {
  const parts = S.split(roots, times, 1024), all = parts.flat()
  assert.equal(parts.length, 1024)
  assert.equal(all.length, roots.length)
  assert.equal(new Set(all).size, roots.length)
  return parts.reduce((sum, p) => sum + p.length, 0)
})
measure("sparse 2^32 bins never materialize shard count", () => {
  const plan = S.partition(roots.map((label) => ({ label, dependencies: [] })), 2 ** 32)
  assert.equal(plan.owners.size, roots.length)
  const label = roots[0], owner = plan.owners.get(label)
  assert.ok(plan.select(owner).owned.includes(label))
  return plan.owners.size
})
const libs = Array.from(
  { length: 100 },
  (_, i) => ({ label: `lib${i}`, dependencies: Array.from({ length: i }, (_, j) => `lib${j}`) })
)
const dense = [...libs, ...Array.from({ length: 200 }, (_, i) => ({ label: `test${i}`, dependencies: ["lib99"] }))]
measure("dense dependency budget deterministically falls back to flat placement", () => {
  const measured = new Map([["test0", 50]]), p = S.partition(dense, 2, measured)
  const expected = S.split(dense.map((x) => x.label), measured, 2)
  for (let i = 0; i < 2; i++) assert.deepEqual(p.select(i).owned, expected[i])
  return p.owners.size
})
const nodes = Array.from(
  { length: 10000 },
  (_, i) => ({
    label: `//p${i}:test`,
    dependencies: i ? [`//p${i - 1}:test`] : [],
    inputs: [{ kind: "file", path: `p${i}/input.ts` }]
  })
)
measure("parse and shortest impact 10000 target chain", () => {
  const graph = G.parseTargetGraph({ targets: nodes }), labels = nodes.map((x) => x.label)
  const impact = G.analyzeGraphImpact(graph, ["p0/input.ts"], labels)
  assert.equal(impact.get(labels.at(-1)).graphDistance, 9999)
  assert.equal(impact.size, 10000)
  return impact.get(labels.at(-1)).graphDistance
})
