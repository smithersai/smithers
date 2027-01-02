import { describe, expect, it } from "vitest"
import * as Pricing from "../src/Pricing.ts"

const first = "2026-01-01T00:00:00Z"
const second = "2026-07-01T00:00:00Z"

// One unit is a fifth of a nanodollar per token, or 1/5000 USD per million.
// This exercises rounding in both directions without any half-way ties.
const rates = (units: number) => ({
  input: 2 * units / 5_000,
  cacheRead: units / 5_000,
  cacheWrite: 3 * units / 5_000,
  cacheWrite1h: 7 * units / 5_000,
  output: 5 * units / 5_000
})

const card = (units: number, longContextFrom: number): Pricing.Price => ({
  provider: "provider",
  context: "test",
  ...rates(units),
  longContextFrom,
  longContext: rates(2 * units)
})

const schedule = (units: number): Pricing.Price => ({
  ...card(units, 3),
  nextFrom: first,
  next: {
    ...card(3 * units, 2),
    nextFrom: second,
    next: card(5 * units, 4)
  }
})

// Expected multipliers indexed by total prompt size 0..4 at each boundary.
const calendar = [
  [Date.parse(first) - 1, [1, 1, 1, 2, 2]],
  [Date.parse(first), [3, 3, 6, 6, 6]],
  [Date.parse(second) - 1, [3, 3, 6, 6, 6]],
  [Date.parse(second), [5, 5, 5, 5, 10]]
] as const

// Construct the prompt from disjoint token classes so the reference charge
// never has to recover the fresh count from the provider's inclusive counter.
function* prompts() {
  for (let fresh = 0; fresh <= 4; fresh++) {
    for (let read = 0; fresh + read <= 4; read++) {
      for (let write = 0; fresh + read + write <= 4; write++) {
        for (let output = 0; output <= 2; output++) {
          yield {
            usage: {
              inputTokens: fresh + read + write,
              cachedInputTokens: read,
              cacheWriteTokens: write,
              outputTokens: output
            },
            weight: 2 * fresh + read + 3 * write + 5 * output
          }
        }
      }
    }
  }
}

describe("Pricing across rate changes", () => {
  it.each(["gateway/provider:model-20251231", "gateway:provider/model-20251231"])(
    "applies the winning row's active tier to every token of %s",
    (id) => {
      const family = { model: schedule(501) }
      const bare = { "model-20251231": schedule(1_002) }
      const exact = { [id]: schedule(2_003) }
      const choices: ReadonlyArray<readonly [Pricing.Table, number | undefined]> = [
        [{}, undefined],
        [family, 501],
        [bare, 1_002],
        [{ ...family, ...bare }, 1_002],
        [exact, 2_003],
        [{ ...exact, ...family }, 2_003],
        [{ ...bare, ...exact }, 2_003],
        [{ ...bare, ...exact, ...family }, 2_003]
      ]
      let checked = 0
      for (const [table, units] of choices) {
        for (const [at, multipliers] of calendar) {
          for (const { usage, weight } of prompts()) {
            const multiplier = multipliers[usage.inputTokens]!
            const expected = units === undefined ? undefined : {
              costSource: "estimated",
              costUsd: Math.floor((weight * units * multiplier + 2) / 5) / 1e9
            }
            const context = JSON.stringify({ keys: Object.keys(table), at, usage })
            expect(Pricing.cost(usage, ` ${id} `, { table, at }), context).toStrictEqual(expected)
            checked++
          }
        }
      }
      // Eight tables, four instants, 35 prompt allocations and three output counts.
      expect(checked).toBe(3_360)
    }
  )

  it("stops at an undated successor even when a later card has a date", () => {
    const current = { ...card(501, 3), next: schedule(1_002) }
    const table = { model: current }
    expect(Pricing.lookup("provider:model-20251231", { table, at: Date.parse(second) })).toBe(current)
  })
})
