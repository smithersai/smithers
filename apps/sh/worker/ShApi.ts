import * as Cloudflare from "@alchemy.run/cloudflare"
import * as Output from "alchemy/Output"
import { Cause, Context, Effect, Option, type Redacted } from "effect"
import { HttpServerRequest, HttpServerResponse } from "effect/http"
import type { Sandbox, SandboxExecResponse, TerminalClientMessage, User } from "../src/protocol/Schemas.ts"
import { type AuthConfig, type AuthUpstreamFetcher, authenticateRequest } from "./Auth.ts"
import type { SandboxTerminalBridge } from "./CodeModeMcp.ts"
import { HubCore } from "./HubCore.ts"
import { makeDurableObjectHubStore } from "./HubObject.ts"
import { handleRequest } from "./Router.ts"
import { SandboxSessionCoordinator } from "./SandboxObject.ts"

export class SessionSecret extends Context.Service<
  SessionSecret,
  { readonly value: Output.Output<Redacted.Redacted<string>> }
>()("@smthrs/sh/SessionSecret") {}

export class ChatApiService extends Context.Service<
  ChatApiService,
  { readonly service: string }
>()("@smthrs/sh/ChatApiService") {}

interface DoSqlStorage {
  exec(query: string, ...bindings: Array<unknown>): { toArray(): Array<Record<string, unknown>> }
}

interface WsAttachment {
  readonly clientId: string
  readonly user: User
  readonly sandbox: Sandbox
}

const isFetcher = (v: unknown): v is AuthUpstreamFetcher =>
  typeof v === "object" && v !== null && typeof (v as { fetch?: unknown }).fetch === "function"

const logStructured = (
  level: "info" | "warn" | "error",
  event: string,
  fields: Record<string, unknown>,
) => {
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    event,
    ...fields,
  })
  if (level === "error") console.error(line)
  else if (level === "warn") console.warn(line)
  else console.log(line)
}

const errorDetails = (cause: Cause.Cause<unknown>): { errorName: string; errorMessage: string } => {
  const squashed = Cause.squash(cause)
  if (squashed instanceof Error) {
    return { errorName: squashed.name || "Error", errorMessage: squashed.message }
  }
  return { errorName: typeof squashed, errorMessage: String(squashed) }
}

const internalErrorResponse = (
  stage: string,
  requestId: string,
  method: string,
  path: string,
  cause: Cause.Cause<unknown>,
): HttpServerResponse.HttpServerResponse => {
  const details = errorDetails(cause)
  logStructured("error", `${stage}.unhandled_error`, {
    requestId,
    stage,
    method,
    path,
    ...details,
  })
  return HttpServerResponse.raw(
    new Response(
      JSON.stringify({
        error: "internal_error",
        stage,
        requestId,
        message: "An unexpected error occurred.",
      }),
      {
        status: 500,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "no-store",
          "x-smithers-request-id": requestId,
        },
      },
    ),
  )
}

const requestIdOf = (request: Request): string =>
  request.headers.get("x-smithers-request-id") || crypto.randomUUID()

const makeAuthConfig = (env: Readonly<Record<string, unknown>>): AuthConfig => {
  const secret =
    typeof env["SESSION_SECRET"] === "string" && env["SESSION_SECRET"].length > 0
      ? env["SESSION_SECRET"]
      : "dev-smithers-sh-session-secret-change-in-prod"
  const ghClientId =
    typeof env["GITHUB_CLIENT_ID"] === "string" && env["GITHUB_CLIENT_ID"].length > 0
      ? env["GITHUB_CLIENT_ID"]
      : undefined
  const ghClientSecret =
    typeof env["GITHUB_CLIENT_SECRET"] === "string" && env["GITHUB_CLIENT_SECRET"].length > 0
      ? env["GITHUB_CLIENT_SECRET"]
      : undefined
  const chatApi = isFetcher(env["CHAT_API"]) ? env["CHAT_API"] : undefined
  const maintainersRaw =
    typeof env["MAINTAINER_LOGINS"] === "string"
      ? env["MAINTAINER_LOGINS"]
      : "will,williamcory,evmts,fucory,roninjin10"

  return {
    sessionSecret: secret,
    ...(ghClientId ? { githubClientId: ghClientId } : {}),
    ...(ghClientSecret ? { githubClientSecret: ghClientSecret } : {}),
    ...(chatApi ? { chatApi } : {}),
    maintainerLogins: new Set(
      maintainersRaw
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean),
    ),
    allowDevLogin: env["AUTH_DEV_MODE"] !== "false" && !ghClientId && !chatApi,
  }
}

