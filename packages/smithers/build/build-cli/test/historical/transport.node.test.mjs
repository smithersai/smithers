import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer } from "node:http"
import { test } from "node:test"
import { setImmediate as yieldTurn } from "node:timers/promises"
import { Response as UndiciResponse } from "undici"
import {
  createEndpointTransport,
  createSharedOperationGroup,
  discardResponseBody,
  readBoundedStreamBytes
} from "../../src/internal/RemoteCacheTransport.ts"

const response = (chunks, headers = {}) =>
  new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk)
        controller.close()
      }
    }),
    { headers }
  )
const bytes = (...xs) => Uint8Array.from(xs)

test("bounded native streams reject declared truncation, overflow, bad sizes and excess chunks", async () => {
  assert.deepEqual(
    await readBoundedStreamBytes(response([bytes(1, 2), bytes(3)], { "content-length": "3" }), 3, 2),
    Buffer.from([1, 2, 3])
  )
  for (const declared of ["2", "4", "-1", "1.5", "NaN", "9007199254740992"]) {
    assert.equal(
      await readBoundedStreamBytes(response([bytes(1, 2, 3)], { "content-length": declared }), 3, 2),
      undefined,
      declared
    )
  }
  assert.equal(await readBoundedStreamBytes(response([bytes(), bytes(), bytes(1)]), 10, 2), undefined)
  assert.equal(await readBoundedStreamBytes(response([bytes(1, 2), bytes(3, 4)]), 3, 10), undefined)
  // Encoded length is wire length, not transparently decoded length.
  assert.deepEqual(
    await readBoundedStreamBytes(
      response([bytes(1, 2, 3, 4)], { "content-length": "2", "content-encoding": "gzip" }),
      4,
      2
    ),
    Buffer.from([1, 2, 3, 4])
  )
})

test("seed 0x57ea4: 2000 native stream partitions match independent byte accounting", async () => {
  let state = 0x57ea4
  const next = (n) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state % n
  }
  for (let i = 0; i < 2000; i++) {
    const chunks = Array.from({ length: next(12) }, () => Uint8Array.from({ length: next(30) }, () => next(256)))
    const total = chunks.reduce((n, c) => n + c.length, 0), limit = next(160), maxChunks = next(14)
    const declared = next(3) ? undefined : next(180)
    const actual = await readBoundedStreamBytes(
      response(chunks, declared === undefined ? {} : { "content-length": String(declared) }),
      limit,
      maxChunks
    )
    const valid = chunks.length <= maxChunks && total <= limit &&
      (declared === undefined || declared <= limit && declared === total)
    assert.deepEqual(actual, valid ? Buffer.concat(chunks) : undefined, `seed=0x57ea4 iteration=${i}`)
  }
})

test("cancelling a pending stream read cancels its producer and preserves exact reason", async () => {
  let cancelled = false
  const body = new ReadableStream({
      cancel() {
        cancelled = true
      }
    }),
    controller = new AbortController(),
    reason = Error("cancelled by caller")
  const read = readBoundedStreamBytes(new Response(body), 100, 10, controller.signal)
  controller.abort(reason)
  await assert.rejects(read, (error) => error === reason)
  assert.equal(cancelled, true)
  assert.equal(body.locked, false)
})

test("one cancelled coalesced waiter cannot abort another; last cancellation aborts underlying work", async () => {
  const group = createSharedOperationGroup(), gate = Promise.withResolvers(), started = Promise.withResolvers()
  let starts = 0, signal
  const start = (s) => {
    starts++
    signal = s
    started.resolve()
    return gate.promise
  }
  const a = new AbortController(), b = new AbortController()
  const first = group.runOrJoin("key", start, { signal: a.signal }),
    second = group.runOrJoin("key", start, { signal: b.signal })
  await started.promise
  a.abort("first cancelled")
  assert.equal((await first)._tag, "cancelled")
  assert.equal(signal.aborted, false)
  assert.equal(starts, 1)
  gate.resolve("actual result")
  assert.deepEqual(await second, { _tag: "resolved", value: "actual result", coalesced: true })
  const pending = Promise.withResolvers(), ready = Promise.withResolvers(), c = new AbortController()
  const last = group.runOrJoin("last", (s) => {
    signal = s
    ready.resolve()
    return pending.promise
  }, { signal: c.signal })
  await ready.promise
  c.abort("last cancelled")
  assert.equal((await last)._tag, "cancelled")
  assert.equal(signal.aborted, true)
  pending.resolve("cleaned")
  await group.drain(100)
})

test("unread real HTTP cache response survives collection until consumer drains it", async () => {
  assert.equal(typeof global.gc, "function", "run transport suite with node --expose-gc")
  let release, requests = 0
  const server = createServer((request, result) => {
    requests++
    result.writeHead(200, { "content-length": "6" })
    result.write("abc")
    release = () => result.end("def")
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const endpoint = `http://127.0.0.1:${server.address().port}`
  const transport = await createEndpointTransport({ endpoint, connections: 2, customFetch: undefined, env: {} })
  try {
    assert.equal(transport.kind, "undici-pool")
    const response = await transport.fetch(endpoint + "/cas/blob", {})
    assert.equal(response.status, 200)
    // The original Response owns the stream. A plain {status, headers, body}
    // would pass the status check and leave cancellation to GC timing.
    assert.ok(response instanceof UndiciResponse)
    assert.equal(response.bodyUsed, false)
    for (let i = 0; i < 12; i++) {
      global.gc()
      await yieldTurn()
    }
    release()
    const controller = new AbortController(),
      timeout = setTimeout(() => controller.abort(Error("unread response stalled")), 5000)
    try {
      let result
      await assert.doesNotReject(async () => {
        result = await readBoundedStreamBytes(response, 6, 10, controller.signal)
      })
      assert.equal(result?.toString(), "abcdef")
      assert.equal(response.bodyUsed, true)
    } finally {
      clearTimeout(timeout)
    }
    assert.equal(requests, 1)
  } finally {
    release?.()
    await transport.close()
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  }
})

test("discarding a declared small native body drains it and releases the reader", async () => {
  let pulls = 0
  const complete = Promise.withResolvers()
  const body = new ReadableStream({
    pull(c) {
      pulls++
      if (pulls === 1) c.enqueue(bytes(1, 2))
      else {
        c.close()
        complete.resolve()
      }
    }
  })
  discardResponseBody(new Response(body, { headers: { "content-length": "2" } }))
  await complete.promise
  for (let i = 0; i < 5 && body.locked; i++) await yieldTurn()
  assert.equal(body.locked, false)
  assert.equal(pulls, 2)
})
