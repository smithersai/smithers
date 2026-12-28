import { Effect, Exit, Scope, Stream } from "effect"
import { HttpClient, HttpClientRequest, HttpServerRequest, HttpServerResponse } from "effect/http"
import { expect, test } from "vitest"
import * as CodeStorage from "../src/CodeStorage.ts"
import * as GitProxy from "../src/GitProxy.ts"
import * as ResponseLifetime from "../src/internal/response.ts"
import { brokenBody, httpClient, pendingBody, telemetry } from "./fixtures.ts"

const origin = "https://storage.invalid"
const info = () => HttpServerRequest.fromWeb(new Request(origin + "/info/refs?service=git-upload-pack"))

const download = async (body: BodyInit, length?: number) => {
  const recorded = telemetry()
  const response = new Response(body, { headers: { "x-blob-sha": "cache-key" } })
  const file = await Effect.runPromise(
    recorded.provide(
      Effect.gen(function*() {
        const client = yield* HttpClient.HttpClient
        const answer = yield* ResponseLifetime.openStream(
          ResponseLifetime.execute(client, HttpClientRequest.get(origin + "/file"))
        )
        return ResponseLifetime.fileDownload(answer, {
          context: yield* Effect.context<never>(),
          declared: length,
          bytesRead: CodeStorage.bytesRead,
          transfers: CodeStorage.fileTransfers,
          error: (code) => new CodeStorage.CodeStorageError({ operation: "readFile", code, status: answer.status })
        })
      }).pipe(Effect.provide(httpClient(async () => response)))
    )
  )
  return { file, recorded }
}

test.each([false, true])("releases an unopened download once with failing cancel = %s", async (failCancel) => {
  const pending = pendingBody(undefined, failCancel)
  const { file, recorded } = await download(pending.body)
  expect(file.blobSha).toBe("cache-key")
  expect(pending.counts).toEqual({ pulls: 0, cancellations: 0 })
  await Effect.runPromise(Effect.all([file.release, file.release], { concurrency: "unbounded" }))
  expect(pending.counts).toEqual({ pulls: 0, cancellations: 1 })
  expect(await Effect.runPromise(Effect.flip(Stream.runDrain(file.stream)))).toMatchObject({ code: "transport" })
  expect(recorded.count(CodeStorage.fileTransfers, { outcome: "cancelled" })).toBe(1)
  expect(recorded.count(CodeStorage.fileTransfers, { outcome: "ok" })).toBe(0)
  expect(recorded.count(CodeStorage.bytesRead, { operation: "readFile" })).toBe(0)
})

test("completion owns its transfer record and later release is harmless", async () => {
  const { file, recorded } = await download("bytes", 5)
  await Effect.runPromise(Stream.runDrain(file.stream))
  await Effect.runPromise(file.release)
  expect(recorded.count(CodeStorage.bytesRead, { operation: "readFile" })).toBe(5)
  expect(recorded.count(CodeStorage.fileTransfers, { outcome: "ok" })).toBe(1)
  expect(recorded.count(CodeStorage.fileTransfers, { outcome: "cancelled" })).toBe(0)
})

test("releasing during a read leaves the consumer in control", async () => {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array([1]))
      controller.enqueue(new Uint8Array([2]))
      controller.close()
    }
  })
  const { file, recorded } = await download(body)
  const chunks = await Effect.runPromise(Stream.runCollect(Stream.tap(file.stream, () => file.release)))
  expect(chunks.flatMap((chunk) => [...chunk])).toEqual([1, 2])
  expect(recorded.count(CodeStorage.fileTransfers, { outcome: "ok" })).toBe(1)
  expect(recorded.count(CodeStorage.fileTransfers, { outcome: "cancelled" })).toBe(0)
})

test("a refused exchange closes the body without transferring ownership", async () => {
  const pending = pendingBody()
  const client = httpClient(async () => new Response(pending.body))
  const result = await Effect.runPromise(
    Effect.gen(function*() {
      const http = yield* HttpClient.HttpClient
      return yield* Effect.flip(ResponseLifetime.openStream(
        ResponseLifetime.execute(http, HttpClientRequest.get(origin)).pipe(Effect.andThen(Effect.fail("refused")))
      ))
    }).pipe(Effect.provide(client))
  )
  expect(result).toBe("refused")
  expect(pending.counts).toEqual({ pulls: 0, cancellations: 1 })
})

