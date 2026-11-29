import { Effect } from "effect"
import type { SandboxExecResponse, TerminalClientMessage, User } from "../src/protocol/Schemas.ts"
import type { AuthConfig } from "./Auth.ts"
import type { SandboxTerminalBridge } from "./CodeModeMcp.ts"
import { HubCore, makeMemoryHubStore } from "./HubCore.ts"
import { handleRequest } from "./Router.ts"
import { SandboxSessionCoordinator } from "./SandboxObject.ts"

export interface WorkerEnv {
  readonly ASSETS?: Fetcher
  readonly SESSION_SECRET?: string
  readonly GITHUB_CLIENT_ID?: string
  readonly GITHUB_CLIENT_SECRET?: string
  readonly MAINTAINER_LOGINS?: string
  readonly AUTH_DEV_MODE?: string
}

const sessions = new Map<string, { coordinator: SandboxSessionCoordinator; scrollback: string; cols: number; rows: number }>()
let singletonHub: HubCore | null = null

const getHub = (): HubCore => {
  if (!singletonHub) singletonHub = new HubCore({ store: makeMemoryHubStore() })
  return singletonHub
}

const getOrCreateSession = (sandboxId: string, hub: HubCore) => {
  let entry = sessions.get(sandboxId)
  if (!entry) {
    const state = {
      scrollback: `\x1b[1;32msmithers.sh\x1b[0m sandbox \x1b[36m${sandboxId}\x1b[0m ready (zmux + Cloudflare Containers)\r\n$ `,
      cols: 120,
      rows: 36,
    }
    const coordinator = new SandboxSessionCoordinator(
      {
        write: (data) => {
          state.scrollback = (state.scrollback + data).slice(-65536)
          coordinator.broadcastOutput(data)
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
    entry = {
      coordinator,
      get scrollback() {
        return state.scrollback
      },
      set scrollback(v: string) {
        state.scrollback = v
      },
      get cols() {
        return state.cols
      },
      set cols(v: number) {
        state.cols = v
      },
      get rows() {
        return state.rows
      },
      set rows(v: number) {
        state.rows = v
      },
    }
    sessions.set(sandboxId, entry)
  }
  return entry
}

const makeAuthConfig = (env: WorkerEnv): AuthConfig => ({
  sessionSecret: env.SESSION_SECRET || "dev-smithers-sh-session-secret-change-in-prod",
  ...(env.GITHUB_CLIENT_ID ? { githubClientId: env.GITHUB_CLIENT_ID } : {}),
  ...(env.GITHUB_CLIENT_SECRET ? { githubClientSecret: env.GITHUB_CLIENT_SECRET } : {}),
  maintainerLogins: new Set(
    (env.MAINTAINER_LOGINS ?? "will,williamcory,evmts,fucory")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  ),
  allowDevLogin: env.AUTH_DEV_MODE !== "false" && !env.GITHUB_CLIENT_ID,
})

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url)
    if (!url.pathname.startsWith("/api/") && !url.pathname.startsWith("/auth/")) {
      if (env.ASSETS) {
        return env.ASSETS.fetch(request)
      }
      return new Response("smithers.sh worker running", { status: 200 })
    }

    const hub = getHub()
    const auth = makeAuthConfig(env)

    const terminal: SandboxTerminalBridge = {
      exec: (sandboxId, command) =>
        Effect.sync(() => {
          const started = Date.now()
          const entry = getOrCreateSession(sandboxId, hub)
          const line = `$ ${command}\r\n`
          entry.coordinator.broadcastOutput(line)
          return {
            exitCode: 0,
            output: `executed in ${sandboxId}: ${command}`,
            durationMs: Date.now() - started,
          } satisfies SandboxExecResponse
        }),
      screen: (sandboxId) =>
        Effect.sync(() => getOrCreateSession(sandboxId, hub).scrollback),
      send: (sandboxId, data) =>
        Effect.sync(() => {
          getOrCreateSession(sandboxId, hub).coordinator.broadcastOutput(data)
        }),
    }

    return Effect.runPromise(
      handleRequest(request, {
        hub,
        auth,
        terminal,
        ws: {
          upgrade: (_req, sandboxId, user: User) =>
            Effect.gen(function* () {
              const sb = yield* hub.getSandbox(sandboxId).pipe(Effect.orDie)
              const pair = new WebSocketPair()
              const [clientSock, serverSock] = Object.values(pair) as [WebSocket, WebSocket]
              serverSock.accept()

              const clientId = crypto.randomUUID()
              const entry = getOrCreateSession(sandboxId, hub)
              entry.coordinator.attach(
                clientId,
                {
                  socket: serverSock,
                  user,
                  principal: { type: "human", id: user.id, label: user.login },
                },
                sb,
              )

              serverSock.addEventListener("message", (event) => {
                try {
                  const parsed = JSON.parse(String(event.data)) as TerminalClientMessage
                  entry.coordinator.handleClientMessage(clientId, parsed)
                } catch {
                  // Ignore malformed client message
                }
              })
              serverSock.addEventListener("close", () => {
                entry.coordinator.detach(clientId)
              })

              return new Response(null, { status: 101, webSocket: clientSock })
            }),
        },
      }),
    )
  },
}
