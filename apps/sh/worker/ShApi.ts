import * as Cloudflare from "@alchemy.run/cloudflare"
import { ContainerSession, SandboxObject as SandboxHost } from "@smthrs/platform-cloudflare"
import type { RuntimeContext } from "alchemy"
import * as Output from "alchemy/Output"
import { Cause, Context, Effect, Layer, Option, type Redacted, Stream } from "effect"
import { HttpServerRequest, HttpServerResponse } from "effect/http"
import { ShBlobs, shWorkerBuild } from "../infra/HubStorage.ts"
import { ShSandboxContainer } from "../infra/SandboxContainer.ts"
import type { Sandbox, SandboxExecResponse, TerminalClientMessage, User } from "../src/protocol/Schemas.ts"
import { HubTransportError, UnauthorizedError } from "../src/protocol/Errors.ts"
import { type AuthUpstreamFetcher, authenticateRequest, isAuthFetcher, workerAuthConfig } from "./Auth.ts"
import {
  ensureCitcSandbox,
  forkCitcSandbox,
  handleCitcHubHttp,
  prepareCitcRepository,
  changesetStorageCallbacks,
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
import { FetchHttpClient } from "effect/http"
import { repositorySources } from "./RepositorySource.ts"
import * as PublicSource from "./PublicSource.ts"
import { makeCloudflareRepositorySourceOperations } from "./CloudflareRepositorySourceFlowHost.vibe"
import { makeCloudflareChangesetOperations } from "./CloudflareChangesetFlowHost.vibe"
import type { ObjectDatabase } from "@smthrs/platform-cloudflare"
import { makeDurableObjectHubStore } from "./HubObject.ts"
import { handleRequest } from "./Router.ts"
import { SandboxSessionCoordinator } from "./SandboxObject.ts"
import { forwardWaitlistJoin, isWaitlistJoin } from "./WaitlistProxy.ts"
import { requestIdOf } from "./RequestId.ts"
import { repositoryAdmission } from "./RepositoryAdmission.ts"
import { resolveSandboxExecution, type SandboxExecutionDescriptor } from "./SandboxExecution.ts"
import { BoxStorageIdentity, delegateStorageRequest, executionFromProps, executionProps, storageBoundaryDecision, storageBoundaryKey } from "./BoxStorageScope.ts"

export class SessionSecret extends Context.Service<
  SessionSecret,
  { readonly value: Output.Output<Redacted.Redacted<string>> }
>()("@smthrs/sh/SessionSecret") {}

export class DevelopmentLogin extends Context.Service<DevelopmentLogin, { readonly enabled: boolean }>()("@smthrs/sh/DevelopmentLogin") {}

export class ChatApiService extends Context.Service<
  ChatApiService,
  { readonly service: string }
>()("@smthrs/sh/ChatApiService") {}

export class PublicRepositoryHosting extends Context.Service<
  PublicRepositoryHosting,
  { readonly slugs: string; readonly provisioners: string }
>()("@smthrs/sh/PublicRepositoryHosting") {}

interface DoSqlStorage {
  exec(query: string, ...bindings: Array<unknown>): { toArray(): Array<Record<string, unknown>> }
}

interface WsAttachment {
  readonly clientId: string
  readonly user: User
  readonly sandbox: Sandbox
  readonly execution?: SandboxExecutionDescriptor
}

interface LoopbackExports {
  readonly exports: {
    readonly default: (options: { readonly props: Record<string, string> }) => unknown
  }
}

const BOX_PROP = "shBoxId"
const HUB_INTERCEPT_ADDR = "169.254.1.1:80"
const MAX_EXEC_OUTPUT_BYTES = 256 * 1024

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

    return Effect.gen(function* () {
      let sandboxId = "sandbox"
      const storageIdentity = new BoxStorageIdentity()
      let driverId: string | null = null
      let storageReady = false
      let scrollback = ""
      let lineBuffer = ""
      let cols = 120
      let rows = 36
      let initialized = false
      let sfsBooted = false
      let runtimeServices: Context.Context<RuntimeContext> | undefined

      const ownFor = (binding: SandboxExecutionDescriptor) => Cloudflare.fromCloudflareFetcher(
        (state.raw as unknown as LoopbackExports).exports.default({
          props: { [BOX_PROP]: state.id.toString(), ...executionProps(binding) },
        }) as unknown as Parameters<typeof Cloudflare.fromCloudflareFetcher>[0],
      )

      const ensureInit = (sandbox: Sandbox, execution: unknown, label: string): boolean => {
        if (!storageIdentity.bind(sandbox, execution)) return false
        sandboxId = sandbox.id
        if (initialized) return true
        initialized = true
        scrollback =
          `\x1b[1;32msmithers.sh\x1b[0m sandbox \x1b[36m${label}\x1b[0m ready (sfs + Cloudflare Container)\r\n` +
          `\x1b[2mVirtual monorepo hub: /s • Tools: sfs, jj, git, bun, pnpm, node, smithers-mcp\x1b[0m\r\n$ `
        return true
      }

      // Legacy processes may retain broad credentials and unflushed state.
      // Refuse them; only an operator may flush/migrate them. Never destroy here.
      const prepareStorageBoundary = (): Effect.Effect<boolean, never, RuntimeContext> => Effect.gen(function* () {
        const binding = storageIdentity.binding
        if (!binding) return false
        if (storageReady) return true
        const storage = (state.raw as unknown as { storage: {
          get(key: string): Promise<unknown>; put(key: string, value: unknown): Promise<void>
        } }).storage
        const boundary = storageBoundaryKey(binding)
        const previous = yield* Effect.promise(() => storage.get("terminal-storage-boundary"))
        const decision = storageBoundaryDecision(previous, yield* box.running, binding)
        if (decision === "migration-required") {
          logStructured("warn", "sh_box.storage_boundary_refused", { outcome: "legacy_session_requires_migration" })
          return false
        }
        if (decision === "initialize") yield* Effect.promise(() => storage.put("terminal-storage-boundary", boundary))
        storageReady = true
        return true
      }).pipe(Effect.catchCause(() => Effect.succeed(false)))

      const emitOutput = (chunk: string) => {
        scrollback = (scrollback + chunk).slice(-65536)
        coordinator.broadcastOutput(chunk)
      }

      const runInContainer = (
        command: string,
      ): Effect.Effect<SandboxExecResponse, never, RuntimeContext> =>
        Effect.gen(function* () {
          const started = Date.now()
          const binding = storageIdentity.binding
          if (!binding || !(yield* prepareStorageBoundary())) return {
            exitCode: 1, output: "Legacy storage session needs migration before execution.\n", durationMs: Date.now() - started,
          }

          const woken = yield* SandboxHost.wake(box, {
            instance: "basic",
            intercepts: [{ host: HUB_INTERCEPT_ADDR, fetcher: ownFor(binding) }],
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
          if (woken.success === "started") sfsBooted = false

          const envVars: Record<string, string> = {
            HOME: "/home/smithers",
            TERM: "xterm-256color",
            SMITHERS_SANDBOX_ID: sandboxId,
            SMITHERS_ACTOR: "sandbox",
            SFS_HUB_URL: `http://${HUB_INTERCEPT_ADDR}`,
            SFS_HUB_TOKEN: "",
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
      }, (lease) => {
        const next = lease.driver?.id ?? null
        if (next !== driverId) {
          lineBuffer = ""
          driverId = next
        }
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
            if (!att.execution || !ensureInit(att.sandbox, att.execution, label)) {
              ws.ws.close(1012, "Reconnect to refresh sandbox authorization")
              continue
            }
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
              const executionHeader = request.headers.get("x-smithers-execution")
              if (!sbHeader || !userHeader || !executionHeader) {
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
              const execution: unknown = JSON.parse(executionHeader)
              if (!ensureInit(sandbox, execution, label)) return HttpServerResponse.raw(
                Response.json({ error: "sandbox_execution_identity_mismatch" }, { status: 403 }),
              )
              if (!(yield* prepareStorageBoundary())) return HttpServerResponse.raw(
                Response.json({ error: "legacy_storage_session_requires_migration", message: "Legacy storage session needs migration before execution." }, { status: 409 }),
              )

              const [response, serverSocket] = yield* Cloudflare.upgrade()
              const clientId = crypto.randomUUID()
              serverSocket.serializeAttachment({ clientId, user, sandbox, execution: storageIdentity.binding! } satisfies WsAttachment)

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
                    sandbox: Sandbox
                    execution: SandboxExecutionDescriptor
                    command: string
                    label?: string
                  }>,
              )
              if (!body.sandbox || body.sandbox.id !== body.sandboxId || !ensureInit(body.sandbox, body.execution, body.label ?? body.sandboxId)) {
                return HttpServerResponse.raw(Response.json({ error: "sandbox_execution_identity_mismatch" }, { status: 403 }))
              }
              if (!(yield* prepareStorageBoundary())) return HttpServerResponse.raw(Response.json({
                error: "legacy_storage_session_requires_migration", message: "Legacy storage session needs migration before execution.",
              }, { status: 409 }))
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
          const safe = yield* prepareStorageBoundary()
          yield* Effect.sync(() => {
            const att = socket.deserializeAttachment() as WsAttachment | null
            if (!att?.clientId) return
            if (!safe) { socket.ws.close(1012, "Legacy storage session needs migration"); return }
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
      const env = workerEnv as unknown as Readonly<Record<string, unknown>>
      const admission = repositoryAdmission(
        typeof env["SH_PUBLIC_APPROVED_REPOSITORIES"] === "string" ? env["SH_PUBLIC_APPROVED_REPOSITORIES"] : "",
        new Set(typeof env["SH_REPOSITORY_PROVISIONERS"] === "string" ? env["SH_REPOSITORY_PROVISIONERS"].split(",").map((s) => s.trim()).filter(Boolean) : []),
      )
      const citcSql = makeDoSqlExecutor(rawSql)
      const r2Raw = (yield* blobsBinding.raw) as unknown as R2BucketBinding
      const citcLayer = HubLive.pipe(Layer.provideMerge(Layer.mergeAll(ObjectStoreR2(r2Raw), MetadataStoreSql(citcSql))))
      const rawStorage = (state.raw as unknown as { storage: ObjectDatabase.Storage & { transactionSync<A>(body: () => A): A } }).storage
      const store = makeDurableObjectHubStore(rawSql, (body) => rawStorage.transactionSync(body))
      const storageCallbacks = yield* changesetStorageCallbacks(admission).pipe(Effect.provide(citcLayer))
      const sourceReader = yield* PublicSource.make().pipe(Effect.provide(FetchHttpClient.layer), Effect.orDie)
      const source = yield* repositorySources(store.journal, admission, sourceReader).pipe(Effect.provide(citcLayer))
      const sources = source.connect(yield* makeCloudflareRepositorySourceOperations(
        state.id.toString(), rawStorage, store.journal, source.callbacks,
      ))
      const hub = new HubCore({
        store, admission, changesetStorage: storageCallbacks,
        prepareRepository: (user, org, repo) => sources.checkOpen(org, repo).pipe(Effect.andThen(prepareCitcRepository(user.login, org, repo, admission)), Effect.provide(citcLayer)),
        prepareFork: (user, source, fork) => forkCitcSandbox(user.login, source.id, fork, admission).pipe(Effect.provide(citcLayer)),
      })
      hub.setChangesetOperations(yield* makeCloudflareChangesetOperations(
        state.id.toString(), rawStorage, store.journal,
        { ...storageCallbacks, finalize: (input, receipt) => hub.finalizeChangesetMerge(input, receipt) },
      ))

      return {
        fetch: Effect.gen(function* () {
          const httpReq = yield* HttpServerRequest.HttpServerRequest
          const request = httpReq.source as Request
          const url = new URL(request.url)
          const requestId = requestIdOf(request)
          const started = Date.now()

          return yield* Effect.gen(function* () {
            const env = workerEnv as unknown as Readonly<Record<string, unknown>>
            const auth = workerAuthConfig(env)
            const requireTerminalAccess = (sandboxId: string) => Effect.gen(function* () {
              const user = yield* authenticateRequest(request, auth)
              if (!user) return yield* Effect.fail(new UnauthorizedError({ message: "Sign in to use sandboxes." }))
              const sandbox = yield* hub.getSandbox(sandboxId)
              yield* ensureCitcSandbox(user.login, sandbox, admission).pipe(Effect.provide(citcLayer))
              const execution = yield* resolveSandboxExecution(sandbox, admission).pipe(Effect.provide(citcLayer))
              return { sandbox: { ...sandbox, ownerLogin: execution.actor }, execution }
            })

            // Service-only path: the public site forwards only /api/* and /auth/*.
            const executionMatch = url.pathname.match(/^\/internal\/sandbox-execution\/([^/]+)$/)
            if (executionMatch && request.method === "GET") {
              const resolved = yield* Effect.result(requireTerminalAccess(decodeURIComponent(executionMatch[1]!)))
              return HttpServerResponse.raw(resolved._tag === "Success"
                ? Response.json(resolved.success, { headers: { "cache-control": "no-store" } })
                : Response.json({ error: "sandbox_execution_unavailable" }, {
                  status: resolved.failure._tag === "HubTransportError" ? resolved.failure.status ?? 503
                    : resolved.failure._tag === "UnauthorizedError" ? 401
                    : resolved.failure._tag === "SandboxNotFoundError" ? 404 : 403,
                  headers: { "cache-control": "no-store" },
                }))
            }

            const terminal: SandboxTerminalBridge = {
              exec: (sandboxId, command) =>
                Effect.gen(function* () {
                  const { sandbox: sb, execution } = yield* requireTerminalAccess(sandboxId)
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
                            sandbox: sb,
                            execution,
                            command,
                            actor: sb.ownerLogin,
                          }),
                        }),
                      ),
                    )
                    .pipe(Effect.mapError((e) => new Error(String(e))))
                  const res = HttpServerResponse.toWeb(httpRes)
                  if (!res.ok) {
                    const body = yield* Effect.promise(() => res.json().catch(() => ({})) as Promise<{ error?: unknown }>)
                    const legacy = body.error === "legacy_storage_session_requires_migration"
                    return yield* Effect.fail(new HubTransportError({
                      status: res.status,
                      code: legacy ? "legacy_storage_session_requires_migration" : "sandbox_execution_failed",
                      message: legacy ? "Legacy storage session needs migration before execution." : "Sandbox execution failed.",
                    }))
                  }
                  return yield* Effect.tryPromise({
                    try: () => res.json() as Promise<SandboxExecResponse>,
                    catch: (e) => (e instanceof Error ? e : new Error(String(e))),
                  })
                }),
              screen: (sandboxId) =>
                Effect.gen(function* () {
                  yield* requireTerminalAccess(sandboxId)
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
                  yield* requireTerminalAccess(sandboxId)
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
              hub, sources,
              auth,
              terminal,
              citc: {
                handleHttp: (req, verifiedActor, options) =>
                  handleCitcHubHttp(req, {
                    sessionSecret: auth.sessionSecret,
                    admission,
                    ...(verifiedActor ? { verifiedActor } : {}),
                      ...(options?.personAction ? { personAction: true as const } : {}),
                    storageBackend: "r2+do-sqlite",
                  }).pipe(Effect.provide(citcLayer)),
                ensureSandbox: (actorLogin, sb) =>
                  ensureCitcSandbox(actorLogin, sb, admission).pipe(Effect.provide(citcLayer)),
                forkSandbox: (actorLogin, sourceSandboxId, newSb) =>
                  forkCitcSandbox(actorLogin, sourceSandboxId, newSb, admission).pipe(
                    Effect.provide(citcLayer),
                  ),
              },
              ws: {
                upgrade: (req, sandboxId, user) =>
                  Effect.gen(function* () {
                    const sb = yield* hub.getSandbox(sandboxId).pipe(Effect.orDie)
                    const execution = yield* resolveSandboxExecution(sb, admission).pipe(Effect.provide(citcLayer), Effect.orDie)
                    const stub = sandboxes.getByName(sandboxId)
                    const headers = new Headers(req.headers)
                    headers.set("x-smithers-sandbox", JSON.stringify({ ...sb, ownerLogin: execution.actor }))
                    headers.set("x-smithers-execution", JSON.stringify(execution))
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
    const development = yield* Effect.serviceOption(DevelopmentLogin)
    yield* Output.named(Output.literal(Option.isSome(development) && development.value.enabled ? "true" : "false"), "AUTH_DEV_MODE")
    const hosting = yield* Effect.serviceOption(PublicRepositoryHosting)
    yield* Output.named(Output.literal(Option.isSome(hosting) ? hosting.value.slugs : ""), "SH_PUBLIC_APPROVED_REPOSITORIES")
    yield* Output.named(Output.literal(Option.isSome(hosting) ? hosting.value.provisioners : ""), "SH_REPOSITORY_PROVISIONERS")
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
              isAuthFetcher(env["CHAT_API"]) ? env["CHAT_API"] : undefined,
              fromSandbox ? "sandbox" : "site",
            ))
          }

          if (fromSandbox) {
            const binding = executionFromProps(props ?? {})
            const delegated = binding ? delegateStorageRequest(request, binding, workerAuthConfig(env).sessionSecret) : undefined
            if (!delegated) return HttpServerResponse.raw(Response.json({ error: "sandbox_scope_required" }, { status: 403 }))
            return yield* hubNamespace.getByName("hub").fetch(HttpServerRequest.fromWeb(delegated))
          }

          // Proxy /api/auth/* directly to CHAT_API without a Durable Object hop so all Set-Cookie headers stay intact.
          if (url.pathname.startsWith("/api/auth/") && isAuthFetcher(env["CHAT_API"])) {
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
            const auth = workerAuthConfig(env)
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
                `${url.origin}/internal/sandbox-execution/${encodeURIComponent(sandboxId)}${url.search}`,
                { method: "GET", headers: lookupHeaders },
              ),
            )
            const lookupRes = yield* hubNamespace.getByName("hub").fetch(lookupReq)
            const lookupWeb = HttpServerResponse.toWeb(lookupRes)
            if (!lookupWeb.ok) return lookupRes
            const { sandbox, execution } = yield* Effect.promise(
              () => lookupWeb.json() as Promise<{ readonly sandbox: Sandbox; readonly execution: SandboxExecutionDescriptor }>,
            )
            const wsHeaders = new Headers(request.headers)
            wsHeaders.set("x-smithers-sandbox", JSON.stringify(sandbox))
            wsHeaders.set("x-smithers-execution", JSON.stringify(execution))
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
