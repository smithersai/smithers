import type { SyncConfig } from "@tanstack/db"
import { Effect } from "effect"
import { expect, test, vi } from "vitest"
import { Collection, LiveQuery } from "../src/index.ts"
import { databaseFile, id, Note, note, persistenceOn } from "./fixtures.ts"

test.each([{ kept: "in memory" }, { kept: "on the device" }])(
  "wraps the whole sync of a collection kept $kept, so a failed run restarts without ending its live queries",
  async ({ kept }) => {
    await Effect.runPromise(
      Effect.scoped(Effect.gen(function*() {
        type Sync = SyncConfig<Note, string>["sync"]
        let source!: Parameters<Sync>[0]
        let restart!: () => Promise<void>
        const options = {
          id: id("around"),
          getKey: (row: Note) => row.id,
          sync: {
            sync: (params: Parameters<Sync>[0]) => {
              source = params
              params.markReady()
            }
          },
          aroundSync: (sync: Sync): Sync => (params) => {
            const started = sync(params)
            const end = typeof started === "function" ? started : started?.cleanup
            restart = async () => {
              await end?.()
              sync(params)
            }
            return started
          }
        }
        const collection = yield* kept === "in memory"
          ? Collection.make(Note, options)
          : Collection.make(Note, options, { persist: { schemaVersion: 1 } })
        yield* collection.preload
        const view = yield* LiveQuery.make((q) => q.from({ note: collection.tanstack }))
        yield* view.preload
        source.markError(new Error("failed"))
        expect([collection.tanstack.status, view.tanstack.status]).toEqual(["error", "error"])
        yield* Effect.promise(() => restart())
        // On the device, a run is ready once its rows are restored.
        yield* Effect.promise(() =>
          vi.waitFor(() => expect([collection.tanstack.status, view.tanstack.status]).toEqual(["ready", "ready"]))
        )
        source.begin()
        source.write({ type: "insert", value: note("a", 1) })
        source.commit()
        expect((yield* view.toArray).map((row) => row.id)).toEqual(["a"])
      })).pipe(Effect.provide(persistenceOn(databaseFile())))
    )
  }
)
