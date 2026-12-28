---
title: "Quickstart"
description: "Run a typed research step offline with a scripted model and a scripted completion check."
sidebar:
  order: 2
---

Run a research step through the production agent loop without an API key.
A scripted model supplies the answer and `ScriptedJudge.layer` checks the
agent's completion claims offline. Your schema decodes the answer into a
typed value. Follow the TypeScript steps below or use the
[VibeLang example](#the-same-walkthrough-in-vibelang).

A runnable version of this walkthrough lives in the Smithers repository, as
[`packages/smithers/agent/examples/11-agent-step.ts`](https://github.com/smithersai/smithers/blob/main/packages/smithers/agent/examples/11-agent-step.ts).

## Prerequisites

- Node.js 22.19.0 or later.
- A project with the packages installed:

  ```bash
  npm install @smthrs/agent@next @smthrs/engine@next @smthrs/flow@next @smthrs/model@next @smthrs/registry@next @effect/platform-node effect
  ```

## Declare the step and the flow

Create `quickstart.ts`. The step is an ordinary action with a declared output
schema; the implementation ships with the declaration as `.layer`:

```ts
import * as AgentAction from "@smthrs/agent/AgentAction"
import { Flow } from "@smthrs/flow"
import * as Schema from "effect/Schema"

const ResearchResult = Schema.Struct({
  summary: Schema.String,
  keyPoints: Schema.Array(Schema.String)
})

/** The step: a model call whose answer must be a ResearchResult. */
export const Research = AgentAction.make("quickstart/Research", {
  payload: { topic: Schema.String },
  output: ResearchResult,
  seat: "anthropic:claude-sonnet-4-5",
  system: ["You are a research assistant. Provide concise, accurate summaries."],
  prompt: ({ topic }) => `Research the topic "${topic}" and report what matters about it.`
})

/** The flow: one step, so the result is ResearchResult-typed all the way out. */
export const ResearchFlow = Flow.make("quickstart/ResearchFlow", {
  payload: { topic: Schema.String },
  success: ResearchResult,
  error: AgentAction.AgentFailure,
  body: ({ topic }) => Research.call({ topic })
})
```

The `seat` string is a declaration, not a credential. Nothing here names an API
key; resolving the string into a live model is the host's job, which is the
next piece.

## Script the model and the seat

A test seat answers with a scripted model that emits one fenced `cell` block.
A cell states its intent by calling `ctx.done(output)`; the host renders the
structured output as canonical JSON, which is the text the declared schema
decodes:

````ts
import * as Seat from "@smthrs/agent/Seat"
import * as SeatResolver from "@smthrs/agent/SeatResolver"
import * as Model from "@smthrs/model/Model"
import * as ModelEvent from "@smthrs/model/ModelEvent"
import type * as Route from "@smthrs/model/Route"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"

const prepared: Route.PreparedRequest = {
  routeId: "quickstart",
  protocolId: "quickstart",
  method: "POST",
  url: "https://example.invalid/v1/messages",
  publicHeaders: { "content-type": "application/json" },
  body: new TextEncoder().encode("{}"),
  bodyText: "{}"
}

const scripted: Model.Model = Model.make({
  stream: () => {
    const answer = {
      summary: "Durable workflows record every step so a restart resumes instead of repeating.",
      keyPoints: ["steps are journaled", "replay is deterministic"]
    }
    const cell = `ctx.done(${JSON.stringify(answer)})`
    return Stream.fromIterable([
      ModelEvent.ModelEvent.TextStart({ type: "text-start", id: "cell" }),
      ModelEvent.ModelEvent.TextDelta({ type: "text-delta", id: "cell", text: "```cell\n" + cell + "\n```" }),
      ModelEvent.ModelEvent.TextEnd({ type: "text-end", id: "cell" }),
      ModelEvent.ModelEvent.Settle({ type: "settle", stopReason: "stop" })
    ])
  }
})

/** Every declared seat resolves to the scripted model. */
const seats = SeatResolver.layer({
  resolve: (id) =>
    Effect.succeed(
      Seat.make({
        id,
        modelId: "test-model",
        model: scripted,
        route: { prepare: () => Effect.succeed(prepared) },
        contextWindowTokens: 200_000
      })
    )
})
````

The seat resolver chooses the model that generates the answer. For a live
provider, [configure the route and context window](./guides/seat-resolvers.md).
Completion checks use a separate evaluator. To run those checks with a live
model too, import `Evaluator` as a namespace from `@smthrs/model/Evaluator`,
resolve a judge seat and replace `ScriptedJudge.layer` in the next step with
`Evaluator.layerFromSeat(judgeSeat)`.

## Compose the layers

The host carries the registry a cell may call into and the sandbox budget every
model-backed action in the composition shares. The composition names the action
once, because `AgentAction.make` returns the declaration and its `.layer`
together:

```ts
import * as NodeCrypto from "@effect/platform-node/NodeCrypto"
import * as Agent from "@smthrs/agent/Agent"
import * as Budget from "@smthrs/agent/Budget"
import * as QuotaPolicy from "@smthrs/agent/QuotaPolicy"
import * as ScriptedJudge from "@smthrs/agent/ScriptedJudge"
import { FlowEngine } from "@smthrs/engine"
import { Action, Interpreter } from "@smthrs/flow"
import * as Registry from "@smthrs/registry/Registry"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"

const host = AgentAction.layerHost({
  registry: Registry.makeNoop({
    list: () => Effect.succeed([]),
    visible: () => Effect.succeed([]),
    getOption: () => Effect.succeed(Option.none())
  }),
  limits: { calls: 8 },
  capabilityEnvelope: [],
  maxFrames: 4
})

const layer = Layer.mergeAll(
  Research.layer,
  Interpreter.layer(ResearchFlow)
).pipe(
  // The agent itself is the production loop; only the host services around it
  // are scripted.
  Layer.provideMerge(Layer.mergeAll(host, seats, Agent.layer)),
  // This standalone composition has no approved envelope from which to derive
  // a spend ceiling, so it says so explicitly.
  Layer.provideMerge(Layer.mergeAll(QuotaPolicy.layerDefault(), Budget.layerUnbounded())),
  // The QuickJS sandbox a cell runs in and the steering source it drains.
  Layer.provideMerge(Agent.layerDefaults),
  // This offline run judges completion with the scripted fixture.
  Layer.provideMerge(ScriptedJudge.layer),
  // Ordinary flow composition: action implementations, a durable engine, crypto.
  Layer.provideMerge(Action.layerImplementations),
  Layer.provideMerge(FlowEngine.layerMemory),
  Layer.provideMerge(NodeCrypto.layer)
)
```

Both policies are required by the type of `Agent.layer`. A composition that
means to enforce nothing says so in writing, here with
`Budget.layerUnbounded()`. For what the two policies do when armed, see
[Park on quota refusals and limit model admission](./guides/quota-and-budgets.md).

## Run it

Execute the flow and print the typed result:

```ts
export const main: Effect.Effect<typeof ResearchResult.Type> = ResearchFlow.execute(
  { topic: "durable workflows" },
  { executionId: "quickstart-1" }
).pipe(
  Effect.provide(layer),
  Effect.orDie
)

console.log(await Effect.runPromise(main))
```

Run the file with your TypeScript runner. The output is the decoded
`ResearchResult`:

```text
{
  summary: 'Durable workflows record every step so a restart resumes instead of repeating.',
  keyPoints: [ 'steps are journaled', 'replay is deterministic' ]
}
```

## What just happened

One `Research.call` ran a whole cell loop: the model produced a cell, the cell
ran in the QuickJS sandbox, and its `ctx.done` answer was decoded by
`ResearchResult`. Had the answer missed the schema, the step would have spent
its correction budget on a re-prompt before failing with a typed
`StructuredOutputFailure`. The model call itself is a sealed durable step, so a
replay of this execution re-emits the recorded events instead of asking the
provider again.

## The same walkthrough in VibeLang

In [VibeLang](https://github.com/smithersai/vibelang) the output type is a
`schema` declaration, and the run is an `effect` function that provides the
composed layer with `provide` and runs the flow with `try`, so no
`Effect.provide` pipe or `Effect.runPromise` call appears. The scripted model
takes the cell's `ctx.done` argument as text, so a test can also feed it an
answer that misses the schema and observe the typed failure.

This is `examples/quickstart.vibe`. `test/quickstart.test.vibe` runs it, and
the package's docs check fails if this block and the file differ.

````vibe
import * as NodeCrypto from "@effect/platform-node/NodeCrypto"
import { Agent, AgentAction, Budget, QuotaPolicy, ScriptedJudge, Seat, SeatResolver } from "@smthrs/agent"
import { FlowEngine } from "@smthrs/engine"
import { Action, Flow, Interpreter } from "@smthrs/flow"
import { Model, ModelEvent, type Route } from "@smthrs/model"
import { Registry } from "@smthrs/registry"

/** The typed answer the step must produce. */
export schema ResearchResult {
  readonly summary: string
  readonly keyPoints: ReadonlyArray<string>
}

/** The step: a model call whose answer must be a ResearchResult. */
export const Research = AgentAction.make("quickstart/Research", {
  payload: { topic: Schema.String },
  output: ResearchResult,
  seat: "anthropic:claude-sonnet-4-5",
  system: ["You are a research assistant. Provide concise, accurate summaries."],
  prompt: ({ topic }) => `Research the topic "${topic}" and report what matters about it.`
})

/** The flow: one step, so the result is ResearchResult-typed all the way out. */
export const ResearchFlow = Flow.make("quickstart/ResearchFlow", {
  payload: { topic: Schema.String },
  success: ResearchResult,
  error: AgentAction.AgentFailure,
  body: ({ topic }) => Research.call({ topic })
})

const prepared: Route.PreparedRequest = {
  routeId: "quickstart",
  protocolId: "quickstart",
  method: "POST",
  url: "https://example.invalid/v1/messages",
  publicHeaders: { "content-type": "application/json" },
  body: new TextEncoder().encode("{}"),
  bodyText: "{}"
}

/** A model that answers every request with one cell calling `ctx.done(answer)`. */
const scripted = (answer: string): Model.Model =>
  Model.make({
    stream: () =>
      Stream.fromIterable([
        ModelEvent.ModelEvent.TextStart({ type: "text-start", id: "cell" }),
        ModelEvent.ModelEvent.TextDelta({ type: "text-delta", id: "cell", text: "```cell\nctx.done(" + answer + ")\n```" }),
        ModelEvent.ModelEvent.TextEnd({ type: "text-end", id: "cell" }),
        ModelEvent.ModelEvent.Settle({ type: "settle", stopReason: "stop" })
      ])
  })

/** The resolver supplies the scripted model. ScriptedJudge checks completion separately. */
const seats = (model: Model.Model) =>
  SeatResolver.layer({
    resolve: (id) =>
      succeed(Seat.make({
        id,
        modelId: "test-model",
        model,
        route: { prepare: () => succeed(prepared) },
        contextWindowTokens: 200_000
      }))
  })

const host = AgentAction.layerHost({
  registry: Registry.makeNoop({
    list: () => succeed([]),
    visible: () => succeed([]),
    getOption: () => succeed(Option.none())
  }),
  limits: { calls: 8 },
  capabilityEnvelope: [],
  maxFrames: 4
})

const layer = (model: Model.Model) =>
  Layer.mergeAll(Research.layer, Interpreter.layer(ResearchFlow))
    |> Layer.provideMerge(%, Layer.mergeAll(host, seats(model), Agent.layer))
    |> Layer.provideMerge(%, Layer.mergeAll(QuotaPolicy.layerDefault(), Budget.layerUnbounded()))
    |> Layer.provideMerge(%, Agent.layerDefaults)
    |> Layer.provideMerge(%, ScriptedJudge.layer)
    |> Layer.provideMerge(%, Action.layerImplementations)
    |> Layer.provideMerge(%, FlowEngine.layerMemory)
    |> Layer.provideMerge(%, NodeCrypto.layer)

/** Runs the flow with a model that answers `answer`, the cell's `ctx.done` argument as code. */
export effect function research(topic: string, answer: string) {
  const live = layer(scripted(answer))
  provide live {
    return try ResearchFlow.execute({ topic }, { executionId: "quickstart-1" })
  }
}
````

## Next steps

- [Shape a model's answer into typed output](./guides/structured-output.md):
  corrections, repair, and the rejection record.
- [Test a model-backed step](./guides/testing.md): the same scripted pattern as
  a test habit.
- [Run the agent as a control-plane run](./guides/control-plane-runs.md): the
  same loop with an operator steering and approving it.
