/**
 * The hosted HTTP API and SSE stream under `/api/ci/v1/repos/{repo}/lines/{line}`, as a web-standard
 * `Request → Response` handler that runs on any host.
 *
 * Reads answer `200` with `ETag` set to the quoted line revision; writes take `Idempotency-Key` and `If-Match`
 * and answer `202` with a `Location` for the operation. Idempotent replay is decided before the revision check, a
 * reused key with another body is `409`, a stale `If-Match` is `412` with the current revision, and an expired event
 * cursor is `410`. Bodies over 64 KiB are refused. `GET /events` with `Accept: text/event-stream` answers the events
 * after the cursor (or `Last-Event-ID`) as SSE frames, `id` the sequence and `event` the type; the client reconnects
 * with `Last-Event-ID` to follow the line.
 *
 * @since 1.0.0
 */

import type { Method } from "./Schema.ts"
import type { ErrorBody, ErrorCode, Event } from "./Wire.ts"

/**
 * The HTTP status of each error code.
 *
 * @category constants
 * @since 1.0.0
 */
export const ERROR_STATUS: Readonly<Record<ErrorCode, number>> = {
  invalid: 400,
  unauthenticated: 401,
  denied: 403,
  missing: 404,
  conflict: 409,
  expired: 410,
  stale: 412,
  unsupported: 422,
  incomplete: 422,
  locked: 423,
  limited: 429,
  failed: 422,
  unavailable: 503,
  unknown: 503
}

/**
 * The largest request body, in bytes.
 *
 * @category constants
 * @since 1.0.0
 */
export const MAX_BODY_BYTES = 64 * 1024

/**
 * How often an open SSE stream sends a comment heartbeat.
 *
 * @category constants
 * @since 1.0.0
 */
export const HEARTBEAT_MS = 15_000

/**
 * What the handler needs from its host.
 *
 * @category models
 * @since 1.0.0
 */
export interface HttpHost {
  /** The caller's principal id, or `null` when the request is not authenticated. */
  readonly authenticate: (request: Request) => Promise<string | null>
  /** Run one method on a line; `null` when the line does not exist for this caller. */
  readonly call: (
    target: { readonly repo: string; readonly line: string; readonly principal: string; readonly request: string },
    name: Method,
    input: unknown
  ) => Promise<
    | { readonly ok: true; readonly value: unknown; readonly rev: number }
    | { readonly ok: false; readonly error: ErrorBody }
    | null
  >
  readonly requestId: () => string
}

type Rec = { [key: string]: unknown }

const BASE = /^\/api\/ci\/v1\/repos\/([^/]+)\/lines\/([^/]+)(\/.*)?$/

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers }
  })

const fail = (error: ErrorBody): Response => json(ERROR_STATUS[error.code], error)

const errorBody = (code: ErrorCode, message: string, remedy: string, request: string): ErrorBody => ({
  code,
  message,
  remedy,
  retryable: false,
  request,
  currentRev: null
})

const scalar = (value: string): string | number | boolean =>
  /^\d{1,15}$/.test(value) ? Number(value) : value === "true" ? true : value === "false" ? false : value

const query = (url: URL, numeric: ReadonlyArray<string>): Rec => {
  const out: Rec = {}
  for (const [key, value] of url.searchParams) out[key] = numeric.includes(key) ? scalar(value) : value
  return out
}

interface Route {
  readonly name: Method
  readonly input: (url: URL, body: Rec, parts: ReadonlyArray<string>) => Rec
}

const PAGING = ["limit", "epoch"]

const reads: ReadonlyArray<readonly [RegExp, Route]> = [
  [/^\/status$/, { name: "status", input: () => ({}) }],
  [/^\/settings$/, { name: "settings", input: () => ({}) }],
  [/^\/revisions\/([^/]+)$/, { name: "inspect", input: (url, _, [oid]) => ({ ...query(url, PAGING), oid }) }],
  [/^\/queue$/, { name: "queue", input: (url) => query(url, ["limit"]) }],
  [/^\/repairs$/, { name: "repairs", input: (url) => query(url, ["limit"]) }],
  [/^\/repairs\/([^/]+)$/, { name: "repair", input: (url, _, [id]) => ({ ...query(url, ["limit"]), id }) }],
  [/^\/cache\/signals$/, { name: "cacheSignals", input: (url) => query(url, ["limit"]) }],
  [/^\/cache\/silences$/, { name: "cacheSilences", input: (url) => query(url, ["limit", "activeOnly"]) }],
  [/^\/operations\/([^/]+)$/, { name: "operation", input: (_, __, [id]) => ({ id }) }],
  [/^\/operations$/, { name: "operation", input: (url) => query(url, []) }],
  [/^\/events$/, { name: "events", input: (url) => query(url, ["after", "limit"]) }]
]

