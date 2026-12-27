import assert from "node:assert/strict"
import { test } from "node:test"
import * as G from "../../src/internal/analysis/Graph.ts"

// Exhaustive recursive matcher (bounded generated inputs), independent of
// production's greedy/backtracking segment implementation.
const segment = (pattern, text) => {
  if (pattern === "") return text === ""
  if (pattern[0] === "*") return segment(pattern.slice(1), text) || (text !== "" && segment(pattern, text.slice(1)))
  return text !== "" && pattern[0] === text[0] && segment(pattern.slice(1), text.slice(1))
}
function glob(pattern, path) {
  const p = pattern.split("/"), s = path.split("/")
  const visit = (i, j) =>
    i === p.length
      ? j === s.length
      : p[i] === "**"
      ? (visit(i + 1, j) || (j < s.length && visit(i, j + 1)))
      : j < s.length && segment(p[i], s[j]) && visit(i + 1, j + 1)
  return visit(0, 0)
}
test("glob and snapshot matcher differential, brace products and exclusions", () => {
  let state = 7141
  const random = (n) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state % n
  }
  const pats = ["a", "b", "*", "**", "a*", "*.ts"], names = ["a", "b", "aa", "a.ts", "b.ts"]
  const match = G.snapshotMatcher()
  for (let i = 0; i < 3500; i++) {
    const p = Array.from({ length: 1 + random(4) }, () => pats[random(pats.length)]).join("/")
    const path = Array.from({ length: 1 + random(4) }, () => names[random(names.length)]).join("/")
    const expected = glob(p, path)
    assert.equal(G.matchesGlob(p, path), expected, `${p} :: ${path}`)
    assert.equal(match({ kind: "glob", pattern: p }, path), expected)
    assert.equal(match({ kind: "glob", pattern: p, exclude: [p] }, path), false)
  }
  assert.deepEqual(G.expandGlobBraces("{src,test}/**/*.{ts,vibe}"), [
    "src/**/*.ts",
    "src/**/*.vibe",
    "test/**/*.ts",
    "test/**/*.vibe"
  ])
  assert.equal(G.matchesGlob("src/**/*.{ts,vibe}", "src/deep/a.vibe"), true)
  assert.equal(G.matchesGlob("src/**/*.{ts,vibe}", "src/deep/a.js"), false)
})
test("dependency impact differential: shortest reverse reachability over random cyclic graphs", () => {
  let state = 4441
  const random = (n) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state % n
  }
  for (let trial = 0; trial < 350; trial++) {
    const n = 2 + random(28), labels = Array.from({ length: n }, (_, i) => `//p${i}:test`)
    const nodes = labels.map((label, i) => ({
      label,
      dependencies: labels.filter(() => random(7) === 0),
      inputs: [{ kind: "file", path: `p${i}/entry.ts` }]
    }))
    const source = random(n), graph = G.parseTargetGraph({ targets: nodes })
    const signals = G.analyzeGraphImpact(graph, [`p${source}/entry.ts`], labels)
    // Bellman-Ford relaxation is independent of production BFS and terminates
    // even for cycles, self loops and disconnected components.
    const dist = Array(n).fill(Infinity)
    dist[source] = 0
    for (let pass = 0; pass < n; pass++) {
      for (let i = 0; i < n; i++) {
        for (const dep of nodes[i].dependencies) dist[i] = Math.min(dist[i], dist[labels.indexOf(dep)] + 1)
      }
    }
    for (let i = 0; i < n; i++) {
      assert.equal(
        signals.get(labels[i]).graphDistance,
        Number.isFinite(dist[i]) ? dist[i] : -1,
        `trial ${trial} node ${i}`
      )
      assert.equal(signals.get(labels[i]).directInputMatch, i === source)
    }
  }
})
test("explained edge merge, concrete distance precedence, conservative causes and unit labels", () => {
  const nodes = [
    { label: "//p:src", dependencies: [], inputs: [{ kind: "file", path: "p/source.ts" }] },
    { label: "//p:test", dependencies: ["//p:src"], inputs: [{ kind: "file", path: "p/test.ts" }] },
    { label: "//q:test", dependencies: ["//p:test"], inputs: [{ kind: "file", path: "q/test.ts" }] },
    { label: "//z:test", dependencies: [], cacheable: false, inputs: [{ kind: "file", path: "z/test.ts" }] }
  ]
  const graph = G.parseTargetGraph({ targets: nodes }, { edges: { "//p:src": ["//p:test"] }, conservative: true })
  const result = G.analyzeGraphImpact(graph, ["p/source.ts"], nodes.map((x) => x.label))
  assert.equal(result.get("//p:test").graphDistance, 1) // package hint must not erase the concrete edge
  assert.equal(result.get("//q:test").graphDistance, 2)
  assert.equal(result.get("//z:test").graphDistance, -1)
  assert.equal(result.get("//z:test").conservativeSelection, true)
  const unit = "//q:test#test/Foo.test.ts"
  assert.deepEqual(G.parseUnitLabel(unit), { target: "//q:test", packagePath: "q", file: "q/test/Foo.test.ts" })
  const unitResult = G.analyzeGraphImpact(graph, ["q/test/Foo.test.ts"], [unit]).get(unit)
  assert.equal(unitResult.graphDistance, 0)
  assert.equal(unitResult.affectedInputRatio, 1)
  assert.equal(G.parseUnitLabel("//q:test"), undefined)
  assert.deepEqual(G.parseUnitLabel("//:test#//test/A.ts"), { target: "//:test", packagePath: ".", file: "test/A.ts" })
})
