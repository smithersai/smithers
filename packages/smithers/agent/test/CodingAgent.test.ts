import * as NodeCrypto from "@effect/platform-node/NodeCrypto"
import { AgentAction, Budget, CodingAgent, EventSink, QuotaPolicy, ScriptedJudge, Seat } from "@smthrs/agent"
import * as Entry from "@smthrs/agent/CodingAgent"
import { FlowEngine } from "@smthrs/engine"
import { ScriptedModel } from "@smthrs/testing"
import { Effect, Layer, Option, Schema } from "effect"
import { describe, expect, expectTypeOf, it } from "vitest"
import { main, offlineSeats } from "../examples/40-coding-agent.ts"

const reviewer = CodingAgent.make("test/review", { seat: "reviewer", system: ["Review the supplied code."] })

const services = (script: ScriptedModel.Script, tokens = 4_000) =>
  Layer.mergeAll(
    offlineSeats(script),
    ScriptedJudge.layer,
    Budget.layer({ tokens: { max: tokens, onExceeded: "fail" } }),
    QuotaPolicy.layerDefault(),
    FlowEngine.layerMemory,
    NodeCrypto.layer
  )

const reply = (value: string) => ({ name: "answer", text: "```cell\nctx.done(" + JSON.stringify(value) + ")\n```" })

describe("CodingAgent", () => {
  it("exports the same constructor and installs a bounded host without grants", async () => {
    expect(Entry.make).toBe(CodingAgent.make)
    expect(() => CodingAgent.make("test/bad", { seat: " " })).toThrow(TypeError)
    for (const maxFrames of [0, -1, 1.5, Infinity]) {
      expect(() => CodingAgent.layerHost({ maxFrames })).toThrow(RangeError)
    }
    const host = await Effect.runPromise(AgentAction.Host.pipe(
      Effect.provide(CodingAgent.layerHost()),
      Effect.provide(services(() => undefined))
    ))
    expect(host).toMatchObject({ limits: { calls: 8 }, maxFrames: 8, capabilityEnvelope: [] })
    expect(host.claimCap).toBeUndefined()
    expect(host.flows).toBeUndefined()
  })

  it("reads a source file in the runnable example and delivers the observed calls in order", async () => {
    const events: Array<string> = []
    const output = await Effect.runPromise(main.pipe(
      Effect.provide(EventSink.layer({ emit: (event) => Effect.sync(() => void events.push(event._tag)) }))
    ))
    expectTypeOf(output).toEqualTypeOf<{ readonly line: string; readonly issue: string }>()
    expect(output).toEqual({ line: "export const add = (a, b) => a - b", issue: "Subtracts instead of adding" })
    expect(events.filter((tag) => ["model-requested", "cell-call-settled", "resolved"].includes(tag)))
      .toEqual(["model-requested", "cell-call-settled", "resolved"])
  })

  it("joins and replays one execution, refuses conflicting input and admits fresh work", async () => {
    const requests: Array<string> = []
    const host = reviewer.layer.pipe(
      Layer.provideMerge(CodingAgent.layerHost()),
      Layer.provideMerge(services((request) => {
        requests.push(ScriptedModel.transcript(request).map((part) => part.content).join("\n"))
        return reply("Checked " + requests.length)
      }))
    )
    await Effect.runPromise(
      Effect.gen(function*() {
        const prompt = "Check the return type."
        const executionId = yield* reviewer.start(prompt, { executionId: "review-1" })
        expect(executionId).toBe("review-1")
        const answer = yield* reviewer.run(prompt, { executionId })
        expectTypeOf(answer).toEqualTypeOf<string>()
        expect(answer).toBe("Checked 1")
        expect(yield* reviewer.run(prompt, { executionId })).toBe(answer)
        expect(Option.getOrThrow(yield* reviewer.flow.poll(executionId))).toMatchObject({ _tag: "Complete" })
        const conflict = yield* Effect.flip(reviewer.run("Different work", { executionId }))
        expect(conflict).toMatchObject({ code: "execution_identity_conflict", field: "payload" })
        expect(yield* (yield* Budget.current).usageOf(executionId)).toMatchObject({ calls: 1, tokens: 200 })
        expect(yield* reviewer.run("Check the parameter type.")).toBe("Checked 2")
      }).pipe(Effect.provide(host))
    )
    expect(requests).toHaveLength(2)
    expect(requests[0]).toContain("Review the supplied code.")
    expect(requests[0]).toContain("Check the return type.")
    expect(requests[1]).toContain("Check the parameter type.")
  })

  it("rejects empty prompts, missing seats and exhausted budgets before dispatch", async () => {
    let calls = 0
    const other = CodingAgent.make("test/unknown", { seat: "other" })
    const host = Layer.merge(reviewer.layer, other.layer).pipe(
      Layer.provideMerge(CodingAgent.layerHost({ maxFrames: 2, limits: { calls: 0 } })),
      Layer.provideMerge(services(() => {
        calls++
        return reply("unexpected")
      }, 0))
    )
    await Effect.runPromise(
      Effect.gen(function*() {
        expect(yield* Effect.flip(reviewer.start(" \t"))).toBeInstanceOf(Schema.SchemaError)
        expect(yield* Effect.flip(other.run("Check this."))).toBeInstanceOf(Seat.SeatUnresolved)
        expect(yield* Effect.flip(reviewer.run("Check this."))).toBeInstanceOf(Budget.BudgetExceeded)
      }).pipe(Effect.provide(host))
    )
    expect(calls).toBe(0)
  })
})