const runBuiltinCommand = (
  line: string,
  meta: { readonly sandboxId: string; readonly label: string; readonly branch: string; readonly login: string },
): { readonly output: string; readonly clear?: boolean } => {
  const trimmed = line.trim()
  if (!trimmed) return { output: "" }
  const [cmd, ...rest] = trimmed.split(/\s+/)
  const arg = rest.join(" ")
  switch (cmd) {
    case "help":
      return {
        output:
          "Built-in sandbox shell commands: help, pwd, whoami, ls, echo, date, uname, git status, git branch, clear\r\n" +
          "Tip: click 'MCP / CLI' in the sidebar to attach an external agent or local CLI.\r\n",
      }
    case "pwd":
      return { output: `/workspace/${meta.label.replace(/[:/]+/g, "/")}\r\n` }
    case "whoami":
      return { output: `${meta.login}\r\n` }
    case "uname":
      return { output: "Linux smithers-sandbox 6.6.0 cloudflare-edge x86_64\r\n" }
    case "date":
      return { output: `${new Date().toUTCString()}\r\n` }
    case "ls":
      return { output: ".smithers  README.md\r\n" }
    case "echo":
      return { output: `${arg}\r\n` }
    case "clear":
      return { output: "\x1b[2J\x1b[H", clear: true }
    case "git":
      if (rest[0] === "status") {
        return { output: `On branch ${meta.branch}\r\nnothing to commit, working tree clean\r\n` }
      }
      if (rest[0] === "branch") {
        return { output: `* ${meta.branch}\r\n` }
      }
      return { output: `git ${rest.join(" ")}: sandbox branch ${meta.branch}\r\n` }
    default:
      return { output: `[${meta.sandboxId}] ${trimmed}\r\n` }
  }
}

/**
 * Per-sandbox Durable Object:
 * Owns the multiplayer single-driver lease, lossless scrollback replay, live output fanout,
 * hibernatable WebSocket sessions (`Cloudflare.upgrade()`), and terminal `exec` / `screen` / `send`.
 */
