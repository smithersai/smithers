/** The listener on its own: who it answers, how much it reads and how it stops. */
import * as net from "node:net"
import { afterEach, describe, expect, it } from "vitest"
import * as Server from "../src/Server.ts"
import { freePort } from "./support.ts"

const token = "a-token-only-this-test-knows-0123456789"
const authorized = { authorization: `Bearer ${token}`, "content-type": "application/json" }
let server: Server.Server | undefined

afterEach(async () => {
  await server?.close()
  server = undefined
})

const listen = async (answer: (request: Request) => Promise<Response>, more: Partial<Server.Options> = {}): Promise<string> => {
  server = await Server.listen({
    port: await freePort(),
    token,
    dataDir: "/data",
    ui: () => undefined,
    cli: { fetch: answer } as unknown as Server.Options["cli"],
    ...more
  })
  return server.url
}

describe("the token", () => {
  it("is needed by every command and every description of one, and by nothing else", async () => {
    const reached: Array<string> = []
    const url = await listen(async (request) => {
      reached.push(new URL(request.url).pathname)
      return Response.json({ ok: true })
    })
    const wrong = [{}, { authorization: "" }, { authorization: token }, { authorization: `Bearer ${token}x` }, { authorization: "Bearer undefined" }]
    for (const headers of wrong) {
      for (const [path, method] of [["/script/save", "POST"], ["/mcp", "POST"], ["/openapi.json", "GET"], ["/.well-known/skills", "GET"]] as const) {
        const response = await fetch(url + path, { method, headers: { "content-type": "application/json", ...headers }, ...(method === "POST" ? { body: "{}" } : {}) })
        expect([path, response.status]).toEqual([path, 401])
        const text = await response.text()
        expect(JSON.parse(text).error.code).toBe("unauthorized")
        expect(text).not.toContain(token)
      }
    }
    expect(reached).toEqual([])
    expect((await fetch(`${url}/script/save`, { method: "POST", headers: authorized, body: "{}" })).status).toBe(200)
    expect((await fetch(`${url}/openapi.json`, { headers: authorized })).status).toBe(200)
    expect(reached).toEqual(["/script/save", "/openapi.json"])
    // A process that has no token yet asks here whose port this is.
    const health = await fetch(`${url}/health`)
    expect(health.status).toBe(200)
    expect(await health.text()).not.toContain(token)
  })
})

describe("a request body", () => {
  it("is refused past 1 MB, whether or not it says how long it is", async () => {
    let bytes: number | undefined
    const url = await listen(async (request) => {
      bytes = (await request.arrayBuffer()).byteLength
      return Response.json({ ok: true })
    })
    const send = (body: BodyInit) => fetch(`${url}/script/save`, { method: "POST", headers: authorized, body, duplex: "half" } as RequestInit)
    const over = new Uint8Array(Server.maximumBodyBytes + 1)
    expect((await send(over)).status).toBe(413)
    const chunked = new ReadableStream({
      start(controller) {
        for (let sent = 0; sent <= Server.maximumBodyBytes; sent += 65_536) controller.enqueue(new Uint8Array(65_536))
        controller.close()
      }
    })
    expect((await send(chunked)).status).toBe(413)
    expect(bytes).toBeUndefined()
    expect((await send(over.slice(1))).status).toBe(200)
    expect(bytes).toBe(Server.maximumBodyBytes)
  })
})

describe("starting and stopping", () => {
  it("answers whose port it is at once, and holds commands until they may run", async () => {
    let release!: () => void
    const ready = new Promise<void>((resolve) => {
      release = resolve
    })
    let ran = false
    const url = await listen(async () => {
      ran = true
      return Response.json({ ok: true })
    }, { ready })
    const command = fetch(`${url}/script/list`, { method: "POST", headers: authorized, body: "{}" })
    expect((await fetch(`${url}/health`)).status).toBe(200)
    expect(ran).toBe(false)
    release()
    expect((await command).status).toBe(200)
  })

  it("ends a held request instead of waiting for it", async () => {
    let reached!: () => void
    const held = new Promise<void>((resolve) => {
      reached = resolve
    })
    let release!: () => void
    const url = await listen(() => {
      reached()
      return new Promise((resolve) => {
        release = () => resolve(Response.json({ ok: true }))
      })
    })
    const command = fetch(`${url}/script/run`, { method: "POST", headers: authorized, body: "{}" }).then(() => "answered", () => "ended")
    await held
    const began = Date.now()
    await server!.close()
    server = undefined
    expect(Date.now() - began).toBeLessThan(5000)
    expect(await command).toBe("ended")
    // An answer that arrives after its caller has gone is dropped.
    release()
  })

  it("lets a request that is about to answer finish", async () => {
    let reached!: () => void
    const held = new Promise<void>((resolve) => {
      reached = resolve
    })
    const url = await listen(async () => {
      reached()
      await new Promise((resolve) => setTimeout(resolve, 200))
      return Response.json({ ok: true })
    })
    const command = fetch(`${url}/script/list`, { method: "POST", headers: authorized, body: "{}" })
    await held
    await server!.close()
    server = undefined
    expect((await command).status).toBe(200)
  })

  it("says when the port is taken", async () => {
    const other = net.createServer()
    const port = await new Promise<number>((resolve) => other.listen(0, "127.0.0.1", () => resolve((other.address() as net.AddressInfo).port)))
    await expect(Server.listen({ port, token, dataDir: "/data", ui: () => undefined, cli: {} as Server.Options["cli"] })).rejects.toMatchObject({ code: "EADDRINUSE" })
    other.close()
  })
})
