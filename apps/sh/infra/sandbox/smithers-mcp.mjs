#!/usr/bin/env node
/**
 * Stdio <-> HTTP MCP bridge installed inside every smithers.sh sandbox (and usable locally).
 * Allows any bring-your-own agent (Claude Code, Codex, etc.) to talk to Smithers Code Mode MCP.
 */
import readline from "node:readline"

const mcpUrl = process.env.SMITHERS_MCP_URL ?? `${(process.env.SMITHERS_HUB_URL ?? "http://127.0.0.1:8787").replace(/\/$/, "")}/api/mcp`
const token = process.env.SMITHERS_TOKEN ?? ""

const write = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)
const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value)

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })

rl.on("line", async (line) => {
  const body = line.trim()
  if (!body) return
  let request
  try { request = JSON.parse(body) } catch {
    write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } })
    return
  }
  // A message with a method and no ID is a notification. Answering one breaks MCP clients.
  const notification = isObject(request) && typeof request.method === "string" && request.id === undefined
  const id = isObject(request) ? request.id ?? null : null
  const fail = (message) => {
    if (notification) process.stderr.write(`smithers-mcp: ${message}\n`)
    else write({ jsonrpc: "2.0", id, error: { code: -32603, message } })
  }
  try {
    const res = await fetch(mcpUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body,
    })
    const text = await res.text()
    let reply
    try { reply = JSON.parse(text) } catch { /* Reported below by status. */ }
    if (isObject(reply) && reply.jsonrpc === "2.0") {
      if (!notification) write(reply)
    } else if (!res.ok || !notification) {
      const detail = isObject(reply) && typeof reply.message === "string" ? reply.message : "The server did not send an MCP reply."
      fail(`HTTP ${res.status}: ${detail}`)
    }
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err))
  }
})
