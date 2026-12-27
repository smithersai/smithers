import { readFileSync } from "node:fs"
import * as G from "../../src/internal/analysis/Graph.ts"
import { check } from "./check.mjs"

let source = readFileSync(new URL("./GraphModel.lean", import.meta.url), "utf8") + "\nopen HistoricalImpact\n",
  seed = 8191,
  checks = 0
const random = (n) => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  return seed % n
}
for (let trial = 0; trial < 32; trial++) {
  const n = 3 + random(4), labels = Array.from({ length: n }, (_, i) => `//p${i}:test`), start = random(n)
  const nodes = labels.map((label, i) => ({
    label,
    inputs: [{ kind: "file", path: `p${i}/entry.ts` }],
    dependencies: labels.filter(() => (random(0x10000) >>> 14) === 0)
  }))
  const edges = nodes.flatMap((node, i) => node.dependencies.map((dep) => [labels.indexOf(dep), i]))
  const graph = G.parseTargetGraph({ targets: nodes }),
    observed = G.analyzeGraphImpact(graph, [`p${start}/entry.ts`], labels)
  const edgeList = "[" + edges.map(([a, b]) => `(${a},${b})`).join(",") + "]"
  for (let i = 0; i < n; i++) {
    const actual = observed.get(labels[i]).graphDistance, expected = actual < 0 ? "none" : `some ${actual}`
    source += `example : firstDistance ${edgeList} ${start} ${i} ${n} = ${expected} := by decide\n`
    checks++
  }
}
check(source, checks, 0)
