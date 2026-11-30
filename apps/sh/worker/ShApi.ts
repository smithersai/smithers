import * as Cloudflare from "@alchemy.run/cloudflare"
import { ContainerSession, SandboxObject as SandboxHost } from "@smthrs/platform-cloudflare"
import type { RuntimeContext } from "alchemy"
import * as Output from "alchemy/Output"
import { Cause, Context, Effect, Layer, Option, type Redacted, Stream } from "effect"
import { HttpServerRequest, HttpServerResponse } from "effect/http"
import { ShBlobs, shWorkerBuild } from "../infra/HubStorage.ts"
import { ShSandboxContainer } from "../infra/SandboxContainer.ts"
import type { Sandbox, SandboxExecResponse, TerminalClientMessage, User } from "../src/protocol/Schemas.ts"
import { type AuthConfig, type AuthUpstreamFetcher, authenticateRequest } from "./Auth.ts"
import {
  ensureCitcSandbox,
  forkCitcSandbox,
  handleCitcHubHttp,
  mintCitcToken,
  normalizeCitcActor,
} from "./CitcBridge.ts"
import {
  HubLive,
  makeDoSqlExecutor,
  MetadataStoreSql,
  ObjectStoreR2,
  type R2BucketBinding,
} from "./citc/index.ts"
import type { SandboxTerminalBridge } from "./CodeModeMcp.ts"
import { HubCore } from "./HubCore.ts"
import { makeDurableObjectHubStore } from "./HubObject.ts"
import { handleRequest } from "./Router.ts"
import { SandboxSessionCoordinator } from "./SandboxObject.ts"
import { forwardWaitlistJoin, isWaitlistJoin } from "./WaitlistProxy.ts"
import { requestIdOf } from "./RequestId.ts"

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

interface LoopbackExports {
  readonly exports: {
    readonly default: (options: { readonly props: Record<string, string> }) => unknown
  }
}

const BOX_PROP = "shBoxId"
const HUB_INTERCEPT_ADDR = "169.254.1.1:80"
const MAX_EXEC_OUTPUT_BYTES = 256 * 1024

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

const collectBoundedText = (
  stream: Stream.Stream<Uint8Array, unknown>,
  maxBytes = MAX_EXEC_OUTPUT_BYTES,
): Effect.Effect<string> =>
  Effect.suspend(() => {
    const chunks: Array<Uint8Array> = []
    let total = 0
    return Stream.runForEach(stream, (chunk) =>
      Effect.sync(() => {
        if (total >= maxBytes) return
        const slice =
          total + chunk.byteLength > maxBytes ? chunk.subarray(0, maxBytes - total) : chunk
        chunks.push(slice)
        total += slice.byteLength
      }),
    ).pipe(
      Effect.catchCause(() => Effect.void),
      Effect.map(() => {
        const merged = new Uint8Array(total)
        let off = 0
        for (const c of chunks) {
          merged.set(c, off)
          off += c.byteLength
        }
        return new TextDecoder().decode(merged)
      }),
    )
  })

/**
 * Per-sandbox Container-enabled Durable Object (`ShBoxObject`):
 * - Owns the real Cloudflare Container (`ShSandboxContainer` with pure-Zig `sfs`/`sfsd`, `jj`, `git`, `bun`, `node`, `pnpm`).
 * - Intercepts outbound HTTP to `http://169.254.1.1:80` -> `ShApi` -> Layer 1 CitC Hub (R2 + DO SQLite).
 * - Owns multiplayer single-driver lease, lossless scrollback replay, and hibernatable WebSockets (`Cloudflare.upgrade()`).
 */
