/**
 * The factory MCP server (`smithers-ci mcp --factory`): the 20 grant-scoped `ci_*` tools and the 10
 * `smithers-ci://current/*` resources over JSON-RPC 2.0, framed as newline-delimited UTF-8 JSON.
 *
 * A local session holds `read` alone; `--allow-run` adds `run` (`ci_sync`, `ci_verify`) and nothing else, never
 * `manage`, `queue`, `repair` or `attach`. A tool outside the session's grants is neither listed nor run. Every
 * input and output goes through the shared semantic decoder, so a tool never returns a schema-valid lie; resource
 * reads hold to the same grants, decoder and 1 MiB result limit. A frame over 1 MiB is discarded through its line
 * feed and the stream carries on.
 *
 * The server is transport-free: a host feeds it frames and writes what it returns.
 *
 * @since 1.0.0
 */

import {
  FIXED_RESOURCES,
  isMethod,
  type Method,
  method,
  RESOURCE_PREFIX,
  RESOURCE_TEMPLATES,
  type Scope,
  toolName,
  tools
} from "./Schema.ts"
import { decodeInput, decodeOutput } from "./SemanticDecode.ts"
import type { ErrorBody } from "./Wire.ts"

/**
 * The MCP protocol version served.
 *
 * @category constants
 * @since 1.0.0
 */
export const PROTOCOL_VERSION = "2025-06-18"

/**
 * The largest frame accepted or sent, in bytes.
 *
 * @category constants
 * @since 1.0.0
 */
export const MAX_FRAME_BYTES = 1024 * 1024

/**
 * The most tool definitions one `tools/list` page carries, in bytes.
 *
 * @category constants
 * @since 1.0.0
 */
export const TOOLS_PAGE_BYTES = 192 * 1024

/**
 * The grants of a local stdio session: `read`, plus `run` with `--allow-run`.
 *
 * @category grants
 * @since 1.0.0
 * @throws {never}
 */
export const localGrants = (allowRun: boolean): ReadonlyArray<Scope> => (allowRun ? ["read", "run"] : ["read"])

/**
 * How the server reaches the line: run one method and return its output or domain error.
 *
 * @category models
 * @since 1.0.0
 */
export type Call = (
  name: Method,
  input: unknown
) => Promise<{ readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly error: ErrorBody }>

/**
 * Server options.
 *
 * @category models
 * @since 1.0.0
 */
export interface McpOptions {
  readonly grants: ReadonlyArray<Scope>
  readonly call: Call
  readonly version: string
  readonly maxFrameBytes?: number
  /** The most tool definitions one `tools/list` page carries, in bytes; `TOOLS_PAGE_BYTES` by default. */
  readonly pageBytes?: number
}

/**
 * A JSON-RPC response.
 *
 * @category models
 * @since 1.0.0
 */
export type Response =
  | { readonly jsonrpc: "2.0"; readonly id: string | number | null; readonly result: unknown }
  | {
    readonly jsonrpc: "2.0"
    readonly id: string | number | null
    readonly error: { readonly code: number; readonly message: string; readonly data?: unknown }
  }

type Rec = { readonly [key: string]: unknown }

const isRecord = (value: unknown): value is Rec => value !== null && typeof value === "object" && !Array.isArray(value)

const bytes = (text: string): number => new TextEncoder().encode(text).length

const errorResult = (error: ErrorBody) => ({
  content: [{ type: "text", text: JSON.stringify(error) }],
  isError: true
})

const localError = (code: ErrorBody["code"], message: string, remedy: string): ErrorBody => ({
  code,
  message,
  remedy,
  retryable: false,
  request: "mcp",
  currentRev: null
})

/** The JSON-RPC error code of a resource read outside the session's grants. */
const DENIED = -32001

class RpcError extends Error {
  readonly code: number
  constructor(code: number, message: string) {
    super(message)
    this.code = code
  }
}

