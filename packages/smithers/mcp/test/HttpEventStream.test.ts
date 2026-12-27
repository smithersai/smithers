/**
 * Event-stream framing and session lifetime of the Streamable HTTP transport,
 * over a scripted `HttpClient`: no socket, no server process.
 */
import { Effect } from "effect"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import { describe, expect, it } from "vitest"
import * as HttpTransport from "../src/internal/HttpTransport.ts"
import type * as Transport from "../src/internal/Transport.ts"
import type { McpError } from "../src/McpError.ts"

interface Sent {
  readonly id?: string | number
  readonly method?: string
}

/** Runs one session against `answer`, recording every message the client sent. */
const session = async <A>(
  answer: (message: Sent) => Response,
  use: (transport: Transport.Transport) => Effect.Effect<A, McpError>,
  options: Pick<HttpTransport.ConnectOptions, "maxFrameBytes" | "maxEventStreamBytes"> = {}
): Promise<{ readonly value: A; readonly sent: ReadonlyArray<Sent> }> => {
  const sent: Array<Sent> = []
  const http = HttpClient.make((request) =>
    Effect.sync(() => {
      if (request.body._tag !== "Uint8Array") throw new Error("expected an encoded JSON body")
      const message = JSON.parse(new TextDecoder().decode(request.body.body)) as Sent
      sent.push(message)
      return HttpClientResponse.fromWeb(request, answer(message))
    })
  )
  const value = await Effect.runPromise(
    Effect.scoped(Effect.flatMap(
      HttpTransport.connect({ server: "remote", url: "https://mcp.example.test/mcp", ...options }),
      use
    )).pipe(Effect.provideService(HttpClient.HttpClient, http))
  )
  return { value, sent }
}

const eventStream = (text: string): Response => new Response(text, { headers: { "content-type": "text/event-stream" } })

const accepted = (): Response => new Response(null, { status: 202 })

const reply = (message: Sent, result: unknown = "ok"): string =>
  JSON.stringify({ jsonrpc: "2.0", id: message.id, result })

const ping = JSON.stringify({ jsonrpc: "2.0", id: "p1", method: "ping" })

/** One tool call, with its failure as a value. */
const call = (transport: Transport.Transport) =>
  Effect.match(transport.request("tools/call", { name: "add", arguments: {} }), {
    onFailure: (error) => ({ code: error.code, message: error.message }),
    onSuccess: (value) => ({ value })
  })

const twice = (transport: Transport.Transport) => Effect.all([call(transport), call(transport)])

describe("event types in an event stream", () => {
  const cases: ReadonlyArray<readonly [name: string, stream: (message: Sent) => string]> = [
    ["a named keep-alive before an untyped reply", (message) => `event: ping\ndata: {}\n\ndata: ${reply(message)}\n\n`],
    ["a type given after its data", (message) => `data: {}\nevent:ping\n\ndata: ${reply(message)}\n\n`],
    [
      "a named event shaped like a reply",
      (message) => `event: other\ndata: ${reply(message, "wrong")}\n\ndata: ${reply(message)}\n\n`
    ],
    ["a named event without data", (message) => `event: ping\n\ndata: ${reply(message)}\n\n`],
    ["an explicit message type", (message) => `event: message\ndata: ${reply(message)}\n\n`],
    ["an empty type", (message) => `event:\ndata: ${reply(message)}\n\n`],
    ["a cleared type", (message) => `event: other\nevent\ndata: ${reply(message)}\n\n`],
    ["a replaced type", (message) => `event: a\nevent:message\ndata: ${reply(message)}\n\n`],
    ["a CR-delimited heartbeat", (message) => `event: ping\rdata: {}\r\rdata: ${reply(message)}\r\r`],
    ["a named request", (message) => `event: other\ndata: ${ping}\n\ndata: ${reply(message)}\n\n`]
  ]

  it.each(cases)("reads the reply past %s and keeps the session", async (_name, stream) => {
    const { sent, value } = await session((message) => eventStream(stream(message)), twice)
    expect(value).toEqual([{ value: "ok" }, { value: "ok" }])
    expect(sent).toHaveLength(2)
  })
})

describe("a failure while answering a server request", () => {
  /** Sends a ping during the first call only; `answerPing` answers the client's reply to it. */
  const pinging = (answerPing: () => Response) => (message: Sent): Response => {
    if (message.method === undefined) return answerPing()
    return eventStream(`${message.id === 1 ? `data: ${ping}\n\n` : ""}data: ${reply(message)}\n\n`)
  }

  it("does not end the session when the reply gets a transient HTTP status", async () => {
    const { sent, value } = await session(pinging(() => new Response(null, { status: 503 })), twice)
    expect(value).toEqual([
      { code: "protocol_error", message: "MCP server \"remote\" answered server-response with HTTP 503" },
      { value: "ok" }
    ])
    expect(sent.map((message) => message.id)).toEqual([1, "p1", 2])
  })

  it("accepts a ping with an empty 202 and reads the following reply", async () => {
    const { sent, value } = await session(pinging(accepted), twice)
    expect(value).toEqual([{ value: "ok" }, { value: "ok" }])
    expect(sent.map((message) => message.id)).toEqual([1, "p1", 2])
  })

  it("propagates failed delivery even after a result in the same JSON batch", async () => {
    const { sent, value } = await session((message) => {
      if (message.method === undefined) return new Response(null, { status: 503 })
      return new Response(message.id === 1 ? `[${reply(message)},${ping}]` : reply(message), {
        headers: { "content-type": "application/json" }
      })
    }, twice)
    expect(value[0]).toMatchObject({ code: "protocol_error", message: expect.stringContaining("503") })
    expect(value[1]).toEqual({ value: "ok" })
    expect(sent.map((message) => message.id)).toEqual([1, "p1", 2])
  })

  it("still ends the session when the server answers the reply with something other than 202", async () => {
    const { sent, value } = await session(pinging(() => new Response(null, { status: 200 })), twice)
    expect(value[0]).toMatchObject({ code: "protocol_error" })
    expect(value[1]).toEqual(value[0])
    expect(sent.map((message) => message.id)).toEqual([1, "p1"])
  })

  it.each(["", "event: message\n"])("still ends the session on a malformed message with prefix %j", async (prefix) => {
    const { sent, value } = await session(() => eventStream(`${prefix}data: {}\n\n`), twice)
    expect(value[0]).toEqual({
      code: "protocol_error",
      message: "MCP server \"remote\" sent a message that is not JSON-RPC"
    })
    expect(value[1]).toEqual(value[0])
    expect(sent).toHaveLength(1)
  })
})

