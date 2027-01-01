import { expect, it } from "@effect/vitest"
import type { LineageEdge } from "../src/Frame.ts"
import { descendants } from "../src/internal/LineageTree.ts"

const edge = (parentRunId: string, parentSeq: number, childRunId: string, attached = true): LineageEdge => ({
  parentRunId,
  parentSeq,
  childRunId,
  attached,
  kind: attached ? "child" : "fork"
})

// With only two non-root vertices every reachable parent has a simple path
// of length at most two. Only the final edge of a path may be detached.
const model = (edges: ReadonlyArray<LineageEdge>, seq: number) => {
  const first = edges.filter((e) => e.parentRunId === "root" && e.parentSeq > seq && e.childRunId !== "root")
  const extend = (paths: ReadonlyArray<LineageEdge>) =>
    edges.filter((e) =>
      e.childRunId !== "root" && paths.some((p) => p.attached && p.childRunId === e.parentRunId)
    )
  const second = extend(first)
  const reached = [...first, ...second, ...extend(second)]
  const ids = (attached: boolean) => new Set(reached.filter((e) => e.attached === attached).map((e) => e.childRunId))
  return { attached: ids(true), detached: ids(false) }
}

it("matches path reachability and reports each child once per attachment status across all edge subsets", () => {
  const candidates = [
    edge("root", 1, "a"),
    edge("root", 2, "a"),
    edge("root", 1, "b", false),
    edge("root", 2, "b"),
    edge("a", 0, "b"),
    edge("b", 0, "a"),
    edge("a", 0, "b", false),
    edge("b", 0, "a", false),
    edge("a", 0, "root"),
    edge("b", 0, "root", false)
  ]
  for (let mask = 0; mask < 2 ** candidates.length; mask++) {
    const edges = candidates.filter((_, index) => (mask & (1 << index)) !== 0)
    for (const seq of [0, 1, 2]) {
      const expected = model(edges, seq)
      const actual = descendants(edges, "root", { lineageId: "l", seq })
      const ids = (items: ReadonlyArray<LineageEdge>) => items.map((e) => e.childRunId).sort()
      expect({
        attached: ids(actual.attached),
        detached: ids(actual.detached),
        attachedRunIds: actual.attachedRunIds
      }, `mask=${mask}, seq=${seq}`).toEqual({
        attached: [...expected.attached].sort(),
        detached: [...expected.detached].sort(),
        attachedRunIds: expected.attached
      })
    }
  }
})
