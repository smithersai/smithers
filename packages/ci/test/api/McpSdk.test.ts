/**
 * P33 agents: the factory MCP server against the installed `@modelcontextprotocol/sdk@1.32.3`. All 20 tools pass
 * `ToolSchema` and `ListToolsResultSchema`; a real SDK client connects, lists, calls and reads resources; a local
 * session gets `read` (plus `run` with `--allow-run`) and is refused every `manage` tool; read-only discovery starts
 * no work; malformed and oversized frames are answered and the stream carries on.
 */
import { createRequire } from "node:module"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { describe, expect, it } from "vitest"
import {
  type Call,
  createMcpServer,
  lineReader,
  localGrants,
  MAX_FRAME_BYTES,
  PROTOCOL_VERSION,
  TOOLS_PAGE_BYTES
} from "../../src/api/Mcp.ts"
import { type Method, SCOPES, tools } from "../../src/api/Schema.ts"
import { execute, type Principal } from "../../src/factory/Commands.ts"
import { packageDir } from "../docFiles.ts"
import { NOW, store, tipRevision } from "./fixtures.ts"

interface Schema {
  readonly safeParse: (value: unknown) => { readonly success: boolean; readonly error?: unknown }
}

/** The SDK this repository installs, resolved where a workspace app depends on it. */
const sdk = createRequire(join(packageDir, "..", "..", "apps", "debugger", "package.json"))
const load = async <A>(path: string): Promise<A> => (await import(pathToFileURL(sdk.resolve(path)).href)) as A
const types = await load<{
  readonly ToolSchema: Schema
  readonly ListToolsResultSchema: Schema
  readonly CallToolResultSchema: Schema
  readonly ReadResourceResultSchema: Schema
  readonly InitializeResultSchema: Schema
}>("@modelcontextprotocol/sdk/types.js")

interface Transport {
  onmessage?: (message: unknown) => void
  onclose?: () => void
  onerror?: (error: Error) => void
  start(): Promise<void>
  send(message: unknown): Promise<void>
  close(): Promise<void>
}

interface SdkClient {
  connect(transport: Transport): Promise<void>
  listTools(params?: { cursor?: string }): Promise<{ tools: ReadonlyArray<{ name: string }>; nextCursor?: string }>
  callTool(params: { name: string; arguments?: Record<string, unknown> }): Promise<{
    isError?: boolean
    structuredContent?: Record<string, unknown>
    content: ReadonlyArray<{ type: string; text: string }>
  }>
  listResources(): Promise<{ resources: ReadonlyArray<{ uri: string }> }>
  listResourceTemplates(): Promise<{ resourceTemplates: ReadonlyArray<{ uriTemplate: string }> }>
  readResource(params: { uri: string }): Promise<{ contents: ReadonlyArray<{ uri: string; text: string }> }>
  close(): Promise<void>
}

const { Client } = await load<{ readonly Client: new(info: { name: string; version: string }) => SdkClient }>(
  "@modelcontextprotocol/sdk/client/index.js"
)

/** A line the server reaches in process, counting the work any call dispatched. */
const lineFor = (principal: Principal) => {
  let line = store()
  const dispatched: Array<Method> = []
  const call: Call = async (name, input) => {
    const result = execute(line, principal, name, input, NOW, "mcp")
    line = result.store
    if (result.dispatch !== null) dispatched.push(result.dispatch.method)
    return result.outcome.ok ? { ok: true, value: result.outcome.value } : result.outcome
  }
  return { call, dispatched }
}

const connected = async (allowRun: boolean) => {
  const grants = localGrants(allowRun)
  const line = lineFor({ id: "agent", scopes: [...grants] })
  const server = createMcpServer({ grants, call: line.call, version: "1.0.0" })
  const transport: Transport = {
    start: async () => {},
    send: async (message) => {
      const reply = await server.handle(JSON.parse(JSON.stringify(message)))
      if (reply !== null) queueMicrotask(() => transport.onmessage?.(reply))
    },
    close: async () => transport.onclose?.()
  }
  const client = new Client({ name: "p33", version: "1.0.0" })
  await client.connect(transport)
  return { client, line, server }
}

