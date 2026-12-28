import { Schema } from "effect"
import assert from "node:assert/strict"
import { test } from "node:test"
import {
  apply,
  assignments,
  briefsFor,
  canonicalUrl,
  next,
  normalize,
  Plan,
  rank,
  Report,
  Request,
  type Review,
  seed
} from "../src/tree.ts"

const root = "Smithers Factory"
const found = { fresh: 3, failed: 0 }
const blank = { fresh: 0, failed: 0 }
const review = (decision: Review["decision"], ...children: string[]): Review => ({
  decision,
  summary: "Notes",
  reason: "Reviewed",
  priority: 5,
  children: children.map((question) => ({ question, priority: 4 }))
})

test("direct passes can precede a split, deep leads can stay focused, and synthesis waits for siblings", () => {
  const first = apply(seed(root), 0, review("direct"), found)
  const split = apply(first.tree, 0, review("branch", "Competition", "Integrations", "COMPETITION", root), found)
  assert.equal(split.tree.leads[0]?.passes, 2)
  assert.equal(split.tree.leads.length, 3)
  assert.equal(next(split.tree)?.question, "Competition")
  const deep = apply(split.tree, 1, review("branch", "Warp.dev"), found)
  assert.equal(deep.tree.leads[3]?.parent, 1)
  const pruned = apply(deep.tree, 2, review("prune"), found)
  assert.equal(pruned.parent, null)
  assert.equal(next(pruned.tree)?.question, "Warp.dev")
  const direct = apply(pruned.tree, 3, review("direct"), found)
  assert.equal(next(direct.tree)?.question, "Warp.dev")
  const closed = apply(direct.tree, 3, review("finish"), found)
  assert.equal(closed.parent, 1)
  const competition = apply(closed.tree, 1, review("finish"))
  assert.equal(competition.parent, 0)
  const final = apply(competition.tree, 0, review("finish"))
  assert.equal(next(final.tree), undefined)
  assert.equal(final.tree.leads[0]?.passes, 2)
  assert.equal(final.tree.round, 6)
  assert.equal(final.tree.leads[2]?.status, "pruned")
  assert.equal(final.tree.leads[2]?.summary, "Notes")
})

test("failures do not count as evidence of exhaustion and novel findings reset the dry count", () => {
  const dry = apply(seed(root), 0, review("direct"), blank)
  const outage = apply(dry.tree, 0, review("direct"), { fresh: 0, failed: 30 })
  assert.equal(next(outage.tree)?.dry, 1)
  assert.equal(next(apply(outage.tree, 0, review("direct"), found).tree)?.dry, 0)
  const exhausted = apply(outage.tree, 0, review("branch", "Spurious"), blank)
  assert.equal(exhausted.tree.leads.length, 1)
  assert.equal(exhausted.tree.leads[0]?.status, "pruned")
  assert.equal(next(exhausted.tree), undefined)
  assert.equal(next(apply(seed(root), 0, review("branch", "Smithers   factory"), found).tree)?.status, "open")
})

test("an old lead overtakes a repeatedly prioritized sibling", () => {
  let { tree } = apply(seed(root), 0, {
    ...review("branch"),
    children: [
      { question: "Favored", priority: 5 },
      { question: "Waiting", priority: 1 }
    ]
  }, found)
  for (let i = 0; i < 5; i++) {
    assert.equal(next(tree)?.question, "Favored")
    tree = apply(tree, 1, review("direct"), found).tree
  }
  assert.equal(next(tree)?.question, "Waiting")
})

test("assignment limits and distinct research angles", () => {
  const briefs = Array.from({ length: 20 }, (_, i) => `Investigate ${i}`)
  for (const count of [50, 53, 100]) {
    const jobs = assignments(Plan.make({ briefs }), count)
    assert.equal(jobs.length, count)
    assert.equal(new Set(jobs.map((job) => JSON.stringify(job))).size, count)
  }
  assert.equal(assignments({ briefs: briefs.slice(0, 10) }, 100).length, 50)
  assert.throws(() => Plan.make({ briefs: [] }))
  assert.deepEqual([5, 7, 50, 53, 100].map((count) => briefsFor(count)), [
    { least: 1, most: 1 },
    { least: 2, most: 2 },
    { least: 10, most: 10 },
    { least: 10, most: 11 },
    { least: 10, most: 20 }
  ])
  for (const maxResearchers of [4, 100.1, 101]) assert.throws(() => Request.make({ topic: root, maxResearchers }))
})

test("rank is stable and evidence must have a usable citation and bounded scores", () => {
  const finding = { claim: "Fact", url: "https://example.com/a", evidence: "Support", relevance: 5, strength: 5 }
  assert.equal(rank(finding), 100)
  assert.equal(rank({ ...finding, strength: 1 }), 68)
  assert.equal(normalize(" FACT   "), "fact")
  assert.equal(canonicalUrl("https://example.com/a?b=2&utm_source=ads&a=1#fragment"), finding.url + "?a=1&b=2")
  const valid = Schema.is(Report)
  assert.ok(valid({ findings: [finding] }))
  for (
    const invalid of [{ claim: "" }, { strength: 6 }, { relevance: 1.1 }, { url: "file:///text" }, {
      url: "https://user@example.com"
    }]
  ) {
    assert.equal(valid({ findings: [{ ...finding, ...invalid }] }), false)
  }
})
