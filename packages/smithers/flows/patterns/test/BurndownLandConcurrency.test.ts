import * as Effect from "effect/Effect"
import { describe, expect, it } from "vitest"
import * as Burndown from "../src/Burndown.ts"

const roundOf = (items: ReadonlyArray<Burndown.Item>) =>
  Effect.runPromise(
    Burndown.round({ input: undefined, round: 0, items }, {
      key: "land-width",
      concurrency: 1,
      landConcurrency: Number.MAX_SAFE_INTEGER,
      claim: () => Effect.void,
      work: () => Effect.succeed("done"),
      land: () => Effect.void,
      release: () => Effect.void
    })
  )

describe("Burndown.round landConcurrency", () => {
  it("accepts the largest safe integer with no items", async () => {
    expect(await roundOf([])).toEqual({ rows: [], launched: 0, deferred: 0 })
  })

  it("accepts the largest safe integer and lands the one item", async () => {
    expect(await roundOf([{ id: "a" }])).toEqual({
      rows: [{ id: "a", status: "landed", detail: "" }],
      launched: 1,
      deferred: 0
    })
  })
})