const resourceOf = (uri: string): { readonly name: Method; readonly input: Rec } | null => {
  if (!uri.startsWith(RESOURCE_PREFIX)) return null
  const path = uri.slice(RESOURCE_PREFIX.length)
  const fixed = FIXED_RESOURCES.find((r) => r.name === path)
  if (fixed !== undefined) return { name: fixed.method, input: {} }
  for (const template of RESOURCE_TEMPLATES) {
    const prefix = template.name.slice(0, template.name.indexOf("{"))
    const rest = path.slice(prefix.length)
    if (!path.startsWith(prefix) || rest.length === 0 || rest.includes("/")) continue
    const value = template.numeric ? (/^\d+$/.test(rest) ? Number(rest) : rest) : decodeURIComponent(rest)
    return { name: template.method, input: { [template.field]: value } }
  }
  return null
}

/**
 * A factory MCP server.
 *
 * @category server
 * @since 1.0.0
 */
export interface McpServer {
  /** Answer one decoded JSON-RPC message; `null` for a notification. */
  readonly handle: (message: unknown) => Promise<Response | null>
  /** Answer one raw frame; `null` for a notification. */
  readonly frame: (line: string) => Promise<string | null>
}

/**
 * Create a factory MCP server.
 *
 * @category server
 * @since 1.0.0
 * @throws {never}
 */
