import * as RequestExecutor from "@smthrs/model/RequestExecutor"
import * as EgressHttpClient from "@smthrs/platform-node/EgressHttpClient"
import { Effect, Layer, type Scope } from "effect"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClient from "effect/http/HttpClient"

/** Keep the transport independent of the CLI, agent and release workflows so a
 * fresh worker can open its first connection without loading those hosts. */
export const modelTransport: Effect.Effect<RequestExecutor.Transport, never, Scope.Scope> = Effect.suspend(() =>
  typeof (globalThis as { Bun?: unknown }).Bun === "undefined"
    ? EgressHttpClient.rebuildableTransport(EgressHttpClient.dispatcher(process.env))
    : Effect.map(HttpClient.HttpClient, RequestExecutor.fixed).pipe(Effect.provide(
      FetchHttpClient.layer.pipe(Layer.provide(Layer.succeed(FetchHttpClient.RequestInit)({ redirect: "manual" })))
    ))
)
