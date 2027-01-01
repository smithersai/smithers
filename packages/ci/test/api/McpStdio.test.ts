import { describe, expect, it } from "vitest"
import type { Call } from "../../src/api/Mcp.ts"
import { GRANT_FLAGS, grantsOf, headerReader, serveStdio } from "../../src/api/McpStdio.ts"

const encoder = new TextEncoder()

const framed = (body: string) => `Content-Length: ${encoder.encode(body).length}\r\n\r\n${body}`

const call: Call = async (name) =>
  name === "settings"
    ? {
      ok: true,
      value: {
        confidenceBps: 9900,
        budgetMinutes: null,
        throughput: "balanced",
        ultra: "auto",
        coldHours: 24,
        settlement: "safe",
        context: false,
        hasHint: false,
        rev: 0
      }
    }
    : {
      ok: false,
      error: { code: "missing", message: "No.", remedy: "Attach.", retryable: false, request: "r", currentRev: null }
    }

async function* chunks(...parts: ReadonlyArray<string | Uint8Array>) {
  for (const part of parts) yield part
}

const session = async (
  grants: ReadonlyArray<"read" | "run" | "manage">,
  ...parts: ReadonlyArray<string | Uint8Array>
) => {
  let written = ""
  await serveStdio({
    input: chunks(...parts),
    output: { write: (text) => (written += text) },
    grants,
    call,
    version: "9.9.9",
    maxFrameBytes: 4096
  })
  return written
}

const request = (id: number, method: string, params: object = {}) =>
  JSON.stringify({ jsonrpc: "2.0", id, method, params })

