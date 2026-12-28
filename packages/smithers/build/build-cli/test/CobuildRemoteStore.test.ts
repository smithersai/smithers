/**
 * Branch coverage for the remote cobuild client: endpoint and credential
 * validation, bounded response decoding, backoff parsing, redaction, failure
 * accounting, and cancellation. Every transport is an in-process function.
 */
import { getEventListeners } from "node:events"
import { describe, expect, it } from "vitest"
import { cobuildKey, type CobuildStore } from "../src/internal/CobuildProtocol.ts"
import { makeRemoteStore, type RemoteStoreOptions } from "../src/internal/CobuildRemoteStore.ts"

const maximumResponseBytes = 64 * 1024
const maximumResponseChunks = 1_024
const endpoint = "https://cache.example.test"
const id = cobuildKey("remote-store-branches", "target")
const owner = "a".repeat(32)
const encoder = new TextEncoder()
const answer = JSON.stringify({ state: "owned", retryAfterMs: 0 })
const owned = { ok: true, state: "owned", retryAfterMs: 0 }
const invalidBody = {
  ok: false,
  kind: "unavailable",
  reason: "remote cobuild response body invalid or oversized"
}

const makeStore = (
  fetch: typeof globalThis.fetch,
  overrides: Partial<RemoteStoreOptions> = {}
): { readonly store: CobuildStore; readonly warnings: Array<string> } => {
  const warnings: Array<string> = []
  const store = makeRemoteStore({
    endpoint,
    writeToken: () => "write-credential",
    warn: (line) => warnings.push(line),
    fetch,
    ...overrides
  })
  return { store, warnings }
}

const closedStream = (chunks: ReadonlyArray<Uint8Array>): ReadableStream<Uint8Array> =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk)
      controller.close()
    }
  })

/** Stays open after its chunks and rejects cancellation after recording it. */
const openStream = <T>(
  chunks: ReadonlyArray<T>,
  cancellations: Array<string>
): ReadableStream<T> =>
  new ReadableStream<T>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk)
    },
    cancel() {
      cancellations.push("cancelled")
      return Promise.reject(new Error("cancel failed"))
    }
  })

describe("CobuildRemoteStore endpoint validation", () => {
  it.each([
    ["oversized text", `${endpoint}/${"a".repeat(8 * 1024)}`, "must be bounded well-formed text"],
    ["a lone surrogate", `${endpoint}/\ud800`, "must be bounded well-formed text"],
    ["a non-HTTP loopback scheme", "ftp://localhost/", "must use HTTPS"],
    ["a password without a username", "https://:password@cache.example.test", "must not contain credentials"],
    ["a fragment", `${endpoint}/#fragment`, "must not contain a query or fragment"],
    ["an unparseable URL", "not a url", "Invalid URL"]
  ])("rejects %s", (_name, value, message) => {
    expect(() => makeRemoteStore({ endpoint: value, writeToken: () => undefined, warn: () => {} })).toThrow(message)
  })

  it.each([
    ["  http://localhost:8080/base///  ", "http://localhost:8080/base"],
    ["http://[::1]:8080/", "http://[::1]:8080"]
  ])("normalizes %j and refuses redirects", async (value, base) => {
    const requests: Array<unknown> = []
    const { store } = makeStore(async (input, init) => {
      requests.push({ url: input, method: init?.method, redirect: init?.redirect, body: init?.body })
      return new Response(answer)
    }, { endpoint: value })

    expect(await store.send(id, "renew", owner)).toEqual(owned)
    expect(requests).toEqual([{
      url: `${base}/cobuild/${id}`,
      method: "POST",
      redirect: "error",
      body: JSON.stringify({ op: "renew", owner })
    }])
  })
})