const rpc = (method: string, params?: unknown, id: number | string = 1) => ({
  jsonrpc: "2.0",
  id,
  method,
  ...(params === undefined ? {} : { params })
})

describe("P33 the MCP SDK accepts every tool", () => {
  const all = tools(SCOPES)

  it("validates all 20 tools against ToolSchema and ListToolsResultSchema", () => {
    expect(all).toHaveLength(20)
    const passing = all.filter((tool) => types.ToolSchema.safeParse(tool).success)
    expect(passing.map((tool) => tool.name)).toEqual(all.map((tool) => tool.name))
    expect(types.ListToolsResultSchema.safeParse({ tools: all }).success).toBe(true)
    expect(all.every((tool) => tool.name.startsWith("ci_"))).toBe(true)
    expect(all.filter((tool) => tool.annotations.destructiveHint).map((tool) => tool.name)).toEqual([
      "ci_withdraw",
      "ci_detach"
    ])
    expect(all.map((tool) => tool.name).some((name) => /force|unlock|push/.test(name))).toBe(false)
  })

  it("grants read alone by default and adds run, never manage, with --allow-run", () => {
    expect(tools(localGrants(false)).map((tool) => tool.name)).toEqual([
      "ci_status",
      "ci_inspect",
      "ci_queue",
      "ci_repairs",
      "ci_repair",
      "ci_cacheSignals",
      "ci_cacheSilences",
      "ci_settings",
      "ci_operation",
      "ci_events"
    ])
    const run = tools(localGrants(true)).map((tool) => tool.name)
    expect(run.slice(10)).toEqual(["ci_sync", "ci_verify"])
    for (const name of ["ci_configure", "ci_unsilenceCache", "ci_hint", "ci_detach", "ci_enqueue", "ci_attach"]) {
      expect(run).not.toContain(name)
    }
  })
})

