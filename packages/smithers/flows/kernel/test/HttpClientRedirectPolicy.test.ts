import { Effect, Layer, Path } from "effect"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as EffectHttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import { describe, expect, it } from "vitest"
import { Capability, GrantStore, HttpClient, Permission, Workspace } from "../src/index.ts"

const grants = GrantStore.layer({
  attended: false,
  rules: [
    new Permission.Rule({
      effect: "allow",
      pattern: new Capability.CapabilityPattern({ action: "net:get", resource: "allowed.example" })
    })
  ]
}).pipe(Layer.orDie, Layer.provide([Workspace.layer("/workspace"), Path.layer]))

const send = (redirect?: RequestRedirect, status = 302) => {
  const urls: Array<string> = []
  const transport = EffectHttpClient.make((request, url) =>
    Effect.sync(() => {
      urls.push(url.href)
      return HttpClientResponse.fromWeb(
        request,
        url.pathname === "/start"
          ? new Response(null, { status, headers: { location: "https://allowed.example/end" } })
          : new Response("done")
      )
    })
  )
  const guarded = HttpClient.layer.pipe(
    Layer.provide([Layer.succeed(EffectHttpClient.HttpClient)(transport), grants])
  )
  const request = EffectHttpClient.get("https://allowed.example/start")
  const response = (redirect === undefined
    ? request
    : Effect.provideService(request, FetchHttpClient.RequestInit, { redirect })).pipe(Effect.provide(guarded))
  return { urls, response }
}

describe("caller redirect policy", () => {
  it("fails at the redirect under \"error\" without requesting the location", async () => {
    const { response, urls } = send("error")
    const error = await Effect.runPromise(Effect.flip(response))
    expect(error.reason._tag).toBe("TransportError")
    expect(urls).toEqual(["https://allowed.example/start"])
  })

  it("returns a response that is not a redirect under \"error\"", async () => {
    const { response, urls } = send("error", 304)
    expect((await Effect.runPromise(response)).status).toBe(304)
    expect(urls).toEqual(["https://allowed.example/start"])
  })

  it("hands the redirect back under \"manual\"", async () => {
    const { response, urls } = send("manual")
    expect((await Effect.runPromise(response)).status).toBe(302)
    expect(urls).toEqual(["https://allowed.example/start"])
  })

  it.each([undefined, "follow"] as const)("follows the redirect when the policy is %s", async (redirect) => {
    const { response, urls } = send(redirect)
    expect((await Effect.runPromise(response)).status).toBe(200)
    expect(urls).toEqual(["https://allowed.example/start", "https://allowed.example/end"])
  })
})
