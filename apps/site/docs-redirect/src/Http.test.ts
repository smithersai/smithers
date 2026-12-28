import { describe, expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import { UpstreamUnreachable } from "./Failures"
import { Transport, transportFrom, TransportLive } from "./Http"

type FetchInput = Request | string | URL
const transportLayer = (impl: (input: FetchInput, init?: RequestInit) => Promise<Response>) => Layer.succeed(Transport, transportFrom(impl))

/** One request over `transport`, as the handler makes it. */
const send = (transport: Layer.Layer<Transport>, seam: string, input: FetchInput, init?: RequestInit) =>
  Transport.use((service) => service.fetch(seam, input, init)).pipe(Effect.provide(transport))

describe("the Transport reports a failure and joins the caller's signal", () => {
  test("a connection failure is UpstreamUnreachable with the seam's name", async () => {
    const impl = async () => {
      throw new Error("ECONNREFUSED")
    }
    const exit = await Effect.runPromiseExit(send(transportLayer(impl), "pass-through", "https://upstream.test/"))
    expect(Exit.isFailure(exit) && String(exit.cause)).toContain(UpstreamUnreachable.name)
    expect(Exit.isFailure(exit) && String(exit.cause)).toContain("ECONNREFUSED")
  })

  test("a failure that is not an Error names the seam", () => {
    expect(new UpstreamUnreachable({ seam: "pass-through", cause: "reset" }).message).toBe("pass-through is unreachable.")
  })

  test("interrupting the request aborts the underlying fetch", async () => {
    let aborted = false
    let start = () => {}
    const started = new Promise<void>((resolve) => { start = resolve })
    const impl = (_input: unknown, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          aborted = true
          reject(new Error("aborted"))
        })
        start()
      })
    const fiber = Effect.runFork(send(transportLayer(impl), "pass-through", "https://upstream.test/"))
    await started
    await Effect.runPromise(Fiber.interrupt(fiber))
    expect(aborted).toBe(true)
  })

  test("the caller's own signal is joined with the fiber's", async () => {
    let seen: AbortSignal | null | undefined
    const impl = async (_input: unknown, init?: RequestInit) => {
      seen = init?.signal
      return new Response("ok")
    }
    const own = new AbortController()
    await Effect.runPromise(send(transportLayer(impl), "pass-through", "https://upstream.test/", { signal: own.signal }))
    expect(seen?.aborted).toBe(false)
    own.abort()
    expect(seen?.aborted).toBe(true)
  })

  test("a caller whose signal is already aborted is refused without a request ever leaving", async () => {
    let calls = 0
    const impl = async () => {
      calls += 1
      return new Response("ok")
    }
    const gone = new AbortController()
    gone.abort(new Error("client left"))
    const exit = await Effect.runPromiseExit(
      send(transportLayer(impl), "pass-through", "https://upstream.test/", { signal: gone.signal })
    )
    expect(calls).toBe(0)
    expect(Exit.isFailure(exit) && String(exit.cause)).toContain(UpstreamUnreachable.name)
    expect(Exit.isFailure(exit) && String(exit.cause)).toContain("client left")
  })
})

/*
 * A forwarded request can carry the visitor's credentials, and a followed
 * redirect forwards custom headers to whatever host a Location names. The
 * Transport is the one place `fetch` runs, so the rule lives there: a 3xx
 * comes back as the answer and the host it names is never contacted.
 */
describe("the Transport never follows a redirect", () => {
  const redirectPair = () => {
    const reached: Array<Headers> = []
    const elsewhere = Bun.serve({ port: 0, fetch: (request) => { reached.push(request.headers); return new Response("followed") } })
    const upstream = Bun.serve({
      port: 0,
      fetch: () => new Response(null, { status: 302, headers: { location: `http://localhost:${elsewhere.port}/stolen` } })
    })
    return {
      url: `http://127.0.0.1:${upstream.port}/private`,
      reached,
      stop: () => { upstream.stop(true); elsewhere.stop(true) }
    }
  }

  const inits: ReadonlyArray<readonly [string, (url: string) => [FetchInput, RequestInit | undefined]]> = [
    ["a URL with no init", (url) => [url, { headers: { "x-visitor-token": "secret" } }]],
    ["an init that asks to follow", (url) => [url, { redirect: "follow", headers: { "x-visitor-token": "secret" } }]],
    ["a Request whose own mode is follow", (url) => [new Request(url, { headers: { "x-visitor-token": "secret" } }), undefined]]
  ]
  for (const [name, build] of inits) {
    test(`${name}: the 3xx is the answer and the Location host is never contacted`, async () => {
      const pair = redirectPair()
      try {
        const [input, init] = build(pair.url)
        const response = await Effect.runPromise(send(TransportLive, "pass-through", input, init))
        expect(response.status).toBe(302)
        expect(pair.reached).toHaveLength(0)
      } finally {
        pair.stop()
      }
    })
  }
})
