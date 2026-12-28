/** Unhappy paths deliberately inject faulty Effect journal services. Happy
 * persistence transport replay is in HistoryPersistence; no mock happy path. */
import * as Journal from "@smthrs/journal/Journal"
import * as Event from "@smthrs/journal/JournalEvent"
import * as CacheStore from "@smthrs/step-cache/CacheStore"
import { Effect, Schema } from "effect"
import { describe, expect, it } from "vitest"
import * as Replay from "../src/internal/Replay.ts"

const countEntries = { initial: 0, reduce: (n: number) => n + 1 }

const entry = (seq: number, eventId = `event-${seq}`) =>
  Schema.decodeUnknownSync(Event.Entry)({
    runId: "fault-run",
    sourceId: "fault-source",
    sourceSeq: seq,
    emittedAtMs: 0,
    seq,
    eventId,
    eventType: "observed",
    meta: { lineageId: "lineage" },
    payload: { seq }
  })

const refuse = async (pages: ReadonlyArray<Journal.EntriesPage>, maxEntries = 100) => {
  let calls = 0
  const cursors: Array<number | undefined> = []
  const journal = Journal.makeNoop({
    entries: (options) =>
      Effect.sync(() => {
        cursors.push(options.after)
        const page = pages[calls++]
        if (page === undefined) throw new Error("faulty journal was read beyond the expected failure")
        return page
      })
  })
  const result = await Effect.runPromise(
    Effect.flip(Replay.rederive({ lineageId: "lineage", seq: 100 }, countEntries, { runId: "fault-run", maxEntries }))
      .pipe(
        Effect.provideService(Journal.Journal, journal),
        Effect.provideService(CacheStore.CacheStore, CacheStore.makeNoop())
      )
  )
  return { result, calls, cursors }
}

// 6949bb624eb97803645893b5159e6cb78540875a: silently picking one of two
// identities at a coordinate makes replay depend on page order.
describe("historical replay refuses corrupt durable evidence", () => {
  it.each([false, true])("refuses conflicting coordinates across pages=%s", async (across) => {
    const first = entry(0)
    const conflict = entry(0, "different-record")
    const pages = across
      ? [{ entries: [first], hasMore: true }, { entries: [conflict], hasMore: false }]
      : [{ entries: [first, conflict], hasMore: false }]
    const { result, calls } = await refuse(pages)
    expect(result).toMatchObject({ code: "invalid" })
    expect(result.message).toContain("two records at seq 0")
    expect(result.cause).toMatchObject({ seq: 0, eventIds: ["event-0", "different-record"] })
    expect(calls).toBe(across ? 2 : 1)
  })

  // 85b36da1d425aa825bde5301fe947889196eb4cf: no silent early EOF and no
  // infinite loop when a journal claims continuation without making progress.
  it("rejects empty continuation instead of deriving a successful partial prefix", async () => {
    const { result, cursors } = await refuse([
      { entries: [entry(0)], hasMore: true },
      { entries: [], hasMore: true }
    ])
    expect(result).toMatchObject({ code: "invalid" })
    expect(result.message).toContain("empty continuation")
    expect(cursors).toEqual([undefined, 0])
  })

  it("rejects a repeated continuation cursor even when its duplicate record is harmless", async () => {
    const page = { entries: [entry(0)], hasMore: true }
    const { result, calls } = await refuse([page, page])
    expect(result).toMatchObject({ code: "invalid" })
    expect(result.message).toContain("pagination did not advance")
    expect(calls).toBe(2)
  })

  it("refuses cross-page backwards insertion rather than sorting corruption into history", async () => {
    const { result } = await refuse([
      { entries: [entry(0), entry(3)], hasMore: true },
      { entries: [entry(2)], hasMore: false }
    ])
    expect(result).toMatchObject({ code: "invalid" })
    expect(result.message).toContain("seq 2 after seq 3")
  })

  // 4cf7ab0b46350f651554978c24d903afbfdaf0b6: count every read below the
  // frame, rather than letting lineage filtering evade the resource bound.
  it("charges foreign-lineage entries before rejecting the read cap", async () => {
    const foreign = { ...entry(1), meta: { lineageId: "foreign" } }
    const { result, calls } = await refuse([{ entries: [entry(0), foreign], hasMore: true }], 1)
    expect(result).toMatchObject({ code: "limit_exceeded" })
    expect(calls).toBe(1)
  })

  it("preserves the resynchronization checkpoint on a compacted journal refusal", async () => {
    const journal = Journal.makeNoop({
      entries: () =>
        Effect.fail(
          new Journal.JournalError({
            code: "compacted",
            message: "history removed",
            checkpointSeq: 77 as Event.Seq
          })
        )
    })
    const result = await Effect.runPromise(
      Effect.flip(Replay.rederive(
        { lineageId: "lineage", seq: 10 },
        countEntries,
        { runId: "fault-run" }
      )).pipe(
        Effect.provideService(Journal.Journal, journal),
        Effect.provideService(CacheStore.CacheStore, CacheStore.makeNoop())
      )
    )
    expect(result).toMatchObject({ code: "not_found", cause: { checkpointSeq: 77 } })
    expect(result.message).toContain("compacted through sequence 77")
  })

  it("refuses 100 seeded conflicting coordinates without accepting a partial replay", async () => {
    let seed = 6949
    const random = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return seed % n
    }
    for (let trial = 0; trial < 100; trial++) {
      const count = 2 + random(30)
      const prefix = Array.from({ length: count }, (_, index) => entry(index * 3))
      const coordinate = prefix[random(prefix.length)]!.seq
      const collision = entry(coordinate, `conflict-${trial}`)
      const { result, calls } = await refuse([
        { entries: prefix, hasMore: true },
        { entries: [collision], hasMore: false }
      ])
      expect(result, `seed 6949 trial ${trial}`).toMatchObject({ code: "invalid", cause: { seq: coordinate } })
      expect(result.message).toContain("two records")
      expect(calls).toBe(2)
    }
  })

  it("preserves a failed sealed-result read as a refusal instead of returning a projection", async () => {
    const failure = new CacheStore.CacheStoreError({ code: "unknown", message: "sealed storage unavailable" })
    const journal = Journal.makeNoop({
      entries: () =>
        Effect.succeed({
          entries: [{ ...entry(0), meta: { lineageId: "lineage", cacheKey: "sealed-key" } }],
          hasMore: false
        })
    })
    const result = await Effect.runPromise(
      Effect.flip(Replay.rederive(
        { lineageId: "lineage", seq: 0 },
        countEntries,
        { runId: "fault-run" }
      )).pipe(
        Effect.provideService(Journal.Journal, journal),
        Effect.provideService(CacheStore.CacheStore, CacheStore.makeNoop({ get: () => Effect.fail(failure) }))
      )
    )
    expect(result).toMatchObject({ code: "unknown", message: "could not read sealed result" })
    expect(result.cause).toBe(failure)
  })
})
