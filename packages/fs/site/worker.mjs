import { DurableObject } from "cloudflare:workers"
import { json, mcp, validChapter } from "./agent.mjs"

const random = () => crypto.randomUUID().replaceAll("-", "")
const denied = () => json({ error: "Invalid or expired Grove session" }, 401)
const bearer = request => request.headers.get("Authorization")?.match(/^Bearer (.+)$/i)?.[1]
function matches(expected, received) {
  if (!expected || !received) return false
  const enc = new TextEncoder()
  const a = enc.encode(expected), b = enc.encode(received)
  return a.length === b.length && crypto.subtle.timingSafeEqual(a, b)
}

// The tab reports only its chapter. Never persist the agent's comparison.
export class GroveSession extends DurableObject {
  async create(id, origin, fromAgent) {
    const store = this.ctx.storage
    if (store.kv.get("session")) throw new Error("Session already exists")
    const session = {
      origin, id, browser: random(), agent: id + "." + random(), pendingClaim: fromAgent,
      connected: false, expiresAt: Date.now() + 24 * 3600 * 1000
    }
    store.kv.put("session", session)
    await store.setAlarm(session.expiresAt)
    const shared = { sessionId: id, expiresAt: session.expiresAt, mcpToken: session.agent, mcpEndpoint: origin + "/mcp" }
    return fromAgent
      ? { ...shared, browserUrl: origin + "/?session=" + id + "#claim=" + session.browser }
      : { ...shared, browserToken: session.browser }
  }

  async alarm() {
    for (const socket of this.ctx.getWebSockets()) socket.close(4003, "Session closed")
    await this.ctx.storage.deleteAll()
  }

  webSocketMessage(socket, message) {
    if (typeof message === "string" && validChapter(message)) socket.serializeAttachment(message)
  }

  async fetch(request) {
    const url = new URL(request.url)
    const body = url.pathname === "/mcp" ? await request.json() : null
    const store = this.ctx.storage.kv
    const session = store.get("session")
    if (!session || Date.now() >= session.expiresAt || session.origin !== url.origin) return denied()
    const socket = this.ctx.getWebSockets().find(ws => ws.readyState === 1)
    if (url.pathname === "/mcp") {
      if (!matches(session.agent, bearer(request))) return denied()
      // The outer Worker has already bounded and parsed the body.
      const state = () => {
        if (!session.connected) {
          session.connected = true
          store.put("session", session)
          socket?.send("connected")
        }
        return { paired: true, browserConnected: !!socket, chapter: socket?.deserializeAttachment() ?? null }
      }
      return mcp(body, {
        paired: true, state,
        show(chapter, estimate) {
          if (!socket) return { error: "Open the paired Grove tab first." }
          state()
          socket.send(estimate ? JSON.stringify({ estimate }) : chapter)
          return { requested: chapter }
        }
      })
    }

    const action = url.pathname.split("/").at(-1)
    if (action === "ws") {
      const [protocol, credential] = (request.headers.get("Sec-WebSocket-Protocol") ?? "").split(/,\s*/)
      if (protocol !== "grove" || session.pendingClaim || !matches(session.browser, credential)) return denied()
      socket?.close(4002, "Tab replaced")
      const [client, server] = Object.values(new WebSocketPair())
      this.ctx.acceptWebSocket(server)
      server.send(session.connected ? "connected" : "waiting")
      return new Response(null, { status: 101, webSocket: client, headers: { "Sec-WebSocket-Protocol": "grove" } })
    }

    if (!matches(session.browser, bearer(request))) return denied()
    if (session.pendingClaim) {
      if (action !== "claim") return denied()
      session.pendingClaim = false
      session.browser = random()
      store.put("session", session)
      return json({ sessionId: session.id, browserToken: session.browser, expiresAt: session.expiresAt })
    }
    if (action === "rotate") {
      session.connected = false
      session.agent = session.id + "." + random()
      store.put("session", session)
      socket?.send("waiting")
      return json({ mcpToken: session.agent })
    }
    if (request.method === "DELETE") {
      await this.alarm()
      return json({ revoked: true })
    }
    return denied()
  }
}

async function readMessage(request) {
  if (!request.body) return ""
  const decoder = new TextDecoder()
  let raw = "", size = 0
  for await (const chunk of request.body) {
    size += chunk.byteLength
    if (size > 16384) return null
    raw += decoder.decode(chunk, { stream: true })
  }
  return raw + decoder.decode()
}

export default {
  async fetch(request, env) {
    const { pathname, origin } = new URL(request.url)
    const sessionRoute = pathname.match(/^\/api\/sessions(?:\/([a-f0-9]{32})(?:\/(claim|rotate|ws))?)?$/)
    if (!sessionRoute && pathname !== "/mcp") return new Response("Not found", { status: 404 })
    const source = request.headers.get("Origin")
    if (source !== origin && (source !== null || sessionRoute)) return json({ error: "Invalid origin" }, 403)
    const key = request.headers.get("CF-Connecting-IP") || "local"
    const stub = id => env.GROVE_SESSIONS.getByName(id)
    async function create(fromAgent) {
      if (!(await env.SESSION_LIMIT.limit({ key })).success) return { error: "Too many sessions. Try again shortly." }
      const id = random()
      return stub(id).create(id, origin, fromAgent)
    }
    if (sessionRoute) {
      const [, id, action] = sessionRoute
      if (!id && request.method === "POST") {
        const session = await create(false)
        return json(session, session.error ? 429 : 201)
      }
      if (!id || (action === "ws" ? request.headers.get("Upgrade") !== "websocket" :
        request.method !== (action ? "POST" : "DELETE"))) return new Response(null, { status: 405 })
      return stub(id).fetch(request)
    }

    if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } })
    if (!(await env.MCP_LIMIT.limit({ key })).success) return json({ error: "Try again shortly." }, 429)
    if (request.headers.get("Content-Type")?.split(";")[0] !== "application/json") return new Response(null, { status: 415 })
    const raw = await readMessage(request)
    if (raw === null) return new Response(null, { status: 413 })
    let body
    try { body = JSON.parse(raw) } catch {
      return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Invalid JSON" } }, 400)
    }
    if (request.headers.has("Authorization")) {
      const id = bearer(request)?.match(/^([a-f0-9]{32})\.[a-f0-9]{32}$/)?.[1]
      if (!id) return denied()
      return stub(id).fetch(request.url, { method: "POST", headers: request.headers, body: raw })
    }
    return mcp(body, { paired: false, state: () => ({ paired: false }), create: () => create(true) })
  }
}