describe("P33 a real SDK client", () => {
  it("connects, lists and calls read tools with validated structured results", async () => {
    const { client, line } = await connected(false)
    const listed: Array<string> = []
    let cursor: string | undefined
    do {
      const page = await client.listTools(cursor === undefined ? {} : { cursor })
      listed.push(...page.tools.map((tool) => tool.name))
      cursor = page.nextCursor
    } while (cursor !== undefined)
    expect(listed).toHaveLength(10)
    const status = await client.callTool({ name: "ci_status", arguments: {} })
    expect(status.isError).toBe(false)
    expect(status.structuredContent).toMatchObject({ unsafeHead: tipRevision.oid, scopes: ["read"] })
    expect(JSON.parse(status.content[0]!.text)).toEqual(status.structuredContent)
    expect(types.CallToolResultSchema.safeParse(status).success).toBe(true)
    const inspect = await client.callTool({ name: "ci_inspect", arguments: { oid: tipRevision.oid, limit: 2 } })
    expect(inspect.structuredContent).toMatchObject({ originalDecision: { kind: "early_dispatched" } })
    const queue = await client.callTool({ name: "ci_queue", arguments: {} })
    const items = (queue.structuredContent as { items: ReadonlyArray<{ decision: { kind: string } }> }).items
    expect(items.filter((item) => item.decision.kind === "unrun_ultra")).toHaveLength(6)
    expect(line.dispatched).toEqual([])
    await client.close()
  })

  it("refuses manage tools to an --allow-run session and runs verify", async () => {
    const { client, line } = await connected(true)
    const denied = await client.callTool({
      name: "ci_configure",
      arguments: { key: "k", rev: 0, patch: { confidenceBps: 10000 } }
    })
    expect(denied.isError).toBe(true)
    expect(JSON.parse(denied.content[0]!.text)).toMatchObject({ code: "denied" })
    const unsilence = await client.callTool({
      name: "ci_unsilenceCache",
      arguments: { key: "u", rev: 0, silenceId: "sil-019", reason: "x" }
    })
    expect(JSON.parse(unsilence.content[0]!.text)).toMatchObject({ code: "denied" })
    const verified = await client.callTool({ name: "ci_verify", arguments: { key: "v", rev: 0, oid: tipRevision.oid } })
    expect(verified.structuredContent).toMatchObject({ state: "accepted", oid: tipRevision.oid })
    expect(line.dispatched).toEqual(["verify"])
    const invalid = await client.callTool({
      name: "ci_verify",
      arguments: { key: "v2", rev: 0, oid: "HEAD", shell: "x" }
    })
    expect(JSON.parse(invalid.content[0]!.text)).toMatchObject({ code: "invalid" })
    const stale = await client.callTool({ name: "ci_sync", arguments: { key: "s", rev: 9 } })
    expect(JSON.parse(stale.content[0]!.text)).toMatchObject({ code: "stale", currentRev: 0 })
    await client.close()
  })

  it("lists and reads the ten smithers-ci://current resources", async () => {
    const { client } = await connected(false)
    const fixed = await client.listResources()
    expect(fixed.resources.map((r) => r.uri)).toEqual([
      "smithers-ci://current/status",
      "smithers-ci://current/settings",
      "smithers-ci://current/queue",
      "smithers-ci://current/repairs",
      "smithers-ci://current/cache-signals",
      "smithers-ci://current/cache-silences"
    ])
    const templates = await client.listResourceTemplates()
    expect(templates.resourceTemplates.map((t) => t.uriTemplate)).toEqual([
      "smithers-ci://current/revisions/{oid}",
      "smithers-ci://current/repairs/{id}",
      "smithers-ci://current/operations/{id}",
      "smithers-ci://current/events/{after}"
    ])
    for (
      const uri of [
        ...fixed.resources.map((r) => r.uri),
        `smithers-ci://current/revisions/${tipRevision.oid}`,
        "smithers-ci://current/repairs/r7",
        "smithers-ci://current/events/0"
      ]
    ) {
      const read = await client.readResource({ uri })
      expect(types.ReadResourceResultSchema.safeParse(read).success).toBe(true)
      expect(read.contents[0]!.uri).toBe(uri)
      expect(() => JSON.parse(read.contents[0]!.text) as unknown).not.toThrow()
    }
    await expect(client.readResource({ uri: "smithers-ci://current/operations/op_404" })).rejects.toThrow(/Not found/)
    await client.close()
  })
})

