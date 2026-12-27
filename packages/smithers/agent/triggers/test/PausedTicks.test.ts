import * as TestDatabase from "@smthrs/database/test/TestDatabase"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Migrator from "effect/sql/Migrator"
import * as SqlClient from "effect/sql/SqlClient"
import { TestClock } from "effect/testing"
import { describe, expect, it } from "vitest"
import * as DueOccurrences from "../src/internal/DueOccurrences.ts"
import { migrations } from "../src/migrations/index.ts"
import * as Scheduler from "../src/Scheduler.ts"
import * as SqlTriggerStore from "../src/SqlTriggerStore.ts"
import * as TestTriggers from "../src/test/TestTriggers.ts"
import type { Trigger } from "../src/Trigger.ts"
import { TriggerError } from "../src/TriggerError.ts"
import * as TriggerStore from "../src/TriggerStore.ts"

const hour = 3_600_000
const hourly: Trigger = {
  id: "hourly",
  flowId: "flow",
  input: {},
  cron: "0 * * * *",
  timezone: "UTC",
  overlap: "skip",
  catchUp: "all",
  maxCatchUp: 10,
  enabled: true
}

const sql = SqlTriggerStore.layer.pipe(Layer.provide(TestDatabase.sqliteLayer))

describe.each([["memory", TestTriggers.layer], ["SQLite", sql]] as const)("%s resume cursor", (_, layer) => {
  it("preserves the original registration and only advances on re-enabling", async () => {
    await Effect.runPromise(
      Effect.gen(function*() {
        const store = yield* TriggerStore.TriggerStore
        yield* TestClock.setTime(hour / 2)
        const first = yield* store.register(hourly)
        expect(first.resumedAt).toBeUndefined()
        yield* TestClock.setTime(hour)
        const paused = yield* store.register({ ...hourly, enabled: false })
        expect(paused.resumedAt).toBeUndefined()
        yield* TestClock.setTime(5.5 * hour)
        const resumed = yield* store.register(hourly)
        expect(resumed.registeredAt).toBe(hour / 2)
        expect(resumed.lastFiredAt).toBeUndefined()
        expect(resumed.resumedAt).toBe(5.5 * hour)
        yield* TestClock.setTime(7 * hour)
        yield* store.register(hourly)
        const edited = Option.getOrThrow(yield* store.get(hourly.id))
        expect(edited.resumedAt).toBe(resumed.resumedAt)
        const due = yield* DueOccurrences.compute(edited, 7 * hour, undefined, 0)
        expect(due.occurrences).toEqual([6 * hour, 7 * hour])
        yield* store.register({ ...hourly, enabled: false })
        yield* TestClock.setTime(8 * hour)
        expect((yield* store.register(hourly)).resumedAt).toBe(8 * hour)
      }).pipe(Effect.provide(Layer.merge(layer, TestClock.layer())))
    )
  })

  it("skips paused boundaries when another trigger holds the shared tick watermark", async () => {
    const attempts: Array<number> = []
    await Effect.runPromise(
      Effect.gen(function*() {
        const store = yield* TriggerStore.TriggerStore
        yield* store.register({ ...hourly, id: "failing", catchUp: "one" })
        yield* TestClock.setTime(hour)
        yield* store.register({ ...hourly, enabled: false })
        // Reject every claim before it can reserve or start anything. The first
        // trigger therefore holds the watermark throughout the pause.
        const failing = TriggerStore.TriggerStore.of({
          ...store,
          claimFire: (fire) =>
            Effect.suspend(() => {
              if (fire.triggerId === hourly.id) attempts.push(fire.occurrence)
              return Effect.fail(new TriggerError({ code: "store", message: "injected claim failure" }))
            })
        })
        const tick = (since: number | undefined) =>
          Scheduler.tick({ since }).pipe(
            Effect.provideService(TriggerStore.TriggerStore, failing),
            Effect.provide(Scheduler.layerNoopRunner())
          )
        yield* TestClock.setTime(4 * hour)
        const paused = yield* tick(hour / 2)
        expect(paused.watermark).toBe(hour / 2)
        yield* TestClock.setTime(5.5 * hour)
        yield* store.register(hourly)
        const resumed = yield* tick(paused.watermark)
        expect(resumed.watermark).toBe(hour / 2)
        yield* TestClock.setTime(6 * hour)
        yield* tick(resumed.watermark)
      }).pipe(Effect.provide(Layer.merge(layer, TestClock.layer())))
    )
    expect(attempts).toEqual([6 * hour])
  })
})

it("does not let an earlier fire or cached observation undo a later resume", async () => {
  const trigger = { ...hourly, lastFiredAt: hour, registeredAt: 0, resumedAt: 5 * hour, revision: 3 }
  for (const observed of [undefined, hour, 4 * hour]) {
    const due = await Effect.runPromise(DueOccurrences.compute(trigger, 6 * hour, observed, 0))
    expect(due.occurrences).toEqual([6 * hour])
  }
  const current = await Effect.runPromise(DueOccurrences.compute(trigger, 6 * hour, 6 * hour, 0))
  expect(current.occurrences).toEqual([])
})

it.each(["none", "one", "all"] as const)("skips the boundary of resumption under %s", async (catchUp) => {
  const resumed = { ...hourly, catchUp, resumedAt: 5 * hour, revision: 2 }
  const due = await Effect.runPromise(DueOccurrences.compute(resumed, 5 * hour, undefined, hour))
  expect(due.occurrences).toEqual([])
})

it("upgrades existing SQLite rows without rewriting registration or last fire history", async () => {
  const { "0007_resumed_at": _resume, ...before } = migrations
  await Effect.runPromise(
    Effect.gen(function*() {
      const db = yield* SqlClient.SqlClient
      yield* Migrator.make({})({ loader: Migrator.fromRecord(before), table: "flows_trigger_migrations" })
      yield* db`INSERT INTO flows_triggers (
      trigger_id, flow_id, input_json, cron, overlap, catch_up, max_catch_up,
      enabled, revision, registered_at_ms, last_fired_at_ms
    ) VALUES ('hourly', 'flow', '{}', '0 * * * *', 'skip', 'all', 10, 0, 2, 0, ${hour})`
      const store = yield* SqlTriggerStore.make
      const prior = Option.getOrThrow(yield* store.get(hourly.id))
      expect(prior.resumedAt).toBeUndefined()
      yield* TestClock.setTime(5.5 * hour)
      yield* store.register(hourly)
      const reopened = yield* SqlTriggerStore.make
      const current = Option.getOrThrow(yield* reopened.get(hourly.id))
      expect(current).toMatchObject({ registeredAt: 0, lastFiredAt: hour, resumedAt: 5.5 * hour, revision: 3 })
      const due = yield* DueOccurrences.compute(current, 6 * hour, undefined, 0)
      expect(due.occurrences).toEqual([6 * hour])
    }).pipe(Effect.provide(Layer.merge(TestDatabase.sqliteLayer, TestClock.layer())))
  )
})
