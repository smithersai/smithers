#!/usr/bin/env node
/**
 * smithers-sh local / bare-metal CLI client.
 *
 * Uses the exact same client protocol as the smithers.sh browser app so you can attach
 * to any Cloudflare or bare-metal sandbox directly from your local terminal, fork sandboxes,
 * list/create/merge stacked changesets, or pipe MCP traffic.
 *
 * Usage:
 *   smithers-sh attach [--url https://smithers.sh] [--token <jwt>] [--repo org/repo] [--sandbox <id>]
 *   smithers-sh ls [--url ...] [--token ...]
 *   smithers-sh fork <sandboxId> [--branch name]
 *   smithers-sh changeset create <sandboxId> <title>
 *   smithers-sh changeset merge <changesetId>
 */
import { Effect } from "effect"
import type { TerminalClientMessage, TerminalServerMessage } from "../protocol/Schemas.ts"
import { makeFetchHubClient } from "../client/HubClient.ts"

const parseArgs = (argv: ReadonlyArray<string>) => {
  const flags = new Map<string, string>()
  const positional: Array<string> = []
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg.startsWith("--")) {
      const key = arg.slice(2)
      const next = argv[i + 1]
      if (next && !next.startsWith("--")) {
        flags.set(key, next)
        i++
      } else {
        flags.set(key, "true")
      }
    } else {
      positional.push(arg)
    }
  }
  return { flags, positional }
}

const main = async () => {
  const { flags, positional } = parseArgs(process.argv.slice(2))
  const cmd = positional[0] ?? "attach"
  const baseUrl = flags.get("url") ?? process.env.SMITHERS_HUB_URL ?? "http://127.0.0.1:8787"
  const token = flags.get("token") ?? process.env.SMITHERS_TOKEN
  const client = makeFetchHubClient({ baseUrl, ...(token ? { token } : {}) })

  if (cmd === "ls") {
    const repoArg = flags.get("repo")
    const [org, repo] = repoArg ? repoArg.split("/") : [undefined, undefined]
    const res = await Effect.runPromise(
      client.listSandboxes(org && repo ? { org, repo } : undefined),
    )
    for (const sb of res.sandboxes) {
      const label = sb.repo ? `${sb.repo.org}/${sb.repo.repo}:${sb.branch}` : `empty:${sb.branch}`
      const driver = sb.lease.driver ? `driver=${sb.lease.driver.label}` : "no driver"
      console.log(`${sb.id}\t${label}\t${sb.status}\t${driver}`)
    }
    return
  }

  if (cmd === "fork") {
    const sourceSandboxId = positional[1]
    if (!sourceSandboxId) {
      console.error("Usage: smithers-sh fork <sandboxId> [--branch <name>]")
      process.exit(1)
    }
    const branch = flags.get("branch")
    const res = await Effect.runPromise(
      client.forkSandbox(branch ? { sourceSandboxId, branch } : { sourceSandboxId }),
    )
    console.log(JSON.stringify(res.sandbox, null, 2))
    return
  }

  if (cmd === "changeset") {
    const sub = positional[1]
    if (sub === "create") {
      const sandboxId = positional[2]
      const title = positional.slice(3).join(" ")
      if (!sandboxId || !title) {
        console.error("Usage: smithers-sh changeset create <sandboxId> <title>")
        process.exit(1)
      }
      const parentChangesetId = flags.get("parent") ?? null
      const cs = await Effect.runPromise(
        client.createChangeset({ sandboxId, title, parentChangesetId }),
      )
      console.log(JSON.stringify(cs, null, 2))
      return
    }
    if (sub === "merge") {
      const changesetId = positional[2]
      if (!changesetId) {
        console.error("Usage: smithers-sh changeset merge <changesetId>")
        process.exit(1)
      }
      const res = await Effect.runPromise(client.mergeChangeset(changesetId))
      console.log(JSON.stringify(res, null, 2))
      return
    }
  }

  // Default: `attach` to an existing sandbox, repo, or empty sandbox
  let sandboxId = flags.get("sandbox")
  if (!sandboxId) {
    const repoArg = flags.get("repo") ?? positional[1]
    if (repoArg && repoArg.includes("/")) {
      const [org, repo] = repoArg.split("/")
      const res = await Effect.runPromise(
        client.openSandbox({ kind: "repo", org: org!, repo: repo! }),
      )
      sandboxId = res.sandbox.id
    } else {
      const res = await Effect.runPromise(client.openSandbox({ kind: "empty" }))
      sandboxId = res.sandbox.id
    }
  }

  const wsUrl = client.wsUrlFor(sandboxId)
  const ws = new WebSocket(wsUrl)
  let canSend = false

  const sendMsg = (msg: TerminalClientMessage) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg))
  }

  ws.addEventListener("open", () => {
    const cols = process.stdout.columns || 120
    const rows = process.stdout.rows || 36
    sendMsg({ type: "resize", cols, rows })
    if (process.stdin.isTTY) {
      process.stdin.setRawMode(true)
      process.stdin.resume()
      process.stdin.on("data", (chunk: Buffer) => {
        // Ctrl-] detaches cleanly like telnet / zmux
        if (chunk.length === 1 && chunk[0] === 0x1d) {
          ws.close()
          return
        }
        if (canSend) sendMsg({ type: "input", data: chunk.toString("utf8") })
      })
      process.stdout.on("resize", () => {
        sendMsg({
          type: "resize",
          cols: process.stdout.columns || 120,
          rows: process.stdout.rows || 36,
        })
      })
    }
  })

  ws.addEventListener("message", (event) => {
    try {
      const msg = JSON.parse(String(event.data)) as TerminalServerMessage
      if (msg.type === "replay" || msg.type === "output") {
        process.stdout.write(msg.data)
      } else if (msg.type === "lease") {
        canSend = msg.youAreDriver
      } else if (msg.type === "error") {
        process.stderr.write(`\r\n[smithers.sh] ${msg.message}\r\n`)
      }
    } catch {
      // Ignore malformed frames
    }
  })

  ws.addEventListener("close", () => {
    if (process.stdin.isTTY) process.stdin.setRawMode(false)
    process.exit(0)
  })
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err))
  process.exit(1)
})
