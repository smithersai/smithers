import { Effect } from "effect"
import type { AuthConfig } from "../worker/Auth.ts"
import type { SandboxTerminalBridge } from "../worker/CodeModeMcp.ts"
import { HubCore, makeMemoryHubStore } from "../worker/HubCore.ts"
import { handleRequest } from "../worker/Router.ts"

export const auth: AuthConfig = {
  sessionSecret: "synthetic-test-secret-not-a-real-credential",
  maintainerLogins: new Set(),
  allowDevLogin: true,
}
export const syntheticUser = {
  id: "synthetic:1",
  login: "synthetic-test-user",
  avatarUrl: "",
  role: "user",
} as const

export const makeSyntheticHub = () => {
  const hub = new HubCore({ store: makeMemoryHubStore() })
  const terminal: SandboxTerminalBridge = {
    exec: () => Effect.succeed({ exitCode: 0, output: "", durationMs: 1 }),
    screen: () => Effect.succeed(""),
    send: () => Effect.void,
  }
  const minted: Array<string> = []
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
    const req = new Request(url, init)
    const res = await Effect.runPromise(
      handleRequest(req, {
        hub,
        auth,
        terminal,
        ws: { upgrade: () => Effect.succeed(new Response("ok", { status: 200 })) },
      }),
    )
    if (new URL(url).pathname === "/api/tokens") {
      const body = (await res.clone().json()) as { readonly token: string }
      minted.push(body.token)
    }
    return res
  }
  return { hub, terminal, fetchImpl, minted }
}
