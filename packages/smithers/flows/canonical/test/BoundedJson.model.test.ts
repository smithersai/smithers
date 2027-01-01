import { expect, it } from "vitest"
import * as BoundedJson from "../src/BoundedJson.ts"

// Enumerate ordered forests by partitioning the node budget between the first tree and the rest.
// Each recursive call constructs fresh containers, so identical subtrees are never shared references.
function* forests(nodes: number): Generator<Array<BoundedJson.Json>> {
  if (nodes === 0) yield []
  for (let size = 1; size <= nodes; size++) {
    for (const head of trees(size)) {
      for (const tail of forests(nodes - size)) yield [head, ...tail]
    }
  }
}

function* trees(nodes: number): Generator<BoundedJson.Json> {
  if (nodes === 1) {
    yield 0
    yield "é\n"
  }
  for (const children of forests(nodes - 1)) {
    yield children
    yield Object.fromEntries(children.map((child, index) => [`k${index}`, child]))
  }
}

// The widest container determines the plain per-container limit. The whole tree has
// exactly one edge per non-root node, independently of how those edges are distributed.
const width = (tree: BoundedJson.Json): number => {
  if (tree === null || typeof tree !== "object") return 0
  const children = Object.values(tree)
  return Math.max(children.length, ...children.map(width))
}

it("checks cumulative and per-container member limits on every tree through four nodes", () => {
  const seen = new Set<string>()
  for (let nodes = 1; nodes <= 4; nodes++) {
    for (const tree of trees(nodes)) {
      const encoded = JSON.stringify(tree)
      seen.add(encoded)
      const widest = width(tree)
      const edges = nodes - 1
      const limits = {
        maxNodes: nodes,
        maxDepth: nodes,
        maxBytes: new TextEncoder().encode(encoded).length,
        maxKeyBytes: 4,
        maxStringBytes: 6
      }
      for (let maxMembers = 0; maxMembers <= nodes; maxMembers++) {
        // The strict cumulative budget is the one in CanonicalSpec.admitStrict_members.
        const strict = BoundedJson.admitStrict(tree, { ...limits, maxMembers })
        expect(strict, `${encoded} strict members=${maxMembers}`).toMatchObject(
          maxMembers >= edges
            ? { ok: true, value: tree }
            : { ok: false, complaint: `exceeds the ${maxMembers}-member limit` }
        )
        for (let maxTotalMembers = 0; maxTotalMembers <= nodes; maxTotalMembers++) {
          const plain = BoundedJson.admit(tree, { ...limits, maxMembers, maxTotalMembers })
          expect(plain, `${encoded} width=${maxMembers} total=${maxTotalMembers}`).toMatchObject(
            maxMembers >= widest && maxTotalMembers >= edges
              ? { ok: true, value: tree, bytes: limits.maxBytes }
              : { ok: false, code: "members" }
          )
        }
      }
    }
  }
  // Two scalar leaves and one array or record for each ordered forest of children.
  expect(seen.size).toBe(4 + 8 + 48 + 352)
})
