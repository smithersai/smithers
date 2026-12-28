/**
 * A read-only git smart HTTP proxy: the forge a sandbox clones and fetches
 * through, with the credential added outside the sandbox.
 *
 * A sandbox's guest holds no credential. Its remote is the proxy's own URL,
 * such as `http://forge.smithers.internal/<owner>/<name>`, and every request
 * it sends there reaches {@link uploadPack}, which:
 *
 * - admits only the two requests a clone or fetch makes:
 *   `GET …/info/refs?service=git-upload-pack` and `POST …/git-upload-pack`,
 *   protocol v0 or v2. Everything else, a push (`git-receive-pack`)
 *   included, is refused with 403 before anything is sent;
 * - sends it to the {@link GitRemote.Upstream} the host chose, which fixes
 *   the repository: the repository named in the guest's path is ignored;
 * - forwards only the headers git needs (`Content-Type`, `Content-Encoding` of
 *   the guest's own body, `Accept`, `Git-Protocol`), never the guest's own
 *   `Authorization`, and adds the upstream's credential;
 * - asks the upstream for an uncompressed answer (`Accept-Encoding:
 *   identity`) and streams it back with only its `Content-Type` and
 *   `Cache-Control`: the host's `fetch` decodes a compressed answer anyway
 *   (GitHub gzips `info/refs`), so a `Content-Encoding` passed on would name
 *   an encoding the bytes no longer have;
 * - never follows a redirect, which would carry the credential to an origin
 *   the host never chose: an upstream that answers 3xx is a 502 to the guest.
 *
 * Code Storage's guide to proxying git with your own auth has the same shape
 * (code.storage/docs/guides/proxy-git-with-your-own-auth, read 2026-10-20).
 *
 * Each request is one span, `GitProxy.uploadPack`, with its service and status,
 * ending when the response headers are ready. One count on `git_proxy_requests`
 * by `service` and `outcome` and one log record the full body transfer, so a pack
 * that breaks off counts as `broken`. Every upstream body byte counts on
 * `git_proxy_bytes_read`, and the log names the request's total. None carries a
 * credential, a path or content.
 *
 * @since 0.2.0
 */

import * as Cause from "effect/Cause"
import * as Channel from "effect/Channel"
import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as HttpBody from "effect/http/HttpBody"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import type * as HttpServerRequest from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Metric from "effect/Metric"
import * as Redacted from "effect/Redacted"
import * as Result from "effect/Result"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import * as GitRemote from "./GitRemote.ts"
import { isRedirect, withoutRedirects } from "./internal/redirects.ts"
import { execute, openStream, ownBody } from "./internal/response.ts"
import { negotiation, packet, validBranch } from "./internal/scopedGit.ts"

/**
 * Which part of a fetch a request is: the ref advertisement, or the pack
 * negotiation.
 *
 * @category models
 * @since 0.2.0
 */
export type Service = "info-refs" | "upload-pack"

/**
 * Whether a proxied git answer came from the proxy itself (refusal, scoped ref
 * read, redirect refusal, or upstream transport failure) or from the upstream
 * git remote.
 *
 * @category models
 * @since 0.2.0
 */
export type Source = "proxy" | "upstream"

/**
 * Bounded per-request receipt reported by {@link uploadPack} once the response
 * status is known. Never carries URLs, paths, headers, bodies, or credentials.
 *
 * @category models
 * @since 0.2.0
 */
export interface Observation {
  readonly service: Service | "refused"
  readonly source: Source
  readonly outcome: string
  readonly status: number
}

/**
 * Optional controls for {@link uploadPack}.
 *
 * @category models
 * @since 0.2.0
 */
export interface UploadPackOptions {
  /**
   * Optional lifetime for a host that may discard the returned response.
   * Closing it before the body starts cancels the exchange and records `broken`.
   * Keep it open until the server starts streaming or drops the response.
   */
  readonly responseScope?: Scope.Scope | undefined
  /**
   * Invoked once the proxy decides the response status (immediately for proxy
   * refusals/errors or as soon as upstream headers arrive, before returning the
   * response to the guest). Observer failures are ignored.
   */
  readonly onResponse?: ((observation: Observation) => void) | undefined
  /**
   * Scoped requests only: commits this proxy has already advertised to this
   * guest as the branch's tip. A fetch then downloads only what is new, and a
   * clone survives the branch moving after discovery. Pass only tips
   * {@link UploadPackOptions.onAdvertise} reported for the same guest and
   * branch: the guest learns whether the upstream still has each one.
   */
  readonly servedTips?: ReadonlyArray<string> | undefined
  /**
   * Scoped requests only: invoked with the tip each time discovery advertises
   * it, for the host to keep and pass back as `servedTips`. Its failures are
   * ignored.
   */
  readonly onAdvertise?: ((tip: string) => void) | undefined
}

