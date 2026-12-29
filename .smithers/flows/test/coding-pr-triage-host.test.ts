import { NodeServices } from "@effect/platform-node"
import * as Agent from "@smthrs/agent/Agent"
import * as AgentAction from "@smthrs/agent/AgentAction"
import * as Budget from "@smthrs/agent/Budget"
import * as QuotaPolicy from "@smthrs/agent/QuotaPolicy"
import * as ScriptedJudge from "@smthrs/agent/ScriptedJudge"
import * as Seat from "@smthrs/agent/Seat"
import * as SeatResolver from "@smthrs/agent/SeatResolver"
import { Action, Flow, Interpreter } from "@smthrs/flow"
import * as Model from "@smthrs/model/Model"
import { ModelEvent } from "@smthrs/model/ModelEvent"
import { NodeRuntime } from "@smthrs/platform-node"
import * as Discovery from "@smthrs/registry/Discovery"
import * as Registry from "@smthrs/registry/Registry"
import { Effect, Layer, Schema, Stream } from "effect"
import assert from "node:assert/strict"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { bindRepositoryRegistry, provisionBuiltins } from "../coding/registry.ts"
import { systemFlows } from "./fixtures/system-flows.ts"

const platform = process.versions.bun ? (await import("@effect/platform-bun/BunServices")).layer : NodeServices.layer

test(
  "a fresh repository's PR prompt reaches the host's real cell loop with inline context",
  { timeout: 60_000 },
  async (t) => {
    const temporary = await mkdtemp(join(tmpdir(), "coding-pr-triage-host-"))
    t.after(() => rm(temporary, { recursive: true, force: true }))
    const repositoryPath = join(temporary, "repository")
    await mkdir(join(repositoryPath, ".smithers", "flows"), { recursive: true })
    const context = JSON.stringify({ pullRequest: { number: 17, title: "Review this change" }, patch: "+return 17" })
    const { registry, prompt, seat } = await Effect.runPromise(
      Effect.gen(function*() {
        const builtins = yield* provisionBuiltins(join(temporary, "state"), "a".repeat(64))
        const project = yield* Registry.make({
          sources: [{ root: join(repositoryPath, ".smithers", "flows"), source: "project", naming: "path" }]
        }).pipe(Effect.provide(Discovery.layer))
        const registry = bindRepositoryRegistry(project, builtins.registry, systemFlows)
        const descriptor = yield* registry.get("pr-triage")
        return { registry, prompt: yield* registry.runPrompt("pr-triage", { args: context }), seat: descriptor.model }
      }).pipe(Effect.provide(platform))
    )
    assert.equal(seat._tag, "Some")
    if (seat._tag !== "Some" || typeof seat.value !== "string") throw new Error("PR triage requires one seat")

    const prompts: Array<{ system: string; user: ReadonlyArray<string> }> = []
    const model = Model.make({
      stream: (request) =>
        Stream.suspend(() => {
          // Inspect what the model reads. Serializing the request again
          // escapes the JSON in its text and loses the role boundary.
          prompts.push({
            system: request.system.map((part) => part.text).join("\n"),
            user: request.messages.flatMap((message) =>
              message.role === "user" ? [message.content.map((part) => part.text).join("")] : []
            )
          })
          return Stream.fromIterable([
            ModelEvent.TextStart({ type: "text-start", id: "pr-triage" }),
            ModelEvent.TextDelta({ type: "text-delta", id: "pr-triage", text: "```cell\nctx.done(\"reviewed\")\n```" }),
            ModelEvent.TextEnd({ type: "text-end", id: "pr-triage" }),
            ModelEvent.Settle({ type: "settle", stopReason: "stop" })
          ])
        })
    })
    const Triage = AgentAction.make("test/PrTriage", {
      payload: { context: Schema.String },
      output: Schema.String,
      seat: seat.value,
      prompt: () => prompt
    })
    const Review = Flow.make("test/PrReview", {
      payload: { context: Schema.String },
      success: Schema.String,
      error: AgentAction.AgentFailure,
      body: ({ context }) => Triage.call({ context })
    })
    const registration = Layer.mergeAll(Triage.layer, Interpreter.layer(Review)).pipe(
      Layer.provideMerge(AgentAction.layerHost({
        registry,
        limits: { calls: 4 },
        capabilityEnvelope: [],
        maxFrames: 2
      })),
      Layer.provideMerge(SeatResolver.layer({
        resolve: (id) =>
          Effect.succeed(Seat.make({
            id,
            modelId: "controlled-pr-review",
            model,
            contextWindowTokens: 200_000,
            route: {
              prepare: () =>
                Effect.succeed({
                  routeId: "test",
                  protocolId: "test",
                  method: "POST" as const,
                  url: "https://example.invalid",
                  publicHeaders: {},
                  body: new TextEncoder().encode("{}"),
                  bodyText: "{}"
                })
            }
          }))
      })),
      Layer.provideMerge(Layer.mergeAll(Agent.layer, Agent.layerDefaults, ScriptedJudge.layer)),
      Layer.provideMerge(
        Layer.mergeAll(QuotaPolicy.layerDefault(), Budget.layer({ tokens: { max: 10_000, onExceeded: "fail" } }))
      ),
      Layer.provideMerge(Action.layerImplementations)
    )
    const runtime = process.versions.bun ? (await import("@smthrs/platform-bun")).BunRuntime : NodeRuntime
    const host = runtime.layerHost({
      filename: join(temporary, "engine.db"),
      workspaceRoot: repositoryPath,
      owner: { hostId: "pr-triage-test" },
      signals: []
    }, registration)
    const result = await Effect.runPromise(Effect.scoped(
      Review.execute({ context }, { executionId: "pr-triage-17" })
        .pipe(Effect.provide(host))
    ))
    assert.equal(result, "reviewed")
    assert.equal(prompts.length, 1)
    const { system, user } = prompts[0]!
    assert.equal(user.length, 1)
    assert.match(user[0]!, /Never execute code from the PR/)
    assert.match(user[0]!, /"number":17/)
    assert.match(user[0]!, /\+return 17/)
    assert.ok(user[0]!.endsWith(context), "the complete PR context must reach the user message unchanged")
    assert.doesNotMatch(system, /Review this change|\+return 17/)
  }
)