describe("maxFrameBytes over HTTP", () => {
  const maxFrameBytes = 128

  /** Keep one multi-byte character in each reply to test UTF-8 accounting. */
  const sized = (message: Sent, bytes: number): string =>
    reply(message, "é" + "x".repeat(bytes - new TextEncoder().encode(reply(message, "é")).byteLength))

  const framings: ReadonlyArray<readonly [name: string, respond: (text: string) => Response]> = [
    ["a JSON body", (text) => new Response(text, { headers: { "content-type": "application/json" } })],
    ["an event with a space after the colon", (text) => eventStream(`data: ${text}\n\n`)],
    ["an event with no space after the colon", (text) => eventStream(`data:${text}\n\n`)]
  ]

  it.each(framings)("bounds the message, not its framing, in %s", async (_name, respond) => {
    for (const bytes of [maxFrameBytes - 6, maxFrameBytes - 5, maxFrameBytes]) {
      const { value } = await session((message) => respond(sized(message, bytes)), call, { maxFrameBytes })
      expect(value, `${bytes} bytes`).toEqual({ value: expect.stringMatching(/^éx+$/) })
    }
    const { value } = await session((message) => respond(sized(message, maxFrameBytes + 1)), call, { maxFrameBytes })
    expect(value).toEqual({ code: "protocol_error", message: `MCP frame exceeded ${maxFrameBytes} bytes` })
  })

  it("bounds the payload of an event split over several data lines", async () => {
    const line = "x".repeat(maxFrameBytes / 2)
    const { value } = await session(() => eventStream(`data: ${line}\ndata: ${line}\n\n`), call, { maxFrameBytes })
    expect(value).toEqual({ code: "protocol_error", message: `MCP frame exceeded ${maxFrameBytes} bytes` })
  })

  it("reads a full UTF-8 frame with event fields and CRLFs split between chunks", async () => {
    const { value } = await session(
      (message) => {
        const bytes = new TextEncoder().encode(
          `event: ping\r\ndata: {}\r\n\r\nevent: message\r\ndata: ${sized(message, maxFrameBytes)}\r\n\r\n`
        )
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              for (const byte of bytes) controller.enqueue(Uint8Array.of(byte))
              controller.close()
            }
          }),
          { headers: { "content-type": "text/event-stream" } }
        )
      },
      call,
      { maxFrameBytes }
    )
    expect(value).toEqual({ value: expect.stringMatching(/^éx+$/) })
  })

  it.each([0, 6])("bounds a single comment line above the limit by %s extra bytes plus the colon", async (extra) => {
    const comment = `:${"x".repeat(maxFrameBytes + extra)}`
    const { value } = await session(() => eventStream(`${comment}\n\n`), call, { maxFrameBytes })
    expect(value).toEqual({ code: "protocol_error", message: `MCP frame exceeded ${maxFrameBytes} bytes` })
  })

  it("counts an empty data field and the newline before the next data field", async () => {
    const { value } = await session(
      (message) => {
        const json = sized(message, maxFrameBytes - 1)
        const split = json.indexOf(",") + 1
        return eventStream(`data: ${json.slice(0, split)}\ndata\ndata: ${json.slice(split)}\n\n`)
      },
      call,
      {
        maxFrameBytes
      }
    )
    expect(value).toEqual({ code: "protocol_error", message: `MCP frame exceeded ${maxFrameBytes} bytes` })
  })

  it("counts both event and stream bytes for discarded heartbeats", async () => {
    const replyAfterHeartbeat = (message: Sent) =>
      eventStream(`event: ping\ndata: ${"x".repeat(64)}\ndata: ${"x".repeat(64)}\n\ndata: ${reply(message)}\n\n`)
    const event = await session(replyAfterHeartbeat, call, { maxFrameBytes })
    expect(event.value).toMatchObject({ code: "protocol_error", message: `MCP frame exceeded ${maxFrameBytes} bytes` })
    const stream = await session(replyAfterHeartbeat, call, { maxEventStreamBytes: maxFrameBytes })
    expect(stream.value).toMatchObject({
      code: "protocol_error",
      message: expect.stringContaining("event stream longer")
    })
  })
})
