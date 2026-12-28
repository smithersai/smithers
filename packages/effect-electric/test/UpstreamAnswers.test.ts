import { FetchError, ShapeStream } from "@electric-sql/client"
import { Effect, identity, Logger, References } from "effect"
import { FetchHttpClient, HttpEffect } from "effect/http"
import { expect, test, vi } from "vitest"
import { ShapeProxy } from "../src/index.ts"

// What a browser gets when Electric, or a gateway in front of it, answers something other than rows.

type Lines = Array<Record<string, unknown>>
const mount = (
  options: Partial<ShapeProxy.Options>,
  answer: (url: string) => Response | Promise<Response>,
  { interruptible = true, tracing = true } = {}
) => {
  const lines: Lines = []
  const recorder = Logger.make(({ fiber }) => {
    lines.push({ ...fiber.getRef(References.CurrentLogAnnotations) })
  })
  const handler = HttpEffect.toWebHandler(
    ShapeProxy.make({ url: "http://electric.test", shape: { table: "notes" }, ...options }).pipe(
      Effect.provide([FetchHttpClient.layer, Logger.layer([recorder])]),
      Effect.provideService(FetchHttpClient.Fetch, async (input) => answer(String(input))),
      Effect.withTracerEnabled(tracing),
      // As `HttpRouter` runs a route: a browser that leaves interrupts it. `toWebHandler` alone doesn't.
      interruptible ? Effect.interruptible : identity
    )
  )
  return { lines, handler, get: () => handler(new Request("http://app.test/shape?offset=-1")) }
}
const rowAccess = { keyColumns: ["id"], allows: () => true }
const stalled = (status: number) =>
  new Response(
    new ReadableStream({
      start: (controller) => controller.enqueue(new Uint8Array(9)),
      cancel: () => new Promise<void>(() => {})
    }),
    { status }
  )

test.each([
  { answer: "a refused proxy", options: {}, upstream: 401, status: 503 },
  { answer: "a refused request", options: {}, upstream: 404, status: 404 },
  { answer: "an unguardable success", options: { rowAccess }, upstream: 206, status: 502 },
  { answer: "an oversized guarded body", options: { rowAccess, maxGuardedBodyBytes: 1 }, upstream: 200, status: 502 },
  { answer: "a 400 that never ends", options: {}, upstream: 400, status: 400 }
])("$answer is answered while the upstream body's cancel stalls", async ({ options, status, upstream }) => {
  const { get, lines } = mount(options, () => stalled(upstream))
  const answered = await Promise.race([
    get().then((response) => response.status),
    new Promise((resolve) => setTimeout(() => resolve("held"), 5_000))
  ])
  expect(answered).toBe(status)
  expect(lines).toHaveLength(1)
})

test("a browser that leaves during a guarded read is recorded while the upstream body's cancel stalls", async () => {
  const { handler, lines } = mount({ rowAccess }, () => stalled(200))
  const leaving = new AbortController()
  const answer = handler(new Request("http://app.test/shape?offset=-1", { signal: leaving.signal })).catch(() =>
    undefined
  )
  await new Promise((resolve) => setTimeout(resolve, 50))
  leaving.abort()
  await vi.waitFor(() => expect(lines).toMatchObject([{ status: 499, outcome: "aborted" }]))
  await answer
})

test.each([
  { host: "a router, which interrupts", interruptible: true, status: 400 },
  { host: "a bare handler, which doesn't interrupt", interruptible: false, status: 400 },
  { host: "a bare handler, which doesn't interrupt", interruptible: false, status: 503 }
])("a browser that left before Electric answered $status is recorded as gone, under $host", async (given) => {
  let answer = (_: Response) => {}
  const held = new Promise<Response>((resolve) => (answer = resolve))
  const asked = vi.fn()
  const { handler, lines } = mount({}, () => {
    asked()
    return held
  }, { interruptible: given.interruptible })
  const leaving = new AbortController()
  const pending = handler(new Request("http://app.test/shape?offset=1_0&live=true", { signal: leaving.signal }))
    .catch(() => undefined)
  await vi.waitFor(() => expect(asked).toHaveBeenCalledOnce())
  leaving.abort()
  answer(Response.json({ message: "refused" }, { status: given.status }))
  await pending
  await vi.waitFor(() => expect(lines).toHaveLength(1))
  expect(lines).toMatchObject([{ status: 499, upstream: "electric", outcome: "aborted", bytes: 0 }])
})

test.each([{ mode: "guarded", options: { rowAccess } }, { mode: "streamed", options: {} }])(
  "a $mode answer drops a gateway's headers that would act on the app's origin",
  async ({ options }) => {
    const { get } = mount(options, () =>
      Response.json([], {
        headers: {
          "set-cookie": "gateway=1; Path=/",
          "clear-site-data": "\"storage\"",
          "strict-transport-security": "max-age=1",
          "proxy-authenticate": "Basic",
          "electric-handle": "h"
        }
      }))
    const { headers } = await get()
    expect(headers.get("electric-handle")).toBe("h")
    for (const name of ["set-cookie", "clear-site-data", "strict-transport-security", "proxy-authenticate"]) {
      expect([name, headers.get(name)]).toEqual([name, null])
    }
  }
)

