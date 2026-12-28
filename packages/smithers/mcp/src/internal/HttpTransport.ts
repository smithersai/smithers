/**
 * JSON-RPC over the MCP Streamable HTTP transport.
 *
 * Every client message is one `POST` to the server's endpoint. A notification
 * is answered with `202 Accepted`; a request is answered either with one
 * `application/json` reply or with a `text/event-stream` whose events carry
 * server notifications, server requests, and finally the reply. The server's
 * `Mcp-Session-Id` from `initialize` is sent on every later message, together
 * with the negotiated `MCP-Protocol-Version`.
 *
 * Requests go through the `HttpClient` in context, which is the host's egress
 * client: its proxy, pinning, and capability checks apply unchanged, and a
 * destination the egress policy denies fails with `connection_closed`.
 *
 * A redirect is never followed: it would re-send the bearer credential, the
 * session id and the message to an address the caller did not name. A
 * protocol violation or an ended session is terminal: every later message
 * fails with that error and nothing more is sent.
 *
 * Out of scope: the optional standalone `GET` event stream, resuming a broken
 * event stream with `Last-Event-ID`, and OAuth discovery. An expired session
 * fails rather than re-initializing, so no request is ever replayed.
 *
 * @since 1.0.0-rc.1
 */

import { isRecord } from "@smthrs/canonical/Record"
import * as KernelHttpClient from "@smthrs/kernel/HttpClient"
import {
  Cause,
  Context,
  Deferred,
  Effect,
  Exit,
  Option,
  type Redacted,
  Result,
  type Scope,
  Stream,
  Tracer
} from "effect"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as Headers from "effect/http/Headers"
import * as HttpClient from "effect/http/HttpClient"
import type * as HttpClientError from "effect/http/HttpClientError"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import type { McpError } from "../McpError.ts"
import * as DiagnosticReporter from "./DiagnosticReporter.ts"
import * as JsonLimits from "./JsonLimits.ts"
import * as Limits from "./Limits.ts"
import * as Rpc from "./Rpc.ts"
import * as Transport from "./Transport.ts"

/**
 * Supplies the bearer credential for a Streamable HTTP server.
 *
 * `token` runs once per HTTP message, so a provider can rotate or refresh the
 * credential between messages. Its failure fails that message unchanged.
 *
 * @category models
 * @since 1.0.0-rc.1
 */
export interface AuthProvider {
  readonly token: Effect.Effect<Redacted.Redacted<string>, McpError>
}

/**
 * Options accepted by {@link connect}.
 *
 * @category models
 * @since 1.0.0-rc.1
 */
export interface ConnectOptions {
  /** The name this server is known by, for error messages only. */
  readonly server: string
  /** The server's MCP endpoint: an absolute `http:` or `https:` URL without credentials. */
  readonly url: string
  /** Bearer credential source. Requires HTTPS except on loopback. Omit when unneeded. */
  readonly authProvider?: AuthProvider | undefined
  /** Default deadline for a request/reply exchange. See {@link Transport.defaultRequestTimeoutMs}. */
  readonly requestTimeoutMs?: number | undefined
  /** Maximum UTF-8 bytes accepted in one inbound JSON-RPC message. See {@link Transport.defaultMaxFrameBytes}. */
  readonly maxFrameBytes?: number | undefined
  /** Maximum UTF-8 bytes emitted in one JSON-RPC message. See {@link Transport.defaultMaxOutboundFrameBytes}. */
  readonly maxOutboundFrameBytes?: number | undefined
  /** Maximum bytes read from one `text/event-stream` response. See {@link defaultMaxEventStreamBytes}. */
  readonly maxEventStreamBytes?: number | undefined
  /** Maximum server requests answered while one request awaits its reply. See {@link defaultMaxServerRequests}. */
  readonly maxServerRequests?: number | undefined
}

/**
 * Default maximum bytes read from one event-stream response (16 MiB), across
 * every event, comment and keep-alive it carries.
 *
 * @category constants
 * @since 1.0.0-rc.19
 */
export const defaultMaxEventStreamBytes = 16 * 1024 * 1024

/**
 * Default maximum server requests answered while one request awaits its
 * reply. Each answer is one outbound `POST`.
 *
 * @category constants
 * @since 1.0.0-rc.19
 */
export const defaultMaxServerRequests = 32

/** Deadline for the best-effort `DELETE` that ends a session on scope close. */
const sessionCloseMs = 1_000

/** A session id is visible ASCII only (0x21-0x7E). */
const validSessionId = /^[\x21-\x7e]+$/