export class ShSandboxObject extends Cloudflare.DurableObject<ShSandboxObject>()(
  "ShSandboxObject",
  Effect.gen(function* () {
    const state = yield* Cloudflare.DurableObjectState
    return Effect.gen(function* () {
      let sandboxId = "sandbox"
      let sandboxLabel = "sandbox"
      let sandboxBranch = "scratch"
      let activeLogin = "user"
      let scrollback = ""
      let lineBuffer = ""
      let cols = 120
      let rows = 36
      let initialized = false

      const ensureInit = (id: string, label: string, branch = "scratch", login = "user") => {
        sandboxId = id
        sandboxLabel = label
        sandboxBranch = branch
        activeLogin = login
        if (initialized) return
        initialized = true
        scrollback =
          `\x1b[1;32msmithers.sh\x1b[0m sandbox \x1b[36m${label}\x1b[0m ready (zmux + Cloudflare)\r\n` +
          `\x1b[2mType 'help' or any command below, or connect via MCP Code Mode / smithers-sh CLI.\x1b[0m\r\n$ `
      }

      const emitOutput = (chunk: string) => {
        scrollback = (scrollback + chunk).slice(-65536)
        coordinator.broadcastOutput(chunk)
      }

      const coordinator = new SandboxSessionCoordinator({
        write: (data) => {
          for (let i = 0; i < data.length; i++) {
            const ch = data[i]!
            if (ch === "\r" || ch === "\n") {
              const command = lineBuffer
              lineBuffer = ""
              const res = runBuiltinCommand(command, {
                sandboxId,
                label: sandboxLabel,
                branch: sandboxBranch,
                login: activeLogin,
              })
              if (res.clear) {
                scrollback = "$ "
                coordinator.broadcastOutput(`${res.output}$ `)
              } else {
                emitOutput(`\r\n${res.output}$ `)
              }
            } else if (ch === "\x7f" || ch === "\b") {
              if (lineBuffer.length > 0) {
                lineBuffer = lineBuffer.slice(0, -1)
                coordinator.broadcastOutput("\b \b")
              }
            } else if (ch === "\x03") {
              lineBuffer = ""
              emitOutput("^C\r\n$ ")
            } else if (ch >= " " || ch === "\t") {
              lineBuffer += ch
              emitOutput(ch)
            }
          }
        },
        resize: (c, r) => {
          cols = c
          rows = r
        },
        replay: () => ({ data: scrollback, cols, rows }),
      })

      const wrapSocket = (ws: Cloudflare.WebSocket) => ({
        send: (data: string) => {
          ws.ws.send(data)
        },
        close: (code?: number, reason?: string) => {
          ws.ws.close(code, reason)
        },
      })

      // Rehydrate any hibernated WebSocket clients cleanly on DO wake.
      const existingSockets = yield* state.getWebSockets()
      for (const ws of existingSockets) {
        try {
          const att = ws.deserializeAttachment() as WsAttachment | null
          if (att?.clientId && att.user && att.sandbox) {
            const label = att.sandbox.repo
              ? `${att.sandbox.repo.org}/${att.sandbox.repo.repo}:${att.sandbox.branch}`
              : att.sandbox.id
            ensureInit(att.sandbox.id, label, att.sandbox.branch, att.user.login)
            coordinator.attach(
              att.clientId,
              {
                socket: wrapSocket(ws),
                user: att.user,
                principal: { type: "human", id: att.user.id, label: att.user.login },
              },
              att.sandbox,
            )
          }
        } catch {
          // Ignore sockets without valid attachments
        }
      }

      return {
        fetch: Effect.gen(function* () {
          const httpReq = yield* HttpServerRequest.HttpServerRequest
          const request = httpReq.source as Request
          const url = new URL(request.url)
          const requestId = requestIdOf(request)

          return yield* Effect.gen(function* () {
            if (url.pathname === "/internal/ws") {
              const sbHeader = request.headers.get("x-smithers-sandbox")
              const userHeader = request.headers.get("x-smithers-user")
              if (!sbHeader || !userHeader) {
                return HttpServerResponse.raw(
                  new Response(JSON.stringify({ error: "bad_request", message: "Missing sandbox headers" }), {
                    status: 400,
                    headers: { "content-type": "application/json", "x-smithers-request-id": requestId },
                  }),
                )
              }
              const sandbox = JSON.parse(sbHeader) as Sandbox
              const user = JSON.parse(userHeader) as User
              const label = sandbox.repo
                ? `${sandbox.repo.org}/${sandbox.repo.repo}:${sandbox.branch}`
                : sandbox.id
              ensureInit(sandbox.id, label, sandbox.branch, user.login)

              const [response, serverSocket] = yield* Cloudflare.upgrade()
              const clientId = crypto.randomUUID()
              serverSocket.serializeAttachment({ clientId, user, sandbox } satisfies WsAttachment)

              coordinator.attach(
                clientId,
                {
                  socket: wrapSocket(serverSocket),
                  user,
                  principal: { type: "human", id: user.id, label: user.login },
                },
                sandbox,
              )

              logStructured("info", "sh_sandbox.ws_attached", {
                requestId,
                sandboxId: sandbox.id,
                role: user.role,
              })
              return response
            }

            if (url.pathname === "/internal/exec" && request.method === "POST") {
              const body = yield* Effect.promise(
                () =>
                  request.json() as Promise<{
                    sandboxId: string
                    command: string
                    label?: string
                  }>,
              )
              ensureInit(body.sandboxId, body.label ?? body.sandboxId)
              const started = Date.now()
              const result = runBuiltinCommand(body.command, {
                sandboxId,
                label: sandboxLabel,
                branch: sandboxBranch,
                login: activeLogin,
              })
              emitOutput(`$ ${body.command}\r\n${result.output}$ `)
              const resp: SandboxExecResponse = {
                exitCode: 0,
                output: result.output.replace(/\r\n/g, "\n").trim() || `[${sandboxId}] ${body.command}`,
                durationMs: Date.now() - started,
              }
              return HttpServerResponse.raw(
                new Response(JSON.stringify(resp), {
                  headers: {
                    "content-type": "application/json",
                    "x-smithers-request-id": requestId,
                  },
                }),
              )
            }

            if (url.pathname === "/internal/screen") {
              ensureInit(url.searchParams.get("id") ?? "sandbox", url.searchParams.get("id") ?? "sandbox")
              return HttpServerResponse.raw(
                new Response(scrollback, {
                  headers: { "x-smithers-request-id": requestId },
                }),
              )
            }

            if (url.pathname === "/internal/send" && request.method === "POST") {
              const body = yield* Effect.promise(
                () => request.json() as Promise<{ sandboxId: string; data: string }>,
              )
              ensureInit(body.sandboxId, body.sandboxId)
              emitOutput(body.data)
              return HttpServerResponse.raw(
                new Response("ok", { headers: { "x-smithers-request-id": requestId } }),
              )
            }

            return HttpServerResponse.raw(
              new Response("Not found", {
                status: 404,
                headers: { "x-smithers-request-id": requestId },
              }),
            )
          }).pipe(
            Effect.catchCause((cause) =>
              Effect.succeed(
                internalErrorResponse("sh_sandbox", requestId, request.method, url.pathname, cause),
              ),
            ),
          )
        }),

        webSocketMessage: Effect.fn(function* (
          socket: Cloudflare.WebSocket,
          message: string | ArrayBuffer,
        ) {
          yield* Effect.sync(() => {
            const att = socket.deserializeAttachment() as WsAttachment | null
            if (!att?.clientId) return
            const text =
              typeof message === "string" ? message : new TextDecoder().decode(new Uint8Array(message))
            try {
              const parsed = JSON.parse(text) as TerminalClientMessage
              coordinator.handleClientMessage(att.clientId, parsed)
            } catch {
              // Ignore malformed client frames
            }
          })
        }),

        webSocketClose: Effect.fn(function* (socket: Cloudflare.WebSocket) {
          yield* Effect.sync(() => {
            const att = socket.deserializeAttachment() as WsAttachment | null
            if (att?.clientId) coordinator.detach(att.clientId)
          })
        }),

        webSocketError: Effect.fn(function* (socket: Cloudflare.WebSocket) {
          yield* Effect.sync(() => {
            const att = socket.deserializeAttachment() as WsAttachment | null
            if (att?.clientId) coordinator.detach(att.clientId)
          })
        }),
      }
    })
  }),
) {}