describe("CobuildRemoteStore request validation", () => {
  it("rejects aborted or malformed requests before reading credentials", async () => {
    const calls: Array<string> = []
    const { store, warnings } = makeStore(async () => {
      calls.push("fetch")
      return new Response(answer)
    }, {
      writeToken: () => {
        calls.push("token")
        return "write-credential"
      }
    })
    const invalid = { ok: false, kind: "unavailable", reason: "invalid cobuild id or owner nonce" }

    expect(await store.send(id, "acquire", owner, AbortSignal.abort())).toEqual({
      ok: false,
      kind: "aborted",
      reason: "aborted"
    })
    expect(await store.send("../escape", "acquire", owner)).toEqual(invalid)
    expect(await store.send(id, "acquire", owner.toUpperCase())).toEqual(invalid)
    expect(calls).toEqual([])
    expect(warnings).toEqual([])
    expect(store.disabledReason?.()).toBeUndefined()
  })

  it.each([
    ["missing", undefined],
    ["blank", " \t "],
    ["oversized", "a".repeat(4_097)],
    ["containing whitespace", "two words"],
    ["non-ASCII", "cr\u00e9dential"]
  ])("disables itself without a request when the credential is %s", async (_name, token) => {
    let requests = 0
    const { store, warnings } = makeStore(async () => {
      requests += 1
      return new Response(answer)
    }, { writeToken: () => token })

    expect(await store.send(id, "acquire", owner)).toEqual({
      ok: false,
      kind: "unauthorized",
      reason: "write credential unavailable"
    })
    expect(await store.send(id, "acquire", owner)).toEqual({
      ok: false,
      kind: "unauthorized",
      reason: "remote cobuild disabled (unauthorized)"
    })
    expect(requests).toBe(0)
    expect(warnings).toEqual(["smthrs: remote cobuild disabled: write credential unavailable"])
  })

  it("trims a credential and accepts the maximum length", async () => {
    const token = "a".repeat(4_096)
    const authorizations: Array<string | null> = []
    const { store } = makeStore(async (_input, init) => {
      authorizations.push(new Headers(init?.headers).get("authorization"))
      return new Response(answer)
    }, { writeToken: () => ` ${token}\n` })

    expect(await store.send(id, "acquire", owner)).toEqual(owned)
    expect(authorizations).toEqual([`Bearer ${token}`])
  })
})

