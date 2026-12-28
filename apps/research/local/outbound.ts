import { type Request as Outbound, Response } from "miniflare"
import { spawn } from "node:child_process"
import { lookup } from "node:dns"
import { createServer } from "node:http"
import { request as httpsRequest } from "node:https"
import { type AddressInfo, BlockList, connect, isIP, isIPv6, type LookupFunction } from "node:net"
import { Readable } from "node:stream"
import { reply, type Wire } from "./host.ts"

const provider = "api.openai.com"

const blocked = new BlockList()
for (
  const [net, prefix] of [
    ["0.0.0.0", 8],
    ["10.0.0.0", 8],
    ["100.64.0.0", 10],
    ["127.0.0.0", 8],
    ["169.254.0.0", 16],
    ["172.16.0.0", 12],
    ["192.0.0.0", 24],
    ["192.0.2.0", 24],
    ["192.88.99.0", 24],
    ["192.168.0.0", 16],
    ["198.18.0.0", 15],
    ["198.51.100.0", 24],
    ["203.0.113.0", 24],
    ["224.0.0.0", 4],
    ["240.0.0.0", 4]
  ] as const
) blocked.addSubnet(net, prefix, "ipv4")
// Of IPv6, only global unicast is public. Tunnels and mapped forms inside it can reach an IPv4 network.
const global = new BlockList()
global.addSubnet("2000::", 3, "ipv6")
for (const [net, prefix] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as const) {
  blocked.addSubnet(net, prefix, "ipv6")
}

export const isPublicAddress = (address: string) =>
  isIPv6(address)
    ? global.check(address, "ipv6") && !blocked.check(address, "ipv6")
    : !blocked.check(address, "ipv4")

/** Checks the address the socket will connect to, so a name cannot resolve differently after the check. */
export const publicLookup: LookupFunction = (hostname, options, callback) =>
  lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, "", 0)
    const first = addresses[0]
    if (!first || !addresses.every(({ address }) => isPublicAddress(address))) {
      return callback(new Error(`${hostname} is not a public host`), "", 0)
    }
    if (options.all) return callback(null, addresses)
    callback(null, first.address, first.family)
  })

/**
 * A proxy that reaches only public HTTPS hosts. Claude Code opens pages from this machine with its own web tool, and a
 * hostile page could otherwise send it to a private address.
 */
export const publicProxy = () =>
  new Promise<string>((resolve) => {
    const server = createServer((_, response) => response.writeHead(403).end())
    server.on("connect", (request, client, head) => {
      const [, host = "", port] = /^\[?([^\]]+?)\]?:(\d+)$/u.exec(request.url ?? "") ?? []
      let open = false
      const refuse = () => open ? client.destroy() : client.end("HTTP/1.1 403 Forbidden\r\n\r\n")
      client.on("error", () => client.destroy())
      // An address needs no lookup, so it is checked here.
      if (port !== "443" || !host || (isIP(host) && !isPublicAddress(host))) return void refuse()
      const remote = connect({ host, port: 443, lookup: publicLookup }, () => {
        open = true
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n")
        remote.write(head)
        remote.pipe(client).pipe(remote)
      })
      remote.on("error", refuse)
      client.on("close", () => remote.destroy())
    })
    server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`))
    server.unref()
  })

/** Fetches one page without following redirects or decompressing. The Worker judges the redirect itself. */
const page = (request: Outbound) =>
  new Promise<Response>((resolve, reject) => {
    const outgoing = httpsRequest(request.url, {
      method: "GET",
      lookup: publicLookup,
      timeout: 20_000,
      headers: {
        accept: request.headers.get("accept") ?? "*/*",
        "accept-encoding": "identity",
        "user-agent": request.headers.get("user-agent") ?? "SmithersResearch/1"
      }
    }, (incoming) => {
      const headers = new Headers()
      for (const name of ["content-type", "location"] as const) {
        const value = incoming.headers[name]
        if (value) headers.set(name, value)
      }
      const status = incoming.statusCode ?? 502
      const empty = status === 204 || status === 205 || status === 304
      if (empty) incoming.resume()
      resolve(new Response(empty ? null : Readable.toWeb(incoming) as ReadableStream, { status, headers: [...headers] }))
    })
    outgoing.on("timeout", () => outgoing.destroy(new Error("timed out")))
    outgoing.on("error", reject)
    outgoing.end()
  })

/** The first JSON object in a reply. Models sometimes wrap one in a code fence or a sentence, which may hold braces too. */
export const jsonIn = (text: string) => {
  for (let from = text.indexOf("{"); from !== -1; from = text.indexOf("{", from + 1)) {
    let depth = 0
    for (const { 0: token, index } of text.slice(from).matchAll(/"(?:[^"\\]|\\.)*"|[{}]/gsu)) {
      if (token === "{") depth++
      if (token !== "}" || --depth) continue
      const object = text.slice(from, from + index + 1)
      try {
        JSON.parse(object)
        return object
      } catch {
        break
      }
    }
  }
  return text
}

export interface ClaudeOptions {
  readonly planner: string
  readonly researcher: string
}

let proxy: Promise<string> | undefined
/** A machine that already needs a proxy keeps it, and that proxy decides what is reachable. */
const proxied = async () => {
  if (process.env["HTTPS_PROXY"] ?? process.env["https_proxy"]) return {}
  const url = await (proxy ??= publicProxy())
  return { HTTPS_PROXY: url, HTTP_PROXY: url, NO_PROXY: "", no_proxy: "" }
}

/** Answers a model call with the Claude Code login already on this machine. It gets web tools and nothing else. */
const claude = async (body: Wire, options: ClaudeOptions) => {
  const search = body.tools !== undefined
  const tools = search ? "WebSearch,WebFetch" : ""
  const child = spawn("claude", [
    "-p",
    "--model",
    search ? options.researcher : options.planner,
    "--output-format",
    "json",
    "--no-session-persistence",
    "--strict-mcp-config",
    "--safe-mode",
    "--tools",
    tools,
    ...(search ? ["--allowedTools", tools] : []),
    "--system-prompt",
    body.instructions
  ], { stdio: ["pipe", "pipe", "pipe"], timeout: 280_000, env: { ...process.env, ...await proxied() } })
  child.stdin.end(body.input.flatMap(({ content }) => content.map(({ text }) => text)).join("\n"))
  const [out, err, code] = await Promise.all([
    child.stdout.setEncoding("utf8").toArray(),
    child.stderr.setEncoding("utf8").toArray(),
    new Promise<number | null>((resolve, reject) => child.on("close", resolve).on("error", reject))
  ])
  const text = out.join("")
  const result = text.trim().startsWith("{") ? JSON.parse(text) as { result?: string; is_error?: boolean } : undefined
  if (code !== 0 || !result?.result || result.is_error) {
    throw new Error(`claude exited with ${code}: ${(result?.result ?? err.join("")).slice(0, 300)}`)
  }
  return reply(jsonIn(result.result))
}

/** Routes model calls to the chosen provider and everything else to the guarded page reader. */
export const outbound = (model: { readonly claude: ClaudeOptions } | "openai", problem: (message: string) => void) =>
async (request: Outbound): Promise<Response> => {
  if (new URL(request.url).hostname !== provider) return page(request)
  if (model === "openai") return await fetch(request as never) as never
  try {
    return await claude(await request.json() as Wire, model.claude)
  } catch (error) {
    problem(error instanceof Error ? error.message : String(error))
    return new Response("{}", { status: 400 })
  }
}
