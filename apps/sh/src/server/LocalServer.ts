#!/usr/bin/env node
/**
 * Local / bare-metal server for smithers.sh (`pnpm dev:server`).
 * Runs the EXACT same `handleRequest`, `HubCore`, `SandboxSessionCoordinator`, and `CodeModeMcp`
 * as the Cloudflare Worker, backed by real local shell processes (or `zmux`) and real WebSockets.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs"
import http from "node:http"
import { tmpdir } from "node:os"
import { extname, join, resolve } from "node:path"
import { Effect, Layer, ManagedRuntime, Result } from "effect"
import { WebSocketServer } from "ws"
import type { SandboxExecResponse, TerminalClientMessage, User } from "../protocol/Schemas.ts"
import { type AuthConfig, authenticateRequest } from "../../worker/Auth.ts"
import { repositoryAdmission } from "../../worker/RepositoryAdmission.ts"
import {
  ensureCitcSandbox,
  forkCitcSandbox,
  handleCitcHubHttp,
  prepareCitcRepository,
  changesetStorageCallbacks,
} from "../../worker/CitcBridge.ts"
import {
  HubLive,
  MetadataStoreSql,
  ObjectStoreR2,
  makeDoSqlExecutor,
} from "../../worker/citc/index.ts"
import type { SandboxTerminalBridge } from "../../worker/CodeModeMcp.ts"
import { makeDurableObjectHubStore } from "../../worker/HubObject.ts"
import { openLocalStorage } from "./LocalStorage.ts"
import { FetchHttpClient } from "effect/http"
import { repositorySources } from "../../worker/RepositorySource.ts"
import * as PublicSource from "../../worker/PublicSource.ts"
import { makeNodeRepositorySourceOperations } from "./NodeRepositorySourceFlowHost.vibe"
import { makeNodeChangesetOperations } from "./NodeChangesetFlowHost.vibe"
import { HubCore } from "../../worker/HubCore.ts"
import { handleRequest } from "../../worker/Router.ts"
import { SandboxSessionCoordinator } from "../../worker/SandboxObject.ts"
import { handleSiteRequest, type SiteFetcher } from "../../worker/index.ts"

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
}

const makeDiskAssetsFetcher = (distDir: string): SiteFetcher => {
  const root = resolve(distDir)
  return {
    fetch: async (request: Request) => {
      const url = new URL(request.url)
      const rel = decodeURIComponent(url.pathname).replace(/^\/+/, "") || "index.html"
      const target = resolve(root, rel)
      if (!target.startsWith(root) || !existsSync(target) || statSync(target).isDirectory()) {
        return new Response("Not found", { status: 404 })
      }
      const bytes = readFileSync(target)
      const ct = MIME_BY_EXT[extname(target).toLowerCase()] ?? "application/octet-stream"
      return new Response(bytes, { status: 200, headers: { "content-type": ct } })
    },
  }
}

interface LocalPtySession {
  readonly coordinator: SandboxSessionCoordinator
  readonly proc: ChildProcessWithoutNullStreams
  readonly cwd: string
  scrollback: string
  cols: number
  rows: number
}

export interface LocalServerOptions {
  readonly port?: number
  readonly host?: string
  readonly dataDir?: string
  readonly sourceReader?: PublicSource.PublicSource
  readonly staticDir?: string
  readonly auth?: Partial<AuthConfig>
  readonly publicApprovedRepositories?: string
  readonly repositoryProvisioners?: string
}

export const startLocalServer = async (options: LocalServerOptions = {}) => {
  const port = options.port ?? Number(process.env.PORT ?? 8787)
  const host = options.host ?? process.env.HOST ?? "127.0.0.1"
  const ownDataDir = options.dataDir === undefined
  const dataDir = options.dataDir ?? mkdtempSync(join(tmpdir(), "smithers-sh-sandboxes-"))
  const staticDir = options.staticDir ?? process.env.SMITHERS_SH_DIST
  mkdirSync(dataDir, { recursive: true })

  const admission = repositoryAdmission(
    options.publicApprovedRepositories ?? process.env.SH_PUBLIC_APPROVED_REPOSITORIES ?? "",
    new Set((options.repositoryProvisioners ?? process.env.SH_REPOSITORY_PROVISIONERS ?? "").split(",").map((s) => s.trim()).filter(Boolean)),
  )
  const localStorage = openLocalStorage(join(dataDir, "application.sqlite"))
  const store = makeDurableObjectHubStore(localStorage.sql, localStorage.transactionSync)
  const citcRuntime = ManagedRuntime.make(
    HubLive.pipe(Layer.provide(Layer.mergeAll(ObjectStoreR2(localStorage.objects), MetadataStoreSql(makeDoSqlExecutor(localStorage.sql))))),
  )
  const runCitc = <A, E>(effect: Effect.Effect<A, E, import("../../worker/citc/index.ts").Hub>): Effect.Effect<A, E> =>
    Effect.promise(() => citcRuntime.runPromise(Effect.result(effect))).pipe(
      Effect.flatMap((result) => Result.isFailure(result) ? Effect.fail(result.failure) : Effect.succeed(result.success)),
    )
  const storageCallbacks = await citcRuntime.runPromise(changesetStorageCallbacks(admission))
  const sourceReader = options.sourceReader ?? await Effect.runPromise(PublicSource.make().pipe(Effect.provide(FetchHttpClient.layer)))
  const source = await citcRuntime.runPromise(repositorySources(store.journal, admission, sourceReader))
  const sources = source.connect(await Effect.runPromise(makeNodeRepositorySourceOperations(
    `local-${dataDir}`, join(dataDir, "repository-source-flows.sqlite"), store.journal, source.callbacks,
  )))
  const hub = new HubCore({ store, admission, changesetStorage: storageCallbacks,
    prepareRepository: (user, org, repo) => sources.checkOpen(org, repo).pipe(Effect.andThen(runCitc(prepareCitcRepository(user.login, org, repo, admission)))),
    prepareFork: (user, source, fork) => runCitc(forkCitcSandbox(user.login, source.id, fork, admission)),
  })
  hub.setChangesetOperations(await Effect.runPromise(makeNodeChangesetOperations(
    `local-${dataDir}`, join(dataDir, "changeset-flows.sqlite"), store.journal,
    { ...storageCallbacks, finalize: (input, receipt) => hub.finalizeChangesetMerge(input, receipt) },
  )))
  const ghClientId = options.auth?.githubClientId ?? process.env.GITHUB_CLIENT_ID
  const ghClientSecret = options.auth?.githubClientSecret ?? process.env.GITHUB_CLIENT_SECRET
  const auth: AuthConfig = {
    ...(options.auth?.chatApi ? { chatApi: options.auth.chatApi } : {}),
    sessionSecret: options.auth?.sessionSecret ?? process.env.SESSION_SECRET ?? "local-dev-smithers-sh-secret",
    ...(ghClientId ? { githubClientId: ghClientId } : {}),
    ...(ghClientSecret ? { githubClientSecret: ghClientSecret } : {}),
    maintainerLogins:
      options.auth?.maintainerLogins ??
      new Set(
        (process.env.MAINTAINER_LOGINS ?? "will,williamcory,evmts,fucory")
          .split(",")
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean),
      ),
    allowDevLogin: options.auth?.allowDevLogin ?? true,
  }

  const sessions = new Map<string, LocalPtySession>()

  const getOrCreateSession = (sandboxId: string): LocalPtySession => {
    let entry = sessions.get(sandboxId)
    if (entry) return entry

    const cwd = join(dataDir, sandboxId.replace(/[^a-zA-Z0-9._-]/g, "_"))
    mkdirSync(cwd, { recursive: true })

    const proc = spawn("/bin/sh", [], {
      cwd,
      env: {
        ...process.env,
        TERM: "xterm-256color",
        SMITHERS_SANDBOX_ID: sandboxId,
        SMITHERS_HUB_URL: `http://${host}:${port}`,
      },
      stdio: ["pipe", "pipe", "pipe"],
    })

    const state: LocalPtySession = {
      coordinator: null as unknown as SandboxSessionCoordinator,
      proc,
      cwd,
      scrollback: `\x1b[1;32msmithers.sh\x1b[0m local sandbox \x1b[36m${sandboxId}\x1b[0m (${cwd})\r\n`,
      cols: 120,
      rows: 36,
    }

    const coordinator = new SandboxSessionCoordinator(
      {
        write: (data) => {
          if (!proc.killed && proc.stdin.writable) {
            // Normalize CR -> LF for piped /bin/sh (equivalent to PTY ICRNL)
            proc.stdin.write(data.replace(/\r/g, "\n"))
          }
        },
        resize: (cols, rows) => {
          state.cols = cols
          state.rows = rows
        },
        replay: () => ({ data: state.scrollback, cols: state.cols, rows: state.rows }),
      },
      (lease) => {
        void Effect.runPromise(hub.updateLease(sandboxId, () => lease).pipe(Effect.ignore))
      },
    )

    const onOutput = (chunk: Buffer) => {
      const text = chunk.toString("utf8")
      state.scrollback = (state.scrollback + text).slice(-65536)
      coordinator.broadcastOutput(text)
    }
    proc.stdout.on("data", onOutput)
    proc.stderr.on("data", onOutput)

    const resolved: LocalPtySession = { ...state, coordinator }
    sessions.set(sandboxId, resolved)
    return resolved
  }

  const terminal: SandboxTerminalBridge = {
    exec: (sandboxId, command, timeoutMs = 15_000) =>
      Effect.tryPromise({
        try: () =>
          new Promise<SandboxExecResponse>((resolve, reject) => {
            const started = Date.now()
            const session = getOrCreateSession(sandboxId)
            const child = spawn("/bin/sh", ["-c", command], {
              cwd: session.cwd,
              env: {
                ...process.env,
                SMITHERS_SANDBOX_ID: sandboxId,
                SMITHERS_HUB_URL: `http://${host}:${port}`,
              },
            })
            let out = ""
            child.stdout.on("data", (d: Buffer) => {
              out += d.toString("utf8")
            })
            child.stderr.on("data", (d: Buffer) => {
              out += d.toString("utf8")
            })
            const timer = setTimeout(() => {
              child.kill("SIGKILL")
              reject(new Error(`Command timed out after ${timeoutMs}ms`))
            }, timeoutMs)
            child.on("close", (code) => {
              clearTimeout(timer)
              resolve({
                exitCode: code ?? 1,
                output: out,
                durationMs: Date.now() - started,
              })
            })
            child.on("error", (err) => {
              clearTimeout(timer)
              reject(err)
            })
          }),
        catch: (e) => (e instanceof Error ? e : new Error(String(e))),
      }),
    screen: (sandboxId) => Effect.sync(() => getOrCreateSession(sandboxId).scrollback),
    send: (sandboxId, data) =>
      Effect.sync(() => {
        const s = getOrCreateSession(sandboxId)
        if (!s.proc.killed && s.proc.stdin.writable) s.proc.stdin.write(data)
      }),
  }

  const wss = new WebSocketServer({ noServer: true })

  const server = http.createServer(async (req, res) => {
    const url = `http://${req.headers.host ?? `${host}:${port}`}${req.url ?? "/"}`
    const chunks: Array<Buffer> = []
    for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined

    const headers = new Headers()
    for (const [k, v] of Object.entries(req.headers)) {
      if (typeof v === "string") headers.set(k, v)
      else if (Array.isArray(v)) headers.set(k, v.join(", "))
    }

    const webReq = new Request(url, {
      method: req.method ?? "GET",
      headers,
      ...(body && req.method !== "GET" && req.method !== "HEAD" ? { body } : {}),
    })

    const apiFetcher: SiteFetcher = {
      fetch: (r) =>
        Effect.runPromise(
          handleRequest(r, {
            hub, sources,
            auth,
            terminal,
            citc: {
              handleHttp: (req, verifiedActor, options) =>
                Effect.promise(() =>
                  citcRuntime.runPromise(
                    handleCitcHubHttp(req, {
                      sessionSecret: auth.sessionSecret,
                      admission,
                      ...(verifiedActor ? { verifiedActor } : {}),
                      ...(options?.personAction ? { personAction: true as const } : {}),
                      storageBackend: "sqlite",
                    }),
                  ),
                ),
              ensureSandbox: (actorLogin, sb) =>
                runCitc(ensureCitcSandbox(actorLogin, sb, admission)),
              forkSandbox: (actorLogin, sourceSandboxId, newSb) =>
                runCitc(forkCitcSandbox(actorLogin, sourceSandboxId, newSb, admission)),
            },
            ws: {
              upgrade: () => Effect.succeed(new Response("Upgrade Required", { status: 426 })),
            },
          }),
        ),
    }

    const webRes = staticDir
      ? await handleSiteRequest(webReq, {
          ASSETS: makeDiskAssetsFetcher(staticDir),
          SH_API: apiFetcher,
        })
      : await apiFetcher.fetch(webReq)

    res.statusCode = webRes.status
    webRes.headers.forEach((value, key) => {
      res.setHeader(key, value)
    })
    const outBuf = Buffer.from(await webRes.arrayBuffer())
    res.end(outBuf)
  })

  server.on("upgrade", async (req, socket, head) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? `${host}:${port}`}`)
    const match = url.pathname.match(/^\/api\/sandboxes\/([^/]+)\/ws$/)
    if (!match) {
      socket.destroy()
      return
    }
    const sandboxId = decodeURIComponent(match[1]!)
    const headers = new Headers()
    for (const [k, v] of Object.entries(req.headers)) {
      if (typeof v === "string") headers.set(k, v)
      else if (Array.isArray(v)) headers.set(k, v.join(", "))
    }
    const user: User | null = await Effect.runPromise(
      authenticateRequest(new Request(url.toString(), { headers }), auth),
    )
    if (!user) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n")
      socket.destroy()
      return
    }
    const sb = await Effect.runPromise(
      hub.getSandbox(sandboxId).pipe(Effect.catch(() => Effect.succeed(null))),
    )
    if (!sb) {
      socket.write("HTTP/1.1 404 Not Found\r\n\r\n")
      socket.destroy()
      return
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      const clientId = crypto.randomUUID()
      const session = getOrCreateSession(sandboxId)
      session.coordinator.attach(
        clientId,
        {
          socket: ws,
          user,
          principal: { type: "human", id: user.id, label: user.login },
        },
        sb,
      )
      ws.on("message", (raw) => {
        try {
          const parsed = JSON.parse(raw.toString("utf8")) as TerminalClientMessage
          session.coordinator.handleClientMessage(clientId, parsed)
        } catch {
          // ignore malformed messages
        }
      })
      ws.on("close", () => {
        session.coordinator.detach(clientId)
      })
    })
  })

  const close = () =>
    new Promise<void>((resolve) => {
      for (const s of sessions.values()) {
        try {
          s.proc.kill("SIGKILL")
        } catch {
          // ignore
        }
      }
      sessions.clear()
      for (const client of wss.clients) {
        try {
          client.terminate()
        } catch {
          // ignore
        }
      }
      wss.close()
      server.closeAllConnections()
      server.close(() => {
        void citcRuntime.dispose().finally(() => {
          localStorage.close()
          if (ownDataDir) rmSync(dataDir, { recursive: true, force: true })
          resolve()
        })
      })
    })

  return new Promise<{
    readonly server: http.Server
    readonly url: string
    readonly hub: HubCore
    readonly auth: AuthConfig
    readonly close: () => Promise<void>
  }>((resolve) => {
    server.listen(port, host, () => {
      const addr = server.address()
      const actualPort = typeof addr === "object" && addr ? addr.port : port
      resolve({
        server,
        url: `http://${host}:${actualPort}`,
        hub,
        auth,
        close,
      })
    })
  })
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const options = process.argv.includes("--temporary")
    ? {}
    : { dataDir: process.env.SMITHERS_SH_DATA_DIR ?? join(tmpdir(), "smithers-sh-local") }
  startLocalServer(options).then(({ url, close }) => {
    console.log(`smithers.sh local hub listening at ${url}`)
    const shutdown = () => { void close().then(() => process.exit(0)) }
    process.once("SIGTERM", shutdown)
    process.once("SIGINT", shutdown)
  })
}