export const createMcpServer = (options: McpOptions): McpServer => {
  const limit = options.maxFrameBytes ?? MAX_FRAME_BYTES
  const pageBytes = options.pageBytes ?? TOOLS_PAGE_BYTES
  const granted = tools(options.grants)
  const readable = (name: Method): boolean => options.grants.includes(method(name).scope)

  const callTool = async (params: Rec) => {
    const name = typeof params["name"] === "string" ? params["name"].replace(/^ci_/, "") : ""
    if (!isMethod(name) || toolName(name) !== params["name"]) throw new RpcError(-32602, "Unknown tool")
    const spec = method(name)
    if (!options.grants.includes(spec.scope)) {
      return errorResult(localError("denied", `This needs the ${spec.scope} grant.`, "Ask for the grant."))
    }
    const decoded = decodeInput(name, params["arguments"] ?? {})
    if (!decoded.ok) {
      return errorResult(localError("invalid", `Invalid ${decoded.issues[0]!.path}`, "Fix the arguments."))
    }
    const reply = await options.call(name, decoded.value)
    if (!reply.ok) return errorResult(reply.error)
    const checked = decodeOutput(name, reply.value)
    if (!checked.ok) return errorResult(localError("unknown", "The line could not be shown.", "Retry."))
    const result = {
      content: [{ type: "text", text: JSON.stringify(checked.value) }],
      structuredContent: checked.value,
      isError: false
    }
    if (bytes(JSON.stringify(result)) + 128 > limit) {
      return errorResult(localError("limited", "The result is too large.", "Narrow it with limit."))
    }
    return result
  }

  const readResource = async (params: Rec) => {
    const uri = typeof params["uri"] === "string" ? params["uri"] : ""
    const target = resourceOf(uri)
    if (target === null) throw new RpcError(-32602, "Unknown resource")
    const scope = method(target.name).scope
    if (!readable(target.name)) throw new RpcError(DENIED, `This needs the ${scope} grant.`)
    const decoded = decodeInput(target.name, target.input)
    if (!decoded.ok) throw new RpcError(-32602, "Unknown resource")
    const reply = await options.call(target.name, decoded.value)
    if (!reply.ok) throw new RpcError(reply.error.code === "missing" ? -32002 : -32603, reply.error.message)
    const checked = decodeOutput(target.name, reply.value)
    if (!checked.ok) throw new RpcError(-32603, "The line could not be shown.")
    const result = { contents: [{ uri, mimeType: "application/json", text: JSON.stringify(checked.value) }] }
    if (bytes(JSON.stringify(result)) + 128 > limit) throw new RpcError(-32603, "The result is too large.")
    return result
  }

  const listTools = (params: Rec) => {
    const cursor = params["cursor"]
    const start = cursor === undefined ? 0 : /^\d+$/.test(String(cursor)) ? Number(cursor) : -1
    if (start < 0 || start > granted.length) throw new RpcError(-32602, "Invalid cursor")
    const page: Array<(typeof granted)[number]> = []
    let size = 0
    for (const tool of granted.slice(start)) {
      const next = bytes(JSON.stringify(tool))
      if (page.length > 0 && size + next > pageBytes) break
      page.push(tool)
      size += next
    }
    const end = start + page.length
    return end < granted.length ? { tools: page, nextCursor: String(end) } : { tools: page }
  }

  const dispatch = async (name: string, params: Rec): Promise<unknown> => {
    switch (name) {
      case "initialize":
        return {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: true }, resources: { subscribe: true, listChanged: true } },
          serverInfo: { name: "smithers-ci-factory", version: options.version }
        }
      case "ping":
      case "resources/subscribe":
      case "resources/unsubscribe":
        return {}
      case "tools/list":
        return listTools(params)
      case "tools/call":
        return callTool(params)
      case "resources/list":
        return {
          resources: FIXED_RESOURCES.filter((r) => readable(r.method)).map((r) => ({
            uri: `${RESOURCE_PREFIX}${r.name}`,
            name: r.name,
            mimeType: "application/json"
          }))
        }
      case "resources/templates/list":
        return {
          resourceTemplates: RESOURCE_TEMPLATES.filter((t) => readable(t.method)).map((t) => ({
            uriTemplate: `${RESOURCE_PREFIX}${t.name}`,
            name: t.name,
            mimeType: "application/json"
          }))
        }
      case "resources/read":
        return readResource(params)
      default:
        throw new RpcError(-32601, "Method not found")
    }
  }

  const handle = async (message: unknown): Promise<Response | null> => {
    if (!isRecord(message) || message["jsonrpc"] !== "2.0" || typeof message["method"] !== "string") {
      return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request" } }
    }
    const hasId = Object.hasOwn(message, "id")
    const id = message["id"]
    if (hasId && typeof id !== "string" && typeof id !== "number") {
      return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request" } }
    }
    const params = isRecord(message["params"]) ? message["params"] : {}
    const answered = await dispatch(message["method"], params).then(
      (result) => ({ result }),
      (cause: unknown) => ({
        error: cause instanceof RpcError
          ? { code: cause.code, message: cause.message }
          : { code: -32603, message: "Internal error" }
      })
    )
    if (!hasId) return null
    return { jsonrpc: "2.0", id: id as string | number, ...answered }
  }

  const frame = async (line: string): Promise<string | null> => {
    if (bytes(line) > limit) {
      return JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Frame too large" } })
    }
    let message: unknown
    try {
      message = JSON.parse(line)
    } catch {
      return JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } })
    }
    const response = await handle(message)
    return response === null ? null : JSON.stringify(response)
  }

  return { handle, frame }
}

/**
 * Split a UTF-8 text stream into frames at line feeds. A frame longer than `limit` bytes is dropped through its
 * line feed and reported as `oversized`, and reading carries on with the next frame.
 *
 * @category framing
 * @since 1.0.0
 * @throws {never}
 */
export const lineReader = (limit: number = MAX_FRAME_BYTES) => {
  let buffer = ""
  let discarding = false
  return {
    push: (
      chunk: string
    ): ReadonlyArray<{ readonly kind: "frame"; readonly line: string } | { readonly kind: "oversized" }> => {
      const out: Array<{ readonly kind: "frame"; readonly line: string } | { readonly kind: "oversized" }> = []
      buffer += chunk
      let at = buffer.indexOf("\n")
      while (at >= 0) {
        const line = buffer.slice(0, at).replace(/\r$/, "")
        buffer = buffer.slice(at + 1)
        if (discarding || bytes(line) > limit) out.push({ kind: "oversized" })
        else if (line.trim().length > 0) out.push({ kind: "frame", line })
        discarding = false
        at = buffer.indexOf("\n")
      }
      if (bytes(buffer) > limit) {
        buffer = ""
        discarding = true
      }
      return out
    }
  }
}
