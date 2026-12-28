import { describe, expect } from "@effect/vitest"
import { Action, DurableClock, DurableDeferred, Flow, Interpreter } from "@smthrs/flow"
import { Effect, Exit, Layer, Option, Schema } from "effect"
import { TestClock } from "effect/testing"
import { effectOnTestClock as effect, isComplete, pollUntil } from "./Harness.ts"
import { layerWired, makeMemoryState } from "./MemoryFlowRuntime.ts"

describe("DurableDeferred.raceAll with a failed sibling", () => {
  for (const order of ["signal first", "failure first", "timer"] as const) {
    effect(`keeps a parked race open until it resumes (${order})`, () => {
      const state = makeMemoryState()
      const name = `DurableDeferred/pending/${order}`
      const gate = DurableDeferred.make("approval", { success: Schema.String })
      const wait = order === "timer"
        ? DurableClock.sleep({ name: "timer", duration: 100, inMemoryThreshold: 0 }).pipe(Effect.as("ready"))
        : DurableDeferred.await(gate)
      const fail = Effect.fail("unavailable")
      const step = Action.make(`${name}/step`, { payload: {}, success: Schema.String, error: Schema.String })
      const flow = Flow.make(name, {
        payload: {},
        success: Schema.String,
        error: Schema.String,
        body: () => step.call({})
      })
      const layer = layerWired(
        Layer.mergeAll(
          step.toLayer(() =>
            DurableDeferred.raceAll({
              name: "ready",
              success: Schema.String,
              error: Schema.String,
              effects: order === "failure first" ? [fail, wait] : [wait, fail]
            })
          ),
          Interpreter.layer(flow)
        ),
        state
      )
      return Effect.gen(function*() {
        const id = yield* flow.execute({}, { executionId: name, discard: true })
        const pending = yield* pollUntil(flow.poll(id), () => true, { turns: 50 })
        expect(Option.getOrThrow(pending)._tag).toBe("Suspended")
        expect(state.deferredResults.has(`${id}/raceAll/ready`)).toBe(false)

        if (order === "timer") {
          yield* TestClock.adjust(100)
        } else {
          const token = DurableDeferred.tokenFromExecutionId(gate, { flow, executionId: id })
          yield* DurableDeferred.succeed(gate, { token, value: "ready" })
        }
        const result = yield* pollUntil(flow.poll(id), isComplete, { turns: 50 })
        expect(Option.getOrThrow(result)).toMatchObject({ _tag: "Complete", exit: Exit.succeed("ready") })
        expect(state.deferredResults.get(`${id}/raceAll/ready`)).toEqual(Exit.succeed("ready"))
      }).pipe(Effect.provide(layer))
    })
  }
})
