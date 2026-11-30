import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import { HubCore, makeMemoryHubStore } from "../worker/HubCore.ts"
import { handleRequest } from "../worker/Router.ts"
import { signUserToken } from "../worker/Auth.ts"
import { handleCodeModeMcp } from "../worker/CodeModeMcp.ts"
const user = { id: "operator", login: "operator", avatarUrl: "", role: "maintainer" as const }
describe("stopped sandbox execution boundary", () => {
  it("refuses REST, socket and MCP execution before any terminal or storage action while keeping metadata readable", async () => {
    const hub = new HubCore({ store: makeMemoryHubStore() })
    const sandbox = await Effect.runPromise(hub.openSandbox(user, { kind: "empty" }))
    const pending = await Effect.runPromise(hub.requestStopSandbox(user, sandbox.id))
    await Effect.runPromise(hub.finalizeStopSandbox(user, sandbox.id, { sandboxId: sandbox.id, operationId: pending.stopOperationId!, checkpointKind: "pristine", checkpointId: "pristine", computeStopped: true }))
    const terminal = { exec: () => Effect.die("Stopped terminal executed"), screen: () => Effect.die("Stopped terminal read"), send: () => Effect.die("Stopped terminal wrote") }
    const auth = { sessionSecret: "stopped-sandbox-test-secret", maintainerLogins: new Set([user.login]), allowDevLogin: false }
    const token = await Effect.runPromise(signUserToken(user, auth.sessionSecret))
    const deps = { hub, auth, terminal, ws: { upgrade: () => Effect.die("Stopped socket upgraded") }, citc: { handleHttp: () => Effect.die("Stopped storage access"), ensureSandbox: () => Effect.die("Stopped storage initialized"), forkSandbox: () => Effect.die("Unexpected fork") } }
    for (const [action, method] of [["exec", "POST"], ["ws", "GET"]] as const) {
      const response = await Effect.runPromise(handleRequest(new Request(`https://fixture/api/sandboxes/${sandbox.id}/${action}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, ...(method === "POST" ? { body: JSON.stringify({ command: "tripwire" }) } : {}) }), deps))
      expect(response.status).toBe(409)
      expect(await response.json()).toMatchObject({ error: "sandbox_stopped" })
    }
    for (const operation of ["exec", "send", "screen"]) {
      const response = await Effect.runPromise(handleCodeModeMcp(hub, terminal, user, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "smithers_execute", arguments: { code: `return await smithers.terminal.${operation}(${JSON.stringify(sandbox.id)}, "tripwire");` } } }))
      expect(response.result).toMatchObject({ isError: true })
      expect(JSON.stringify(response.result)).toContain("Sandbox is stopped")
    }
    const metadata = await Effect.runPromise(handleRequest(new Request(`https://fixture/api/sandboxes/${sandbox.id}`, { headers: { authorization: `Bearer ${token}` } }), { hub, auth, terminal, ws: deps.ws }))
    expect(metadata.status).toBe(200)
    expect(await metadata.json()).toMatchObject({ sandbox: { id: sandbox.id, status: "stopped" } })
  })
})

it("keeps failed disconnect visible and retries idempotently after durable stop", async () => {
  const hub = new HubCore({ store: makeMemoryHubStore() })
  const sandbox = await Effect.runPromise(hub.openSandbox(user, { kind: "empty" }))
  let stops = 0
  const terminal = {
    exec: () => Effect.die("Unexpected execution"),
    send: () => Effect.die("Unexpected input"),
    screen: () => Effect.die("Unexpected screen"),
    stop: (_sandboxId: string, operationId: string) => Effect.gen(function* () {
      expect((yield* hub.getSandbox(sandbox.id)).status).toBe("stopping")
      if (++stops === 1) return yield* Effect.fail(new Error("Unavailable disconnect service"))
      return {sandboxId:sandbox.id,operationId,checkpointKind:"pristine" as const,checkpointId:"pristine",computeStopped:true as const}
    }),
  }
  const auth = { sessionSecret: "stopped-sandbox-test-secret", maintainerLogins: new Set([user.login]), allowDevLogin: false }
  const token = await Effect.runPromise(signUserToken(user, auth.sessionSecret))
  const request = () => new Request(`https://fixture/api/sandboxes/${sandbox.id}/stop`, { method: "POST", headers: { authorization: `Bearer ${token}` } })
  const deps = { hub, auth, terminal, ws: { upgrade: () => Effect.die("Unexpected socket") } }
  const failure = await Effect.runPromise(handleRequest(request(), deps))
  expect(failure.status).toBe(503)
  expect(await failure.json()).toMatchObject({ error: "terminal_stop_failed" })
  const recovered = await Effect.runPromise(handleRequest(request(), deps))
  expect(recovered.status).toBe(200)
  expect(await recovered.json()).toMatchObject({ sandbox: { status: "stopped" } })
  expect(stops).toBe(2)
  const mcp = await Effect.runPromise(handleCodeModeMcp(hub, terminal, user, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "smithers_execute", arguments: { code: `return await smithers.sandboxes.stop(${JSON.stringify(sandbox.id)});` } } }))
  expect(mcp.result).not.toMatchObject({ isError: true })
  expect(stops).toBe(2)
})
