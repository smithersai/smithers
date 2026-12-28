import { Effect, Layer } from "effect"
import { HttpClient } from "effect/http"
import { RpcSerialization } from "effect/rpc"
import { describe, expect, it } from "vitest"
import { Control } from "../src/Control.ts"
import * as ControlClient from "../src/ControlClient.ts"

describe("ControlClient.pause", () => {
  it.each(["principal", "reader", "neither"] as const)("uses RPC only without local fields (%s)", async (field) => {
    let requests = 0
    const transport = HttpClient.make(() => {
      requests++
      return Effect.die("offline transport")
    })
    const layer = ControlClient.layer({ url: "http://control.invalid/rpc", watchTransport: "http" }).pipe(
      Layer.provide([Layer.succeed(HttpClient.HttpClient, transport), RpcSerialization.layerNdjson])
    )
    const failure = await Effect.runPromise(
      Effect.gen(function*() {
        const control = yield* Control
        const caller = { id: "caller", kind: "user", stampedAt: 0 }
        return yield* Effect.flip(control.pause({
          runId: "run",
          idempotencyKey: "pause",
          ...(field === "reader" ? { reader: caller } : {}),
          ...(field === "principal" ? { principal: caller } : {})
        }))
      }).pipe(Effect.provide(layer))
    )
    expect(requests).toBe(field === "neither" ? 1 : 0)
    expect(failure.code).toBe(field === "neither" ? "transport_error" : "unauthorized")
  })
})
