import { expect, it } from "vitest"
import { capture, functionIdentity } from "../src/Identity.ts"

interface Vertex {
  edges: Array<Vertex>
}

function readNodes(this: { nodes: Array<Vertex> }) {
  return this.nodes
}

// Follow the reported path in the integer model. Its last edge must be the
// first return to a vertex on that path, whichever cycle capture found first.
const checkCyclePath = (graph: Array<Array<number>>, message: string) => {
  const path = /capture at \$\.nodes\[(\d+)\]((?:\.edges\[\d+\])+) is cyclic/.exec(message)
  expect(path, message).not.toBeNull()
  let vertex = Number(path![1])
  const seen = new Set<number>()
  for (const [, index] of path![2]!.matchAll(/\[(\d+)\]/g)) {
    expect(seen.has(vertex), message).toBe(false)
    seen.add(vertex)
    vertex = graph[vertex]![Number(index)]!
  }
  expect(seen.has(vertex), message).toBe(true)
}

it("admits exactly the acyclic directed graphs on three labeled vertices and preserves every edge", () => {
  const labels = [0, 1, 2]
  const digests = new Set<string>()
  const resumeDigests = new Set<string>()
  let admitted = 0

  // Each of the nine possible directed edges, including self-loops, has its own bit.
  for (let mask = 0; mask < 2 ** 9; mask++) {
    const graph = labels.map((from) => labels.filter((to) => (mask & (1 << (3 * from + to))) !== 0))
    // A walk of three edges visits four vertices, so one must repeat. Conversely
    // every cycle can be followed for three steps. All vertices are roots.
    const cyclic = graph.some((row) => row.some((a) => graph[a]!.some((b) => graph[b]!.length > 0)))
    const nodes: Array<Vertex> = labels.map(() => ({ edges: [] }))
    for (const [from, row] of graph.entries()) nodes[from]!.edges = row.map((to) => nodes[to]!)
    const context = JSON.stringify(graph)
    let operation: () => Array<Vertex>
    try {
      operation = capture({ nodes }, readNodes)
    } catch (error) {
      if (!(error instanceof TypeError)) throw error
      expect(cyclic, context).toBe(true)
      checkCyclePath(graph, error.message)
      continue
    }

    expect(cyclic, context).toBe(false)
    const copy = operation()
    // Resolve references by position. Deep equality alone cannot tell apart
    // two distinct leaves with empty edge lists, or detect a duplicated child.
    expect(copy, context).not.toBe(nodes)
    expect(Object.isFrozen(copy), context).toBe(true)
    expect(new Set(copy).size, context).toBe(3)
    expect(new Set(copy.map((node) => node.edges)).size, context).toBe(3)
    expect(copy.map((node) => node.edges.map((edge) => copy.indexOf(edge))), context).toEqual(graph)
    for (const node of copy) {
      expect(nodes, context).not.toContain(node)
      expect(Object.isFrozen(node) && Object.isFrozen(node.edges), context).toBe(true)
    }
    const identity = functionIdentity(operation)
    expect(functionIdentity(capture({ nodes: copy }, readNodes)), context).toEqual(identity)
    expect(identity.resumeDigest, context).toBeDefined()
    digests.add(identity.digest)
    resumeDigests.add(identity.resumeDigest!)
    admitted++
  }

  expect(admitted).toBe(25)
  expect(digests.size).toBe(admitted)
  expect(resumeDigests.size).toBe(admitted)
})
