import { Effect, Layer, Redacted } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import { describe, expect, it } from "vitest"
import * as Alerts from "../src/Alerts.ts"
import * as Channels from "../src/Channels.ts"

const destination: Channels.Destination = { _tag: "telegram", chatId: "-1001234567890" }

const failing = (status: number, header: string, body: unknown = { parameters: { retry_after: 7 } }) => {
  const host = HttpClient.make((request) =>
    Effect.succeed(HttpClientResponse.fromWeb(
      request,
      Response.json(body, { status, headers: { "retry-after": header } })
    ))
  )
  return Channels.layerClient({
    telegram: { token: Redacted.make("123456:SYNTHETIC"), url: "https://example.invalid" }
  })
    .pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, host)))
}

describe("provider retry delays", () => {
  it.each([408, 409, 429, 503])("keeps the header ahead of the provider body on HTTP %s", async (status) => {
    const failure = await Effect.runPromise(
      Effect.flatMap(
        Channels.Channels,
        (channels) => Effect.flip(channels.send(destination, { id: "page", subject: "test", text: "later" }))
      ).pipe(Effect.provide(failing(status, "120")))
    )
    expect(failure).toMatchObject({
      code: status === 429 ? "rate_limited" : "unavailable",
      retryAfterMillis: 120_000
    })
  })

  it.each(
    [
      [503, "invalid", "unavailable"],
      [400, "120", "rejected"]
    ] as const
  )("omits an unusable wait on HTTP %s", async (status, header, code) => {
    const failure = await Effect.runPromise(
      Effect.flatMap(
        Channels.Channels,
        (channels) => Effect.flip(channels.send(destination, { id: "page", subject: "test", text: "later" }))
      ).pipe(Effect.provide(failing(status, header, {})))
    )
    expect(failure.code).toBe(code)
    expect(failure).not.toHaveProperty("retryAfterMillis")
  })

  it("passes the provider delay through the alert sink when the header is invalid", async () => {
    const sink = Alerts.layerChannels({ destination }).pipe(Layer.provide(failing(503, "invalid")))
    const failure = await Effect.runPromise(
      Effect.flatMap(Alerts.Sink, (service) =>
        Effect.flip(service.deliver({
          runId: "run",
          condition: "deploy",
          coalescingKey: Alerts.coalescingKey("run", "deploy"),
          since: 0,
          firedAt: 0,
          severity: "warning"
        }))).pipe(Effect.provide(sink))
    )
    expect(failure).toMatchObject({ status: 503, retryAfterMillis: 7_000 })
  })
})
