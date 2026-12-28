import * as JournalEvent from "@smthrs/journal/JournalEvent"
import { Schema } from "effect"
import { describe, expect, it } from "vitest"
import * as Projection from "../src/history/Projection.ts"

const entry = (seq: number, eventType = "observed", payload: unknown = { seq }) =>
  Schema.decodeUnknownSync(JournalEvent.Entry)({
    seq,
    eventType,
    payload,
    runId: "history",
    eventId: `event-${seq}`,
    sourceId: "history",
    sourceSeq: seq,
    meta: {},
    emittedAtMs: seq
  })

describe("549ae341f74e63cd98352a202709c09748d898c1 prefix replay", () => {
  it.each([true, false])(
    "preserves every retained prefix and explicit falsy decisions (events=%s)",
    (includeEvents) => {
      const fold = Projection.make(includeEvents)
      let state = fold.initial
      const checkpoints: Array<{ state: typeof state; expected: ReturnType<typeof fold.finish> }> = []
      const values = Array.from(
        { length: 3000 },
        (_, i) =>
          entry(i, i % 17 === 0 ? "flows.engine.run-decision" : "observed", {
            state: i % 17 === 0 ? [null, false, 0, ""][i % 4] : undefined
          })
      )
      const sealed: Array<{ seq: number; result: unknown }> = []
      for (const value of values) {
        const result = value.seq % 19 === 0 ? (value.seq % 38 === 0 ? null : false) : undefined
        state = fold.reduce(state, value, result)
        if (result !== undefined) {
          sealed.push({ seq: value.seq, result })
        }
        if (value.seq % 599 === 0) checkpoints.push({ state, expected: structuredClone(fold.finish(state)) })
      }
      const summary = fold.finish(state)
      expect(summary.entryCount).toBe(values.length)
      expect(summary.events).toEqual(includeEvents ? values : [])
      expect(summary.sealed).toEqual(sealed)
      expect(summary.eventTypes).toEqual({ "flows.engine.run-decision": 177, observed: 2823 })
      expect(summary.state).toBe(
        (values.filter((value) => value.eventType === "flows.engine.run-decision").at(-1)!.payload as {
          state: unknown
        }).state
      )
      for (const checkpoint of checkpoints) expect(fold.finish(checkpoint.state)).toEqual(checkpoint.expected)
      // A quadratic copied-array implementation fails this structural control.
      if (includeEvents) {
        const previous = checkpoints[0]!.state
        const next = fold.reduce(previous, entry(9999), undefined)
        expect(next.events!.tail).toBe(previous.events)
      }
    }
  )

  it("replays 100000 entries with shared prefixes and materializes only at finish", () => {
    const fold = Projection.make(true)
    let state = fold.initial
    for (let seq = 0; seq < 100000; seq++) state = fold.reduce(state, entry(seq), undefined)
    const summary = fold.finish(state)
    expect(summary.entryCount).toBe(100000)
    expect(summary.events[0]!.seq).toBe(0)
    expect(summary.events.at(-1)!.seq).toBe(99999)
    expect(summary.eventTypes.observed).toBe(100000)
  })
})
