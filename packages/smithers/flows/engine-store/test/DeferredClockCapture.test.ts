import { expect, it } from "@effect/vitest"
import * as TestDatabase from "@smthrs/database/test/TestDatabase"
import { Journal, JournalEvent, Migrations, SqlConsensus, SqlJournal } from "@smthrs/journal"
import { Effect, Layer } from "effect"
import * as Fold from "../src/DeferredClockFold.ts"
import { EventTypes } from "../src/EventTypes.ts"

const stores = Layer.provideMerge(
  SqlJournal.layer({ capacity: 16, overflow: "reject" }),
  Layer.provideMerge(Migrations.layer, TestDatabase.layer)
)

const runId = "clock-capture" as JournalEvent.RunId
const clock = { flowName: "Capture", executionId: runId, clockName: "alarm", deferredName: "wake", dueAtMs: 10 }

const compact = Effect.gen(function*() {
  const journal = yield* Journal.Journal
  const consensus = yield* SqlConsensus.make
  const owner = { hostId: "fold-host", pid: 7, nonce: "fold-owner" }
  yield* consensus.claim(runId, owner, 0)
  yield* consensus.activate(runId, owner, 0, 0)
  const emit = (eventType: string, payload: unknown) =>
    journal.emitDurable(
      new JournalEvent.Input({ runId, sourceId: "fold-test" as JournalEvent.SourceId, eventType, payload }),
      owner
    )
  const before = yield* emit("fold.test.marker", {})
  const floor = yield* emit(EventTypes.clockScheduled, clock)
  const state = yield* Fold.checkpointState(runId, floor.seq)
  yield* journal.checkpoint({ runId, seq: floor.seq, state }, owner)
  expect((yield* journal.compact({ runId }, owner)).deleted).toBe(1)
  const after = yield* emit(EventTypes.clockCompleted, { ...clock, completedAtMs: 12 })
  return { before: before.seq, floor: floor.seq, after: after.seq }
})

for (const operation of ["capture", "checkpointState"] as const) {
  it.effect(`${operation} refuses a sequence below the compaction floor`, () =>
    Effect.gen(function*() {
      const { before, floor } = yield* compact
      const result = operation === "capture"
        ? yield* Effect.result(Fold.capture(runId, before))
        : yield* Effect.result(Fold.checkpointState(runId, before))
      expect(result._tag).toBe("Failure")
      if (result._tag === "Failure") {
        expect(result.failure).toBeInstanceOf(Journal.JournalError)
        expect(result.failure).toMatchObject({ code: "compacted", checkpointSeq: floor })
      }
    }).pipe(Effect.provide(stores)))
}

it.effect("captures the clock at the floor and includes its completion only at the later sequence", () =>
  Effect.gen(function*() {
    const { floor, after } = yield* compact
    expect(yield* Fold.capture(runId, floor)).toEqual({ clocks: [{ ...clock, completedAtMs: null }], deferreds: [] })
    expect(yield* Fold.checkpointState(runId, after, { engine: "state" })).toEqual({
      engine: "state",
      [Fold.checkpointKey]: { clocks: [{ ...clock, completedAtMs: 12 }], deferreds: [] }
    })
  }).pipe(Effect.provide(stores)))
