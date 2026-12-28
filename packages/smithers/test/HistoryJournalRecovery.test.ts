/** Run the real SQLite journal, including migration, transaction, and replay. */
import { Journal } from "@smthrs/journal/Journal"
import * as Event from "@smthrs/journal/JournalEvent"
import * as TestJournal from "@smthrs/journal/test/TestJournal"
import { Effect, Schema } from "effect"
import { describe, expect, it } from "vitest"
import * as Projection from "../src/history/Projection.ts"

const decode = Schema.decodeUnknownSync(Event.Input)

describe("history after a journal transaction aborts", () => {
  it("releases identities for retry and folds each committed coordinate once", async () => {
    await Effect.runPromise(
      Effect.gen(function*() {
        const journal = yield* Journal
        const runId = Schema.decodeUnknownSync(Event.RunId)("recovery-🧭")
        let seed = 4438
        const written: Array<Event.Seq> = []
        const ids = new Set<number>()
        for (let index = 0; index < 64; index++) {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
          const value = decode({
            runId,
            sourceId: ["replay", "retry:é", "retry:e\u0301", "retry:🧭"][seed >>> 30],
            eventType: "observed",
            sourceSeq: index,
            payload: { index, seed }
          })
          if (seed % 3 !== 0) {
            const aborted = yield* Effect.flip(journal.transact(Effect.gen(function*() {
              const pending = yield* journal.emitDurableUnfenced(value)
              expect(pending._tag).toBe("Accepted")
              return yield* Effect.fail("rollback")
            })))
            expect(aborted).toBe("rollback")
            const page = yield* journal.entries({ runId, limit: 100 })
            expect(page.entries).toHaveLength(index)
          }
          const accepted = yield* journal.emitDurableUnfenced(value)
          expect(accepted._tag).toBe("Accepted")
          expect(ids.has(accepted.seq)).toBe(false)
          ids.add(accepted.seq)
          written.push(accepted.seq)
          expect(yield* journal.emitDurableUnfenced(value)).toMatchObject({
            _tag: "Duplicate",
            seq: accepted.seq,
            status: "committed"
          })
        }
        yield* journal.flush
        const fold = Projection.make(true)
        for (const limit of [1, 7, 32, 100]) {
          let state = fold.initial
          let position = 0
          let after: Event.Seq | undefined
          for (let n = 0;; n++) {
            expect(n).toBeLessThan(Math.ceil(written.length / limit) + 1)
            const page = yield* journal.entries({ runId, limit, ...(after === undefined ? {} : { after }) })
            for (const event of page.entries) {
              expect(event.payload).toMatchObject({ index: position++ })
              state = fold.reduce(state, event, undefined)
              after = event.seq
            }
            if (!page.hasMore) break
            expect(page.entries).toHaveLength(limit)
          }
          const result = fold.finish(state)
          expect(result.events.map((e) => e.seq)).toEqual(written)
          expect(result.eventTypes.observed).toBe(written.length)
        }
      }).pipe(Effect.provide(TestJournal.layer()))
    )
  }, 30000)
})