describe("CobuildRemoteStore response bounds", () => {
  it.each(["invalid", "1e3", "-1", "99999999999999999999", String(maximumResponseBytes + 1)])(
    "rejects content-length %j and cancels the unread body",
    async (length) => {
      const cancellations: Array<string> = []
      const { store } = makeStore(async () =>
        new Response(openStream([encoder.encode(answer)], cancellations), { headers: { "content-length": length } })
      )

      expect(await store.send(id, "acquire", owner)).toEqual(invalidBody)
      expect(cancellations).toEqual(["cancelled"])
    }
  )

  it.each([
    [undefined, "remote cobuild returned invalid JSON"],
    ["0", "remote cobuild returned invalid JSON"],
    ["5", invalidBody.reason]
  ])("rejects an absent body with content-length %j", async (length, reason) => {
    const { store } = makeStore(async () =>
      new Response(null, { headers: length === undefined ? {} : { "content-length": length } })
    )

    expect(await store.send(id, "acquire", owner)).toEqual({ ok: false, kind: "unavailable", reason })
  })

  it("requires the declared length to match the received bytes", async () => {
    const size = encoder.encode(answer).byteLength
    const respond = (length: number) => async (): Promise<Response> =>
      new Response(closedStream([encoder.encode(answer)]), { headers: { "content-length": String(length) } })

    expect(await makeStore(respond(size)).store.send(id, "acquire", owner)).toEqual(owned)
    expect(await makeStore(respond(size + 1)).store.send(id, "acquire", owner)).toEqual(invalidBody)
    expect(await makeStore(respond(size - 1)).store.send(id, "acquire", owner)).toEqual(invalidBody)
  })

  it("preserves every chunk of a body at the exact byte limit", async () => {
    const head = "{\"state\":\"busy\","
    const tail = "\"retryAfterMs\":7}"
    const padding = maximumResponseBytes - head.length - tail.length
    const { store } = makeStore(async () =>
      new Response(closedStream([
        encoder.encode(head),
        encoder.encode(" ".repeat(2_000)),
        encoder.encode(" ".repeat(padding - 2_000)),
        encoder.encode(tail)
      ]))
    )

    expect(await store.send(id, "acquire", owner)).toEqual({ ok: true, state: "busy", retryAfterMs: 7 })
  })

  it("cancels an undeclared body one byte over the limit", async () => {
    const cancellations: Array<string> = []
    const { store } = makeStore(async () =>
      new Response(openStream([new Uint8Array(maximumResponseBytes), new Uint8Array(1)], cancellations))
    )

    expect(await store.send(id, "acquire", owner)).toEqual(invalidBody)
    expect(cancellations).toEqual(["cancelled"])
  })

  it("bounds the chunk count even when chunks are empty", async () => {
    const empty = (count: number): Array<Uint8Array> => Array.from({ length: count }, () => new Uint8Array(0))
    const atLimit = makeStore(async () =>
      new Response(closedStream([...empty(maximumResponseChunks - 1), encoder.encode(answer)]))
    )
    expect(await atLimit.store.send(id, "acquire", owner)).toEqual(owned)

    const cancellations: Array<string> = []
    const overLimit = makeStore(async () => new Response(openStream(empty(maximumResponseChunks + 1), cancellations)))
    expect(await overLimit.store.send(id, "acquire", owner)).toEqual(invalidBody)
    expect(cancellations).toEqual(["cancelled"])
  })

  it("cancels a stream that yields a non-byte chunk", async () => {
    const cancellations: Array<string> = []
    // An injected transport may violate the byte-stream contract at runtime.
    const body = openStream<Uint8Array | string>([answer], cancellations)
    const { store } = makeStore(async () => new Response(body as ReadableStream<Uint8Array>))

    expect(await store.send(id, "acquire", owner)).toEqual(invalidBody)
    expect(cancellations).toEqual(["cancelled"])
  })

  it("rejects malformed UTF-8", async () => {
    const { store } = makeStore(async () => new Response(closedStream([new Uint8Array([0xc3, 0x28])])))

    expect(await store.send(id, "acquire", owner)).toEqual(invalidBody)
  })

  it("propagates a body stream failure", async () => {
    const { store, warnings } = makeStore(async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            controller.error(new Error("stream broke"))
          }
        })
      )
    )

    expect(await store.send(id, "acquire", owner)).toEqual({ ok: false, kind: "unavailable", reason: "stream broke" })
    expect(warnings).toEqual(["smthrs: remote cobuild unavailable (stream broke); failing open"])
  })

  it.each([
    ["{", "remote cobuild returned invalid JSON"],
    ["null", "remote cobuild returned malformed payload"],
    ["[]", "remote cobuild returned malformed payload"],
    ["{\"state\":\"unknown\",\"retryAfterMs\":0}", "remote cobuild returned malformed payload"],
    ["{\"state\":\"owned\"}", "remote cobuild returned malformed payload"],
    ["{\"state\":\"owned\",\"retryAfterMs\":-1}", "remote cobuild returned malformed payload"],
    ["{\"state\":\"owned\",\"retryAfterMs\":1e999}", "remote cobuild returned malformed payload"]
  ])("rejects payload %s", async (payload, reason) => {
    const { store, warnings } = makeStore(async () => new Response(payload))

    expect(await store.send(id, "acquire", owner)).toEqual({ ok: false, kind: "unavailable", reason })
    expect(warnings).toEqual([`smthrs: remote cobuild unavailable (${reason}); failing open`])
  })
})

