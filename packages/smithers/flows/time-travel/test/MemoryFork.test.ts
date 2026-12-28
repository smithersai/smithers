import { describe, expect, it } from "@effect/vitest"
import * as RunStore from "@smthrs/run-store/RunStore"
import * as Effect from "effect/Effect"
import * as Memory from "../src/MemoryTimeTravelStore.ts"
import { TimeTravelStore } from "../src/TimeTravelStore.ts"
import { makeRuns, row } from "./MemoryHarness.ts"

const frame = { lineageId: "main", seq: 0 }
const owner = { hostId: "host", pid: 1, nonce: "n" }
const records = [{ runId: "parent", seq: 0, eventId: "e", payload: null }]
const edge = { parentRunId: "root", parentSeq: 0, childRunId: "parent", kind: "fork", attached: false } as const

describe("memory fork eligibility", () => {
  const cases: ReadonlyArray<readonly [string, Memory.Options]> = [
    ["running parent", { runStatuses: new Map([["parent", "running"]]) }],
    ["owned parent", { runOwners: new Map([["parent", owner]]) }],
    ["running ancestor", { edges: [edge], runStatuses: new Map([["root", "running"]]) }],
    ["running row", { runs: makeRuns([row({ runId: "parent", status: "running" })]) }],
    ["owned row", { runs: makeRuns([row({ runId: "parent", owner })]) }],
    ["claimed row", { runs: makeRuns([row({ runId: "parent", claim: owner })]) }],
    ["claimed ancestor", {
      edges: [edge],
      runs: makeRuns([
        row({ runId: "parent" }),
        row({ runId: "root", parentRunId: "older" }),
        row({ runId: "older", claim: owner })
      ])
    }]
  ]

  for (const [label, options] of cases) {
    it.effect(`refuses a ${label} without consuming the reservation`, () =>
      Effect.gen(function*() {
        const store = Memory.make({ ...options, records })
        const id = yield* store.nextForkId("parent", frame)
        const before = store.state()
        const result = yield* Effect.result(store.createFork("parent", frame, id))
        expect(result).toMatchObject({ _tag: "Failure", failure: { code: "live_parent" } })
        expect(store.state()).toEqual(before)
      }))
  }

  it.effect("uses current rows over stale seeds and terminates mixed cycles", () =>
    Effect.gen(function*() {
      const runs = makeRuns([row({ runId: "parent" }), row({ runId: "root", parentRunId: "parent" })])
      const store = Memory.make({ records, runs, edges: [edge], runOwners: new Map([["parent", owner]]) })
      expect((yield* store.createFork("parent", frame)).runId).toBe("parent:fork:0:1")
      runs.reown("root", owner)
      expect((yield* Effect.flip(store.createFork("parent", frame))).code).toBe("live_parent")
    }))

  it.effect("refuses missing rows and propagates read failures before copying", () =>
    Effect.gen(function*() {
      for (const [runs, code] of [[makeRuns([]), "not_found"], [RunStore.makeNoop(), "unknown"]] as const) {
        const store = Memory.make({ records, runs })
        const before = store.state()
        const refusal = yield* Effect.flip(store.createFork("parent", frame))
        expect(refusal.code).toBe(code)
        expect(store.state()).toEqual(before)
      }
    }))

  it.effect("reopens a reclaimed reservation before reading an inaccessible parent", () =>
    Effect.gen(function*() {
      const runs = RunStore.makeNoop({ get: () => Effect.die("must not read") })
      const store = Memory.make({ records, runs })
      const id = yield* store.nextForkId("parent", frame)
      const [intent] = yield* store.abandonForkIntents(Number.MAX_SAFE_INTEGER)
      yield* store.forgetForkIntent(id, intent!.reclaimedAtMs!)
      const refusal = yield* Effect.flip(store.createFork("parent", frame, id))
      expect(refusal.code).toBe("fence_lost")
      const [reopened] = yield* store.abandonForkIntents(0)
      expect(reopened!.reclaimedAtMs).toBeGreaterThan(intent!.reclaimedAtMs!)
    }))

  it.effect("isolates reservations across independent builds of one layer", () =>
    Effect.gen(function*() {
      const layer = Memory.layer({ records })
      const reserve = Effect.gen(function*() {
        const store = yield* TimeTravelStore
        return [yield* store.nextForkId("parent", frame), yield* store.nextForkId("parent", frame)]
      }).pipe(Effect.provide(layer))
      const expected = ["parent:fork:0:1", "parent:fork:0:2"]
      expect(yield* reserve).toEqual(expected)
      expect(yield* reserve).toEqual(expected)
    }))
})
