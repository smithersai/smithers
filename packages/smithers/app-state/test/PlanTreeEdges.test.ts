import { describe, expect, it } from "vitest"
import * as PlanTree from "../src/PlanTree.ts"

const makeNode = (id: string, parent: string | null, order = 0): PlanTree.PlanNodeState => ({
  id,
  parent,
  title: id,
  milestone: "M1",
  status: "pending",
  sources: [],
  assumptions: [],
  dodFast: "fast",
  artifactIds: [],
  order
})

describe("PlanTree edge cases", () => {
  it("walk returns null when a parent pointer dangles or fuel is exhausted", () => {
    const dangling: PlanTree.PlanTree = {
      revision: 1,
      nodes: {
        orphan: makeNode("orphan", "missing-parent")
      }
    }
    expect(PlanTree.walk(dangling, "target", 5, "orphan")).toBeNull()
    expect(PlanTree.walk(dangling, "target", 0, "orphan")).toBeNull()
  })

  it("MovePlanNode refuses moving under a node whose ancestor chain is unrooted", () => {
    const unrooted: PlanTree.PlanTree = {
      revision: 1,
      nodes: {
        a: makeNode("a", null),
        orphan: makeNode("orphan", "ghost")
      }
    }
    const decision = PlanTree.decidePlan(unrooted, {
      _tag: "MovePlanNode",
      id: "a",
      newParent: "orphan",
      order: 0,
      expectedRevision: null
    })
    expect(decision).toEqual({ _tag: "Refused", reason: "unrooted" })
  })

  it("evolvePlan preserves nodes when an update event names an absent node", () => {
    const base: PlanTree.PlanTree = { revision: 0, nodes: {} }
    const next = PlanTree.evolvePlan(base, {
      _tag: "NodeStatusSet",
      id: "absent",
      status: "done"
    })
    expect(next.revision).toBe(1)
    expect(next.nodes).toBe(base.nodes)
  })

  it("childrenOf breaks equal order and id ties deterministically", () => {
    const synthetic: PlanTree.PlanTree = {
      revision: 1,
      nodes: {
        first: makeNode("same", null, 0),
        second: makeNode("same", null, 0)
      }
    }
    expect(PlanTree.childrenOf(synthetic, null)).toEqual(["same", "same"])
  })
})