describe("CobuildRemoteStore failure handling", () => {
  it.each([
    [401, "unauthorized"],
    [405, "unsupported"],
    [501, "unsupported"]
  ])("disables itself on HTTP %i as %s and stops sending", async (status, kind) => {
    let requests = 0
    const { store, warnings } = makeStore(async () => {
      requests += 1
      return new Response(null, { status })
    })

    expect(await store.send(id, "acquire", owner)).toEqual({ ok: false, kind, status, reason: `HTTP ${status}` })
    expect(await store.send(id, "acquire", owner)).toEqual({
      ok: false,
      kind,
      reason: `remote cobuild disabled (${kind})`
    })
    expect(store.disabledReason?.()).toBe(kind)
    expect(requests).toBe(1)
    expect(warnings).toHaveLength(1)
  })

  it("preserves the HTTP failure when body cancellation rejects", async () => {
    const cancellations: Array<string> = []
    const rejecting = openStream<Uint8Array>([], cancellations)

    const { store } = makeStore(async () => new Response(rejecting, { status: 500 }))
    expect(await store.send(id, "acquire", owner)).toEqual({
      ok: false,
      kind: "unavailable",
      status: 500,
      reason: "HTTP 500"
    })
    expect(cancellations).toEqual(["cancelled"])
  })

  it("warns once when concurrent requests are both refused", async () => {
    let requests = 0
    const { store, warnings } = makeStore(async () => {
      requests += 1
      return new Response(null, { status: 403 })
    })
    const refused = { ok: false, kind: "unauthorized", status: 403, reason: "HTTP 403" }

    expect(await Promise.all([store.send(id, "acquire", owner), store.send(id, "renew", owner)]))
      .toEqual([refused, refused])
    expect(requests).toBe(2)
    expect(warnings).toEqual(["smthrs: remote cobuild refused (HTTP 403); this credential may only read"])
  })

  it.each([
    ["an absent header", undefined, undefined, 1_000],
    ["a blank header", "", undefined, 1_000],
    ["an unparseable header", "soon", undefined, 1_000],
    ["zero seconds", "0", undefined, 50],
    ["excessive seconds", "120", undefined, 10_000],
    ["a past date", "Thu, 01 Jan 1970 00:00:00 GMT", undefined, 50],
    ["a distant date", "Fri, 31 Dec 9999 23:59:59 GMT", undefined, 10_000],
    ["an absent header under a lower ceiling", undefined, 250, 250],
    ["an unparseable header under a lower ceiling", "soon", 250, 250]
  ])("bounds the retry delay for %s", async (_name, header, maxRetryAfterMs, retryAfterMs) => {
    const { store, warnings } = makeStore(
      async () => new Response(null, { status: 429, headers: header === undefined ? {} : { "retry-after": header } }),
      { maxRetryAfterMs, consecutiveFailureLimit: 1 }
    )
    const throttled = { ok: false, kind: "throttled", status: 429, retryAfterMs, reason: "HTTP 429" }

    expect(await store.send(id, "acquire", owner)).toEqual(throttled)
    expect(await store.send(id, "acquire", owner)).toEqual(throttled)
    expect(store.disabledReason?.()).toBeUndefined()
    expect(warnings).toEqual(["smthrs: remote cobuild throttled (HTTP 429); backing off"])
  })

  it("resets the failure count after a success and warns once before disabling", async () => {
    const statuses = [503, 503, 200, 503, 503, 503]
    const { store, warnings } = makeStore(async () => {
      const status = statuses.shift()
      return status === 200 ? new Response(answer) : new Response(null, { status: status ?? 500 })
    })

    for (let request = 0; request < 5; request += 1) await store.send(id, "renew", owner)
    expect(store.disabledReason?.()).toBeUndefined()
    await store.send(id, "renew", owner)
    expect(store.disabledReason?.()).toBe("unavailable")
    expect(statuses).toEqual([])
    expect(warnings).toEqual([
      "smthrs: remote cobuild unavailable (HTTP 503); failing open",
      "smthrs: remote cobuild disabled after 3 failures (HTTP 503)"
    ])
  })

  it("counts transport rejections, including non-Error causes, toward the limit", async () => {
    const { store, warnings } = makeStore(() => Promise.reject("offline"))
    const failure = { ok: false, kind: "unavailable", reason: "offline" }

    expect(await store.send(id, "acquire", owner)).toEqual(failure)
    expect(await store.send(id, "acquire", owner)).toEqual(failure)
    expect(store.disabledReason?.()).toBeUndefined()
    expect(await store.send(id, "acquire", owner)).toEqual(failure)
    expect(store.disabledReason?.()).toBe("unavailable")
    expect(warnings).toEqual([
      "smthrs: remote cobuild unavailable (offline); failing open",
      "smthrs: remote cobuild disabled after 3 failures: offline"
    ])
  })

  it("redacts both credentials and flattens control characters", async () => {
    const reason = "denied [redacted] [redacted]"
    const { store, warnings } = makeStore(
      () => Promise.reject(new Error("denied\r\n\u0000write-credential\tread-credential")),
      { readToken: () => "read-credential" }
    )

    expect(await store.send(id, "acquire", owner)).toEqual({ ok: false, kind: "unavailable", reason })
    expect(warnings).toEqual([`smthrs: remote cobuild unavailable (${reason}); failing open`])
  })

  it.each([
    ["throws", (): string => {
      throw new Error("read-credential")
    }],
    ["is empty", (): string => ""],
    ["is unavailable", (): undefined => undefined]
  ])("still redacts the write credential when the read credential %s", async (_name, readToken) => {
    const { store } = makeStore(() => Promise.reject(new Error("denied write-credential")), { readToken })

    expect(await store.send(id, "acquire", owner)).toEqual({
      ok: false,
      kind: "unavailable",
      reason: "denied [redacted]"
    })
  })

  it.each([
    [300, "x".repeat(300)],
    [301, `${"x".repeat(300)}...`]
  ])("bounds a %i-character transport diagnostic", async (length, reason) => {
    const { store } = makeStore(() => Promise.reject(new Error("x".repeat(length))))

    expect(await store.send(id, "acquire", owner)).toEqual({ ok: false, kind: "unavailable", reason })
  })
})

