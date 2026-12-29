// Grove local MCP server. Run with Bun over stdio, one process per agent.
// No imports, file tools, network clients, persistent state or background discovery.
// The code identifies this process to the user. It is never accepted as authorization.
const chapters = ["water", "bank", "ferns", "seeds", "forest"]
const tool = (name, description, properties = {}) => ({
  name, description, inputSchema: { type: "object", properties, required: Object.keys(properties), additionalProperties: false }
})
const tools = [
  tool("start_local_pairing", "On request, start one local invitation. Show the public port and comparison code to the user. Never approve for them."),
  tool("get_grove_state", "Check approval and the visible section. Only report success when paired and browserConnected are true."),
  tool("show_chapter", "On request, show agents (water), storage (bank), savings (ferns), worktrees (seeds) or setup (forest).",
    { chapter: { type: "string", enum: chapters } }),
  tool("enter_grove", "On request, open the workspace in this tab."),
  tool("show_subtitle", "Show a brief explanation. Plain text only. No links, login requests, secrets or private data.",
    { text: { type: "string", minLength: 1, maxLength: 180 } }),
  tool("clear_subtitle", "Dismiss the caption."),
  tool("disconnect_grove", "Close this local connection or invitation.")
]
const origins = new Set(["https://grovefs.org", "https://www.grovefs.org", "https://trees.smithers.sh"])
let current

function stop(link = current) {
  if (!link || link !== current) return
  current = undefined
  clearTimeout(link.timer)
  link.server.stop(true)
}

function expire(link, duration) {
  clearTimeout(link.timer)
  link.until = Date.now() + duration
  link.timer = setTimeout(() => stop(link), duration)
}

function start() {
  const link = { code: crypto.randomUUID().slice(0, 8).toUpperCase(), paired: false }
  link.server = Bun.serve({
    hostname: "127.0.0.1", port: 0, development: false,
    fetch(request, server) {
      const { headers } = request
      const host = "127.0.0.1:" + server.port
      if (link === current && !link.claimed && Date.now() < link.until &&
          request.method === "GET" && request.url === "http://" + host + "/grove-local/v1" &&
          headers.get("host") === host && origins.has(headers.get("origin")) &&
          headers.get("sec-websocket-protocol") === "grove-local-v1" &&
          server.upgrade(request)) {
        link.claimed = true
        return
      }
      return new Response(null, { status: 403 })
    },
    websocket: {
      maxPayloadLength: 512, idleTimeout: 120, sendPings: true,
      open(ws) {
        link.socket = ws
        ws.send(JSON.stringify({ code: link.code, until: link.until }))
      },
      message(ws, value) {
        if (current !== link || Date.now() >= link.until) return stop(link)
        if (!link.paired && value === "approve") {
          link.paired = true
          expire(link, 3600000)
          ws.send("approved")
        } else if (link.paired && ["app", "cover", ...chapters].includes(value)) {
          link.section = value
        } else stop(link)
      },
      close() { stop(link) }
    }
  })
  current = link
  expire(link, 180000)
  return { port: link.server.port, code: link.code, expiresAt: link.until }
}

function call(name, args) {
  const result = (value, isError = false) => ({ content: [{ type: "text", text: JSON.stringify(value) }], isError })
  const fail = error => result({ error }, true)
  const spec = tools.find(item => item.name === name)
  if (!spec || !args || typeof args !== "object" || Array.isArray(args) ||
      Object.keys(args).length !== spec.inputSchema.required.length ||
      (name === "show_chapter" && !chapters.includes(args.chapter)) ||
      (name === "show_subtitle" && (typeof args.text !== "string" || !args.text.trim() ||
        Array.from(args.text).length > 180 || /[\p{Cc}\p{Cf}<>]|https?:\/\/|www\./iu.test(args.text)))) {
    return fail("Unknown tool or invalid arguments.")
  }
  if (current && Date.now() >= current.until) stop()
  if (name === "disconnect_grove") {
    stop()
    return result({ disconnected: true })
  }
  if (name === "start_local_pairing") {
    if (current) return fail("A session is open. Disconnect it before starting another.")
    try { return result(start()) }
    catch { return fail("Could not open the loopback listener. Check Bun and local network permissions.") }
  }
  if (name === "get_grove_state") return result({
    paired: !!current?.paired, browserConnected: !!current?.paired && current.socket.readyState === 1,
    section: current?.section, expiresAt: current?.until
  })
  if (!current?.paired || current.socket.readyState !== 1) return fail("Ask the user to pair and approve this tab first.")
  const message = name === "show_chapter" ? args.chapter : name === "enter_grove" ? "app" :
    JSON.stringify({ subtitle: name === "show_subtitle" ? args.text : "" })
  if (current.socket.send(message) === 0) return fail("Tab unavailable.")
  return result({ sent: true })
}

const versions = ["2025-11-25", "2025-06-18", "2025-03-26"]
function receive(line) {
  let body
  const error = (code, message) => ({ jsonrpc: "2.0", id: body?.id ?? null, error: { code, message } })
  try { body = JSON.parse(line) } catch { return error(-32700, "Invalid JSON") }
  const { id, method, params = {} } = body ?? {}
  if (body?.jsonrpc !== "2.0" || typeof method !== "string" || !params || typeof params !== "object") {
    return error(-32600, "Invalid request")
  }
  if (id === undefined && method.startsWith("notifications/")) return
  if (typeof id !== "string" && !Number.isSafeInteger(id)) return error(-32600, "Invalid request ID")
  const reply = result => ({ jsonrpc: "2.0", id, result })
  if (method === "initialize") return reply({
    protocolVersion: versions.includes(params.protocolVersion) ? params.protocolVersion : versions[0],
    capabilities: { tools: {} }, serverInfo: { name: "grove-local", version: "1.0.0" },
    instructions: "On request call start_local_pairing. Show the port and code, let the user approve in Grove, then check get_grove_state. This grants only section status, navigation and captions. Never request a token, access files, run repo commands or send project data for pairing."
  })
  if (method === "ping") return reply({})
  if (method === "tools/list") return reply({ tools })
  if (method === "tools/call") return reply(call(params.name, params.arguments ?? {}))
  return error(-32601, "Unknown method")
}

// One JSON-RPC message per line. A closed agent pipe revokes the tab immediately.
const decoder = new TextDecoder()
let buffer = ""
for await (const chunk of Bun.stdin.stream()) {
  buffer += decoder.decode(chunk, { stream: true })
  let end
  while ((end = buffer.indexOf("\n")) >= 0) {
    const response = receive(buffer.slice(0, end))
    if (response) console.log(JSON.stringify(response))
    buffer = buffer.slice(end + 1)
  }
  if (buffer.length > 65536) break
}
stop()