const refusal = {
  message: "Invalid request",
  errors: {
    where: ["At location 15: unknown reference tenant_secret_flag"],
    tenant_secret_flag: ["SENTINEL"],
    table: ["x"]
  }
}
test.each([
  { body: JSON.stringify(refusal), rejected: "table,where" },
  { body: JSON.stringify({ message: "tenant_secret_flag" }), rejected: undefined },
  { body: "null", rejected: undefined },
  { body: "tenant_secret_flag is not JSON", rejected: undefined },
  { body: JSON.stringify({ errors: { where: ["tenant_secret_flag".repeat(2_000)] } }), rejected: undefined }
])(
  "a 400 keeps the host's predicate on the server and logs only which parameters it named ($rejected)",
  async ({ body, rejected }) => {
    const { get, lines } = mount(
      {},
      () => new Response(body, { status: 400, headers: { "content-type": "application/json", "electric-handle": "h" } })
    )
    const response = await get()
    expect(response.status).toBe(400)
    expect(await response.text()).toBe("")
    expect(response.headers.get("electric-handle")).toBe("h")
    expect(lines).toMatchObject([{ status: 400, upstream: "electric", outcome: "complete", bytes: 0 }])
    expect(lines[0]!["rejected"]).toBe(rejected)
    expect(JSON.stringify(lines)).not.toMatch(/tenant_secret_flag|SENTINEL/)
  }
)

test("Electric's client reads a 400 without a body as a 400, and a 409 with its body as a refetch", async () => {
  const answers = [
    Response.json([{ headers: { control: "must-refetch" } }], { status: 409, headers: { "electric-handle": "h-2" } }),
    Response.json(refusal, { status: 400 })
  ]
  const { handler } = mount({}, () => answers.shift()!)
  const stream = new ShapeStream({
    url: `http://app.test/${crypto.randomUUID()}`,
    fetchClient: (input, init) => handler(new Request(input, init)),
    onError: () => undefined
  })
  const seen: Array<unknown> = []
  const failure = await new Promise<unknown>((resolve) =>
    stream.subscribe((messages) => {
      seen.push(...messages)
    }, resolve)
  )
  expect(seen).toEqual([{ headers: { control: "must-refetch" } }])
  expect(failure).toBeInstanceOf(FetchError)
  expect(failure).toMatchObject({ status: 400 })
})

test.each(
  [
    { refused: { status: 503, retryAfter: 30, upstream: "database" }, retryAfter: "30", upstream: "database" },
    { refused: { status: 403 }, retryAfter: "1", upstream: "access" }
  ] as const
)("a validate refusal is a 503 with its own retry-after and upstream ($upstream)", async (given) => {
  for (const upstream of [200, 204]) {
    const { get, lines } = mount(
      { rowAccess: { ...rowAccess, validate: Effect.fail(new ShapeProxy.Refused(given.refused)) } },
      () => new Response(upstream === 200 ? "[]" : null, { status: upstream, headers: { "electric-offset": "1_0" } })
    )
    const response = await get()
    expect(response.status).toBe(503)
    expect(response.headers.get("retry-after")).toBe(given.retryAfter)
    expect(response.headers.get("electric-offset")).toBeNull()
    expect(lines).toMatchObject([{
      status: 503,
      upstream: given.upstream,
      reason: "validate_failed",
      outcome: "failed"
    }])
  }
})

test.each([
  ["http://electric.test", "http://electric.test/v1/shape"],
  ["http://electric.test/", "http://electric.test/v1/shape"],
  ["https://gateway.test/electric", "https://gateway.test/electric/v1/shape"],
  ["https://gateway.test/electric/?ignored=1#x", "https://gateway.test/electric/v1/shape"],
  ["https://api.electric-sql.cloud/v1/shape", "https://api.electric-sql.cloud/v1/shape"]
])("url %s calls %s", async (url, called) => {
  const calls: Array<string> = []
  const { get } = mount({ url }, (upstream) => {
    calls.push(upstream.split("?")[0]!)
    return Response.json([])
  })
  await get()
  expect(calls).toEqual([called])
})

test.each(["", "electric", "localhost:3000"])("url %j throws when the handler is made, before any request", (url) => {
  expect(() => ShapeProxy.make({ url, shape: { table: "notes" } })).toThrow(TypeError)
})

test("each request has its own id when tracing is off", async () => {
  const { get, lines } = mount({}, () => Response.json([]), { tracing: false })
  const answers = [await get(), await get()]
  await Promise.all(answers.map((response) => response.text()))
  const ids = answers.map((response) => response.headers.get("x-request-id"))
  for (const id of ids) expect(id).toMatch(/^[0-9a-f]{16}$/)
  expect(ids[0]).not.toBe(ids[1])
  await vi.waitFor(() => expect(lines.map((line) => line["correlationId"])).toEqual(ids))
})