describe("P33 protocol edges", () => {
  const server = (call: Call = lineFor({ id: "a", scopes: ["read"] }).call, maxFrameBytes?: number) =>
    createMcpServer({
      grants: ["read"],
      call,
      version: "1.0.0",
      ...(maxFrameBytes === undefined ? {} : { maxFrameBytes })
    })

  it("initializes with the declared protocol and capabilities", async () => {
    const reply = await server().handle(rpc("initialize", { protocolVersion: PROTOCOL_VERSION }))
    expect(reply).toMatchObject({
      result: {
        protocolVersion: "2025-06-18",
        capabilities: { tools: { listChanged: true }, resources: { subscribe: true, listChanged: true } }
      }
    })
    expect(types.InitializeResultSchema.safeParse((reply as { result: unknown }).result).success).toBe(true)
    for (const method of ["ping", "resources/subscribe", "resources/unsubscribe"]) {
      expect(await server().handle(rpc(method, { uri: "x" }))).toEqual({ jsonrpc: "2.0", id: 1, result: {} })
    }
  })

  it("answers malformed requests, unknown methods, unknown tools and notifications", async () => {
    const s = server()
    expect(await s.handle("nope")).toMatchObject({ id: null, error: { code: -32600 } })
    expect(await s.handle({ jsonrpc: "1.0", id: 1, method: "ping" })).toMatchObject({ error: { code: -32600 } })
    expect(await s.handle({ jsonrpc: "2.0", id: { x: 1 }, method: "ping" })).toMatchObject({ error: { code: -32600 } })
    expect(await s.handle(rpc("nope"))).toMatchObject({ error: { code: -32601, message: "Method not found" } })
    expect(await s.handle(rpc("tools/call", { name: "ci_nope" }))).toMatchObject({ error: { code: -32602 } })
    expect(await s.handle(rpc("tools/call", { name: "status" }))).toMatchObject({ error: { code: -32602 } })
    expect(await s.handle(rpc("tools/call", {}))).toMatchObject({ error: { code: -32602 } })
    expect(await s.handle({ jsonrpc: "2.0", method: "notifications/initialized" })).toBeNull()
    expect(await s.handle({ jsonrpc: "2.0", method: "tools/list", params: [] })).toBeNull()
    expect(await s.handle(rpc("tools/call", { name: "ci_status" }, "abc"))).toMatchObject({
      id: "abc",
      result: { isError: false }
    })
  })

  it("pages tools/list within 192 KiB and refuses a bad cursor", async () => {
    const wide = createMcpServer({ grants: SCOPES, call: lineFor({ id: "a", scopes: SCOPES }).call, version: "1" })
    const names: Array<string> = []
    let cursor: string | undefined
    let pages = 0
    do {
      const reply = await wide.handle(rpc("tools/list", cursor === undefined ? {} : { cursor })) as {
        result: { tools: ReadonlyArray<{ name: string }>; nextCursor?: string }
      }
      expect(Buffer.byteLength(JSON.stringify(reply.result.tools))).toBeLessThanOrEqual(TOOLS_PAGE_BYTES + 64 * 1024)
      names.push(...reply.result.tools.map((tool) => tool.name))
      cursor = reply.result.nextCursor
      pages++
    } while (cursor !== undefined)
    expect(names).toHaveLength(20)
    expect(pages).toBeGreaterThanOrEqual(1)
    const paged = createMcpServer({
      grants: SCOPES,
      call: lineFor({ id: "a", scopes: SCOPES }).call,
      version: "1",
      pageBytes: 1
    })
    const one = await paged.handle(rpc("tools/list", { cursor: "19" })) as {
      result: { tools: ReadonlyArray<unknown>; nextCursor?: string }
    }
    expect([one.result.tools.length, one.result.nextCursor]).toEqual([1, undefined])
    const first = await paged.handle(rpc("tools/list")) as {
      result: { tools: ReadonlyArray<unknown>; nextCursor?: string }
    }
    expect([first.result.tools.length, first.result.nextCursor]).toEqual([1, "1"])
    for (const bad of ["x", "-1", "99"]) {
      expect(await wide.handle(rpc("tools/list", { cursor: bad }))).toMatchObject({ error: { code: -32602 } })
    }
  })

  it("maps resource failures to JSON-RPC errors", async () => {
    const s = server()
    for (
      const uri of [
        "file:///etc/passwd",
        "smithers-ci://current/nope",
        "smithers-ci://current/revisions/",
        "smithers-ci://current/revisions/a/b",
        "smithers-ci://current/revisions/HEAD",
        7
      ]
    ) {
      expect(await s.handle(rpc("resources/read", { uri }))).toMatchObject({ error: { code: -32602 } })
    }
    expect(await s.handle(rpc("resources/read", { uri: "smithers-ci://current/events/abc" }))).toMatchObject({
      error: { code: -32602 }
    })
    const failing: Call = async () => ({
      ok: false,
      error: { code: "unavailable", message: "Down", remedy: "Retry", retryable: true, request: "r", currentRev: null }
    })
    expect(await server(failing).handle(rpc("resources/read", { uri: "smithers-ci://current/status" }))).toMatchObject({
      error: { code: -32603, message: "Down" }
    })
    const throwing: Call = () => Promise.reject(new Error("boom"))
    expect(await server(throwing).handle(rpc("tools/call", { name: "ci_status" }))).toMatchObject({
      error: { code: -32603, message: "Internal error" }
    })
  })

  it("never returns an invalid or oversized tool result", async () => {
    const lying: Call = async () => ({ ok: true, value: { version: 2 } })
    const lie = await server(lying).handle(rpc("tools/call", { name: "ci_status" })) as {
      result: { isError: boolean; content: ReadonlyArray<{ text: string }> }
    }
    expect(lie.result.isError).toBe(true)
    expect(JSON.parse(lie.result.content[0]!.text)).toMatchObject({ code: "unknown" })
    const small = await server(undefined, 2048).handle(
      rpc("tools/call", { name: "ci_inspect", arguments: { oid: tipRevision.oid } })
    ) as {
      result: { content: ReadonlyArray<{ text: string }> }
    }
    expect(JSON.parse(small.result.content[0]!.text)).toMatchObject({ code: "limited" })
  })

  it("reads a resource only with its grant, and never returns an invalid or oversized resource", async () => {
    const asked: Array<Method> = []
    const line = lineFor({ id: "a", scopes: SCOPES })
    const counting: Call = (name, input) => {
      asked.push(name)
      return line.call(name, input)
    }
    const runOnly = createMcpServer({ grants: ["run"], call: counting, version: "1.0.0" })
    for (const uri of ["smithers-ci://current/status", `smithers-ci://current/revisions/${tipRevision.oid}`]) {
      expect(await runOnly.handle(rpc("resources/read", { uri }))).toEqual({
        jsonrpc: "2.0",
        id: 1,
        error: { code: -32001, message: "This needs the read grant." }
      })
    }
    expect(asked).toEqual([])
    expect(await runOnly.handle(rpc("resources/list"))).toMatchObject({ result: { resources: [] } })
    expect(await runOnly.handle(rpc("resources/templates/list"))).toMatchObject({ result: { resourceTemplates: [] } })
    const lying: Call = async () => ({ ok: true, value: { version: 2 } })
    expect(await server(lying).handle(rpc("resources/read", { uri: "smithers-ci://current/status" }))).toEqual({
      jsonrpc: "2.0",
      id: 1,
      error: { code: -32603, message: "The line could not be shown." }
    })
    const uri = `smithers-ci://current/revisions/${tipRevision.oid}`
    const whole = await server().handle(rpc("resources/read", { uri })) as {
      result: { contents: ReadonlyArray<{ text: string }> }
    }
    const size = Buffer.byteLength(JSON.stringify(whole.result))
    expect(await server(undefined, size + 128).handle(rpc("resources/read", { uri }))).toMatchObject({
      result: { contents: [{ uri }] }
    })
    expect(await server(undefined, size + 127).handle(rpc("resources/read", { uri }))).toEqual({
      jsonrpc: "2.0",
      id: 1,
      error: { code: -32603, message: "The result is too large." }
    })
  })

  it("answers an oversized or malformed frame and recovers on the next one", async () => {
    const s = server()
    expect(MAX_FRAME_BYTES).toBe(1024 * 1024)
    const huge = JSON.stringify(rpc("ping", { pad: "x".repeat(MAX_FRAME_BYTES) }))
    expect(JSON.parse((await s.frame(huge))!)).toMatchObject({ error: { code: -32600, message: "Frame too large" } })
    expect(JSON.parse((await s.frame("{not json"))!)).toMatchObject({ error: { code: -32700 } })
    expect(JSON.parse((await s.frame(JSON.stringify(rpc("ping"))))!)).toMatchObject({ result: {} })
    expect(await s.frame(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }))).toBeNull()
  })

  it("splits frames at line feeds and discards an oversized frame through its line feed", () => {
    const reader = lineReader(16)
    expect(reader.push("{\"a\":1}\r\n{\"b\"")).toEqual([{ kind: "frame", line: "{\"a\":1}" }])
    expect(reader.push(":2}\n\n")).toEqual([{ kind: "frame", line: "{\"b\":2}" }])
    expect(reader.push("x".repeat(20))).toEqual([])
    expect(reader.push("yyyy\n{\"c\":3}\n")).toEqual([{ kind: "oversized" }, { kind: "frame", line: "{\"c\":3}" }])
    expect(reader.push(`${"z".repeat(17)}\n`)).toEqual([{ kind: "oversized" }])
    expect(lineReader().push("{}\n")).toEqual([{ kind: "frame", line: "{}" }])
  })
})