describe("CobuildRemoteStore cancellation", () => {
  it("aborts a stalled response body and forwards the caller's reason", async () => {
    const controller = new AbortController()
    const reading = Promise.withResolvers<void>()
    const reason = new Error("caller stopped")
    const signals: Array<AbortSignal> = []
    const { store, warnings } = makeStore(async (_input, init) => {
      if (init?.signal instanceof AbortSignal) signals.push(init.signal)
      return new Response(
        new ReadableStream<Uint8Array>({
          pull() {
            reading.resolve()
          }
        }, { highWaterMark: 0 })
      )
    }, { consecutiveFailureLimit: 1, requestTimeoutMs: 60_000 })

    const result = store.send(id, "acquire", owner, controller.signal)
    await reading.promise
    controller.abort(reason)

    expect(await result).toEqual({ ok: false, kind: "aborted", reason: "aborted" })
    expect(signals).toHaveLength(1)
    expect(signals[0]?.aborted).toBe(true)
    expect(signals[0]?.reason).toBe(reason)
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0)
    expect(store.disabledReason?.()).toBeUndefined()
    expect(warnings).toEqual([])
  }, 2_000)

  it("detaches from the caller's signal after success and failure", async () => {
    const controller = new AbortController()
    const listeners: Array<number> = []
    let online = true
    const { store } = makeStore(async () => {
      listeners.push(getEventListeners(controller.signal, "abort").length)
      if (online) return new Response(answer)
      throw new Error("offline")
    })

    expect(await store.send(id, "acquire", owner, controller.signal)).toEqual(owned)
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0)
    online = false
    expect(await store.send(id, "renew", owner, controller.signal)).toEqual({
      ok: false,
      kind: "unavailable",
      reason: "offline"
    })
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0)
    expect(listeners).toEqual([1, 1])
  })
})
