import { describe, expect, it } from "@effect/vitest"
import * as Dialect from "@smthrs/database/Dialect"
import * as TestDatabase from "@smthrs/database/test/TestDatabase"
import * as Plan from "@smthrs/plan/Plan"
import { compile, draft } from "@smthrs/plan/test/PlanFixtures"
import { Effect, Layer, Option } from "effect"
import * as SqlClient from "effect/sql/SqlClient"
import * as Migrations from "../src/Migrations.ts"
import * as PlanStore from "../src/PlanStore.ts"
import { withCrypto } from "./Crypto.ts"

const stores = Layer.provideMerge(PlanStore.layer, Layer.provideMerge(Migrations.layer, TestDatabase.layer))

const pairs = [
  { from_node: "a", to_node: "b" },
  { from_node: "a", to_node: "c" },
  { from_node: "b", to_node: "c" }
]

// Two material inputs from a producer still represent one dependency.
const drafts = (group: string, edges: ReadonlyArray<(typeof pairs)[number]>) =>
  [...group].map((id) =>
    draft(id, {
      inputs: edges.filter((edge) => edge.to_node === id).flatMap(({ from_node: from }) => [
        { _tag: "Ref" as const, from, path: [] },
        { _tag: "Pending" as const, from }
      ])
    })
  )

const readEdges = (sql: SqlClient.SqlClient, planId: string) =>
  sql`SELECT from_node, to_node FROM flows_plan_edges WHERE plan_id = ${planId} ORDER BY from_node, to_node`

describe("PlanStore graph persistence", () => {
  // Every contiguous partition of abc, with and without an empty generation zero.
  const partitions = [["abc"], ["a", "bc"], ["ab", "c"], ["a", "b", "c"]]
  for (const groups of [...partitions, ...partitions.map((groups) => ["", ...groups])]) {
    const partition = groups.map((group) => group || "∅").join(" | ")
    it.effect(`persists all eight forward graphs at every prefix of ${partition}`, () =>
      withCrypto(
        Effect.gen(function*() {
          const store = yield* PlanStore.PlanStore
          const sql = yield* SqlClient.SqlClient
          for (let mask = 0; mask < 8; mask++) {
            const planId = `graph-${mask}`
            const edges = pairs.filter((_, bit) => (mask & (1 << bit)) !== 0)
            let plan = yield* compile(drafts(groups[0]!, edges), planId)
            expect(yield* store.record(plan, 0)).toEqual({ _tag: "Recorded" })
            const rows: Array<{ node_id: string; generation: number; ordinal: number }> = []
            for (const [generation, group] of groups.entries()) {
              if (generation > 0) {
                plan = yield* Plan.append(plan, drafts(group, edges))
                yield* store.append(plan)
              }
              for (const node_id of group) rows.push({ node_id, generation, ordinal: rows.length })

              // Model both projections from the input graph. A verifying get alone
              // never reads the SQL edge index or the generation on a node row.
              const label = `${planId} generation ${generation}`
              const nodes = yield* sql`
                SELECT node_id, generation, ordinal FROM flows_plan_nodes WHERE plan_id = ${planId} ORDER BY ordinal
              `
              expect(nodes, label).toEqual(rows)
              expect(yield* readEdges(sql, planId), label).toEqual(
                edges.filter((edge) => rows.some((row) => row.node_id === edge.to_node))
              )
              expect(Option.getOrThrow(yield* store.get(planId)), label).toEqual(plan)
            }
          }
        }).pipe(Effect.provide(stores))
      ))
  }

  it.effect("indexes an inferred dependency on a later ordinal alongside a material dependency", () =>
    withCrypto(
      Effect.gen(function*() {
        const store = yield* PlanStore.PlanStore
        const sql = yield* SqlClient.SqlClient
        const base = yield* compile([draft("root")])
        yield* store.record(base, 0)
        const grown = yield* Plan.append(base, [
          draft("reader", { reads: ["out"], inputs: [{ _tag: "Pending", from: "root" }] }),
          draft("producer", { writes: ["out"] })
        ])
        yield* store.append(grown)
        const read = Option.getOrThrow(yield* store.get(base.planId))
        expect(read.nodes.map((node) => [node.id, node.dependsOn])).toEqual([
          ["root", []],
          ["reader", ["root", "producer"]],
          ["producer", []]
        ])
        expect(yield* readEdges(sql, base.planId)).toEqual([
          { from_node: "producer", to_node: "reader" },
          { from_node: "root", to_node: "reader" }
        ])
      }).pipe(Effect.provide(stores))
    ))

  it.effect("rolls back generation zero on the last edge and accepts the same graph on retry", () =>
    withCrypto(
      Effect.gen(function*() {
        const store = yield* PlanStore.PlanStore
        const sql = yield* SqlClient.SqlClient
        const plan = yield* compile(drafts("abc", pairs))
        yield* Dialect.trigger(sql, {
          name: "refuse_last_edge",
          table: "flows_plan_edges",
          event: "BEFORE INSERT",
          when: "NEW.from_node = 'b' AND NEW.to_node = 'c'",
          reject: "storage constraint"
        })

        expect((yield* Effect.flip(store.record(plan, 0))).code).toBe("constraint")
        expect(yield* store.get(plan.planId)).toEqual(Option.none())
        expect(yield* sql`SELECT node_id FROM flows_plan_nodes`).toEqual([])
        expect(yield* readEdges(sql, plan.planId)).toEqual([])

        yield* TestDatabase.dropTrigger(sql, "refuse_last_edge")
        expect(yield* store.record(plan, 1)).toEqual({ _tag: "Recorded" })
        expect(Option.getOrThrow(yield* store.get(plan.planId))).toEqual(plan)
        expect(yield* readEdges(sql, plan.planId)).toEqual(pairs)
      }).pipe(Effect.provide(stores))
    ))
})
