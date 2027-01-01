/**
 * The agent, SQLite host and scripted turns the CodingAgent suite shares with
 * its child process. The child loads this module under native TypeScript, so it
 * imports nothing from Vitest.
 */
import * as NodeCrypto from "@effect/platform-node/NodeCrypto"
import { Budget, CodingAgent, EventSink, QuotaPolicy, ScriptedJudge, Seat, SeatResolver } from "@smthrs/agent"
import * as Model from "@smthrs/model/Model"
import { NodeRuntime } from "@smthrs/platform-node"
import { ScriptedModel } from "@smthrs/testing"
import { Effect, Layer, Stream } from "effect"
import { join } from "node:path"

export const configuration = { seat: "reviewer", system: ["Review the supplied code."] }
export const reviewer = CodingAgent.make("test/review", configuration)

/** The run that one host leaves between its two turns and another host picks up. */
export const midRun = { executionId: "mid-run", task: "Remember the names." }

/** Resolves every seat to `model`, which can hold a turn open where a synchronous script cannot. */
const modelSeats = (model: Model.Model) =>
  SeatResolver.layer({
    resolve: (id) =>
      Effect.succeed(Seat.make({
        id,
        modelId: id,
        model,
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

/** A fresh engine and budget over the database in `root`, whose earlier hosts all count as dead. */
export const sqliteServices = (root: string, hostId: string, model: Model.Model) =>
  Layer.mergeAll(
    NodeRuntime.layerHost(
      {
        filename: join(root, "turns.sqlite"),
        workspaceRoot: root,
        owner: { hostId },
        signals: [],
        isAlive: () => Effect.succeed(false)
      },
      Layer.empty,
      Layer.empty
    ),
    modelSeats(model),
    ScriptedJudge.layer,
    Budget.layer({ tokens: { max: 4000, onExceeded: "fail" } }),
    QuotaPolicy.layerDefault(),
    NodeCrypto.layer
  )

/** A host for `agent` over the database in `root` that appends the tag of each event to `events`. */
export const sqliteHost = (
  agent: typeof reviewer,
  root: string,
  hostId: string,
  model: Model.Model,
  events: Array<string> = []
) =>
  agent.layer.pipe(
    Layer.provideMerge(CodingAgent.layerHost()),
    Layer.provideMerge(sqliteServices(root, hostId, model)),
    Layer.provideMerge(EventSink.layer({ emit: (event) => Effect.sync(() => void events.push(event._tag)) }))
  )

const transcriptOf = (request: Parameters<ScriptedModel.Script>[0]) =>
  ScriptedModel.transcript(request).map((part) => part.content).join("\n")

const cellReply = (source: string) => ({ name: "cell", text: "```cell\n" + source + "\n```" })

/**
 * Binds `found` in the first turn, then runs `reached` once the second request
 * is open and never answers it. Every request is appended to `requests`.
 */
export const firstTurnOnly = (requests: Array<string>, reached: Effect.Effect<unknown>) =>
  ScriptedModel.make({
    script: (request) =>
      requests.push(transcriptOf(request)) === 1
        ? cellReply([
          "const found = { names: ['alpha', 'beta'].map((name) => [...name].reverse().join('')) }",
          "console.log('names noted')"
        ].join("\n"))
        : undefined,
    fallback: Model.make({ stream: () => Stream.fromEffect(Effect.andThen(reached, Effect.never)) })
  })

/** Answers from the variable the first turn bound. Every request is appended to `requests`. */
export const secondTurn = (requests: Array<string>) =>
  ScriptedModel.make({
    script: (request) => {
      requests.push(transcriptOf(request))
      return cellReply("ctx.done(found.names.join('/'))")
    }
  })
