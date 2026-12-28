/**
 * `entries` with `maxBytes`: a page ends before the bytes it reads pass the
 * bound, and rows past that point are never loaded. Runs on the test database
 * the matrix selects: SQLite, or PostgreSQL under `SMITHERS_TEST_PG_URL`.
 */
import { describe, expect, it } from "@effect/vitest"
import * as TestDatabase from "@smthrs/database/test/TestDatabase"
import { Effect, Layer } from "effect"
import { type EntriesOptions, Journal } from "../src/Journal.ts"
import { Input, type RunId, type SourceId } from "../src/JournalEvent.ts"
import * as Migrations from "../src/Migrations.ts"
import * as SqlJournal from "../src/SqlJournal.ts"

const runId = "bytes" as RunId
const layer = SqlJournal.layer({ capacity: 64, overflow: "reject" }).pipe(
  Layer.provideMerge(Layer.provideMerge(Migrations.layer, TestDatabase.layer))
)

/** Appends one entry per payload, alternating the `odd` and `even` types. */
const seed = (payloads: ReadonlyArray<string>) =>
  Effect.gen(function*() {
    const journal = yield* Journal
    for (const [index, payload] of payloads.entries()) {
      yield* journal.emitDurableUnfenced(
        new Input({
          runId,
          sourceId: "source" as SourceId,
          eventType: index % 2 === 0 ? "even" : "odd",
          payload
        }, { disableChecks: true })
      )
    }
    const page = (options: Omit<EntriesOptions, "runId">) =>
      Effect.map(journal.entries({ runId, ...options }), ({ entries, hasMore }) => ({
        seqs: entries.map((entry) => entry.seq as number),
        hasMore
      }))
    return { journal, page }
  })

/** 1,000 characters of two bytes each, so a count of characters is half the size. */
const wide = "é".repeat(1000)

describe("entries({ maxBytes })", () => {
  it.effect("ends the page before the bound and resumes after its last entry", () =>
    Effect.gen(function*() {
      const { page } = yield* seed(Array.from({ length: 5 }, () => wide))
      expect(yield* page({ limit: 10, maxBytes: 4500 })).toEqual({ seqs: [0, 1], hasMore: true })
      expect(yield* page({ limit: 10, maxBytes: 4500, after: 3 as never })).toEqual({ seqs: [4], hasMore: false })
      expect(yield* page({ limit: 10, maxBytes: 4500, order: "desc" })).toEqual({ seqs: [4, 3], hasMore: true })
      expect(yield* page({ limit: 10, maxBytes: 4500, eventTypes: ["even"] })).toEqual({ seqs: [0, 2], hasMore: true })
      // The count still bounds a page the bytes leave room in.
      expect(yield* page({ limit: 3, maxBytes: 1_000_000 })).toEqual({ seqs: [0, 1, 2], hasMore: true })
      expect(yield* page({ limit: 5, maxBytes: 1_000_000 })).toEqual({ seqs: [0, 1, 2, 3, 4], hasMore: false })
      expect(yield* page({ limit: 5, maxBytes: 4500, after: 4 as never })).toEqual({ seqs: [], hasMore: false })
    }).pipe(Effect.provide(layer), Effect.scoped))

  it.effect("returns one entry larger than the bound, so the cursor still moves", () =>
    Effect.gen(function*() {
      const { page } = yield* seed(["small", wide, "small"])
      expect(yield* page({ limit: 10, maxBytes: 100 })).toEqual({ seqs: [0], hasMore: true })
      expect(yield* page({ limit: 10, maxBytes: 100, after: 0 as never })).toEqual({ seqs: [1], hasMore: true })
      expect(yield* page({ limit: 10, maxBytes: 100, after: 1 as never })).toEqual({ seqs: [2], hasMore: false })
    }).pipe(Effect.provide(layer), Effect.scoped))

  it.effect("refuses a bound that is not a positive integer", () =>
    Effect.gen(function*() {
      const { journal } = yield* seed([])
      for (const maxBytes of [0, -1, 1.5, Number.NaN]) {
        const failure = yield* Effect.flip(journal.entries({ runId, limit: 1, maxBytes }))
        expect(failure.code).toBe("invalid_event")
      }
    }).pipe(Effect.provide(layer), Effect.scoped))
})
