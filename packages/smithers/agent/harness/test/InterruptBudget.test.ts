import { describe, expect, it } from "vitest"
import { interruptBudget } from "../src/QuickJSLifecycle.ts"

const actions = ["limited", "unlimited", "compute", "host", "poll"] as const
type Action = typeof actions[number]

// A frame is a list of poll times in units of active work. Host calls disappear
// from that timeline. Compare the indexes of the first late and first excess
// polls, including the final probe, without maintaining a deadline or a latch.
const expected = (history: ReadonlyArray<Action>) => {
  const start = Math.max(history.lastIndexOf("limited"), history.lastIndexOf("unlimited"))
  if (start < 0) return undefined
  const limited = history[start] === "limited"
  const frame = [...history.slice(start + 1), "poll"]
  const times = frame.flatMap((action, index) =>
    action === "poll" ? [frame.slice(0, index).filter((part) => part === "compute").length] : []
  )
  const late = times.findIndex((time) => time >= (limited ? 2 : 3))
  const excess = limited && times.length > 1 ? 1 : Infinity
  if (late >= 0 && late <= excess) return "time"
  return excess === Infinity ? undefined : "steps"
}

const replay = (history: ReadonlyArray<Action>) => {
  let now = 100
  const budget = interruptBudget(() => now)
  for (const action of history) {
    switch (action) {
      case "limited":
        budget.arm(2, 1)
        break
      case "unlimited":
        budget.arm(3, undefined)
        break
      case "compute":
        now++
        break
      case "host":
        now += 5
        budget.pause(5)
        break
      case "poll":
        budget.poll()
        break
    }
  }
  return budget.poll()
}

describe("QuickJS interrupt budget", () => {
  it("reports the first exhausted limit since the last arm across all histories through six actions", () => {
    const check = (history: ReadonlyArray<Action>, remaining: number): void => {
      if (remaining === 0) {
        expect(replay(history), [...history, "poll"].join(" → ")).toBe(expected(history))
        return
      }
      for (const action of actions) check([...history, action], remaining - 1)
    }
    // Visit short histories first so failures show a minimal counterexample.
    for (let length = 0; length <= 6; length++) check([], length)
  })

  it("charges shared clock time only to the frame that was computing during a host call", () => {
    let now = 20
    const caller = interruptBudget(() => now)
    const child = interruptBudget(() => now)
    caller.arm(10, 1)
    child.arm(10, 1)
    now += 9
    expect(caller.poll()).toBeUndefined()
    expect(child.poll()).toBeUndefined()
    now++
    caller.pause(1)
    // The child's second poll is both late and over quota. Time wins a tie.
    expect(child.poll()).toBe("time")
    expect(caller.poll()).toBe("steps")
    caller.arm(1, undefined)
    expect(caller.poll()).toBeUndefined()
    expect(child.poll()).toBe("time")
    now++
    expect(caller.poll()).toBe("time")
  })
})
