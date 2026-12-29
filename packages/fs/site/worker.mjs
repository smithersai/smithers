import { challenge, grant, metadata, metadataPath } from "./oauth.mjs"
import { DurableObject } from "cloudflare:workers"
import { json, mcp, validChapter } from "./agent.mjs"

const random = () => crypto.randomUUID().replaceAll("-", "")
const invite = id => id + "-" + random().slice(0, 12)
const pairingLifetime = 3 * 60 * 1000
const denied = () => json({ error: "Invalid or expired Grove session" }, 401)
const bearer = request => request.headers.get("Authorization")?.match(/^Bearer (.+)$/i)?.[1]
const proposal = (agentKey, expiresAt) => ({
  agentKey, code: random().slice(0, 8).toUpperCase(), until: Math.min(expiresAt, Date.now() + pairingLifetime)
})
const approval = (tab, { code, until }) => ({
  tab, code, until, paired: false,
  next: "Show the code. Ask the user to approve a match in Grove within three minutes. Check get_grove_state with this tab."
})
const inactive = () => ({ error: "No approval for this tab. Ask for a fresh invitation." })
function matches(expected, received) {
  if (!expected || !received) return false
  const enc = new TextEncoder()
  const a = enc.encode(expected), b = enc.encode(received)
  return a.length === b.length && crypto.subtle.timingSafeEqual(a, b)
}

// The tab reports only its chapter. Never persist the agent's comparison.
export class GroveSession extends DurableObject {
  async create(id, origin, agentKey) {
    const store = this.ctx.storage
    if (store.kv.get("session")) throw new Error("Session already exists")
    const session = { origin, id, browser: random(), connected: false, expiresAt: Date.now() + 24 * 3600 * 1000 }
    if (agentKey) {
      session.pendingClaim = true
      session.pending = proposal(agentKey, session.expiresAt)
    } else session.invite = invite(id)
    store.kv.put("session", session)
    await store.setAlarm(session.expiresAt)
    return agentKey
      ? { ...approval(id, session.pending), browserUrl: origin + "/?session=" + id + "#claim=" + session.browser }
      : { sessionId: id, expiresAt: session.expiresAt, invite: session.invite, browserToken: session.browser }
  }

  requestPairing(agentKey, invitation) {
    const store = this.ctx.storage.kv
    const session = store.get("session")
    if (!session || Date.now() >= session.expiresAt || session.invite !== invitation || session.agentKey) return inactive()
    const socket = this.ctx.getWebSockets().find(ws => ws.readyState === 1)
    if (!socket) return { error: "Open the Grove tab first." }
    if (session.pending?.until > Date.now()) {
      if (matches(session.pending.agentKey, agentKey)) return approval(session.id, session.pending)
      return { error: "Another request is waiting for approval." }
    }
    const pending = session.pending = proposal(agentKey, session.expiresAt)
    store.put("session", session)
    socket.send(JSON.stringify({ code: pending.code, until: pending.until }))
    return approval(session.id, pending)
  }

