import { describe, expect, it } from "vitest"
import {
  begin,
  DEFAULT_LIMITS,
  earliestStart,
  emptyState,
  finish,
  type Limits,
  releaseWrite,
  reserveWrites,
  type State
} from "../src/github/internal/rateBudget.ts"

const tick = 30_000
const hour = 3_600_000
const now = hour

// Check the whole timeline directly. Existing bookings, including future ones,
// must precede the new write. A write exactly one window old no longer counts.
const canAppend = (booked: ReadonlyArray<number>, at: number, limits: Limits) =>
  booked.every((start) => at - start >= limits.writeSpacingMs) &&
  booked.filter((start) => at - start < 60_000).length < limits.writesPerMinute &&
  booked.filter((start) => at - start < hour).length < limits.writesPerHour

function* histories(limits: Limits) {
  const times = [-120, -119, -2, -1, 0, 1].map((offset) => now + offset * tick)
  yield []
  for (const first of times) {
    yield [first]
    for (const second of times) {
      if (canAppend([first], second, limits)) yield [first, second]
    }
  }
}

// Scan each tick for the next legal request. Moving a write earlier can only
// free space sooner for subsequent requests. All constraints align to ticks.
// The pause and reset end by hour one, then even one write/hour suffices.
const scan = (
  history: ReadonlyArray<number>,
  limits: Limits,
  pausedUntil: number,
  remaining: number,
  resetAt: number,
  writes: number
) => {
  const booked = [...history]
  let sent = 0
  for (let at = now; at <= now + 4 * hour; at += tick) {
    if (at < pausedUntil) continue
    while (at >= resetAt || sent < remaining) {
      if (sent === writes) return at // The trailing read spends a unit but needs no write slot.
      if (!canAppend(booked, at, limits)) break
      booked.push(at)
      sent++
    }
  }
  throw new Error("No legal schedule within four hours")
}

function* schedules() {
  for (const writeSpacingMs of [0, tick, 2 * tick]) {
    for (const writesPerMinute of [1, 2]) {
      for (const writesPerHour of [1, 2, 3]) {
        const limits = { ...DEFAULT_LIMITS, writeSpacingMs, writesPerMinute, writesPerHour }
        for (const history of histories(limits)) yield { limits, writes: Object.freeze(history) }
      }
    }
  }
}

function* windows() {
  for (const pausedUntil of [now, now + 2 * tick]) {
    for (const reset of [0, 1, 3, 119, 120]) {
      for (const remaining of [0, 1, 2, 3, 4]) {
        yield { pausedUntil, core: Object.freeze({ limit: 4, remaining, resetAt: now + reset * tick }) }
      }
    }
  }
}

describe("GitHub write scheduling", () => {
  it("predicts the first feasible trailing read without spending budget or booking writes", () => {
    const counts = [0, 1, 2, 3]
    let checked = 0
    for (const { limits, writes } of schedules()) {
      for (const { core, pausedUntil } of windows()) {
        const state = Object.freeze({ ...emptyState, writes, pausedUntil, budgets: Object.freeze({ core }) })
        const expected = counts.map((n) => scan(writes, limits, pausedUntil, core.remaining, core.resetAt, n))
        const actual = counts.map((n) => earliestStart(state, now, n, "core", limits))
        expect(actual, JSON.stringify({ limits, writes, pausedUntil, core })).toEqual(expected)
        checked += counts.length
      }
    }
    expect(checked).toBe(60_800)
  })

  it("returns only one coincident booking and preserves the later reservation across both window edges", () => {
    const limits = { ...DEFAULT_LIMITS, writeSpacingMs: 0, writesPerMinute: 2, writesPerHour: 3 }
    const batch = reserveWrites(emptyState, now, 3, limits)
    const kept = releaseWrite(batch.state, now)
    expect(batch.state.writes).toEqual([now, now, now + 60_000])
    expect(kept.writes).toEqual([now, now + 60_000])

    const replacement = reserveWrites(kept, now + 59_999, 2, limits)
    expect(replacement.slots).toEqual([now + 60_000, now + hour])
    const before = reserveWrites(replacement.state, now + hour - 1, 0, limits)
    expect(before.state.writes).toEqual([now, now + 60_000, now + 60_000, now + hour])
    const atReset = reserveWrites(before.state, now + hour, 1, limits)
    expect(atReset.state.writes).toEqual([now + 60_000, now + 60_000, now + hour, now + hour + 60_000])
  })
})

