import { Effect } from "effect"
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { connect } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, onTestFinished } from "vitest"
import type { Sandbox } from "../src/protocol/Schemas.ts"
import { type LocalServerOptions, startLocalServer } from "../src/server/LocalServer.ts"
import { signUserToken } from "../worker/Auth.ts"

// The local server hands a signed-in person a shell on this machine, so these run a real one
// and talk to it over real sockets.

type Server = Awaited<ReturnType<typeof startLocalServer>>
const running: Array<Server> = []
afterEach(async () => { for (const server of running.splice(0)) await server.close() })
const start = async (options: LocalServerOptions = {}) => {
  const server = await startLocalServer({ port: 0, ...options })
  running.push(server)
  return server
}
const directory = () => {
  const path = mkdtempSync(join(tmpdir(), "sh-local-security-"))
  onTestFinished(() => rmSync(path, { recursive: true, force: true }))
  return path
}
const setEnv = (name: string, value: string | undefined) => {
  const before = process.env[name]
  const assign = (next: string | undefined) => { if (next === undefined) delete process.env[name]; else process.env[name] = next }
  assign(value)
  onTestFinished(() => assign(before))
}
const tokenFor = (secret: string, role: "maintainer" | "user" = "user") =>
  Effect.runPromise(signUserToken({ id: "gh:1", login: "ada", avatarUrl: "", role }, secret))

/** Send exact bytes and read until the server closes. `fetch` would repair a malformed request. */
const raw = (server: Server, lines: ReadonlyArray<string>, body = "") => new Promise<{ readonly status: number; readonly text: string }>((resolve, reject) => {
  const socket = connect(Number(new URL(server.url).port), "127.0.0.1")
  let text = ""
  socket.setTimeout(10_000, () => { socket.destroy(); reject(new Error("The server did not answer")) })
  socket.on("connect", () => socket.write(lines.join("\r\n") + "\r\n\r\n" + body))
  socket.on("data", (chunk) => { text += chunk.toString("utf8") })
  socket.on("error", () => { /* The close event reports what arrived. */ })
  socket.on("close", () => resolve({ status: Number(/^HTTP\/1\.1 (\d{3})/.exec(text)?.[1] ?? 0), text }))
})
const api = async (server: Server, token: string, path: string, init: RequestInit = {}) => {
  const response = await fetch(server.url + path, { ...init, headers: { authorization: "Bearer " + token, "content-type": "application/json", ...init.headers } })
  return { status: response.status, json: await response.json() as Record<string, unknown> }
}
const scratch = async (server: Server, token: string) => {
  const opened = await api(server, token, "/api/sandboxes/open", { method: "POST", body: JSON.stringify({ kind: "empty" }) })
  expect(opened.status).toBe(201)
  return (opened.json["sandbox"] as Sandbox).id
}

