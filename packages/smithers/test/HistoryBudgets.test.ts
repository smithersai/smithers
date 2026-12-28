import { Effect, Stream } from "effect"
import { describe, expect, it } from "vitest"
import * as Bounded from "../src/internal/BoundedEvents.ts"

const context = { operation: "history-regression", subject: "run-4438" }

describe("c5f34c0eebc71f5694904071641b452b9a9a6065 strict history budgets", () => {
  it.each(["é", "😀", "\ud800", "\n", "\u0085"])(
    "charges UTF-8 and JSON escapes for %j at the inclusive boundary",
    async (text) => {
      const value = { text: text.repeat(37) }
      const bytes = Buffer.byteLength(JSON.stringify(value)) + 1
      expect(Bounded.encodedBytes(value)).toBe(bytes)
      const limits = { maxEvents: 1, maxBytes: bytes, maxEventBytes: bytes }
      expect(await Effect.runPromise(Bounded.collect(Stream.make(value), context, limits))).toEqual([value])
      for (
        const invalid of [{ ...limits, maxBytes: bytes - 1 }, { ...limits, maxEventBytes: bytes - 1 }, {
          ...limits,
          maxEvents: 0
        }]
      ) {
        const error = await Effect.runPromise(Effect.flip(Bounded.collect(Stream.make(value), context, invalid)))
        expect(error).toMatchObject({
          ...context,
          _tag: "/cli/ResourceLimitError",
          unit: invalid.maxEvents === 0 ? "events" : "bytes"
        })
      }
    }
  )

  it("charges incremental polling once and leaves the accepted prefix intact after failure", async () => {
    const buffer = Bounded.empty<{ index: number }>()
    const values = [{ index: 1 }, { index: 2 }, { index: 3 }]
    const bytes = values.reduce((sum, value) => sum + Bounded.encodedBytes(value), 0)
    const limits = { maxEvents: 3, maxBytes: bytes, maxEventBytes: 1000 }
    await Effect.runPromise(Bounded.collectInto(Stream.fromIterable(values.slice(0, 2)), buffer, context, limits))
    expect(buffer.values).toEqual(values.slice(0, 2))
    await Effect.runPromise(Bounded.collectInto(Stream.make(values[2]!), buffer, context, limits))
    expect(buffer).toMatchObject({ values, events: 3, bytes })
    await Effect.runPromise(Effect.flip(Bounded.collectInto(Stream.make({ index: 4 }), buffer, context, limits)))
    expect(buffer).toMatchObject({ values, events: 3, bytes })
  })

  it("propagates upstream faults and stops demand at the first rejected record", async () => {
    let evaluated = 0
    const stream = Stream.fromIterable([1, 2, 3, 4]).pipe(
      Stream.rechunk(1),
      Stream.map((value) => {
        evaluated++
        return value
      })
    )
    const error = await Effect.runPromise(
      Effect.flip(Bounded.collect(stream, context, { maxEvents: 1, maxBytes: 100, maxEventBytes: 100 }))
    )
    expect(error).toMatchObject({ unit: "events", limit: 1 })
    expect(evaluated).toBe(2)
    const failure = { code: "broken-journal", cursor: 4438 }
    expect(await Effect.runPromise(Effect.flip(Bounded.collect(Stream.fail(failure), context)))).toBe(failure)
  })
})
