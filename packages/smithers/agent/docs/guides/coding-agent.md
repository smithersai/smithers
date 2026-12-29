---
title: "Embed a coding agent"
description: "Run a typed code review, observe tool calls and rejoin work by execution id."
sidebar:
  order: 1
---

Use `CodingAgent.make` to give an application a named agent. Its prompt runs as
one Smithers flow. By default each model reply is a JavaScript cell. Bindings
survive until the run ends. Only the latest cell and its output or error go
back alongside the task and any human corrections. Use a persistent flow
runtime when the application needs to reopen the journal after a restart.

## Run the offline example

From `packages/smithers/agent` in the installed workspace, run

```sh
node --import vibelang/register examples/40-coding-agent.ts
```

The [example](../../examples/40-coding-agent.ts) reads `/src/add.ts` from an
in-memory filesystem. It prints event names as the agent works, then returns
the faulty line and the issue. The seat and evaluator are scripted. No
credentials or network access are needed.

## Declare the agent

```ts
import { CodingAgent, EventSink } from "@smthrs/agent"
import { Effect, Layer, Schema } from "effect"

const reviewer = CodingAgent.make("app/review", {
  seat: "reviewer",
  output: Schema.Struct({ line: Schema.String, issue: Schema.String })
})

const review = reviewer.run("Check this implementation of add.\nconst add = (a, b) => a - b")
```

`review` is an Effect whose success value has typed `line` and `issue` fields.
Omit `output` for a string. The optional `system` instructions follow the
host's instructions. A `deadline` such as `"10 minutes"` includes time parked.
Give each configuration a stable, unique flow name.

## Connect the host

Register `reviewer.layer` once for the lifetime of the application's runtime.
For an existing Smithers host that runs `AgentAction` steps, use
`reviewer.layer.pipe(Layer.provideMerge(host))`.

For a new host, supply your [seat resolver](./seat-resolvers.md), evaluator,
[quota policy and budget](./quota-and-budgets.md), flow engine and platform
crypto layer. The following assumes those application layers are in scope.

```ts
const host = reviewer.layer.pipe(
  Layer.provideMerge(CodingAgent.layerHost()),
  Layer.provideMerge(Layer.mergeAll(seats, evaluator, quota, budget, engine, cryptoLayer))
)

const events = EventSink.layer({
  emit: (event, step) => Effect.sync(() => showProgress(step?.executionId, event._tag))
})

const program = review.pipe(Effect.provide(Layer.merge(host, events)))
```

Keep the observer short. Event bodies can contain code and prompts. Use the
existing sink when the host already checkpoints events. The agent keeps the
host's completion policy, including its `claimCap`. A missing seat, exhausted
budget or invalid answer reaches the caller through the Effect error channel.

`CodingAgent.layerHost()` supplies the standard loop, sandbox and empty
steering source. It defaults to eight frames per loop, eight calls per cell,
no tools and no grants. A bare host may bind `Evaluator.layerUnavailable()`.
Supply `plugins` for hooks and `authorize` for a per-call approval policy.
Neither enables a judge. To read a checkout, pass `flows` and
`capabilityEnvelope` as in the example. Bind the tools to a confined,
permission-checked filesystem. See [Give a run capabilities](./capabilities.md).

## Start work and rejoin it

```ts
const prompt = "Review /src/add.ts."
const work = Effect.gen(function*() {
  const executionId = yield* reviewer.start(prompt, { executionId: "review-42" })
  const answer = yield* reviewer.run(prompt, { executionId })
  return answer.issue
})
```

`start` returns the id after admission. Keep the host open while work runs.
Persist the id and prompt to rejoin with `run`. Reusing an id for a different
prompt fails with `ExecutionIdentityConflict`. For a follow-up, use a fresh
id and include the context you want the next run to see.

The native flow exposes `reviewer.flow.poll(id)`, `interrupt(id)` and
`resume(id)`. Resume a suspended execution after its waiting condition is
resolved. Cancellation is final. Recovery across restarts requires a persistent
engine with the same registration and host configuration. The example's
memory engine retains work only while its scope stays open.
