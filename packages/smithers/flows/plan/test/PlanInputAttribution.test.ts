import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import type * as Plan from "../src/Plan.ts"
import * as PlanDiff from "../src/PlanDiff.ts"
import { compile, draft } from "../src/test/PlanFixtures.ts"
import { withCrypto } from "./Crypto.ts"

const build = (id: string, body: string, upstream = "same", field = "title") =>
  withCrypto(compile([
    draft(id, { body: upstream }),
    draft("report", {
      body,
      inputs: [
        { _tag: "Ref", from: id, path: [field] },
        { _tag: "Pending", from: id },
        { _tag: "Literal", value: 17 }
      ]
    })
  ]))

describe("PlanDiff input attribution", () => {
  it.effect("does not blame renamed dependencies for a body change", () =>
    Effect.gen(function*() {
      const before = yield* build("read", "v1")
      const after = yield* build("fetch", "v2")
      expect(PlanDiff.diff(before, after)).toMatchObject({
        unchanged: ["fetch"],
        rekeyed: [{ id: "report", changed: ["body"] }]
      })
    }))

  it.effect("distinguishes a projection change from an upstream key change", () =>
    Effect.gen(function*() {
      const before = yield* build("read", "v1")
      const projected = yield* build("fetch", "v1", "same", "author")
      const changed = yield* build("fetch", "v1", "different")
      expect(PlanDiff.diff(before, projected).rekeyed).toMatchObject([{ id: "report", changed: ["input[0]"] }])
      expect(PlanDiff.diff(before, changed).rekeyed).toMatchObject([{
        id: "report",
        changed: ["input[0]", "input[1]"]
      }])
    }))

  it.effect("retains the declaration when partial plans lack the upstream nodes", () =>
    Effect.gen(function*() {
      const onlyReport = (plan: Plan.Plan): Plan.Plan => ({
        ...plan,
        nodes: plan.nodes.filter((node) => node.id === "report")
      })
      const before = onlyReport(yield* build("read", "v1"))
      const after = onlyReport(yield* build("fetch", "v2"))
      expect(PlanDiff.diff(before, after).rekeyed).toMatchObject([
        { id: "report", changed: ["body", "input[0]", "input[1]"] }
      ])
    }))
})