describe("P33 the factory MCP stdio transport", () => {
  it("grants read alone by default and exactly one more grant per flag", () => {
    expect(grantsOf([])).toEqual({ ok: true, grants: ["read"] })
    expect(grantsOf(["--allow-run"])).toEqual({ ok: true, grants: ["read", "run"] })
    expect(grantsOf(["--allow-run", "--allow-run", "--allow-manage"])).toEqual({
      ok: true,
      grants: ["read", "run", "manage"]
    })
    expect(grantsOf(Object.keys(GRANT_FLAGS))).toEqual({
      ok: true,
      grants: ["read", "attach", "run", "queue", "repair", "manage"]
    })
    expect(grantsOf(["--allow-root"])).toEqual({ ok: false, unknown: "--allow-root" })
  })

  it("answers newline-delimited frames in order and never runs a tool outside the grants", async () => {
    const out = await session(
      ["read", "run"],
      "\n",
      `${request(1, "tools/list")}\n${request(2, "tools/call", { name: "ci_settings", arguments: {} })}\n`,
      `${request(3, "tools/call", { name: "ci_configure", arguments: { key: "k", rev: 0, patch: { ultra: "off" } } })}`,
      "\n",
      `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`,
      `${"x".repeat(5000)}\n${request(4, "ping")}\n`
    )
    const replies = out.trim().split("\n").map((line) => JSON.parse(line))
    expect(replies.map((reply) => reply.id)).toEqual([1, 2, 3, null, 4])
    expect(replies[0].result.tools.map((tool: { name: string }) => tool.name)).toContain("ci_verify")
    expect(replies[0].result.tools.map((tool: { name: string }) => tool.name)).not.toContain("ci_configure")
    expect(replies[1].result).toMatchObject({ isError: false, structuredContent: { confidenceBps: 9900 } })
    expect(JSON.parse(replies[2].result.content[0].text)).toMatchObject({ code: "denied" })
    expect(replies[3].error).toEqual({ code: -32600, message: "Frame too large" })
  })

  it("answers Content-Length frames with Content-Length frames, split at any byte", async () => {
    const body = request(7, "tools/call", { name: "ci_status", arguments: {} })
    const whole = encoder.encode(framed(body) + framed(request(8, "ping")))
    const out = await session(["read"], whole.slice(0, 5), whole.slice(5, 40), whole.slice(40))
    const frames = [...out.matchAll(/Content-Length: (\d+)\r\n\r\n/g)]
    expect(frames).toHaveLength(2)
    const first = JSON.parse(out.slice(frames[0]!.index! + frames[0]![0].length, frames[1]!.index))
    expect(first.id).toBe(7)
    expect(JSON.parse(first.result.content[0].text)).toMatchObject({ code: "missing" })
    expect(out.endsWith(`${JSON.stringify({ jsonrpc: "2.0", id: 8, result: {} })}`)).toBe(true)
  })

  it("skips an oversized or headerless Content-Length frame and carries on", () => {
    const reader = headerReader(16)
    const big = `Content-Length: 40\r\n\r\n${"a".repeat(40)}`
    expect(reader.push(encoder.encode(big.slice(0, 30)))).toEqual([{ kind: "oversized" }])
    expect(reader.push(encoder.encode(big.slice(30) + framed("{}")))).toEqual([{ kind: "frame", line: "{}" }])
    expect(reader.push(encoder.encode("X-Other: 1\r\n\r\n" + framed("[]")))).toEqual([
      { kind: "invalid" },
      { kind: "frame", line: "[]" }
    ])
    expect(reader.push(encoder.encode("y".repeat(1100)))).toEqual([{ kind: "invalid" }])
    expect(reader.push(encoder.encode("Content-Length: 4\r\n\r\nab"))).toEqual([])
    expect(reader.push(encoder.encode("cd"))).toEqual([{ kind: "frame", line: "abcd" }])
  })

  it("closes the reader on a Content-Length no frame can honor instead of waiting forever", () => {
    for (const length of ["999999999999999999999999", "9".repeat(400), "9007199254740992"]) {
      const reader = headerReader(16)
      expect(reader.closed).toBe(false)
      expect(reader.push(encoder.encode(`Content-Length: ${length}\r\n\r\n{}` + framed("[]")))).toEqual([
        { kind: "oversized" }
      ])
      expect(reader.closed).toBe(true)
      expect(reader.push(encoder.encode(framed("{}")))).toEqual([])
    }
    const safe = headerReader(16)
    expect(safe.push(encoder.encode("Content-Length: 9007199254740991\r\n\r\n"))).toEqual([{ kind: "oversized" }])
    expect(safe.closed).toBe(false)
  })

  it("answers an unrepresentable Content-Length once, then ends the session", async () => {
    let pulled = 0
    async function* endless() {
      yield framed(request(1, "ping"))
      yield "Content-Length: 999999999999999999999999\r\n\r\n"
      // A client that keeps writing: the session must stop reading rather than skip its frames forever.
      for (let i = 0; i < 1000; i++) {
        pulled++
        yield framed(request(2, "ping"))
      }
    }
    let written = ""
    await serveStdio({
      input: endless(),
      output: { write: (text) => (written += text) },
      grants: ["read"],
      call,
      version: "9.9.9"
    })
    const bodies = written.split(/Content-Length: \d+\r\n\r\n/).filter((body) => body.length > 0)
    expect(bodies.map((body) => JSON.parse(body))).toEqual([
      { jsonrpc: "2.0", id: 1, result: {} },
      { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Frame too large" } }
    ])
    expect(pulled).toBe(0)
  })

  it("decides the framing from the first bytes, however the client splits them", async () => {
    const ping = request(9, "ping")
    let written = ""
    await serveStdio({
      input: chunks(ping.slice(0, 1), `${ping.slice(1)}\n`),
      output: { write: (text) => (written += text) },
      grants: ["read"],
      call,
      version: "9.9.9"
    })
    expect(written).toBe(`${JSON.stringify({ jsonrpc: "2.0", id: 9, result: {} })}\n`)
  })

  it("reports a headerless frame as an invalid request over stdio", async () => {
    const out = await session(["read"], "content-length: 2\r\n\r\n{}X-Nope: 1\r\n\r\n")
    expect(out).toContain(`"message":"Invalid request"`)
  })
})
