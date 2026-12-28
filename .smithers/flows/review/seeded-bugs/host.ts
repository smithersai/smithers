/** Test-only composition. Production /review receives these services from its normal host. */
import * as NodeCrypto from "@effect/platform-node/NodeCrypto"
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import * as NodeChildProcessSpawner from "@effect/platform-node/NodeChildProcessSpawner"
import * as NodePath from "@effect/platform-node/NodePath"
import * as Agent from "@smthrs/agent/Agent"
import * as AgentAction from "@smthrs/agent/AgentAction"
import * as QuotaPolicy from "@smthrs/agent/QuotaPolicy"
import * as Budget from "@smthrs/agent/Budget"
import * as SeatResolver from "@smthrs/agent/SeatResolver"
import { FlowEngine } from "@smthrs/engine"
import { Action, Interpreter } from "@smthrs/flow"
import * as Evaluator from "@smthrs/model/Evaluator"
import * as Registry from "@smthrs/registry/Registry"
import { Effect, Layer, Option } from "effect"
import * as ChildProcess from "effect/process/ChildProcess"
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner"
import Review, { layer as implementations } from "../flow.ts"
import { withoutGitVariables } from "./fixtureRepo.ts"

/** The host spawner without inherited git variables, so the review's git reads the fixture repository. */
const spawner = Layer.effect(
  ChildProcessSpawner.ChildProcessSpawner,
  Effect.gen(function*() {
    const inner = yield* ChildProcessSpawner.ChildProcessSpawner
    return ChildProcessSpawner.make((command) =>
      inner.spawn(ChildProcess.setEnv(command, withoutGitVariables(process.env)))
    )
  })
).pipe(Layer.provide(NodeChildProcessSpawner.layer), Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)))

/** Builds ordinary test services without replacing review implementations. */
export const host = (seats: Layer.Layer<SeatResolver.SeatResolver>, budget = Budget.layer({ latency: { maxMillis: 600_000 } })) =>
  Agent.layer.pipe(Layer.provideMerge(Layer.mergeAll(
    AgentAction.layerHost({
      registry: Registry.makeNoop({ list: () => Effect.succeed([]), visible: () => Effect.succeed([]), getOption: () => Effect.succeed(Option.none()) }),
      limits: { calls: 8 }, maxFrames: 4, claimCap: 0
    }), seats, budget, QuotaPolicy.layerDefault(), Agent.layerDefaults,
    FlowEngine.layerMemory, Action.layerImplementations,
    NodeCrypto.layer, NodeFileSystem.layer, NodePath.layer, spawner, Evaluator.layerUnavailable()
  )))

/** Review against a caller-owned engine, seat resolver, budget and evaluator. */
export const layerMemory = (seats: Layer.Layer<SeatResolver.SeatResolver>) =>
  Layer.merge(implementations, Interpreter.layer(Review)).pipe(Layer.provideMerge(host(seats)))
