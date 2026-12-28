import { Effect, Option, Schema, Stream } from "effect"
import { expect, test } from "vitest"
import { ElectricCollection, ShapeSource } from "../src/index.ts"

// The batch is valid, so only the host's parser fails. JavaScript lets it throw something that is no Error.
const batch = JSON.stringify([
  { key: "a", value: { id: "a" }, headers: { operation: "insert" } },
  { headers: { control: "up-to-date" } }
])
const source: ShapeSource.Source = {
  request: () =>
    Effect.sync(() =>
      new Response(batch, {
        headers: {
          "content-type": "application/json",
          "electric-handle": "stopped-cause",
          "electric-offset": "1_0",
          "electric-schema": JSON.stringify({ id: { type: "text" } })
        }
      })
    )
}

test.each([{ thrown: "bad value" }, { thrown: undefined }])(
  "a parser that throws $thrown still reports Stopped with its cause",
  async ({ thrown }) => {
    const event = await Effect.runPromise(
      Effect.scoped(Effect.gen(function*() {
        const collection = yield* ElectricCollection.make({
          id: `stopped-${crypto.randomUUID()}`,
          schema: Schema.Struct({ id: Schema.String }),
          getKey: (row) => row.id,
          shape: {
            url: "http://invalid.test/v1/shape",
            params: { table: "notes" },
            parser: {
              text: () => {
                throw thrown
              }
            }
          }
        }).pipe(Effect.provideService(ShapeSource.ShapeSource, source))
        yield* collection.preload.pipe(Effect.ignore, Effect.forkScoped)
        const stopped = collection.sync.pipe(Stream.filter((next) => next._tag === "Stopped"), Stream.runHead)
        return Option.getOrThrow(yield* stopped.pipe(Effect.timeout("5 seconds")))
      }))
    )
    if (event._tag !== "Stopped") throw new Error(`Expected Stopped, received ${event._tag}`)
    expect(event.error.cause).toBe(thrown)
  }
)