describe("local server trust", () => {
  it("refuses a session signed with the secret the source once published", async () => {
    setEnv("SESSION_SECRET", undefined)
    const server = await start()
    const forged = await tokenFor("local-dev-smithers-sh-secret", "maintainer")
    expect((await api(server, forged, "/api/sandboxes")).status).toBe(401)
    expect((await api(server, await tokenFor(server.auth.sessionSecret), "/api/sandboxes")).status).toBe(200)
  })

  it("keeps one private random secret per data directory and refuses one that others can read", async () => {
    setEnv("SESSION_SECRET", undefined)
    const dataDir = directory()
    const first = await startLocalServer({ port: 0, dataDir })
    const secret = first.auth.sessionSecret
    await first.close()
    const path = join(dataDir, "session-secret")
    expect(secret.length).toBeGreaterThanOrEqual(43)
    expect([statSync(path).mode & 0o777, readFileSync(path, "utf8")]).toEqual([0o600, secret])
    const second = await startLocalServer({ port: 0, dataDir })
    expect(second.auth.sessionSecret).toBe(secret)
    await second.close()
    expect((await start({ dataDir: directory() })).auth.sessionSecret).not.toBe(secret)

    const planted = directory()
    writeFileSync(join(planted, "session-secret"), "x".repeat(43))
    chmodSync(join(planted, "session-secret"), 0o644)
    await expect(startLocalServer({ port: 0, dataDir: planted })).rejects.toThrow("is not a private session secret")
  })

  it("listens beyond this machine only with a chosen secret and real sign-in", async () => {
    setEnv("SESSION_SECRET", undefined)
    const dataDir = directory()
    await expect(startLocalServer({ port: 0, dataDir, host: "0.0.0.0" })).rejects.toThrow("Set SESSION_SECRET")
    await expect(startLocalServer({ port: 0, dataDir, host: "0.0.0.0", auth: { sessionSecret: "chosen", allowDevLogin: true } })).rejects.toThrow("AUTH_DEV_MODE")
    const server = await start({ dataDir, host: "0.0.0.0", auth: { sessionSecret: "chosen", allowDevLogin: false } })
    expect((await raw(server, ["GET /api/health HTTP/1.1", "Host: 127.0.0.1", "Connection: close"])).status).toBe(200)
  })

  it("answers only to loopback names, IP addresses and names it was given, so a rebound DNS name reaches nothing", async () => {
    const server = await start({ allowedHosts: ["Sandbox.Internal"] })
    const statusFor = async (host: string) => (await raw(server, ["GET /api/health HTTP/1.1", "Host: " + host, "Connection: close"])).status
    expect(await statusFor("evil.example")).toBe(403)
    expect(await statusFor("localhost.evil.example:80")).toBe(403)
    for (const host of ["localhost:1", "127.0.0.1", "[::1]:5", "192.168.1.7", "sandbox.internal"]) expect([host, await statusFor(host)]).toEqual([host, 200])
  })

  it("gives a terminal socket only to its own page, a loopback page or a client without one", async () => {
    const server = await start()
    const token = await tokenFor(server.auth.sessionSecret)
    const id = await scratch(server, token)
    const attach = (origin: string | undefined) => new Promise<number>((resolve, reject) => {
      const socket = connect(Number(new URL(server.url).port), "127.0.0.1")
      socket.on("error", reject)
      socket.on("data", (chunk) => { resolve(Number(chunk.toString("utf8").slice(9, 12))); socket.destroy() })
      socket.write(["GET /api/sandboxes/" + id + "/ws HTTP/1.1", "Host: 127.0.0.1", "Connection: Upgrade", "Upgrade: websocket", "Sec-WebSocket-Version: 13",
        "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==", "Authorization: Bearer " + token, ...(origin === undefined ? [] : ["Origin: " + origin]), "", ""].join("\r\n"))
    })
    expect([await attach("https://evil.example"), await attach("null")]).toEqual([403, 403])
    expect([await attach(undefined), await attach("http://127.0.0.1"), await attach("http://localhost:5173")]).toEqual([101, 101, 101])
  })

  it("starts shells without the server's own environment", async () => {
    setEnv("SH_TEST_SERVER_ONLY", "server-only-value")
    setEnv("SESSION_SECRET", "a-secret-only-the-server-needs")
    const server = await start()
    const token = await tokenFor(server.auth.sessionSecret)
    const id = await scratch(server, token)
    const ran = await api(server, token, "/api/sandboxes/" + id + "/exec", { method: "POST", body: JSON.stringify({ command: "env" }) })
    const output = String(ran.json["output"])
    expect(output).toContain("SMITHERS_SANDBOX_ID=" + id)
    expect(output).toContain("PATH=")
    expect(output).not.toContain("server-only-value")
    expect(output).not.toContain("SESSION_SECRET")
  })

  it("makes the unowned login a maintainer only for development sign-in", async () => {
    setEnv("MAINTAINER_LOGINS", undefined)
    expect((await start({ auth: { allowDevLogin: false } })).auth.maintainerLogins.has("will")).toBe(false)
    expect((await start({ auth: { allowDevLogin: true } })).auth.maintainerLogins.has("will")).toBe(true)
  })
})

describe("local server survival", () => {
  const healthy = async (server: Server) => expect((await fetch(server.url + "/api/health")).status).toBe(200)

  it("answers 400 to an address it cannot parse, over HTTP and as an upgrade, and keeps serving", async () => {
    const server = await start()
    expect((await raw(server, ["GET / HTTP/1.1", "Host: a b", "Connection: close"])).status).toBe(400)
    expect((await raw(server, ["GET /api/sandboxes/x/ws HTTP/1.1", "Host: a b", "Connection: Upgrade", "Upgrade: websocket"])).status).toBe(400)
    await healthy(server)
  })

  it("answers 400 to a body of the wrong shape and 413 to one it will not hold", async () => {
    const server = await start()
    const token = await tokenFor(server.auth.sessionSecret)
    const id = await scratch(server, token)
    for (const body of ["null", "[]", "7", "{}", "{\"command\":7}", "{not json"]) {
      expect([body, (await api(server, token, "/api/sandboxes/" + id + "/exec", { method: "POST", body })).status]).toEqual([body, 400])
    }
    const tooLarge = await raw(server, ["POST /api/sandboxes/open HTTP/1.1", "Host: 127.0.0.1", "Transfer-Encoding: chunked", "Connection: close"],
      (33 * 1024 * 1024).toString(16) + "\r\n" + "x".repeat(33 * 1024 * 1024))
    expect(tooLarge.status).toBe(413)
    await healthy(server)
  })

  it("survives a client that leaves halfway through its upload", async () => {
    const server = await start()
    await new Promise<void>((resolve) => {
      const socket = connect(Number(new URL(server.url).port), "127.0.0.1")
      socket.on("close", () => resolve())
      socket.on("error", () => { /* Expected: the client resets. */ })
      socket.write("POST /api/sandboxes/open HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 1000\r\n\r\n{\"kind\"", () => socket.resetAndDestroy())
    })
    await healthy(server)
  })
})
