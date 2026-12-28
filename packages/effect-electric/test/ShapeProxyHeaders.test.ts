import { Effect } from "effect"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as HttpServerRequest from "effect/http/HttpServerRequest"
import { expect, test } from "vitest"
import { ShapeProxy } from "../src/index.ts"

const hopByHop = {
  connection: "keep-alive",
  "keep-alive": "timeout=5",
  "proxy-connection": "keep-alive",
  te: "trailers",
  trailer: "x-checksum",
  "transfer-encoding": "chunked",
  upgrade: "h2c"
}
const batch = JSON.stringify([
  { key: "a", value: { id: "a" }, headers: { operation: "insert" } },
  { headers: { control: "up-to-date" } }
])

test.each([
  { mode: "guarded", rowAccess: { keyColumns: ["id"], allows: () => true } },
  { mode: "streamed", rowAccess: undefined }
])("a $mode response drops the headers of Electric's own connection", async ({ rowAccess }) => {
  const client = HttpClient.make((request) =>
    Effect.succeed(HttpClientResponse.fromWeb(
      request,
      new Response(batch, {
        headers: { ...hopByHop, "content-type": "application/json", "electric-handle": "h", "electric-offset": "1_0" }
      })
    ))
  )
  const response = await Effect.runPromise(
    ShapeProxy.make({ url: "http://electric.test", shape: { table: "notes" }, rowAccess }).pipe(
      Effect.provideService(ShapeProxy.Upstream, client),
      Effect.provideService(HttpClient.HttpClient, client),
      Effect.provideService(
        HttpServerRequest.HttpServerRequest,
        HttpServerRequest.fromWeb(new Request("http://localhost/shape?offset=-1"))
      )
    )
  )
  expect(response.status).toBe(200)
  expect(response.headers["electric-handle"]).toBe("h")
  expect(response.headers["electric-offset"]).toBe("1_0")
  for (const name of Object.keys(hopByHop)) {
    expect(response.headers[name], name).toBeUndefined()
  }
})