const start = (state: State, resource: string) => {
  const result = begin(state, now, resource)
  if (!result.admitted) throw new Error(`Unexpected refusal on ${resource}: ${result.reason}`)
  return result.state
}

const report = (remaining: number, resetAt: number) => {
  const values: Record<string, string> = {
    "x-ratelimit-limit": "4",
    "x-ratelimit-remaining": String(remaining),
    "x-ratelimit-reset": String(resetAt / 1000)
  }
  return (name: string) => values[name]
}

// Four starts distinguish an unknown budget from every reported count (0–3).
const startsBeforeReset = (state: State, resource: string, resetAt: number) => {
  let current = state
  for (let count = 0; count < 4; count++) {
    const next = begin(current, resetAt - 1, resource)
    if (!next.admitted) return count
    current = next.state
  }
  return 4
}

describe("GitHub primary budget reconciliation", () => {
  it("accounts for every interleaving of two core and two search completions in one window", () => {
    const resources = ["core", "search"]
    const resetAt = now + 60_000
    const initial = [...resources, ...resources].reduce(start, emptyState)
    type Completion = {
      resource: string
      remaining: number | undefined
    }
    let traces = 0

    // Recompute from the entire response log, independent of the previous budget.
    // No response releases a reservation but supplies no new confirmed count.
    const visit = (state: State, log: ReadonlyArray<Completion>) => {
      if (log.length === 4) traces++
      for (const resource of resources) {
        const done = log.filter((entry) => entry.resource === resource)
        const pending = 2 - done.length
        const reports = done.flatMap(({ remaining }) => remaining === undefined ? [] : [remaining])
        const available = reports.length === 0 ? undefined : Math.max(0, Math.min(...reports) - pending)
        const actual = {
          pending: state.inFlight[resource],
          available: state.budgets[resource]?.remaining,
          starts: startsBeforeReset(state, resource, resetAt)
        }
        expect(actual, JSON.stringify({ log, resource })).toEqual({ pending, available, starts: available ?? 4 })

        if (pending === 0) continue
        for (const remaining of [undefined, 0, 1, 2, 3]) {
          const headers = remaining === undefined ? undefined : report(remaining, resetAt)
          const next = finish(state, now, { resource, limited: false, headers }, DEFAULT_LIMITS)
          visit(next.state, [...log, { resource, remaining }])
        }
      }
    }

    visit(initial, [])
    expect(traces).toBe(3_750) // Six resource orders, five outcomes per request.
  })

  it("distinguishes windows with identical capped resets and ignores a late exhausted response", () => {
    const limits = { ...DEFAULT_LIMITS, maxPauseMs: 5_000 }
    const initial = ["core", "core", "core"].reduce(start, emptyState)
    const older = { resource: "core", limited: false, headers: report(0, now + 60_000) }
    const newer = { resource: "core", limited: false, headers: report(2, now + 120_000) }
    const spent = finish(initial, now, older, limits).state
    expect(begin(spent, now, "core")).toEqual({ admitted: false, reason: "budget", until: now + 5_000 })

    // One of the two newly confirmed units is still reserved for the third request.
    const refreshed = finish(spent, now, newer, limits).state
    expect(earliestStart(refreshed, now, 0, "core", limits)).toBe(now)
    expect(earliestStart(refreshed, now, 1, "core", limits)).toBe(now + 5_000)
    const late = finish(refreshed, now + 1, older, limits).state
    expect(begin(late, now + 4_999, "core").admitted).toBe(true)
    expect(late.inFlight["core"]).toBe(0)
  })
})