const endpointOf = (url: string): URL | undefined => {
  if (!URL.canParse(url)) return undefined
  const parsed = new URL(url)
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined
  if (parsed.username !== "" || parsed.password !== "") return undefined
  return parsed
}

/**
 * Header names a host that records HTTP headers on spans must not see in
 * clear: the session id every later message is authorized by, and the headers
 * of a redirect, which name the endpoint under another address.
 */
const redactedHeaderNames: ReadonlyArray<string> = ["mcp-session-id", "location", "content-location"]

/**
 * The span attributes of an exchange that say nothing of the url's path or
 * query: the method, the origin and the answer.
 */
const originAttributes: ReadonlySet<string> = new Set([
  "http.request.method",
  "url.scheme",
  "server.address",
  "server.port",
  "http.response.status_code",
  "error.type"
])

const isHeaderAttribute = (key: string): boolean =>
  key.startsWith("http.request.header.") || key.startsWith("http.response.header.")

/**
 * The tracer an exchange opens its HTTP span on: the caller's own, with
 * nothing of the request left on the span.
 *
 * An MCP endpoint is often a capability url, with its key in the path or the
 * query. The HTTP client writes the whole url on its span and again in the
 * failure it ends the span with, and the answer or the transport error it ends
 * with holds the request. So only the attributes that name the method, the
 * origin and the answer are kept, with the headers a host chose to record, and
 * the span ends with the outcome alone: nothing on success, the refusing
 * status, or that the server could not be reached.
 */
const withoutRequest = (server: string) => (tracer: Tracer.Tracer): Tracer.Tracer =>
  Tracer.make({
    ...tracer,
    span(options) {
      const span = tracer.span(options)
      const end = span.end.bind(span)
      const attribute = span.attribute.bind(span)
      span.attribute = (key, value) => {
        if (originAttributes.has(key) || isHeaderAttribute(key)) attribute(key, value)
      }
      span.end = (endTime, exit) => {
        if (exit._tag === "Success") return end(endTime, Exit.void)
        if (Cause.hasInterruptsOnly(exit.cause)) return end(endTime, exit)
        const status = span.attributes.get("http.response.status_code")
        return end(
          endTime,
          Exit.fail(
            typeof status === "number"
              ? Limits.protocolError(server, `MCP server "${server}" answered with HTTP ${status}`)
              : Transport.closed(server, "is not reachable; transport details withheld")
          )
        )
      }
      return span
    }
  })

const utf8 = new TextEncoder()

/** The reply to a request: its result, or the failure for the server's own error reply. */
type Answer = Result.Result<unknown, McpError>

/** A nested reply POST decides its own terminal failures in post and deliver. */
type ReceiveError = McpError | { readonly _tag: "Undelivered"; readonly error: McpError }

/**
 * Forces `redirect: "manual"` on the fetch options a fetch-backed client
 * reads, keeping every other option the host set. The kernel's guarded client
 * reads the same option as the caller's choice not to follow a redirect.
 */
const manualRedirects = (context: Context.Context<Scope.Scope>): Context.Context<Scope.Scope> =>
  Context.add(context, FetchHttpClient.RequestInit, {
    ...Context.getOrUndefined(context, FetchHttpClient.RequestInit),
    redirect: "manual"
  })

const mediaType = (header: string | undefined): string => (header ?? "").split(";")[0]!.trim().toLowerCase()

/**
 * Opens a Streamable HTTP session and returns a live {@link Transport.Transport}.
 * No message is sent until the first request; the endpoint and limits are
 * checked first. Closing the calling scope ends the session with a
 * best-effort `DELETE` and rejects later traffic.
 *
 * @category constructors
 * @since 1.0.0-rc.1
 */