  act(agentKey, name, args) {
    const store = this.ctx.storage.kv
    const session = store.get("session")
    if (!session || Date.now() >= session.expiresAt) return inactive()
    if (session.pending?.until > Date.now() && matches(session.pending.agentKey, agentKey)) {
      return { paired: false, pending: true, next: "Wait for the user to approve the matching code in Grove." }
    }
    if (!matches(session.agentKey, agentKey)) return inactive()
    const socket = this.ctx.getWebSockets().find(ws => ws.readyState === 1)
    if (!session.connected) {
      session.connected = true
      store.put("session", session)
      socket?.send("connected")
    }
    if (name === "get_grove_state") {
      return { paired: true, browserConnected: !!socket, chapter: socket?.deserializeAttachment() ?? null }
    }
    if (!socket) return { error: "Open the paired Grove tab first." }
    if (name === "show_repo_estimate") {
      socket.send(JSON.stringify({ estimate: args }))
      return { requested: "ferns" }
    }
    if (name === "show_subtitle" || name === "clear_subtitle") {
      socket.send(JSON.stringify({ subtitle: name === "clear_subtitle" ? "" : args.text.trim() }))
      return { requested: "subtitle" }
    }
    const chapter = name === "enter_grove" ? "app" : args.chapter
    socket.send(chapter)
    return { requested: chapter }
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
    const store = this.ctx.storage.kv
    const session = store.get("session")
    if (!session || Date.now() >= session.expiresAt || session.origin !== url.origin) return denied()
    const socket = this.ctx.getWebSockets().find(ws => ws.readyState === 1)
    const pending = session.pending
    const waiting = pending && pending.until > Date.now()
    const action = url.pathname.split("/").at(-1)
    if (action === "ws") {
      const [protocol, credential] = (request.headers.get("Sec-WebSocket-Protocol") ?? "").split(/,\s*/)
      if (protocol !== "grove" || session.pendingClaim || !matches(session.browser, credential)) return denied()
      socket?.close(4002, "Tab replaced")
      const [client, server] = Object.values(new WebSocketPair())
      this.ctx.acceptWebSocket(server)
      server.send(session.connected ? "connected" : session.agentKey ? "approved" : "waiting")
      if (waiting) server.send(JSON.stringify({ code: pending.code, until: pending.until }))
      return new Response(null, { status: 101, webSocket: client, headers: { "Sec-WebSocket-Protocol": "grove" } })
    }

    if (!matches(session.browser, bearer(request))) return denied()
    if (session.pendingClaim) {
      if (action !== "claim" || !waiting) return denied()
      session.pendingClaim = false
      session.browser = random()
      store.put("session", session)
      return json({ sessionId: session.id, browserToken: session.browser, expiresAt: session.expiresAt })
    }
    if (action === "approve" || action === "decline") {
      if (!waiting || pending.code !== request.headers.get("X-Grove-Code")) {
        return json({ error: "Request expired. Start again." }, 409)
      }
      if (action === "approve") {
        session.agentKey = pending.agentKey
        delete session.pending
        delete session.invite
        store.put("session", session)
        socket?.send("approved")
        return json({ approved: true })
      }
    }
    if (action === "rotate" || action === "decline") {
      const next = invite(session.id)
      store.put("session", {
        id: session.id, origin: session.origin, browser: session.browser,
        expiresAt: session.expiresAt, invite: next, connected: false
      })
      socket?.send("waiting")
      return json({ invite: next })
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
    const sessionRoute = pathname.match(/^\/api\/sessions(?:\/([a-f0-9]{32})(?:\/(claim|rotate|approve|decline|ws))?)?$/)
    if (pathname === metadataPath || pathname === "/.well-known/oauth-protected-resource") {
      return json(metadata)
    }
    if (!sessionRoute && pathname !== "/mcp") return new Response("Not found", { status: 404 })
    const source = request.headers.get("Origin")
    if (source !== origin && (source !== null || sessionRoute)) return json({ error: "Invalid origin" }, 403)
    const key = request.headers.get("CF-Connecting-IP") || "local"
    const stub = id => env.GROVE_SESSIONS.getByName(id)
    async function create(agentKey) {
      if (!(await env.SESSION_LIMIT.limit({ key })).success) return { error: "Too many sessions. Try again shortly." }
      const id = random()
      return stub(id).create(id, origin, agentKey)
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

    if (!(await env.MCP_LIMIT.limit({ key })).success) return json({ error: "Try again shortly." }, 429)
    const token = bearer(request)
    if (!token) return challenge(false)
    let agentKey
    try { agentKey = await grant(token) } catch { return challenge(true) }
    if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } })
    if (request.headers.get("Content-Type")?.split(";")[0] !== "application/json") return new Response(null, { status: 415 })
    const raw = await readMessage(request)
    if (raw === null) return new Response(null, { status: 413 })
    let body
    try { body = JSON.parse(raw) } catch {
      return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Invalid JSON" } }, 400)
    }
    return mcp(body, {
      create: () => create(agentKey),
      async connect(invitation) {
        if (!(await env.SESSION_LIMIT.limit({ key })).success) return { error: "Try again shortly." }
        return stub(invitation.split("-")[0]).requestPairing(agentKey, invitation)
      },
      act: (tab, name, args) => stub(tab).act(agentKey, name, args)
    })
  }
}