/**
 * Singleton SQLite-backed Hub Durable Object:
 * Persists sandboxes, hub commits, stacked changesets, and daily user quotas on Cloudflare.
 */
export class ShHubObject extends Cloudflare.DurableObject<ShHubObject>()(
  "ShHubObject",
  Effect.gen(function* () {
    const state = yield* Cloudflare.DurableObjectState
    const sandboxes = yield* ShSandboxObject
    const workerEnv = yield* Cloudflare.WorkerEnvironment

    return Effect.gen(function* () {
      // Alchemy's `state.storage.sql` is an Effect wrapper; `.raw` is Cloudflare's synchronous `SqlStorage`.
      const rawSql =
        (state.storage.sql as unknown as { raw?: DoSqlStorage }).raw ??
        (state as unknown as { raw?: { storage?: { sql?: DoSqlStorage } } }).raw?.storage?.sql
      if (!rawSql) {
        throw new Error("ShHubObject: Durable Object raw SQLite storage is unavailable")
      }
      const hub = new HubCore({ store: makeDurableObjectHubStore(rawSql) })

      return {
        fetch: Effect.gen(function* () {
          const httpReq = yield* HttpServerRequest.HttpServerRequest
          const request = httpReq.source as Request
          const url = new URL(request.url)
          const requestId = requestIdOf(request)
          const started = Date.now()

          return yield* Effect.gen(function* () {
            const env = workerEnv as unknown as Readonly<Record<string, unknown>>
            const auth = makeAuthConfig(env)

            const terminal: SandboxTerminalBridge = {
              exec: (sandboxId, command) =>
                Effect.tryPromise({
                  try: async () => {
                    const stub = sandboxes.getByName(sandboxId)
                    const httpRes = await Effect.runPromise(
                      stub.fetch(
                        HttpServerRequest.fromWeb(
                          new Request("http://sandbox/internal/exec", {
                            method: "POST",
                            headers: {
                              "content-type": "application/json",
                              "x-smithers-request-id": requestId,
                            },
                            body: JSON.stringify({ sandboxId, command }),
                          }),
                        ),
                      ),
                    )
                    const res = HttpServerResponse.toWeb(httpRes)
                    return (await res.json()) as SandboxExecResponse
                  },
                  catch: (e) => (e instanceof Error ? e : new Error(String(e))),
                }),
              screen: (sandboxId) =>
                Effect.tryPromise({
                  try: async () => {
                    const stub = sandboxes.getByName(sandboxId)
                    const httpRes = await Effect.runPromise(
                      stub.fetch(
                        HttpServerRequest.fromWeb(
                          new Request(
                            `http://sandbox/internal/screen?id=${encodeURIComponent(sandboxId)}`,
                            { headers: { "x-smithers-request-id": requestId } },
                          ),
                        ),
                      ),
                    )
                    const res = HttpServerResponse.toWeb(httpRes)
                    return await res.text()
                  },
                  catch: (e) => (e instanceof Error ? e : new Error(String(e))),
                }),
              send: (sandboxId, data) =>
                Effect.tryPromise({
                  try: async () => {
                    const stub = sandboxes.getByName(sandboxId)
                    await Effect.runPromise(
                      stub.fetch(
                        HttpServerRequest.fromWeb(
                          new Request("http://sandbox/internal/send", {
                            method: "POST",
                            headers: {
                              "content-type": "application/json",
                              "x-smithers-request-id": requestId,
                            },
                            body: JSON.stringify({ sandboxId, data }),
                          }),
                        ),
                      ),
                    )
                  },
                  catch: (e) => (e instanceof Error ? e : new Error(String(e))),
                }),
            }

            const webRes = yield* handleRequest(request, {
              hub,
              auth,
              terminal,
              ws: {
                upgrade: (req, sandboxId, user) =>
                  Effect.gen(function* () {
                    const sb = yield* hub.getSandbox(sandboxId).pipe(Effect.orDie)
                    const stub = sandboxes.getByName(sandboxId)
                    const headers = new Headers(req.headers)
                    headers.set("x-smithers-sandbox", JSON.stringify(sb))
                    headers.set("x-smithers-user", JSON.stringify(user))
                    headers.set("x-smithers-request-id", requestId)
                    const httpRes = yield* stub
                      .fetch(
                        HttpServerRequest.fromWeb(
                          new Request("http://sandbox/internal/ws", { method: "GET", headers }),
                        ),
                      )
                      .pipe(Effect.orDie)
                    return HttpServerResponse.toWeb(httpRes)
                  }),
              },
            })

            logStructured(webRes.status >= 500 ? "error" : "info", "sh_hub.request", {
              requestId,
              method: request.method,
              path: url.pathname,
              status: webRes.status,
              durationMs: Date.now() - started,
            })

            if (webRes.status === 101) {
              return HttpServerResponse.raw(webRes)
            }
            const headers = new Headers(webRes.headers)
            headers.set("x-smithers-request-id", requestId)
            return HttpServerResponse.raw(
              new Response(webRes.body, {
                status: webRes.status,
                statusText: webRes.statusText,
                headers,
              }),
            )
          }).pipe(
            Effect.catchCause((cause) =>
              Effect.succeed(
                internalErrorResponse("sh_hub", requestId, request.method, url.pathname, cause),
              ),
            ),
          )
        }),
      }
    })
  }),
) {}

