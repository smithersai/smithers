import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { expect, it } from "vitest"
import * as DueOccurrences from "../src/internal/DueOccurrences.ts"
import * as TickTiming from "../src/internal/TickTiming.ts"
import type { Registered } from "../src/TriggerStore.ts"

const minute = 60_000
const hourly: Registered = {
  id: "next",
  flowId: "flow",
  input: {},
  cron: "0 * * * *",
  timezone: "UTC",
  overlap: "skip",
  catchUp: "none",
  maxCatchUp: 0,
  enabled: true,
  revision: 1
}

it("keeps the next boundary fresh across a long start and a poll, unless explicitly limited", async () => {
  const before = 59 * minute
  const ended = before + 12 * minute
  const due = async (limit?: Duration.Duration) => {
    const timing = TickTiming.forLayer(Duration.minutes(1), Duration.minutes(15), limit)
    const next = ended + timing.pollMillis
    return (await Effect.runPromise(
      DueOccurrences.compute(hourly, next, before, Duration.toMillis(timing.staleAfter))
    )).occurrences
  }
  expect(await due()).toEqual([60 * minute])
  expect(await due(Duration.minutes(6))).toEqual([])
})

it("preserves the usual five-minute allowance even with a shorter start timeout", () => {
  for (const timeout of [TickTiming.defaultStartTimeout, Duration.seconds(2)]) {
    const timing = TickTiming.forLayer(Duration.minutes(1), timeout)
    expect(Duration.toMillis(timing.staleAfter)).toBe(6 * minute)
  }
})

it.each([0.1, 60_000.5, 90_000])("rounds %s ms up to a valid durable wake time", (millis) => {
  const timing = TickTiming.forLayer(Duration.millis(millis), TickTiming.defaultStartTimeout)
  const ended = 123
  expect(Schema.decodeUnknownSync(Schema.Int)(ended + timing.pollMillis)).toBe(ended + Math.ceil(millis))
  expect(Duration.toMillis(timing.staleAfter)).toBe(5 * minute + Math.ceil(millis))
})
