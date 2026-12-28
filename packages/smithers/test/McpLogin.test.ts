/**
 * `smthrs mcp login` against a real OAuth server on loopback: what else reaches its callback, a server that never
 * answers, a machine with no browser, and a token store that other logins write or this version can't read.
 */
import { spawn } from "node:child_process"
import { once } from "node:events"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer, request } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { loginMcpRemote, readStoredToken, writeStoredToken } from "../src/cli/McpRemote.ts"
import { browserCommand } from "../src/internal/OpenBrowser.ts"

const token = (digit: string) => `sma_${digit.repeat(64)}`
const entry = (origin: string, digit: string) => ({
  origin,
  repo: null,
  token: token(digit),
  scope: "mcp:read",
  expiresAt: null,
  updatedAt: "2026-12-28T00:00:00.000Z"
})

let dir = ""
let store = ""
const closing: Array<() => Promise<unknown>> = []
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mcp-login-"))
  store = join(dir, "mcp-tokens.json")
})
afterEach(async () => {
  vi.restoreAllMocks()
  for (const close of closing.splice(0)) await close()
  rmSync(dir, { recursive: true, force: true })
})

/** An OAuth server; `metadata` is what it says of itself, and `silent` the path it takes a request at and never answers. */
const authority = async (options: { metadata?: object; silent?: string } = {}) => {
  const asked: Array<string> = []
  const server = createServer((incoming, response) => {
    asked.push(incoming.url!)
    incoming.resume()
    if (incoming.url === options.silent) return
    const body = incoming.url === "/.well-known/oauth-authorization-server"
      ? options.metadata
      : incoming.url === "/api/mcp/oauth/register"
      ? { client_id: "client" }
      : incoming.url === "/api/mcp/oauth/token"
      ? { access_token: token("a"), expires_in: 60, scope: "mcp:read" }
      : undefined
    response.writeHead(body === undefined ? 404 : 200, { "content-type": "application/json" })
    response.end(body === undefined ? "not found" : JSON.stringify(body))
  }).listen(0, "127.0.0.1")
  await once(server, "listening")
  closing.push(async () => {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  })
  return { asked, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }
}

const quiet = { write: () => {} }
/** The callback an authorize URL names, with `query` and, unless it is given, the sign-in's state. */
const callback = (authorize: string, query: Record<string, string>) => {
  const params = new URL(authorize).searchParams
  return `${params.get("redirect_uri")!}?${new URLSearchParams({ state: params.get("state")!, ...query })}`
}

describe("the sign-in's callback", () => {
  it("goes on waiting past requests that aren't the authorization server's", async () => {
    const { origin } = await authority()
    const statuses: Array<number> = []
    const visit = async (authorize: string) => {
      for (
        const stray of [
          { state: "guess", code: "planted" },
          { state: "", error: "access_denied" }
        ]
      ) statuses.push((await fetch(callback(authorize, stray))).status)
      statuses.push((await fetch(new URL("/favicon.ico", callback(authorize, {})))).status)
      // A page that rebinds its own name to loopback still names itself in Host.
      const rebound = request(callback(authorize, { code: "planted" }), { headers: { host: "evil.example" } })
      rebound.end()
      const [response] = await once(rebound, "response")
      response.resume()
      statuses.push(response.statusCode)
      statuses.push((await fetch(callback(authorize, { code: "real" }))).status)
    }
    let visited: Promise<void> | undefined
    const result = await loginMcpRemote({
      origin,
      storePath: store,
      stderr: quiet,
      timeoutMs: 20_000,
      openBrowser: (url) => void (visited = visit(url))
    })
    await visited
    expect(statuses).toEqual([400, 400, 404, 403, 200])
    expect(result).toMatchObject({ status: "authenticated", origin })
    expect(readStoredToken(store, origin)?.token).toBe(token("a"))
  })

  it.each([
    [{ error: "access_denied\u001b[2J" }, "mcp_oauth_denied", "Authorization failed (access_denied[2J)"],
    [{}, "mcp_oauth_invalid", "Callback did not include an authorization code"]
  ])("ends the sign-in for an answer with the right state and no code (%j)", async (query, code, message) => {
    const { asked, origin } = await authority()
    await expect(loginMcpRemote({
      origin,
      storePath: store,
      stderr: quiet,
      openBrowser: (url) => void fetch(callback(url, query))
    })).rejects.toMatchObject({ code, message })
    expect(asked).not.toContain("/api/mcp/oauth/token")
    expect(existsSync(store)).toBe(false)
  })
})

describe("the authorization server", () => {
  it.each(["/.well-known/oauth-authorization-server", "/api/mcp/oauth/register", "/api/mcp/oauth/token"])(
    "is given up on when %s never answers",
    async (silent) => {
      const { origin } = await authority({ silent })
      const real = AbortSignal.timeout.bind(AbortSignal)
      const limits: Array<number> = []
      vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
        limits.push(ms)
        return real(300)
      })
      await expect(loginMcpRemote({
        origin,
        storePath: store,
        stderr: quiet,
        openBrowser: (url) => void fetch(callback(url, { code: "real" }))
      })).rejects.toMatchObject({
        code: "mcp_server_unreachable",
        message: `${origin} did not answer within 30 seconds`
      })
      expect(new Set(limits)).toEqual(new Set([30_000]))
      expect(existsSync(store)).toBe(false)
    }
  )

  it("is named when nothing listens there", async () => {
    await expect(loginMcpRemote({ origin: "http://127.0.0.1:9", storePath: store, stderr: quiet })).rejects
      .toMatchObject({ code: "mcp_server_unreachable", message: "Could not reach http://127.0.0.1:9" })
  })

  it.each([
    ["authorization_endpoint", "http://login.example.test/authorize"],
    ["authorization_endpoint", "file:///etc/passwd"],
    ["token_endpoint", "http://login.example.test/token"],
    ["registration_endpoint", "not a url"]
  ])("can't send a sign-in to an unsafe %s (%s)", async (name, value) => {
    const { asked, origin } = await authority({ metadata: { [name]: value } })
    const openBrowser = vi.fn()
    await expect(loginMcpRemote({ origin, storePath: store, stderr: quiet, openBrowser })).rejects.toThrow()
    expect(asked).toEqual(["/.well-known/oauth-authorization-server"])
    expect(openBrowser).not.toHaveBeenCalled()
  })
})