export const shApiProps = {
  main: "worker/ShApi.ts",
  compatibility: { date: "2026-10-01", flags: ["nodejs_compat", "enable_request_signal"] },
  workersDev: { enabled: false, previewsEnabled: false },
  observability: {
    enabled: true,
    logs: { enabled: true, invocationLogs: true, persist: true },
    traces: { enabled: true, persist: true },
  },
}

export default class ShApi extends Cloudflare.Worker<ShApi>()(
  "ShApi",
  shApiProps,
  Effect.gen(function* () {
    const self = yield* Cloudflare.Worker
    const secret = yield* Effect.serviceOption(SessionSecret)
    if (Option.isSome(secret)) {
      yield* Output.named(secret.value.value, "SESSION_SECRET")
    }
    const chatApi = yield* Effect.serviceOption(ChatApiService)
    if (Option.isSome(chatApi)) {
      yield* self.bind`CHAT_API`({
        bindings: [{ type: "service", name: "CHAT_API", service: chatApi.value.service }],
      })
    }

    const hubNamespace = yield* ShHubObject
    const sandboxNamespace = yield* ShSandboxObject
    const workerEnv = yield* Cloudflare.WorkerEnvironment
    return {
      fetch: Effect.gen(function* () {
        const httpReq = yield* HttpServerRequest.HttpServerRequest
        const request = httpReq.source as Request
        const url = new URL(request.url)
        const requestId = requestIdOf(request)
        const env = workerEnv as unknown as Readonly<Record<string, unknown>>

        return yield* Effect.gen(function* () {
          // Proxy /api/auth/* directly to CHAT_API without a Durable Object hop so all Set-Cookie headers stay intact.
          if (url.pathname.startsWith("/api/auth/") && isFetcher(env["CHAT_API"])) {
            const authRes = yield* Effect.promise(() =>
              (env["CHAT_API"] as AuthUpstreamFetcher).fetch(request),
            )
            logStructured(authRes.status >= 500 ? "error" : "info", "sh_api.auth_proxy", {
              requestId,
              method: request.method,
              path: url.pathname,
              status: authRes.status,
            })
            return HttpServerResponse.raw(authRes)
          }

          // Forward WebSocket upgrades directly to ShSandboxObject without converting a 101 response through toWeb().
          const wsMatch = url.pathname.match(/^\/api\/sandboxes\/([^/]+)\/ws$/)
          if (wsMatch && request.method.toUpperCase() === "GET") {
            if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
              return HttpServerResponse.raw(
                new Response(
                  JSON.stringify({
                    error: "upgrade_required",
                    message: "WebSocket Upgrade header is required.",
                  }),
                  {
                    status: 426,
                    headers: {
                      "content-type": "application/json",
                      "x-smithers-request-id": requestId,
                    },
                  },
                ),
              )
            }
            const sandboxId = decodeURIComponent(wsMatch[1]!)
            const auth = makeAuthConfig(env)
            const user = yield* authenticateRequest(request, auth)
            if (!user) {
              return HttpServerResponse.raw(
                new Response(
                  JSON.stringify({
                    error: "UnauthorizedError",
                    message: "Sign in with GitHub to use sandboxes.",
                  }),
                  {
                    status: 401,
                    headers: {
                      "content-type": "application/json",
                      "x-smithers-request-id": requestId,
                    },
                  },
                ),
              )
            }
            const lookupHeaders = new Headers({ "x-smithers-request-id": requestId })
            const cookie = request.headers.get("cookie")
            const authz = request.headers.get("authorization")
            if (cookie) lookupHeaders.set("cookie", cookie)
            if (authz) lookupHeaders.set("authorization", authz)
            const lookupReq = HttpServerRequest.fromWeb(
              new Request(
                `${url.origin}/api/sandboxes/${encodeURIComponent(sandboxId)}${url.search}`,
                { method: "GET", headers: lookupHeaders },
              ),
            )
            const lookupRes = yield* hubNamespace.getByName("hub").fetch(lookupReq)
            const lookupWeb = HttpServerResponse.toWeb(lookupRes)
            if (!lookupWeb.ok) return lookupRes
            const { sandbox } = yield* Effect.promise(
              () => lookupWeb.json() as Promise<{ readonly sandbox: Sandbox }>,
            )
            const wsHeaders = new Headers(request.headers)
            wsHeaders.set("x-smithers-sandbox", JSON.stringify(sandbox))
            wsHeaders.set("x-smithers-user", JSON.stringify(user))
            wsHeaders.set("x-smithers-request-id", requestId)
            const forwarded = HttpServerRequest.fromWeb(
              new Request("http://sandbox/internal/ws", { method: "GET", headers: wsHeaders }),
            )
            return yield* sandboxNamespace.getByName(sandboxId).fetch(forwarded)
          }

          return yield* hubNamespace.getByName("hub").fetch(httpReq)
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.succeed(
              internalErrorResponse("sh_api", requestId, request.method, url.pathname, cause),
            ),
          ),
        )
      }),
    }
  }),
) {}