/**
 * The counter {@link uploadPack} updates once per request:
 * `git_proxy_requests`, by `service` (`info-refs`, `upload-pack`, or
 * `refused`) and `outcome` (`ok`, `refused`, the upstream's status class
 * such as `4xx`, `transport` when it didn't answer, `redirect` when it
 * answered with a redirect, `unsupported_format` for a scoped SHA-256 tip,
 * `not_advertised` for a scoped guest that wants another commit than the
 * branch's tip, `too_large` for a scoped negotiation past its limit, the
 * remote error code for a failed branch lookup, or `broken` when the answer
 * broke off or was discarded), once the answer's body has ended. A request that
 * ends before its answer is `interrupted`, when the guest left, or `defect`.
 *
 * @category observability
 * @since 0.2.0
 */
export const requests: Metric.Counter<number> = Metric.counter("git_proxy_requests", {
  description: "Requests through the read-only git proxy, by service and outcome",
  incremental: true
})

/**
 * The counter of upstream body bytes {@link uploadPack} received:
 * `git_proxy_bytes_read`, by `service`, counted as each chunk arrives. With
 * `CodeStorage.bytesRead` it is the outbound transfer a host pays for. A scoped
 * request's branch lookup, one line, isn't counted.
 *
 * @category observability
 * @since 0.2.0
 */
export const bytesRead: Metric.Counter<number> = Metric.counter("git_proxy_bytes_read", {
  description: "Upstream response body bytes through the read-only git proxy, by service",
  incremental: true
})

/** The request headers git needs; any other, the guest's `Authorization` included, is dropped. */
const forwardedRequestHeaders: ReadonlyArray<string> = ["content-type", "content-encoding", "accept", "git-protocol"]

/** The response headers the guest gets back: never `Content-Encoding`, which the host's `fetch` has undone. */
const forwardedResponseHeaders: ReadonlyArray<string> = ["content-type", "cache-control"]

/**
 * Which service a request asks for, or `undefined` when the proxy refuses
 * it: only `GET <path>/info/refs?service=git-upload-pack` and
 * `POST <path>/git-upload-pack`.
 *
 * @category routing
 * @since 0.2.0
 */
export const classify = (method: string, url: string): Service | undefined => {
  if (!URL.canParse(url, "http://proxy")) return undefined
  const parsed = new URL(url, "http://proxy")
  if (method === "GET" && parsed.pathname.endsWith("/info/refs")) {
    return parsed.searchParams.size === 1 && parsed.searchParams.get("service") === "git-upload-pack"
      ? "info-refs"
      : undefined
  }
  if (method === "POST" && parsed.pathname.endsWith("/git-upload-pack") && parsed.search === "") {
    return "upload-pack"
  }
  return undefined
}

const statusClass = (status: number) => `${Math.floor(status / 100)}xx`

/** One request's records: its upstream bytes as they arrive, then one count and one log line. */
const recorder = (service: Service | "refused") =>
  Effect.map(Clock.currentTimeMillis, (startedAt) => {
    let bytes = 0
    let recorded = false
    const record = (outcome: string, status?: number) =>
      Effect.uninterruptible(Effect.gen(function*() {
        recorded = true
        const durationMs = (yield* Clock.currentTimeMillis) - startedAt
        yield* Metric.update(Metric.withAttributes(requests, { service, outcome }), 1)
        yield* Effect.logWithLevel(outcome === "ok" ? "Info" : "Warn")("git.proxy").pipe(
          Effect.annotateLogs({ service, outcome, ...(status === undefined ? {} : { status }), bytes, durationMs })
        )
      }))
    return {
      record,
      receive: (chunk: Uint8Array) => {
        bytes += chunk.length
        return Metric.update(Metric.withAttributes(bytesRead, { service }), chunk.length)
      },
      /** A request that ended with no answer: its guest left, or something died. */
      unanswered: (exit: Exit.Exit<unknown>) =>
        Exit.isSuccess(exit) || recorded
          ? Effect.void
          : record(Cause.hasDies(exit.cause) ? "defect" : "interrupted")
    }
  })

type Records = Effect.Success<ReturnType<typeof recorder>>