describe("the browser", () => {
  it("that is not installed leaves the printed URL to sign in with", async () => {
    const { origin } = await authority()
    let printed = ""
    // The opener's failure arrives a moment after it was started; the person follows the printed URL later still.
    const follow = async (url: string) => {
      await new Promise((resolve) => setTimeout(resolve, 300))
      await fetch(callback(url, { code: "real" }))
    }
    const result = await loginMcpRemote({
      origin,
      storePath: store,
      env: { PATH: dir, BROWSER: join(dir, "no-such-browser") },
      stderr: { write: (text) => void (printed += text) },
      onAuthorizeUrl: (url) => void follow(url)
    })
    expect(result.status).toBe("authenticated")
    expect(printed).toContain(`${origin}/api/mcp/oauth/authorize?`)
  })

  it("gets the whole URL as one argument, from a program that is no shell", () => {
    const url = "https://smithers.sh/authorize?client_id=a&state=b%20c&calc.exe"
    expect(browserCommand(url, {}, "win32")).toEqual({
      command: "rundll32",
      args: ["url.dll,FileProtocolHandler", url]
    })
    expect(browserCommand(url, {}, "darwin")).toEqual({ command: "open", args: [url] })
    expect(browserCommand(url, {}, "linux")).toEqual({ command: "xdg-open", args: [url] })
    for (const platform of ["win32", "darwin", "linux"]) {
      expect(browserCommand(url, { BROWSER: "/usr/bin/firefox" }, platform)).toEqual({
        command: "/usr/bin/firefox",
        args: [url]
      })
    }
  })
})

describe("the token store", () => {
  const other = "https://other.example.test"

  it("keeps a token another login wrote while this one waited", async () => {
    writeStoredToken(store, entry("https://first.example.test", "1"))
    // Another login's process: it has read the store under its lock, and writes what it read plus its own token.
    const theirs = JSON.stringify({ key: `${other}|*`, value: entry(other, "2") })
    const child = spawn(process.execPath, [
      "-e",
      `const { readFileSync, unlinkSync, writeFileSync } = require("node:fs")
const [store, theirs] = process.argv.slice(1)
writeFileSync(store + ".lock", process.pid + ":other", { flag: "wx" })
const read = JSON.parse(readFileSync(store, "utf8"))
process.stdout.write("holding\\n")
setTimeout(() => {
  const { key, value } = JSON.parse(theirs)
  read.tokens[key] = value
  writeFileSync(store, JSON.stringify(read))
  unlinkSync(store + ".lock")
}, 500)`,
      store,
      theirs
    ], { stdio: ["ignore", "pipe", "inherit"] })
    const exited = once(child, "exit")
    await once(child.stdout!, "data")
    writeStoredToken(store, entry("https://mine.example.test", "3"))
    expect((await exited)[0]).toBe(0)
    expect(readStoredToken(store, "https://first.example.test")?.token).toBe(token("1"))
    expect(readStoredToken(store, other)?.token).toBe(token("2"))
    expect(readStoredToken(store, "https://mine.example.test")?.token).toBe(token("3"))
    expect(existsSync(`${store}.lock`)).toBe(false)
  })

  it("is not written while another process holds it for good", () => {
    writeStoredToken(store, entry(other, "1"))
    const before = readFileSync(store, "utf8")
    writeFileSync(`${store}.lock`, `${process.pid}:other`)
    expect(() => writeStoredToken(store, entry(other, "2"))).toThrow(
      expect.objectContaining({ code: "mcp_token_store_busy", message: expect.stringContaining(store) })
    )
    expect(readFileSync(store, "utf8")).toBe(before)
  })

  it.each([
    ["cut short", "{\"version\":1,\"tokens\":{\"https://a|*\":{\"tok"],
    ["a later version's", JSON.stringify({ version: 2, tokens: {}, keys: ["kept"] })],
    ["another program's", "[1,2,3]"]
  ])("that is %s is refused before anyone signs in, and left as it was", async (_name, text) => {
    const { asked, origin } = await authority()
    writeFileSync(store, text)
    const refusal = { code: "mcp_token_store_invalid", message: expect.stringContaining(store) }
    await expect(loginMcpRemote({ origin, storePath: store, stderr: quiet })).rejects.toMatchObject(refusal)
    expect(asked).toEqual([])
    expect(() => writeStoredToken(store, entry(other, "2"))).toThrow(expect.objectContaining(refusal))
    expect(readFileSync(store, "utf8")).toBe(text)
    expect(readStoredToken(store, other)).toBeUndefined()
  })

  it("that is an empty file is an empty store", () => {
    writeFileSync(store, "")
    writeStoredToken(store, entry(other, "1"))
    expect(readStoredToken(store, other)?.token).toBe(token("1"))
  })
})