test("early stop still cancels and records one transfer", async () => {
  const pending = pendingBody("prefix")
  const { file, recorded } = await download(pending.body)
  await Effect.runPromise(Stream.runDrain(Stream.take(file.stream, 1)))
  await Effect.runPromise(file.release)
  expect(pending.counts.cancellations).toBe(1)
  expect(recorded.count(CodeStorage.fileTransfers, { outcome: "cancelled" })).toBe(1)
})

test.each(["invalid_response", "transport"] as const)("preserves %s after a body starts", async (outcome) => {
  const { file, recorded } = await download(outcome === "transport" ? brokenBody("part") : "part", 9)
  expect(await Effect.runPromise(Effect.flip(Stream.runDrain(file.stream)))).toMatchObject({ code: outcome })
  await Effect.runPromise(file.release)
  expect(recorded.count(CodeStorage.fileTransfers, { outcome })).toBe(1)
  expect(recorded.count(CodeStorage.fileTransfers, { outcome: "cancelled" })).toBe(0)
})

test("a host scope can discard an unused proxy response without pulling", async () => {
  const pending = pendingBody()
  const recorded = telemetry()
  const scope = Effect.runSync(Scope.make())
  const response = await Effect.runPromise(recorded.provide(
    GitProxy.uploadPack(info(), { url: origin }, undefined, { responseScope: scope }).pipe(
      Effect.provide(httpClient(async () => new Response(pending.body)))
    )
  ))
  expect(response.status).toBe(200)
  expect(pending.counts).toEqual({ pulls: 0, cancellations: 0 })
  await Effect.runPromise(Scope.close(scope, Exit.void))
  expect(pending.counts).toEqual({ pulls: 0, cancellations: 1 })
  expect(recorded.count(GitProxy.requests, { service: "info-refs", outcome: "broken" })).toBe(1)
  await expect(HttpServerResponse.toWeb(response).text()).rejects.toThrow()
})

test.each([false, true])("a consumed proxy response records success once with scope = %s", async (scoped) => {
  const recorded = telemetry()
  const scope = Effect.runSync(Scope.make())
  const response = await Effect.runPromise(recorded.provide(
    GitProxy.uploadPack(info(), { url: origin }, undefined, scoped ? { responseScope: scope } : undefined).pipe(
      Effect.provide(httpClient(async () => new Response("body")))
    )
  ))
  expect(await HttpServerResponse.toWeb(response).text()).toBe("body")
  await Effect.runPromise(Scope.close(scope, Exit.void))
  expect(recorded.count(GitProxy.requests, { service: "info-refs", outcome: "ok" })).toBe(1)
  expect(recorded.count(GitProxy.requests, { service: "info-refs", outcome: "broken" })).toBe(0)
})

test.each(
  [
    [200, "ref_not_found"],
    [404, "not_found"],
    [503, "unavailable"],
    [204, "invalid_response"],
    [0, "transport"]
  ] as const
)("scoped lookup status %s records %s and returns 502", async (status, outcome) => {
  const recorded = telemetry()
  const seen: Array<GitProxy.Observation> = []
  const response = await Effect.runPromise(recorded.provide(
    GitProxy.uploadPack(info(), { url: origin }, "main", { onResponse: (value) => seen.push(value) }).pipe(
      Effect.provide(httpClient(async () => {
        if (!status) throw new TypeError("offline")
        return new Response(status === 200 ? "0000" : null, {
          status,
          headers: { "content-type": "application/x-git-upload-pack-result" }
        })
      }))
    )
  ))
  expect(response.status).toBe(502)
  expect(seen).toEqual([{ service: "info-refs", source: "proxy", outcome, status: 502 }])
  expect(recorded.count(GitProxy.requests, { service: "info-refs", outcome })).toBe(1)
  expect(recorded.logs.at(-1)?.annotations).toMatchObject({ outcome, status: 502 })
})
