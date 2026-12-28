import { describe, expect } from "@effect/vitest"
import { Action, DurableQueue, Flow, Interpreter } from "@smthrs/flow"
import { Effect, Exit, Layer, Metric, Option, Schema } from "effect"
import { PersistedQueue } from "effect/persistence"
import { effectOnTestClock as effect, isComplete, pollUntil } from "./Harness.ts"
import { layerMemory } from "./MemoryFlowRuntime.ts"

describe("DurableQueue handler construction", () => {
  for (const Failure of [TypeError, Error]) {
    effect(`delivers a synchronous ${Failure.name} as a defect and completes the item once`, () => {
      const name = `DurableQueue/throw/${Failure.name}`
      const queue = DurableQueue.make({
        name,
        payload: { id: Schema.String },
        success: Schema.String,
        idempotencyKey: ({ id }) => id
      })
      const offer = Action.make(`${name}/offer`, { payload: queue.payloadSchema, success: Schema.String })
      const flow = Flow.make(name, {
        payload: queue.payloadSchema,
        success: Schema.String,
        body: (payload) => offer.call(payload)
      })
      let calls = 0
      const layer = Layer.mergeAll(
        offer.toLayer((payload) =>
          DurableQueue.process(queue, payload).pipe(
            Effect.catchDefect((defect) => Effect.succeed(defect instanceof Error ? defect.message : String(defect)))
          )
        ),
        Interpreter.layer(flow),
        DurableQueue.worker(queue, ({ id }): Effect.Effect<string> => {
          calls++
          throw new Failure(`invalid ${id}`)
        })
      ).pipe(
        Layer.provideMerge(Action.layerImplementations),
        Layer.provideMerge(layerMemory),
        Layer.provideMerge(PersistedQueue.layer.pipe(Layer.provideMerge(PersistedQueue.layerStoreMemory)))
      )
      const completed = Metric.withAttributes(
        Metric.counter("flows_durable_queue_items_total", {
          description: "Items a DurableQueue worker finished, by queue and outcome",
          incremental: true
        }),
        { queue: name, outcome: "completed" }
      )
      return Effect.gen(function*() {
        const id = yield* flow.execute({ id: "input" }, { executionId: name, discard: true })
        const result = yield* pollUntil(flow.poll(id), isComplete, { turns: 50, advance: 10 })
        expect(Option.getOrThrow(result)).toMatchObject({ _tag: "Complete", exit: Exit.succeed("invalid input") })
        for (let turn = 0; turn < 100 && (yield* Metric.value(completed)).count === 0; turn++) yield* Effect.yieldNow
        expect((yield* Metric.value(completed)).count).toBe(1)
        expect(calls).toBe(1)
      }).pipe(Effect.provide(layer), Effect.provideService(Metric.MetricRegistry, new Map()))
    })
  }
})
