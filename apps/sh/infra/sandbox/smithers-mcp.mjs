#!/usr/bin/env node
/**
 * Stdio <-> HTTP MCP bridge installed inside every smithers.sh sandbox (and usable locally).
 * Allows any bring-your-own agent (Claude Code, Codex, etc.) to talk to Smithers Code Mode MCP.
 */
import readline from "node:readline"

const mcpUrl = process.env.SMITHERS_MCP_URL ?? `${(process.env.SMITHERS_HUB_URL ?? "http://127.0.0.1:8787").replace(/\/$/, "")}/api/mcp`
const token = process.env.SMITHERS_TOKEN ?? ""

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })

rl.on("line", async (line) => {
  const trimmed = line.trim()
  if (!trimmed) return
  try {
    const res = await fetch(mcpUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: trimmed,
    })
    const text = await res.text()
    if (text.trim()) process.stdout.write(`${text.trim()}\n`)
  } catch (err) {
    process.stdout.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
      })}\n`,
    )
  }
})
