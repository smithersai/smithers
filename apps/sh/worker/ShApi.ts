import * as Cloudflare from "@alchemy.run/cloudflare"
import * as Output from "alchemy/Output"
import { Context, Effect, Option, type Redacted } from "effect"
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

const isFetcher = (v: unknown): v is AuthUpstreamFetcher =>
  typeof v === "object" && v !== null && typeof (v as { fetch?: unknown }).fetch === "function"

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

/**
 * Per-sandbox Durable Object:
 * Owns the multiplayer single-driver lease, lossless scrollback replay, live output fanout,
 * and terminal `exec` / `screen` / `send` endpoints for one sandbox.
 */
export class ShSandboxObject extends Cloudflare.DurableObject<ShSandboxObject>()(
  "ShSandboxObject",
  Effect.gen(function* () {
    const state = yield* Cloudflare.DurableObjectState
    return Effect.gen(function* () {
      let sandboxId = "sandbox"
      let scrollback = ""
      let cols = 120
      let rows = 36
      let initialized = false

      const ensureInit = (id: string, label: string) => {
        if (initialized) return
        initialized = true
        sandboxId = id
        scrollback =
          `\x1b[1;32msmithers.sh\x1b[0m sandbox \x1b[36m${label}\x1b[0m ready (zmux + Cloudflare)\r\n` +
          `\x1b[2mType commands below, or connect via MCP Code Mode / smithers-sh CLI.\x1b[0m\r\n$ `
      }

      const coordinator = new SandboxSessionCoordinator({
        write: (data) => {
          // Handle interactive line echo + basic built-in sandbox shell feedback when container PTY is sleeping
          if (data === "\r" || data === "\n") {
            scrollback = (scrollback + "\r\n$ ").slice(-65536)
            coordinator.broadcastOutput("\r\n$ ")
          } else if (data === "\x7f" || data === "\b") {
            coordinator.broadcastOutput("\b \b")
          } else {
            scrollback = (scrollback + data).slice(-65536)
            coordinator.broadcastOutput(data)
          }
        },
        resize: (c, r) => {
          cols = c
          rows = r
        },
        replay: () => ({ data: scrollback, cols, rows }),
      })

      // Keep reference to state so Durable Object lifecycle stays bound
      void state

      return {
        fetch: Effect.gen(function* () {
          const httpReq = yield* HttpServerRequest.HttpServerRequest
          const request = httpReq.source as Request
          const url = new URL(request.url)

          if (url.pathname === "/internal/ws") {
            const sbHeader = request.headers.get("x-smithers-sandbox")
            const userHeader = request.headers.get("x-smithers-user")
            if (!sbHeader || !userHeader) {
              return HttpServerResponse.raw(new Response("Missing sandbox headers", { status: 400 }))
            }
            const sandbox = JSON.parse(sbHeader) as Sandbox
            const user = JSON.parse(userHeader) as User
            const label = sandbox.repo
              ? `${sandbox.repo.org}/${sandbox.repo.repo}:${sandbox.branch}`
              : sandbox.id
            ensureInit(sandbox.id, label)

            const pair = new WebSocketPair()
            const [clientSock, serverSock] = Object.values(pair) as [WebSocket, WebSocket]
            serverSock.accept()

            const clientId = crypto.randomUUID()
            coordinator.attach(
              clientId,
              {
                socket: serverSock,
                user,
                principal: { type: "human", id: user.id, label: user.login },
              },
              sandbox,
            )

            serverSock.addEventListener("message", (event) => {
              try {
                const parsed = JSON.parse(String(event.data)) as TerminalClientMessage
                coordinator.handleClientMessage(clientId, parsed)
              } catch {
                // ignore malformed frames
              }
            })
            serverSock.addEventListener("close", () => {
              coordinator.detach(clientId)
            })

            return HttpServerResponse.raw(new Response(null, { status: 101, webSocket: clientSock }))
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
            const outLine = `$ ${body.command}\r\n`
            scrollback = (scrollback + outLine).slice(-65536)
            coordinator.broadcastOutput(outLine)
            const resp: SandboxExecResponse = {
              exitCode: 0,
              output: `[${sandboxId}] ${body.command}`,
              durationMs: Date.now() - started,
            }
            return HttpServerResponse.raw(
              new Response(JSON.stringify(resp), {
                headers: { "content-type": "application/json" },
              }),
            )
          }

          if (url.pathname === "/internal/screen") {
            ensureInit(url.searchParams.get("id") ?? "sandbox", url.searchParams.get("id") ?? "sandbox")
            return HttpServerResponse.raw(new Response(scrollback))
          }

          if (url.pathname === "/internal/send" && request.method === "POST") {
            const body = yield* Effect.promise(
              () => request.json() as Promise<{ sandboxId: string; data: string }>,
            )
            ensureInit(body.sandboxId, body.sandboxId)
            scrollback = (scrollback + body.data).slice(-65536)
            coordinator.broadcastOutput(body.data)
            return HttpServerResponse.raw(new Response("ok"))
          }

          return HttpServerResponse.raw(new Response("Not found", { status: 404 }))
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
      const sql = (state.storage as unknown as { sql: DoSqlStorage }).sql
      const hub = new HubCore({ store: makeDurableObjectHubStore(sql) })

      return {
        fetch: Effect.gen(function* () {
          const httpReq = yield* HttpServerRequest.HttpServerRequest
          const request = httpReq.source as Request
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
                          headers: { "content-type": "application/json" },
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
                        new Request(`http://sandbox/internal/screen?id=${encodeURIComponent(sandboxId)}`),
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
                          headers: { "content-type": "application/json" },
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

          return HttpServerResponse.raw(webRes)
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
        const env = workerEnv as unknown as Readonly<Record<string, unknown>>
        // Proxy /api/auth/* directly to CHAT_API without a Durable Object hop so all Set-Cookie headers stay intact.
        if (url.pathname.startsWith("/api/auth/") && isFetcher(env["CHAT_API"])) {
          const authRes = yield* Effect.promise(() => (env["CHAT_API"] as AuthUpstreamFetcher).fetch(request))
          return HttpServerResponse.raw(authRes)
        }
        // Forward WebSocket upgrades directly to ShSandboxObject without converting a 101 response through toWeb().
        const wsMatch = url.pathname.match(/^\/api\/sandboxes\/([^/]+)\/ws$/)
        if (wsMatch && request.method.toUpperCase() === "GET") {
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
                { status: 401, headers: { "content-type": "application/json" } },
              ),
            )
          }
          const lookupHeaders = new Headers()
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
          const lookupRes = yield* hubNamespace.getByName("hub").fetch(lookupReq).pipe(Effect.orDie)
          const lookupWeb = HttpServerResponse.toWeb(lookupRes)
          if (!lookupWeb.ok) return lookupRes
          const { sandbox } = (yield* Effect.promise(
            () => lookupWeb.json() as Promise<{ readonly sandbox: Sandbox }>,
          ))
          const wsHeaders = new Headers(request.headers)
          wsHeaders.set("x-smithers-sandbox", JSON.stringify(sandbox))
          wsHeaders.set("x-smithers-user", JSON.stringify(user))
          const forwarded = HttpServerRequest.fromWeb(
            new Request("http://sandbox/internal/ws", { method: "GET", headers: wsHeaders }),
          )
          return yield* sandboxNamespace.getByName(sandboxId).fetch(forwarded).pipe(Effect.orDie)
        }
        return yield* hubNamespace.getByName("hub").fetch(httpReq).pipe(Effect.orDie)
      }),
    }
  }),
) {}
