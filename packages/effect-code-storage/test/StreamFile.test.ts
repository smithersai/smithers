import { Effect, Layer, Redacted, Stream } from "effect"
import { beforeAll, expect, test } from "vitest"
import { CodeStorage } from "../src/index.ts"
import { httpClient, keyPair, ORG } from "./fixtures.ts"

let pem: string
beforeAll(async () => {
  pem = (await keyPair()).pem
})

// Exercise the public client, including its HTTP scope. No prefetch, so disposing
// before a read must not cause even a single pull from the underlying source.
const download = async (options: { complete?: boolean; failCancel?: boolean } = {}) => {
  const counts = { pulls: 0, cancellations: 0 }
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      counts.pulls++
      controller.enqueue(new Uint8Array([counts.pulls]))
      if (options.complete && counts.pulls === 2) controller.close()
    },
    cancel() {
      counts.cancellations++
      if (options.failCancel) throw new Error("injected cancellation failure")
    }
  }, { highWaterMark: 0 })
  const response = new Response(body, { headers: { "x-blob-sha": "blob" } })
  const layer = CodeStorage.CodeStorage.layer({ org: ORG, key: Redacted.make(pem) }).pipe(
    Layer.provide(httpClient(async () => response))
  )
  const file = await Effect.runPromise(
    CodeStorage.CodeStorage.use((client) => client.streamFile("repo", { path: "file" })).pipe(Effect.provide(layer))
  )
  expect(file.blobSha).toBe("blob")
  return { file, counts, body }
}

test.each([false, true])("release cancels once (failure = %s)", async (failCancel) => {
  const { counts, file } = await download({ failCancel })
  expect(counts).toEqual({ pulls: 0, cancellations: 0 })
  await Effect.runPromise(Effect.all([file.release, file.release], { concurrency: "unbounded" }))
  expect(counts).toEqual({ pulls: 0, cancellations: 1 })
  expect(await Effect.runPromise(Effect.flip(Stream.runDrain(file.stream)))).toMatchObject({ code: "transport" })
})

test("early stop releases a started download and later release is harmless", async () => {
  const { counts, file } = await download()
  await Effect.runPromise(Stream.runDrain(Stream.take(file.stream, 1)))
  await Effect.runPromise(file.release)
  expect(counts.cancellations).toBe(1)
})

test("release during a read leaves the stream with the reader through EOF", async () => {
  const { body, counts, file } = await download({ complete: true })
  const chunks = await Effect.runPromise(Stream.runCollect(Stream.tap(file.stream, () => file.release)))
  expect(chunks.flatMap((chunk) => [...chunk])).toEqual([1, 2])
  await Effect.runPromise(file.release)
  expect(counts).toEqual({ pulls: 2, cancellations: 0 })
  expect(body.locked).toBe(false)
  expect(await Effect.runPromise(Effect.flip(Stream.runDrain(file.stream)))).toMatchObject({ code: "transport" })
})
