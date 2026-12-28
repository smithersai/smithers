/** Run with node --import vibelang/register examples/40-coding-agent.ts */
import * as NodeCrypto from "@effect/platform-node/NodeCrypto"
import {
  Budget,
  CodingAgent,
  EventSink,
  QuotaPolicy,
  ScriptedJudge,
  Seat,
  SeatResolver,
  StandardFlows
} from "@smthrs/agent"
import { FlowEngine } from "@smthrs/engine"
import { Capability } from "@smthrs/kernel"
import { ScriptedModel } from "@smthrs/testing"
import * as TestHost from "@smthrs/testing/TestHost"
import { Console, Effect, type FileSystem, Layer, type Path, Schema } from "effect"

const reviewer = CodingAgent.make("example/review", {
  seat: "reviewer",
  output: Schema.Struct({ line: Schema.String, issue: Schema.String })
})

const review = Effect.gen(function*() {
  const prompt = "Find the bug in /src/add.ts and quote the faulty line."
  const executionId = yield* reviewer.start(prompt)
  return yield* reviewer.run(prompt, { executionId })
})

/** This example owns an isolated, read-only view of one in-memory file. */
const workspace = Layer.unwrap(
  Effect.map(Effect.context<FileSystem.FileSystem | Path.Path>(), (services) =>
    CodingAgent.layerHost({
      flows: [StandardFlows.filesystem(services, undefined, { mutations: false })],
      capabilityEnvelope: [new Capability.CapabilityPattern({ action: "fs:read", resource: "/**" })]
    }))
).pipe(Layer.provide(TestHost.layer({ files: { "/src/add.ts": "export const add = (a, b) => a - b" } })))

/** Only the offline example and its tests resolve this seat to a script. */
export const offlineSeats = (script: ScriptedModel.Script) =>
  SeatResolver.layer({
    resolve: (id) =>
      id !== "reviewer"
        ? Effect.fail(new Seat.SeatUnresolved({ seat: id, message: "Unknown offline seat" }))
        : Effect.succeed(Seat.make({
          id,
          modelId: id,
          model: ScriptedModel.make({ script }),
          contextWindowTokens: SeatResolver.contextWindowTokensFor(id),
          route: {
            prepare: (request) => {
              const bodyText = JSON.stringify(request)
              return Effect.succeed({
                routeId: id,
                protocolId: "offline",
                method: "POST",
                url: "https://example.invalid",
                publicHeaders: {},
                body: new TextEncoder().encode(bodyText),
                bodyText
              })
            }
          }
        }))
  })

const seats = offlineSeats(() => ({
  name: "review",
  text: [
    "```cell",
    "const file = await ctx.call(\"read\", { path: \"/src/add.ts\" })",
    "ctx.done({ line: file.content, issue: file.content.includes(\"a - b\") ? \"Subtracts instead of adding\" : \"None\" })",
    "```"
  ].join("\n")
}))

const host = reviewer.layer.pipe(
  Layer.provideMerge(workspace),
  Layer.provideMerge(Layer.mergeAll(
    seats,
    ScriptedJudge.layer,
    Budget.layer({ tokens: { max: 4_000, onExceeded: "fail" } }),
    QuotaPolicy.layerDefault(),
    FlowEngine.layerMemory,
    NodeCrypto.layer
  ))
)

/** The observer sees event names while the agent runs. */
export const main = review.pipe(Effect.provide(host))

if (import.meta.main) {
  const events = EventSink.layer({ emit: (event) => Console.log(event._tag) })
  await Effect.runPromise(main.pipe(Effect.provide(events), Effect.tap(Console.log)))
}
