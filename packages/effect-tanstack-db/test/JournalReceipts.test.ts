import { deepStrictEqual } from "node:assert"
import { describe, expect, test } from "vitest"
import { applications } from "../src/internal/journalReceipts.ts"

const cursors = [0, 2, 9, Number.MAX_SAFE_INTEGER]
type Step = "immediate" | "deferred" | { index: number; result: "resolve" | "reject" }

// Observe in source order. Between observations any outstanding receipt may settle, in either direction.
function* schedules(issued = 0, pending: number[] = [], steps: Step[] = []): Generator<Step[]> {
  if (issued === cursors.length && pending.length === 0) yield steps
  if (issued < cursors.length) {
    yield* schedules(issued + 1, pending, [...steps, "immediate"])
    yield* schedules(issued + 1, [...pending, issued], [...steps, "deferred"])
  }
  for (const index of pending) {
    const rest = pending.filter((other) => other !== index)
    yield* schedules(issued, rest, [...steps, { index, result: "resolve" }])
    yield* schedules(issued, rest, [...steps, { index, result: "reject" }])
  }
}

const receipt = () => {
  let resolve!: () => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<void>((success, failure) => {
    resolve = success
    reject = failure
  })
  return { promise, resolve, reject }
}

describe("journal installation receipts", () => {
  test("each drain waits for its own prefix and the first failure freezes publication", async () => {
    const checked = new Set<string>()
    for (const steps of schedules()) {
      const trace = JSON.stringify(steps)
      const events: unknown[] = []
      const journal = applications((cursor) => events.push(cursor), (error) => events.push(error))
      const pending = new Map<number, ReturnType<typeof receipt>>()
      const drained: boolean[] = []
      let stopped: { prefix: number; error: string } | undefined
      // The first unresolved position bounds the entire settled prefix, independent of promise chaining.
      const prefix = () => Math.min(drained.length, ...pending.keys())
      for (const step of steps) {
        if (typeof step === "string") {
          const index = drained.length
          if (step === "immediate") {
            journal.observe(cursors[index]!, true)
          } else {
            const gate = receipt()
            pending.set(index, gate)
            journal.observe(cursors[index]!, gate.promise)
          }
          drained.push(false)
          void journal.drain().then(() => {
            drained[index] = true
          })
        } else {
          const gate = pending.get(step.index)!
          if (step.result === "reject") {
            const error = `refused ${step.index}`
            stopped ??= { prefix: prefix(), error }
            gate.reject(error)
          } else {
            gate.resolve()
          }
          pending.delete(step.index)
        }
        // From a promise job, Node runs nextTick after the current microtask queue drains.
        await Promise.resolve()
        await new Promise<void>((resolve) => process.nextTick(resolve))
        const settled = prefix()
        const visible = stopped ? [...cursors.slice(0, stopped.prefix), stopped.error] : cursors.slice(0, settled)
        deepStrictEqual(
          { events, drained },
          { events: visible, drained: drained.map((_, index) => index < settled) },
          trace
        )
      }
      checked.add(trace)
    }
    // With k deferred receipts, pair k observations with their settlements among 4+k events.
    // Each pair has two outcomes, giving (4+k)! / (k! (4-k)!) distinct schedules.
    expect(checked.size).toBe(1 + 20 + 180 + 840 + 1680)
  })

  test("an installation callback can queue another batch before its own drain completes", async () => {
    const installed: number[] = []
    const errors: unknown[] = []
    const next = receipt()
    const journal = applications((cursor) => {
      installed.push(cursor)
      if (cursor === 0) journal.observe(7, next.promise)
    }, (error) => errors.push(error))

    journal.observe(0, Promise.resolve())
    await journal.drain()
    journal.observe(7, true)
    expect(installed).toEqual([0])
    next.resolve()
    await journal.drain()
    expect(installed).toEqual([0, 7, 7])
    journal.observe(8, true)
    expect(installed).toEqual([0, 7, 7, 8])
    expect(errors).toEqual([])
  })

  test("a callback that throws while publishing a queued cursor stops the rest of the batch", async () => {
    const attempted: number[] = []
    const errors: unknown[] = []
    const defect = new Error("could not publish")
    const journal = applications((cursor) => {
      attempted.push(cursor)
      if (cursor === 2) throw defect
    }, (error) => errors.push(error))

    journal.observe(0, Promise.resolve())
    journal.observe(2, true)
    journal.observe(3, Promise.resolve())
    await journal.drain()
    journal.observe(4, true)
    expect(attempted).toEqual([0, 2])
    expect(errors).toHaveLength(1)
    expect(errors[0]).toBe(defect)
  })
})