export const connect = (
  options: ConnectOptions
): Effect.Effect<Transport.Transport, McpError, HttpClient.HttpClient | Scope.Scope> =>
  Effect.gen(function*() {
    const server = options.server
    const diagnostic = yield* DiagnosticReporter.make(server)
    const requestTimeoutMs = options.requestTimeoutMs ?? Transport.defaultRequestTimeoutMs
    const maxFrameBytes = options.maxFrameBytes ?? Transport.defaultMaxFrameBytes
    const maxOutboundFrameBytes = options.maxOutboundFrameBytes ?? Transport.defaultMaxOutboundFrameBytes
    const maxEventStreamBytes = options.maxEventStreamBytes ?? defaultMaxEventStreamBytes
    const maxServerRequests = options.maxServerRequests ?? defaultMaxServerRequests
    yield* Limits.checkPositiveIntegers(server, [
      ["requestTimeoutMs", requestTimeoutMs],
      ["maxFrameBytes", maxFrameBytes],
      ["maxOutboundFrameBytes", maxOutboundFrameBytes],
      ["maxEventStreamBytes", maxEventStreamBytes],
      ["maxServerRequests", maxServerRequests]
    ])
    const endpoint = endpointOf(options.url)
    if (endpoint === undefined) {
      return yield* Effect.fail(Limits.protocolError(
        server,
        `MCP server "${server}" url must be an absolute http or https URL without credentials`
      ))
    }
    const loopback = endpoint.hostname === "localhost" || endpoint.hostname === "[::1]" ||
      /^127\.\d+\.\d+\.\d+$/.test(endpoint.hostname)
    if (options.authProvider !== undefined && endpoint.protocol === "http:" && !loopback) {
      return yield* Effect.fail(Limits.protocolError(
        server,
        `MCP server "${server}" bearer credentials require HTTPS except on loopback`
      ))
    }
    // Each message runs in its own scope, which aborts the HTTP request and
    // releases its body however the exchange ends.
    const client = HttpClient.withScope(yield* HttpClient.HttpClient)
    /**
     * Sends one HTTP message, keeping the endpoint and the session id out of
     * its span. A redirect is returned as the answer, never followed.
     */
    const send = (request: HttpClientRequest.HttpClientRequest) =>
      Effect.updateContext(client.execute(request), manualRedirects).pipe(
        Effect.updateService(Headers.CurrentRedactedNames, (names) => [...names, ...redactedHeaderNames]),
        // A host may name HTTP spans for their url. This one is named for its
        // method, as the client names it by default.
        Effect.provideService(HttpClient.SpanNameGenerator, (sent) => sent.method),
        Effect.updateService(Tracer.Tracer, withoutRequest(server))
      )
    const scope = yield* Effect.scope
    const closing = yield* Deferred.make<void>()

    let open = true
    let sessionId: string | undefined
    let protocolVersion: string | undefined
    let nextId = 0
    /** Set once the session cannot continue; every later message fails with it unsent. */
    let terminal: McpError | undefined

    /** Makes a protocol violation in what the server sent terminal for the session. */
    const latching = <A>(effect: Effect.Effect<A, ReceiveError>): Effect.Effect<A, McpError> =>
      Effect.mapError(effect, (error) => {
        if (error._tag === "Undelivered") return error.error
        if (error.code === "protocol_error") terminal = error
        return error
      })

    const unreachable = (error: HttpClientError.HttpClientError): McpError => {
      diagnostic("transport", error.message)
      return Option.isSome(KernelHttpClient.fromHttpClientError(error))
        ? Transport.closed(server, "is not reachable: egress to its URL is not granted")
        : Transport.closed(server, "is not reachable; transport details withheld")
    }

    const frameOf = (method: string, message: Rpc.OutboundMessage): Effect.Effect<Uint8Array, McpError> =>
      Effect.try({
        // Rpc.encode appends the stdio line terminator; an HTTP body has none.
        try: () => Rpc.encode(message).subarray(0, -1),
        catch: () => Limits.protocolError(server, `MCP server "${server}" could not encode a ${method} frame`)
      }).pipe(
        Effect.flatMap((frame) =>
          frame.byteLength <= maxOutboundFrameBytes
            ? Effect.succeed(frame)
            : Effect.fail(Limits.protocolError(
              server,
              `MCP server "${server}" tried to send a ${method} frame larger than ${maxOutboundFrameBytes} bytes`
            ))
        )
      )

    const withSession = (request: HttpClientRequest.HttpClientRequest): HttpClientRequest.HttpClientRequest => {
      let next = request
      if (sessionId !== undefined) next = HttpClientRequest.setHeader(next, "mcp-session-id", sessionId)
      if (protocolVersion !== undefined) {
        next = HttpClientRequest.setHeader(next, "mcp-protocol-version", protocolVersion)
      }
      return next
    }

    /** Reads a whole body, failing once it passes `maxFrameBytes`. */
    const readBody = (stream: Stream.Stream<Uint8Array, HttpClientError.HttpClientError>) =>
      stream.pipe(
        Stream.mapError(unreachable),
        Stream.runFoldEffect(
          () => ({ chunks: [] as Array<Uint8Array>, bytes: 0 }),
          (body, chunk) => {
            body.bytes += chunk.byteLength
            if (body.bytes > maxFrameBytes) {
              return Effect.fail(Limits.protocolError(server, `MCP frame exceeded ${maxFrameBytes} bytes`))
            }
            body.chunks.push(chunk)
            return Effect.succeed(body)
          }
        ),
        Effect.map((body) => {
          const joined = new Uint8Array(body.bytes)
          let offset = 0
          for (const chunk of body.chunks) {
            joined.set(chunk, offset)
            offset += chunk.byteLength
          }
          return new TextDecoder().decode(joined)
        })
      )

    const authorize = (request: HttpClientRequest.HttpClientRequest) =>
      options.authProvider === undefined
        ? Effect.succeed(request)
        : Effect.map(options.authProvider.token, (token) => HttpClientRequest.bearerToken(request, token))

    /**
     * Sends one message and returns the raw response, or fails with a
     * transport, status, or session failure.
     */
    const post = (method: string, message: Rpc.OutboundMessage, dispatched?: { value: boolean }) =>
      Effect.gen(function*() {
        if (!open) return yield* Effect.fail(Transport.closed(server, "connection scope closed"))
        if (terminal !== undefined) return yield* Effect.fail(terminal)
        const body = yield* frameOf(method, message)
        const request = yield* authorize(withSession(
          HttpClientRequest.post(endpoint).pipe(
            HttpClientRequest.setHeader("accept", "application/json, text/event-stream"),
            HttpClientRequest.bodyUint8Array(body, "application/json")
          )
        ))
        const sentSession = sessionId !== undefined
        if (dispatched !== undefined) dispatched.value = true
        const response = yield* Effect.mapError(send(request), unreachable)
        if (response.status === 404 && sentSession) {
          // The session is gone: nothing more is sent under its id, not even
          // the `DELETE` that would end it.
          terminal = Transport.closed(server, "ended the session; reconnect to continue")
          sessionId = undefined
          return yield* Effect.fail(terminal)
        }
        // Status 0 is what a fetch host reports for a redirect it was told not to follow.
        if ((response.status >= 300 && response.status <= 399) || response.status === 0) {
          diagnostic("remote-error", { status: response.status })
          // Terminal: a server that redirects is sent no further credential, session id or message,
          // not even the `DELETE` that would end the session.
          terminal = Limits.protocolError(
            server,
            `MCP server "${server}" answered ${method} with an HTTP ${response.status} redirect, which is not followed`
          )
          sessionId = undefined
          return yield* Effect.fail(terminal)
        }
        if (response.status < 200 || response.status > 299) {
          diagnostic("remote-error", { status: response.status })
          return yield* Effect.fail(Limits.protocolError(
            server,
            `MCP server "${server}" answered ${method} with HTTP ${response.status}`
          ))
        }
        return response
      })

    /**
     * Sends a notification or a reply to a server request. The server accepts
     * either with `202 Accepted` and no body; any other answer, such as a
     * `200` carrying a JSON-RPC error, is a protocol violation. The body is
     * never read past its first byte and never reported.
     */
    const deliver = (method: string, message: Rpc.OutboundMessage) =>
      Effect.scoped(Effect.flatMap(post(method, message), (response) =>
        latching(
          response.status !== 202
            ? Effect.fail(Limits.protocolError(
              server,
              `MCP server "${server}" answered ${method} with HTTP ${response.status}, not the 202 that accepts it`
            ))
            : response.stream.pipe(
              // A fetch host answers `new Response(null, { status: 202 })` with no body stream at all,
              // which is the empty body an acceptance carries.
              Stream.catch((error) => error.reason._tag === "EmptyBodyError" ? Stream.empty : Stream.fail(error)),
              Stream.mapError(unreachable),
              Stream.filter((chunk) => chunk.byteLength > 0),
              Stream.runHead,
              Effect.flatMap((chunk) =>
                Option.isNone(chunk)
                  ? Effect.void
                  : Effect.fail(Limits.protocolError(
                    server,
                    `MCP server "${server}" accepted ${method} with a body; an acceptance carries none`
                  ))
              )
            )
        )))

    /** Fails `effect` with `connection_closed`, interrupting it, when the scope closes first. */
    const untilClosed = <A>(effect: Effect.Effect<A, McpError>) =>
      Effect.raceFirst(
        effect,
        Effect.andThen(Deferred.await(closing), Effect.fail(Transport.closed(server, "connection scope closed")))
      )

    /**
     * Handles one inbound JSON-RPC message during request `id`: server
     * requests are answered, notifications dropped, and the reply returned.
     * The server's own error reply is returned, not failed: it answers the
     * request within the protocol, so it does not end the session.
     */
    const receiveMessage = (
      method: string,
      id: number,
      message: Rpc.Inbound,
      served: { count: number }
    ): Effect.Effect<Option.Option<Answer>, ReceiveError> =>
      Effect.gen(function*() {
        const jsonIssue = JsonLimits.checkParsed(message)
        if (jsonIssue !== undefined) {
          return yield* Effect.fail(
            Limits.protocolError(server, `MCP server "${server}" sent invalid JSON: ${jsonIssue}`)
          )
        }
        const reply = Rpc.classify(message)
        switch (reply._tag) {
          case "Notification":
            return Option.none()
          case "Request": {
            served.count += 1
            if (served.count > maxServerRequests) {
              return yield* Effect.fail(Limits.protocolError(
                server,
                `MCP server "${server}" sent more than ${maxServerRequests} requests while answering ${method}`
              ))
            }
            yield* deliver(
              "server-response",
              reply.method === "ping"
                ? { jsonrpc: "2.0", id: reply.id, result: {} }
                : { jsonrpc: "2.0", id: reply.id, error: { code: -32_601, message: "Method not found" } }
            ).pipe(Effect.mapError((error) => ({ _tag: "Undelivered", error } as const)))
            return Option.none()
          }
          case "Malformed":
            return yield* Effect.fail(Limits.protocolError(
              server,
              `MCP server "${server}" sent a malformed JSON-RPC reply: ${reply.reason}`
            ))
          case "UncorrelatedError":
            diagnostic("remote-error", { code: reply.code, message: reply.message, data: reply.data })
            return Option.none()
        }
        if (reply.id !== id) {
          return yield* Effect.fail(Limits.protocolError(
            server,
            `MCP server "${server}" answered ${method} with a reply to another request`
          ))
        }
        if (reply._tag === "Error") {
          diagnostic("remote-error", { code: reply.code, message: reply.message, data: reply.data })
          return Option.some(Result.fail(Transport.replyError(server, method, reply)))
        }
        return Option.some(Result.succeed(reply.result))
      })

    /**
     * Handles one JSON body or event: a message, or a JSON-RPC batch whose
     * messages are handled in order. Returns the reply to request `id` when
     * the frame carried it.
     */
    const receive = (
      method: string,
      id: number,
      text: string,
      served: { count: number }
    ): Effect.Effect<Option.Option<Answer>, ReceiveError> =>
      Effect.gen(function*() {
        const messages = Rpc.parseFrame(text)
        if (messages.length === 0) {
          return yield* Effect.fail(
            Limits.protocolError(server, `MCP server "${server}" sent a message that is not JSON-RPC`)
          )
        }
        let result = Option.none<Answer>()
        for (const message of messages) {
          const received = yield* receiveMessage(method, id, message, served)
          if (Option.isNone(result)) result = received
        }
        return result
      })

    /** Only default and explicit message events carry JSON-RPC. The last
     * event field wins, even if it follows the data. */
    const events = (stream: Stream.Stream<Uint8Array, HttpClientError.HttpClientError>) => {
      // Lines and events are bounded one by one; this bounds the response, so
      // comments and discarded events cannot hold a request open at no cost.
      let streamed = 0
      const bounded = Stream.mapEffect(Stream.mapError(stream, unreachable), (chunk) => {
        streamed += chunk.byteLength
        return streamed > maxEventStreamBytes
          ? Effect.fail(Limits.protocolError(
            server,
            `MCP server "${server}" sent an event stream longer than ${maxEventStreamBytes} bytes`
          ))
          : Effect.succeed(chunk)
      })
      const tooLarge = () => Effect.fail(Limits.protocolError(server, `MCP frame exceeded ${maxFrameBytes} bytes`))
      // Permit a full payload after "data: ". Metadata lines retain the
      // original limit, and the complete event is checked after joining.
      return Transport.lines(server, maxFrameBytes, bounded, { crTerminates: true, syntaxBytes: 6 }).pipe(
        Stream.mapAccumEffect(
          () => ({ type: "", data: undefined as string | undefined, bytes: 0 }),
          (event, line) => {
            if (line === "") {
              const data = event.type === "" || event.type === "message" ? event.data : undefined
              event.type = ""
              event.data = undefined
              event.bytes = 0
              // An event with empty data carries no message: a resumable
              // stream opens with one to hand the client its first event id.
              return Effect.succeed([event, data === undefined || data === "" ? [] : [data]] as const)
            }
            const colon = line.indexOf(":")
            const field = colon < 0 ? line : line.slice(0, colon)
            const value = colon < 0 ? "" : line.slice(colon + (line[colon + 1] === " " ? 2 : 1))
            if (field !== "data") {
              if (utf8.encode(line).byteLength > maxFrameBytes) return tooLarge()
              if (field === "event") event.type = value
              return Effect.succeed([event, []] as const)
            }
            event.bytes += utf8.encode(value).byteLength + (event.data === undefined ? 0 : 1)
            if (event.bytes > maxFrameBytes) return tooLarge()
            event.data = event.data === undefined ? value : `${event.data}\n${value}`
            return Effect.succeed([event, []] as const)
          }
        )
      )
    }

    const exchange = (method: string, params: unknown, id: number, dispatched: { value: boolean }) =>
      Effect.scoped(Effect.gen(function*() {
        const response = yield* post(method, { jsonrpc: "2.0", id, method, params }, dispatched)
        const result = yield* latching(Effect.gen(function*() {
          if (method === "initialize") {
            const header = response.headers["mcp-session-id"]
            if (header !== undefined && !validSessionId.test(header)) {
              return yield* Effect.fail(
                Limits.protocolError(server, `MCP server "${server}" sent an invalid session id`)
              )
            }
            sessionId = header
          }
          const served = { count: 0 }
          const type = mediaType(response.headers["content-type"])
          if (type === "application/json") {
            return yield* Effect.flatMap(readBody(response.stream), (text) => receive(method, id, text, served))
          }
          if (type === "text/event-stream") {
            return Option.flatten(
              yield* events(response.stream).pipe(
                Stream.mapEffect((data) => receive(method, id, data, served)),
                Stream.filter(Option.isSome),
                Stream.runHead
              )
            )
          }
          return yield* Effect.fail(Limits.protocolError(
            server,
            `MCP server "${server}" answered ${method} with an unsupported content type`
          ))
        }))
        if (Option.isNone(result)) {
          return yield* Effect.fail(Transport.closed(server, `closed its response before answering ${method}`))
        }
        const value = yield* Effect.fromResult(result.value)
        if (method === "initialize" && isRecord(value) && typeof value.protocolVersion === "string") {
          protocolVersion = value.protocolVersion
        }
        return value
      }))

    const notify = (method: string, params?: unknown, timeoutMs = requestTimeoutMs): Effect.Effect<void, McpError> =>
      Limits.isPositiveInteger(timeoutMs)
        ? untilClosed(deliver(method, { jsonrpc: "2.0", method, params })).pipe(
          Effect.timeoutOrElse({
            duration: timeoutMs,
            orElse: () => Effect.fail(Transport.timeout(server, method, timeoutMs))
          })
        )
        : Effect.fail(Limits.protocolError(server, "MCP notification timeout must be a positive integer"))

    const request = (
      method: string,
      params?: unknown,
      timeoutMs = requestTimeoutMs
    ): Effect.Effect<unknown, McpError> =>
      Effect.suspend(() => {
        if (!Limits.isPositiveInteger(timeoutMs)) {
          return Effect.fail(Limits.protocolError(server, "MCP request timeout must be a positive integer"))
        }
        const id = ++nextId
        const dispatched = { value: false }
        return exchange(method, params, id, dispatched).pipe(
          // Closing the HTTP response is not a cancellation in MCP; tell the
          // server explicitly, without delaying the deadline being reported.
          Effect.onInterrupt(() =>
            dispatched.value && open && method !== "initialize"
              ? Effect.asVoid(Effect.forkIn(
                Effect.ignore(notify("notifications/cancelled", {
                  requestId: id,
                  reason: Transport.cancellationReason
                })),
                scope
              ))
              : Effect.void
          ),
          untilClosed,
          Effect.timeoutOrElse({
            duration: timeoutMs,
            orElse: () => Effect.fail(Transport.timeout(server, method, timeoutMs))
          })
        )
      })

    yield* Effect.addFinalizer(() =>
      Effect.suspend(() => {
        open = false
        const ended = Deferred.succeed(closing, undefined)
        if (sessionId === undefined) return ended
        return Effect.andThen(
          ended,
          Effect.scoped(Effect.flatMap(authorize(withSession(HttpClientRequest.delete(endpoint))), send))
            .pipe(
              Effect.timeout(sessionCloseMs),
              Effect.ignore
            )
        )
      })
    )

    return { request, notify }
  })