const exchange = (
  request: HttpServerRequest.HttpServerRequest,
  upstream: GitRemote.Upstream,
  branch: string | undefined,
  options: UploadPackOptions | undefined,
  service: Service | undefined,
  { receive, record }: Records
): Effect.Effect<HttpServerResponse.HttpServerResponse, never, HttpClient.HttpClient> =>
  Effect.gen(function*() {
    const onResponse = options?.onResponse
    const observe = (source: Source, outcome: string, status: number) =>
      onResponse === undefined
        ? Effect.void
        : Effect.sync(() => {
          try {
            onResponse({ service: service ?? "refused", source, outcome, status })
          } catch {
            // Observer failures must not alter the proxied git response.
          }
        })
    const annotate = (status: number) =>
      Effect.annotateCurrentSpan({
        "git.proxy.service": service ?? "refused",
        "http.response.status_code": status
      })
    const done = (outcome: string, status: number) =>
      observe("proxy", outcome, status).pipe(Effect.andThen(annotate(status)), Effect.andThen(record(outcome, status)))
    if (service === undefined) {
      yield* done("refused", 403)
      return HttpServerResponse.empty({ status: 403 })
    }
    let scopedBody: string | undefined
    if (branch !== undefined) {
      const encoding = request.headers["content-encoding"]
      const protocol = request.headers["git-protocol"]
      if (
        !validBranch(branch) ||
        (encoding !== undefined && encoding !== "identity" && encoding !== "gzip" && encoding !== "x-gzip") ||
        (protocol !== undefined && !/^version=[012]$/.test(protocol))
      ) {
        yield* done("refused", 403)
        return HttpServerResponse.empty({ status: 403 })
      }
      const tip = yield* GitRemote.ref(upstream, branch).pipe(
        Effect.tapError((error) => done(error.code, 502)),
        Effect.option
      )
      if (tip._tag === "None") {
        return HttpServerResponse.empty({ status: 502 })
      }
      // The scoped v0 advertisement and v2 lookup use Git's default object format (SHA-1).
      if (tip.value.length !== 40) {
        yield* done("unsupported_format", 502)
        return HttpServerResponse.empty({ status: 502 })
      }
      const servedTips = options?.servedTips ?? []
      if (service === "info-refs") {
        yield* Effect.sync(() => {
          try {
            options?.onAdvertise?.(tip.value)
          } catch {
            // A host that can't keep the tip serves this guest's next fetch whole.
          }
        })
        yield* done("ok", 200)
        // Git's stateless fetch acts on an ACK only in this mode, and a guest never served before has none coming.
        const acks = servedTips.length === 0 ? "" : "multi_ack_detailed "
        return HttpServerResponse.text(
          packet("# service=git-upload-pack\n") + "0000" +
            packet(`${tip.value} HEAD\0${acks}side-band-64k ofs-delta symref=HEAD:refs/heads/${branch}\n`) +
            packet(`${tip.value} refs/heads/${branch}\n`) + "0000",
          { headers: { "content-type": "application/x-git-upload-pack-advertisement", "cache-control": "no-store" } }
        )
      }
      const decoded = encoding === "gzip" || encoding === "x-gzip"
        ? request.stream.pipe(
          Stream.map((chunk) => new Uint8Array(chunk)),
          Stream.pipeThroughChannel(Channel.fromTransformStream({
            evaluate: () => new DecompressionStream("gzip"),
            onError: () => undefined
          }))
        )
        : request.stream
      const negotiated = yield* negotiation(decoded, tip.value, servedTips).pipe(Effect.result)
      if (Result.isFailure(negotiated)) {
        const status = negotiated.failure === "too_large" ? 413 : 403
        yield* done(negotiated.failure, status)
        return HttpServerResponse.empty({ status })
      }
      scopedBody = negotiated.success
      // Git's probe before a large request. The upstream has nothing to add, so it isn't asked.
      if (scopedBody === "") {
        yield* done("ok", 200)
        return HttpServerResponse.empty({
          headers: { "content-type": "application/x-git-upload-pack-result" },
          status: 200
        })
      }
    }
    const base = upstream.url.replace(/\/+$/, "")
    let outgoing = service === "info-refs"
      ? HttpClientRequest.get(`${base}/info/refs`).pipe(HttpClientRequest.setUrlParam("service", "git-upload-pack"))
      : HttpClientRequest.post(`${base}/git-upload-pack`).pipe(
        HttpClientRequest.setBody(
          HttpBody.stream(request.stream, request.headers["content-type"], undefined)
        )
      )
    if (scopedBody !== undefined) {
      outgoing = HttpClientRequest.bodyText(outgoing, scopedBody, "application/x-git-upload-pack-request")
    }
    for (const name of forwardedRequestHeaders) {
      if (branch !== undefined) continue
      const value = request.headers[name]
      if (value !== undefined) outgoing = HttpClientRequest.setHeader(outgoing, name, value)
    }
    outgoing = HttpClientRequest.setHeader(outgoing, "accept-encoding", "identity")
    if (upstream.authorization !== undefined) {
      outgoing = HttpClientRequest.setHeader(outgoing, "authorization", Redacted.value(upstream.authorization))
    }
    const client = yield* HttpClient.HttpClient
    const response = yield* execute(client, outgoing).pipe(
      withoutRedirects,
      Effect.mapError(() => "transport"),
      Effect.flatMap((answer) => isRedirect(answer.status) ? Effect.fail("redirect") : Effect.succeed(answer)),
      openStream,
      Effect.result
    )
    if (Result.isFailure(response)) {
      yield* done(response.failure, 502)
      return HttpServerResponse.empty({ status: 502 })
    }
    const answer = response.success
    yield* annotate(answer.status)
    const headers: Record<string, string> = {}
    for (const name of forwardedResponseHeaders) {
      const value = answer.headers[name]
      if (value !== undefined) headers[name] = value
    }
    const outcome = answer.status < 300 ? "ok" : statusClass(answer.status)
    // Observed before headers return to the guest so callers see the upstream status without racing body close.
    yield* observe("upstream", outcome, answer.status)
    // A server sends these with no body, so its stream would never run: neither recorded nor released.
    if (answer.status === 204 || answer.status === 205) {
      yield* answer.release
      yield* record(outcome, answer.status)
      return HttpServerResponse.empty({ status: answer.status, headers })
    }
    // The server streams the body after this handler has returned, with its own services: the record runs with the
    // request's, so it reaches the logger, metric registry and clock the request ran with.
    const context = yield* Effect.context<never>()
    // Recorded once the body has ended, the way the guest saw it: whole, or broken off.
    const body = answer.stream.pipe(
      Stream.tap((chunk) => receive(chunk).pipe(Effect.provideContext(context))),
      Stream.onExit((exit) =>
        record(Exit.isSuccess(exit) ? outcome : "broken", answer.status).pipe(Effect.provideContext(context))
      )
    )
    if (options?.responseScope === undefined) {
      return HttpServerResponse.stream(body, { status: answer.status, headers })
    }
    const owned = ownBody(
      body,
      answer.release.pipe(Effect.andThen(record("broken", answer.status).pipe(Effect.provideContext(context)))),
      () => new Error("Proxy response body already claimed")
    )
    yield* Scope.addFinalizer(options.responseScope, owned.release)
    return HttpServerResponse.stream(owned.stream, { status: answer.status, headers })
  })

