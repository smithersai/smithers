#!/usr/bin/env node
/**
 * Local / bare-metal server for smithers.sh (`pnpm dev:server`).
 * Runs the EXACT same `handleRequest`, `HubCore`, `SandboxSessionCoordinator`, and `CodeModeMcp`
 * as the Cloudflare Worker, backed by real local shell processes (or `zmux`) and real WebSockets.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { mkdirSync } from "node:fs"
import http from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect } from "effect"
import { WebSocketServer } from "ws"
import type { SandboxExecResponse, TerminalClientMessage, User } from "../protocol/Schemas.ts"
import { type AuthConfig, authenticateRequest } from "../../worker/Auth.ts"
import type { SandboxTerminalBridge } from "../../worker/CodeModeMcp.ts"
import { HubCore, makeMemoryHubStore } from "../../worker/HubCore.ts"
import { handleRequest } from "../../worker/Router.ts"
import { SandboxSessionCoordinator } from "../../worker/SandboxObject.ts"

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
  readonly auth?: Partial<AuthConfig>
}

export const startLocalServer = (options: LocalServerOptions = {}) => {
  const port = options.port ?? Number(process.env.PORT ?? 8787)
  const host = options.host ?? process.env.HOST ?? "127.0.0.1"
  const dataDir = options.dataDir ?? join(tmpdir(), "smithers-sh-sandboxes")
  mkdirSync(dataDir, { recursive: true })

  const hub = new HubCore({ store: makeMemoryHubStore() })
  const ghClientId = options.auth?.githubClientId ?? process.env.GITHUB_CLIENT_ID
  const ghClientSecret = options.auth?.githubClientSecret ?? process.env.GITHUB_CLIENT_SECRET
  const auth: AuthConfig = {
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
            proc.stdin.write(data)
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

    const webRes = await Effect.runPromise(
      handleRequest(webReq, {
        hub,
        auth,
        terminal,
        ws: {
          upgrade: () => Effect.succeed(new Response("Upgrade Required", { status: 426 })),
        },
      }),
    )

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
      server.close(() => resolve())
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
  startLocalServer().then(({ url }) => {
    console.log(`smithers.sh local hub listening at ${url}`)
  })
}