const writes: ReadonlyArray<readonly [string, RegExp, Route]> = [
  ["POST", /^\/attach$/, { name: "attach", input: (_, body) => body }],
  ["POST", /^\/sync$/, { name: "sync", input: (_, body) => body }],
  ["POST", /^\/verify$/, { name: "verify", input: (_, body) => body }],
  ["POST", /^\/queue$/, { name: "enqueue", input: (_, body) => body }],
  [
    "POST",
    /^\/queue\/(\d{1,9})\/withdraw$/,
    { name: "withdraw", input: (_, body, [pr]) => ({ ...body, pr: Number(pr) }) }
  ],
  ["POST", /^\/repairs\/([^/]+)\/retry$/, { name: "retryRepair", input: (_, body, [id]) => ({ ...body, id }) }],
  ["POST", /^\/hint$/, { name: "hint", input: (_, body) => body }],
  [
    "POST",
    /^\/cache\/silences\/([^/]+)\/unsilence$/,
    { name: "unsilenceCache", input: (_, body, [id]) => ({ ...body, silenceId: id }) }
  ],
  ["POST", /^\/detach$/, { name: "detach", input: (_, body) => body }],
  ["PATCH", /^\/settings$/, { name: "configure", input: (_, body) => ({ patch: body }) }]
]

const match = <R extends Route>(routes: ReadonlyArray<readonly [RegExp, R]>, path: string) => {
  for (const [pattern, route] of routes) {
    const found = pattern.exec(path)
    if (found !== null) return { route, parts: found.slice(1).map((part) => decodeURIComponent(part)) }
  }
  return null
}

/**
 * The SSE frame of one event.
 *
 * @category sse
 * @since 1.0.0
 * @throws {never}
 */
export const sseFrame = (event: Event): string =>
  `id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`

/**
 * An SSE heartbeat comment.
 *
 * @category sse
 * @since 1.0.0
 */
export const SSE_HEARTBEAT = ": heartbeat\n\n"

const readBody = async (request: Request, id: string): Promise<Rec | ErrorBody> => {
  const text = await request.text()
  const invalid = (message: string) => errorBody("invalid", message, "Send a JSON object up to 64 KiB.", id)
  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) return invalid("The body is too large.")
  if (text.trim() === "") return {}
  try {
    const parsed: unknown = JSON.parse(text)
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Rec
      : invalid("The body is not an object.")
  } catch {
    return invalid("The body is not JSON.")
  }
}

const isErrorBody = (value: Rec | ErrorBody): value is ErrorBody => "remedy" in value && "retryable" in value

/**
 * Handle one HTTP request.
 *
 * @category http
 * @since 1.0.0
 * @throws {never}
 */
export const handle = async (request: Request, host: HttpHost): Promise<Response> => {
  const id = host.requestId()
  const url = new URL(request.url)
  const base = BASE.exec(url.pathname)
  const missing = errorBody("missing", "Not found.", "Check the address.", id)
  if (base === null) return fail(missing)
  const [, repo, line, rest = ""] = base
  const principal = await host.authenticate(request)
  if (principal === null) return fail(errorBody("unauthenticated", "Sign in first.", "Send a valid token.", id))
  const target = { repo: decodeURIComponent(repo!), line: decodeURIComponent(line!), principal, request: id }
  let name: Method
  let input: Rec
  let writing = false
  if (request.method === "GET") {
    const found = match(reads, rest)
    if (found === null) return fail(missing)
    name = found.route.name
    input = found.route.input(url, {}, found.parts)
    const last = request.headers.get("Last-Event-ID")
    if (name === "events" && input["after"] === undefined && last !== null) input["after"] = scalar(last)
  } else {
    const found = match(writes.filter(([verb]) => verb === request.method).map(([, p, r]) => [p, r] as const), rest)
    if (found === null) return fail(missing)
    const body = await readBody(request, id)
    if (isErrorBody(body)) return fail(body)
    name = found.route.name
    const ifMatch = request.headers.get("If-Match")?.replace(/^W\//, "").replace(/^"(.*)"$/, "$1")
    input = {
      ...found.route.input(url, body, found.parts),
      key: request.headers.get("Idempotency-Key") ?? "",
      rev: ifMatch === undefined ? -1 : scalar(ifMatch)
    }
    writing = true
  }
  const reply = await host.call(target, name, input)
  if (reply === null) return fail(missing)
  if (!reply.ok) return fail(reply.error)
  const etag = { ETag: `"${reply.rev}"` }
  if (writing) {
    const operation = reply.value as { readonly id: string }
    return json(202, reply.value, {
      ...etag,
      Location: `/api/ci/v1/repos/${encodeURIComponent(target.repo)}/lines/${
        encodeURIComponent(target.line)
      }/operations/${operation.id}`
    })
  }
  if (name === "events" && (request.headers.get("Accept") ?? "").includes("text/event-stream")) {
    const page = reply.value as { readonly items: ReadonlyArray<Event> }
    return new Response(`retry: ${HEARTBEAT_MS}\n\n${page.items.map(sseFrame).join("")}`, {
      status: 200,
      headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store" }
    })
  }
  return json(200, reply.value, etag)
}
