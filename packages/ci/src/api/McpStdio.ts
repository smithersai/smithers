/**
 * The stdio transport of the factory MCP server (`smithers-ci mcp --factory`): JSON-RPC 2.0 over standard input and
 * output, framed either as newline-delimited UTF-8 JSON (MCP's stdio transport) or with `Content-Length` headers
 * (LSP-style), chosen by the first frame a client sends. Replies use the client's framing.
 *
 * A session starts with `read` alone. `--allow-attach`, `--allow-run`, `--allow-queue`, `--allow-repair` and
 * `--allow-manage` each add exactly their own grant: `--allow-run` gives `ci_sync` and `ci_verify` and never
 * `manage`, so `ci_configure`, `ci_hint`, `ci_unsilenceCache` and `ci_detach` stay denied without `--allow-manage`.
 *
 * @since 1.0.0
 */

import { createMcpServer, lineReader, MAX_FRAME_BYTES } from "./Mcp.ts"
import type { Call } from "./Mcp.ts"
import type { Scope } from "./Schema.ts"

/**
 * The grant flags, and the grant each one adds.
 *
 * @category grants
 * @since 1.0.0
 */
export const GRANT_FLAGS: Readonly<Record<string, Scope>> = {
  "--allow-attach": "attach",
  "--allow-run": "run",
  "--allow-queue": "queue",
  "--allow-repair": "repair",
  "--allow-manage": "manage"
}

/**
 * The grants a set of flags asks for: `read`, plus one grant per flag. Any other argument is refused by name.
 *
 * @category grants
 * @since 1.0.0
 * @throws {never}
 */
export const grantsOf = (
  args: ReadonlyArray<string>
): { readonly ok: true; readonly grants: ReadonlyArray<Scope> } | { readonly ok: false; readonly unknown: string } => {
  const grants = new Set<Scope>(["read"])
  for (const arg of args) {
    const grant = GRANT_FLAGS[arg]
    if (grant === undefined) return { ok: false, unknown: arg }
    grants.add(grant)
  }
  return { ok: true, grants: [...grants] }
}

/**
 * A byte sink, such as standard output.
 *
 * @category models
 * @since 1.0.0
 */
export interface Output {
  readonly write: (text: string) => unknown
}

/**
 * A text source, such as standard input.
 *
 * @category models
 * @since 1.0.0
 */
export type Input = AsyncIterable<string | Uint8Array>

const HEADER = /^Content-Length:\s*(\d+)\s*$/im
const CONTENT_LENGTH = "content-length:"
const encoder = new TextEncoder()
const decoder = new TextDecoder()

/**
 * Split a byte stream framed with `Content-Length` headers. A frame over `limit` bytes is skipped whole and reported
 * as `oversized`; a header block without a length is reported as `invalid`. A length that is not a safe integer
 * cannot be skipped exactly, so it is reported as `oversized` and the reader closes: it drops every later byte and
 * `closed` turns true, so the session can end instead of waiting forever for a body that never ends.
 *
 * @category framing
 * @since 1.0.0
 * @throws {never}
 */
export const headerReader = (limit: number = MAX_FRAME_BYTES) => {
  let buffer = new Uint8Array(0)
  let skipping = 0
  let closed = false
  return {
    get closed(): boolean {
      return closed
    },
    push: (chunk: Uint8Array) => {
      const out: Array<{ readonly kind: "frame"; readonly line: string } | { readonly kind: "oversized" | "invalid" }> =
        []
      if (closed) return out
      const joined = new Uint8Array(buffer.length + chunk.length)
      joined.set(buffer)
      joined.set(chunk, buffer.length)
      buffer = joined
      while (true) {
        if (skipping > 0) {
          const dropped = Math.min(skipping, buffer.length)
          buffer = buffer.slice(dropped)
          skipping -= dropped
          if (skipping > 0) break
        }
        const text = decoder.decode(buffer.slice(0, Math.min(buffer.length, 1024)))
        const end = text.indexOf("\r\n\r\n")
        if (end < 0) {
          if (buffer.length > 1024) {
            out.push({ kind: "invalid" })
            buffer = new Uint8Array(0)
          }
          break
        }
        const head = text.slice(0, end)
        const start = encoder.encode(text.slice(0, end + 4)).length
        const match = HEADER.exec(head)
        if (match === null) {
          out.push({ kind: "invalid" })
          buffer = buffer.slice(start)
          continue
        }
        const length = Number(match[1])
        if (!Number.isSafeInteger(length)) {
          out.push({ kind: "oversized" })
          buffer = new Uint8Array(0)
          closed = true
          break
        }
        if (length > limit) {
          out.push({ kind: "oversized" })
          buffer = buffer.slice(start)
          skipping = length
          continue
        }
        if (buffer.length < start + length) break
        out.push({ kind: "frame", line: decoder.decode(buffer.slice(start, start + length)) })
        buffer = buffer.slice(start + length)
      }
      return out
    }
  }
}

/**
 * What a stdio session needs.
 *
 * @category models
 * @since 1.0.0
 */
export interface StdioOptions {
  readonly input: Input
  readonly output: Output
  readonly grants: ReadonlyArray<Scope>
  readonly call: Call
  readonly version: string
  readonly maxFrameBytes?: number
}

const frameTooLarge = JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Frame too large" } })
const invalidFrame = JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request" } })

/**
 * Serve one MCP session over a text stream until the input ends, or until a `Content-Length` no frame can honor
 * closes the header reader. Requests are answered in the order they arrive.
 *
 * @category server
 * @since 1.0.0
 * @throws {never}
 */
export const serveStdio = async (options: StdioOptions): Promise<void> => {
  const limit = options.maxFrameBytes ?? MAX_FRAME_BYTES
  const server = createMcpServer({
    grants: options.grants,
    call: options.call,
    version: options.version,
    maxFrameBytes: limit
  })
  let framing: "lines" | "headers" | null = null
  const lines = lineReader(limit)
  const headers = headerReader(limit)
  const text = new TextDecoder()
  const send = (text: string): void => {
    options.output.write(
      framing === "headers" ? `Content-Length: ${encoder.encode(text).length}\r\n\r\n${text}` : `${text}\n`
    )
  }
  let pending = new Uint8Array(0)
  for await (const chunk of options.input) {
    let bytes = typeof chunk === "string" ? encoder.encode(chunk) : chunk
    if (framing === null) {
      // The first bytes decide the framing; wait while they could still begin a `Content-Length` header.
      const joined = new Uint8Array(pending.length + bytes.length)
      joined.set(pending)
      joined.set(bytes, pending.length)
      const start = decoder.decode(joined.slice(0, 64)).trimStart().toLowerCase()
      if (start.length === 0 || (start.length < CONTENT_LENGTH.length && CONTENT_LENGTH.startsWith(start))) {
        pending = joined
        continue
      }
      framing = start.startsWith(CONTENT_LENGTH) ? "headers" : "lines"
      bytes = joined
    }
    const frames = framing === "headers" ? headers.push(bytes) : lines.push(text.decode(bytes, { stream: true }))
    for (const frame of frames) {
      if (frame.kind === "oversized") send(frameTooLarge)
      else if (frame.kind !== "frame") send(invalidFrame)
      else {
        const reply = await server.frame(frame.line)
        if (reply !== null) send(reply)
      }
    }
    if (headers.closed) return
  }
}