/**
 * Answers one request from a guest by sending it to `upstream` with its
 * credential, or refuses it with 403. An optional `branch` confines the guest
 * to that branch: discovery negotiates protocol v0 and synthesizes HEAD and
 * that ref only. Fetch permits only its current tip, and the tips in
 * `options.servedTips`. Scoped access requires a SHA-1 repository. Scoped
 * requests are read as a stream, at most 32 MiB after gzip decoding, accept
 * protocol v0 only, and lose every have the host didn't serve, to avoid exposing
 * other objects through ACKs; one past a limit is 413, and the lone flush git
 * probes with before a large one is an empty 200. Shallow, partial, and
 * thin packs and arbitrary capabilities are refused. A failed scoped ref read is
 * 502.
 * Unscoped upstream failures come back as their
 * status; no answer at all, or a redirect, is 502. Requires the host's `HttpClient`.
 *
 * @category proxy
 * @since 0.2.0
 */
export const uploadPack = (
  request: HttpServerRequest.HttpServerRequest,
  upstream: GitRemote.Upstream,
  branch?: string,
  options?: UploadPackOptions
): Effect.Effect<HttpServerResponse.HttpServerResponse, never, HttpClient.HttpClient> => {
  const service = classify(request.method, request.url)
  return Effect.flatMap(recorder(service ?? "refused"), (records) =>
    Effect.onExit(
      exchange(request, upstream, branch, options, service, records),
      (exit) => records.unanswered(exit)
    )).pipe(Effect.withSpan("GitProxy.uploadPack", { kind: "server" }))
}
