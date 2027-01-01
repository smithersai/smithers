/**
 * The local read model keeps every check of a revision, so `inspect` pages all of them.
 */
import { describe, expect, it } from "vitest"
import { viewOf } from "../../src/api/LocalView.ts"
import type { Check, Page, Revision } from "../../src/api/Wire.ts"
import { execute, openStore, type Principal } from "../../src/factory/Commands.ts"
import { initialSettings } from "../../src/factory/Preferences.ts"
import { commitAt, foldAll, line, origin, unit, type World } from "../chain/harness.ts"
import { decisionOf, oidOf } from "../factory/fixtures.ts"
import { NOW } from "./fixtures.ts"

const reader: Principal = { id: "reader", scopes: ["read"] }
const CHECKS = 250

/** One job per unit, so the revision has one required check per unit. */
const wide: World = {
  units: () => Array.from({ length: CHECKS }, (_, i) => unit(`u${i}`)),
  workflows: () =>
    Array.from({ length: CHECKS }, (_, i) => ({
      origin: origin(`job-${i}`),
      condition: "yes" as const,
      conditionProof: null,
      units: [`u${i}`],
      equivalence: null,
      blocker: null
    }))
}

const inspectPage = (store: ReturnType<typeof openStore>, oid: string, input: object) => {
  const result = execute(store, reader, "inspect", { oid, ...input }, NOW, "r")
  if (!result.outcome.ok) throw new Error(result.outcome.error.message)
  return (result.outcome.value as Revision).checks as Page<Check>
}

describe("the local read model", () => {
  it("keeps every check, so inspect reaches each page and the last one is complete", () => {
    const state = foldAll(line(), [commitAt(0, { oid: oidOf("c0") })], wide)
    const oid = state.spine[0]!.oid
    const view = viewOf({
      state,
      decisions: new Map([[oid, { decision: decisionOf(oid), at: NOW, history: false }]]),
      measurements: [],
      settings: initialSettings(),
      attachedAt: NOW,
      detached: false,
      sync: { done: 1, total: 1, boundary: null, gap: 0 },
      blockers: [],
      updatedAt: NOW,
      now: NOW
    })
    const revision = view.revisions[0]!
    expect([revision.checks.items.length, revision.checks.next]).toEqual([CHECKS, null])

    const store = openStore(initialSettings(), view)
    const first = inspectPage(store, oid, {})
    const second = inspectPage(store, oid, { after: first.next })
    const last = inspectPage(store, oid, { after: second.next })
    expect([first.items.length, first.next, second.items.length, second.next, last.items.length, last.next])
      .toEqual([100, "o100", 100, "o200", 50, null])
    const seen = [...first.items, ...second.items, ...last.items].map((check) => check.id)
    expect(seen).toEqual(revision.checks.items.map((check) => check.id))
    expect(new Set(seen).size).toBe(CHECKS)

    const small = inspectPage(store, oid, { after: "o240", limit: 7 })
    expect([small.items.map((check) => check.id), small.next]).toEqual([
      revision.checks.items.slice(240, 247).map((check) => check.id),
      "o247"
    ])
  })
})