export class ShBoxObject extends Cloudflare.DurableObject<ShBoxObject>()(
  "ShBoxObject",
  Effect.gen(function* () {
    const state = yield* Cloudflare.DurableObjectState
    const box = yield* ShSandboxContainer
    const workerEnv = yield* Cloudflare.WorkerEnvironment

    return Effect.gen(function* () {
      let sandboxId = "sandbox"
      let activeLogin = "smithers"
      let scrollback = ""
      let lineBuffer = ""
      let cols = 120
      let rows = 36
      let initialized = false
      let sfsBooted = false
      let runtimeServices: Context.Context<RuntimeContext> | undefined

      const own = Cloudflare.fromCloudflareFetcher(
        (state.raw as unknown as LoopbackExports).exports.default({
          props: { [BOX_PROP]: state.id.toString() },
        }) as unknown as Parameters<typeof Cloudflare.fromCloudflareFetcher>[0],
      )

      const ensureInit = (id: string, label: string, login = "smithers") => {
        sandboxId = id
        if (login.length > 0) activeLogin = login
        if (initialized) return
        initialized = true
        scrollback =
          `\x1b[1;32msmithers.sh\x1b[0m sandbox \x1b[36m${label}\x1b[0m ready (sfs + Cloudflare Container)\r\n` +
          `\x1b[2mVirtual monorepo hub: /s • Tools: sfs, jj, git, bun, pnpm, node, smithers-mcp\x1b[0m\r\n$ `
      }

      const emitOutput = (chunk: string) => {
        scrollback = (scrollback + chunk).slice(-65536)
        coordinator.broadcastOutput(chunk)
      }

      const envRecord = () => workerEnv as unknown as Readonly<Record<string, unknown>>

      const runInContainer = (
        command: string,
      ): Effect.Effect<SandboxExecResponse, never, RuntimeContext> =>
        Effect.gen(function* () {
          const started = Date.now()
          const auth = makeAuthConfig(envRecord())
          const actor = normalizeCitcActor(activeLogin)
          const hubToken = mintCitcToken(auth.sessionSecret, actor)

          const woken = yield* SandboxHost.wake(box, {
            instance: "basic",
            intercepts: [{ host: HUB_INTERCEPT_ADDR, fetcher: own }],
          }).pipe(Effect.result)

          if (woken._tag === "Failure") {
            logStructured("error", "sh_box.container_wake_failed", {
              sandboxId,
              error: String(woken.failure),
            })
            return {
              exitCode: 1,
              output: `container unavailable: ${String(woken.failure)}\n`,
              durationMs: Date.now() - started,
            }
          }

          const envVars: Record<string, string> = {
            HOME: "/home/smithers",
            TERM: "xterm-256color",
            SMITHERS_SANDBOX_ID: sandboxId,
            SMITHERS_ACTOR: actor,
            SFS_HUB_URL: `http://${HUB_INTERCEPT_ADDR}`,
            SFS_HUB_TOKEN: hubToken,
            SFS_CTL_URL: "http://127.0.0.1:7781",
          }

          const session = yield* ContainerSession.make(box, {
            id: state.id.toString(),
            workdir: "/workspace",
            user: "1000:1000",
            env: envVars,
          })

          // Boot `sfsd` once per container incarnation so `/s` and `sfs` CLI are live against Layer 1 Hub!
          if (!sfsBooted) {
            const bootCode = yield* Effect.scoped(
              Effect.gen(function* () {
                const proc = yield* session.spawn("/usr/local/bin/sfs-boot", {})
                const [, , code] = yield* Effect.all(
                  [
                    Stream.runDrain(proc.stdout).pipe(Effect.catchCause(() => Effect.void)),
                    Stream.runDrain(proc.stderr).pipe(Effect.catchCause(() => Effect.void)),
                    proc.exitCode,
                  ],
                  { concurrency: "unbounded" },
                )
                return code
              }),
            ).pipe(Effect.catchCause(() => Effect.succeed(1)))
            if (bootCode === 0) sfsBooted = true
          }

          return yield* Effect.scoped(
            Effect.gen(function* () {
              const proc = yield* session.spawn(command, {})
              const [stdout, stderr, exitCode] = yield* Effect.all(
                [
                  collectBoundedText(proc.stdout),
                  collectBoundedText(proc.stderr),
                  proc.exitCode.pipe(Effect.catchCause(() => Effect.succeed(1))),
                ],
                { concurrency: "unbounded" },
              )
              return {
                exitCode,
                output: stderr.length > 0 ? `${stdout}${stderr}` : stdout,
                durationMs: Date.now() - started,
              }
            }),
          ).pipe(
            Effect.catchCause((cause) =>
              Effect.succeed({
                exitCode: 1,
                output: `exec failed: ${String(cause)}\n`,
                durationMs: Date.now() - started,
              }),
            ),
          )
        })

      const coordinator = new SandboxSessionCoordinator({
        write: (data) => {
          for (let i = 0; i < data.length; i++) {
            const ch = data[i]!
            if (ch === "\r" || ch === "\n") {
              const command = lineBuffer.trim()
              lineBuffer = ""
              emitOutput("\r\n")
              if (command.length === 0) {
                emitOutput("$ ")
                continue
              }
              if (command === "clear") {
                scrollback = "$ "
                coordinator.broadcastOutput("\x1b[2J\x1b[H$ ")
                continue
              }
              if (!runtimeServices) {
                emitOutput("container runtime unavailable\r\n$ ")
                continue
              }
              const execPromise = Effect.runPromise(
                runInContainer(command).pipe(
                  Effect.provideContext(runtimeServices),
                  Effect.tap((res) =>
                    Effect.sync(() => {
                      logStructured("info", "sh_box.ws_exec_done", {
                        sandboxId,
                        exitCode: res.exitCode,
                        durationMs: res.durationMs,
                      })
                      const formatted = res.output.replace(/\r?\n/g, "\r\n")
                      const suffix =
                        formatted.length === 0 || formatted.endsWith("\r\n") ? "$ " : "\r\n$ "
                      emitOutput(`${formatted}${suffix}`)
                    }),
                  ),
                  Effect.catchCause((cause) =>
                    Effect.sync(() => {
                      logStructured("error", "sh_box.ws_exec_failed", {
                        sandboxId,
                        ...errorDetails(cause),
                      })
                      emitOutput("$ ")
                    }),
                  ),
                ),
              )
              const rawState = state.raw as unknown as { waitUntil?: (p: Promise<unknown>) => void }
              rawState.waitUntil?.(execPromise)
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
            ensureInit(att.sandbox.id, label, att.user.login)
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
          runtimeServices = yield* Effect.context<RuntimeContext>()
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
              ensureInit(sandbox.id, label, user.login)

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

              logStructured("info", "sh_box.ws_attached", {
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
                    actor?: string
                  }>,
              )
              ensureInit(body.sandboxId, body.label ?? body.sandboxId, body.actor ?? activeLogin)
              emitOutput(`$ ${body.command}\r\n`)
              const resp = yield* runInContainer(body.command)
              const formatted = resp.output.replace(/\r?\n/g, "\r\n")
              if (formatted.length > 0) {
                emitOutput(`${formatted}${formatted.endsWith("\r\n") ? "$ " : "\r\n$ "}`)
              } else {
                emitOutput("$ ")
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
                internalErrorResponse("sh_box", requestId, request.method, url.pathname, cause),
              ),
            ),
          )
        }),

        webSocketMessage: Effect.fn(function* (
          socket: Cloudflare.WebSocket,
          message: string | ArrayBuffer,
        ) {
          runtimeServices = yield* Effect.context<RuntimeContext>()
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

interface ShHubObjectShape {
  readonly fetch: Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    never,
    HttpServerRequest.HttpServerRequest | RuntimeContext
  >
}

/**
 * Singleton SQLite + R2 Hub Durable Object:
 * - Persists `smithers.sh` sandboxes, stacked changesets, and daily user quotas in DO SQLite.
 * - Runs Layer 1 CitC Hub (`@smithers/hub`) over raw DO SQLite (`citc_kv` with atomic CAS) +
 *   Cloudflare R2 (`ShBlobs`) for immutable SHA-256 blobs, SFS1 manifests, sandbox overlays,
 *   3-way stack rebases, and Smithers `pnpm`/`bun` package stores.
 */
export class ShHubObject extends Cloudflare.DurableObject<ShHubObject, ShHubObjectShape>()(
  "ShHubObject",
) {}

export const shHubObjectLive = ShHubObject.make(
  Effect.gen(function* () {
    const state = yield* Cloudflare.DurableObjectState
    const sandboxes = yield* ShBoxObject
    const blobsBinding = yield* Cloudflare.R2.ReadWriteBucket(ShBlobs)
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
      const citcSql = makeDoSqlExecutor(rawSql)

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
            const r2Raw = (yield* blobsBinding.raw) as unknown as R2BucketBinding
            const citcLayer = HubLive.pipe(
              Layer.provide(Layer.mergeAll(ObjectStoreR2(r2Raw), MetadataStoreSql(citcSql))),
            )

            const terminal: SandboxTerminalBridge = {
              exec: (sandboxId, command) =>
                Effect.gen(function* () {
                  const sb = yield* hub
                    .getSandbox(sandboxId)
                    .pipe(Effect.catchCause(() => Effect.succeed(null)))
                  const stub = sandboxes.getByName(sandboxId)
                  const httpRes = yield* stub
                    .fetch(
                      HttpServerRequest.fromWeb(
                        new Request("http://sandbox/internal/exec", {
                          method: "POST",
                          headers: {
                            "content-type": "application/json",
                            "x-smithers-request-id": requestId,
                          },
                          body: JSON.stringify({
                            sandboxId,
                            command,
                            actor: sb?.ownerLogin ?? "smithers",
                          }),
                        }),
                      ),
                    )
                    .pipe(Effect.mapError((e) => new Error(String(e))))
                  const res = HttpServerResponse.toWeb(httpRes)
                  return yield* Effect.tryPromise({
                    try: () => res.json() as Promise<SandboxExecResponse>,
                    catch: (e) => (e instanceof Error ? e : new Error(String(e))),
                  })
                }),
              screen: (sandboxId) =>
                Effect.gen(function* () {
                  const stub = sandboxes.getByName(sandboxId)
                  const httpRes = yield* stub
                    .fetch(
                      HttpServerRequest.fromWeb(
                        new Request(
                          `http://sandbox/internal/screen?id=${encodeURIComponent(sandboxId)}`,
                          { headers: { "x-smithers-request-id": requestId } },
                        ),
                      ),
                    )
                    .pipe(Effect.mapError((e) => new Error(String(e))))
                  const res = HttpServerResponse.toWeb(httpRes)
                  return yield* Effect.tryPromise({
                    try: () => res.text(),
                    catch: (e) => (e instanceof Error ? e : new Error(String(e))),
                  })
                }),
              send: (sandboxId, data) =>
                Effect.gen(function* () {
                  const stub = sandboxes.getByName(sandboxId)
                  yield* stub
                    .fetch(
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
                    )
                    .pipe(Effect.mapError((e) => new Error(String(e))))
                }),
            }

            const webRes = yield* handleRequest(request, {
              hub,
              auth,
              terminal,
              citc: {
                handleHttp: (req, verifiedActor) =>
                  handleCitcHubHttp(req, {
                    sessionSecret: auth.sessionSecret,
                    ...(verifiedActor ? { verifiedActor } : {}),
                    storageBackend: "r2+do-sqlite",
                  }).pipe(Effect.provide(citcLayer)),
                ensureSandbox: (actorLogin, sb) =>
                  ensureCitcSandbox(actorLogin, sb).pipe(Effect.provide(citcLayer)),
                forkSandbox: (actorLogin, sourceSandboxId, newSb) =>
                  forkCitcSandbox(actorLogin, sourceSandboxId, newSb).pipe(
                    Effect.provide(citcLayer),
                  ),
              },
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
)

export const shApiProps = {
  main: "worker/ShApi.ts",
  build: shWorkerBuild,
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
    const sandboxNamespace = yield* ShBoxObject
    const workerEnv = yield* Cloudflare.WorkerEnvironment
    return {
      fetch: Effect.gen(function* () {
        const httpReq = yield* HttpServerRequest.HttpServerRequest
        const request = httpReq.source as Request
        const url = new URL(request.url)
        const requestId = requestIdOf(request)
        const env = workerEnv as unknown as Readonly<Record<string, unknown>>

        return yield* Effect.gen(function* () {
          // Intercepted outbound HTTP from a Cloudflare Container (`http://169.254.1.1:80/v1/...`):
          // route directly to ShHubObject's Layer 1 CitC Hub (verified via `Authorization: Bearer sh1.`).
          const execCtx = yield* Cloudflare.WorkerExecutionContext
          const props = (execCtx.raw as { readonly props?: Record<string, unknown> }).props
          const fromSandbox = typeof props?.[BOX_PROP] === "string"
          if (isWaitlistJoin(request)) {
            return HttpServerResponse.raw(yield* forwardWaitlistJoin(
              request,
              isFetcher(env["CHAT_API"]) ? env["CHAT_API"] : undefined,
              fromSandbox ? "sandbox" : "site",
            ))
          }

          if (fromSandbox) {
            return yield* hubNamespace.getByName("hub").fetch(httpReq)
          }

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

          // Forward WebSocket upgrades directly to ShBoxObject without converting a 101 response through toWeb().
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
  }).pipe(
    Effect.provide(shHubObjectLive),
    Effect.provide(Cloudflare.R2.ReadWriteBucketBinding),
  ),
) {}
