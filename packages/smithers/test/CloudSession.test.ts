/** The signed-in Cloud session another host reads with: the CLI's token and origin, sent as the CLI sends them. */
import { execFileSync } from "node:child_process"
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { Refused } from "../src/CliError.ts"
import * as CloudSession from "../src/CloudSession.ts"

const servers: Array<() => void> = []
afterEach(() => {
  for (const close of servers.splice(0)) close()
})
const origin = async (reply: (path: string, auth: string | undefined) => { status: number; body: unknown }) => {
  const server = createServer((request, response) => {
    const { status, body } = reply(request.url ?? "", request.headers.authorization)
    response.writeHead(status, { "content-type": "application/json" })
    response.end(JSON.stringify(body))
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  servers.push(() => server.close())
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}
const home = () => mkdtempSync(join(tmpdir(), "cloud-session-"))

describe("CloudSession.signedIn", () => {
  it("preserves a typed uncertain refusal when the actual HTTP status is outside the schema bound", async () => {
    const at = await origin(() => ({ status: 999, body: {} }))
    const cloud = (await CloudSession.signedIn({
      HOME: home(),
      XDG_CONFIG_HOME: home(),
      SMITHERS_API_ORIGIN: at,
      SMITHERS_TOKEN: "tok_status"
    }))!
    const failure = await cloud.post("/api/todo", {}).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(Refused)
    expect(failure).toMatchObject({ fault: "infra", code: "cloud_request_failed", message: "/api/todo: HTTP 999" })
    expect(failure).not.toHaveProperty("httpStatus")
    expect(CloudSession.isAuthenticationRefusal(failure)).toBe(false)
  })

  it("carries the actual HTTP response status despite conflicting error-body metadata", async () => {
    let status = 401
    const at = await origin(() => ({
      status,
      body: {
        _tag: "/cli/Refused",
        code: "cloud_request_failed",
        fault: "user",
        httpStatus: 403,
        message: "HTTP 401",
        cause: { httpStatus: 401 }
      }
    }))
    const cloud = (await CloudSession.signedIn({
      HOME: home(),
      XDG_CONFIG_HOME: home(),
      SMITHERS_API_ORIGIN: at,
      SMITHERS_TOKEN: "tok_status"
    }))!
    for (status of [401, 403, 408, 409, 429, 503]) {
      const failure = await cloud.post("/api/todo", {}).catch((error: unknown) => error)
      expect(failure).toBeInstanceOf(Refused)
      expect(failure).toMatchObject({ httpStatus: status, code: "cloud_request_failed" })
      expect(CloudSession.isAuthenticationRefusal(failure)).toBe(status === 401 || status === 403)
    }
  })

  it("GETs a path as the signed-in person, with the token the CLI sends", async () => {
    const at = await origin((path, auth) => ({ status: 200, body: { path, auth } }))
    const cloud = await CloudSession.signedIn({
      HOME: home(),
      XDG_CONFIG_HOME: home(),
      SMITHERS_API_ORIGIN: at,
      SMITHERS_TOKEN: "tok_1"
    })
    expect(cloud?.origin).toBe(at)
    expect(await cloud!.get("/api/repos/o/r/mythical", new AbortController().signal)).toEqual({
      path: "/api/repos/o/r/mythical",
      auth: "token tok_1"
    })
  })

  it("is undefined without an origin or a login, and a refused read names its status", async () => {
    expect(await CloudSession.signedIn({ HOME: home(), XDG_CONFIG_HOME: home(), SMITHERS_TOKEN: "tok_1" }))
      .toBeUndefined()
    const at = await origin(() => ({ status: 403, body: {} }))
    expect(await CloudSession.signedIn({ HOME: home(), XDG_CONFIG_HOME: home(), SMITHERS_API_ORIGIN: at }))
      .toBeUndefined()
    const cloud = await CloudSession.signedIn({
      HOME: home(),
      XDG_CONFIG_HOME: home(),
      SMITHERS_API_ORIGIN: at,
      SMITHERS_TOKEN: "t"
    })
    await expect(cloud!.get("/api/x")).rejects.toMatchObject({
      _tag: "/cli/Refused",
      fault: "user",
      code: "cloud_request_failed",
      message: "/api/x: HTTP 403"
    })
  })

  it("refuses a body that is not JSON by path, never the parser's text", async () => {
    const server = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/html" })
      response.end("<html>")
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    servers.push(() => server.close())
    const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const cloud = await CloudSession.signedIn({
      HOME: home(),
      XDG_CONFIG_HOME: home(),
      SMITHERS_API_ORIGIN: at,
      SMITHERS_TOKEN: "t"
    })
    await expect(cloud!.get("/api/x")).rejects.toMatchObject({
      _tag: "/cli/Refused",
      fault: "infra",
      code: "cloud_response_invalid",
      message: "/api/x: the response is not JSON"
    })
  })

  it("POSTs a JSON body as the signed-in person, and refuses a path off the origin or a refusal by status", async () => {
    const seen: Array<
      { method: string | undefined; type: string | undefined; auth: string | undefined; body: string }
    > = []
    const server = createServer((request, response) => {
      let body = ""
      request.on("data", (chunk) => (body += chunk))
      request.on("end", () => {
        seen.push({
          method: request.method,
          type: request.headers["content-type"],
          auth: request.headers.authorization,
          body
        })
        response.writeHead(request.url === "/api/no" ? 403 : 201, { "content-type": "application/json" })
        response.end(JSON.stringify({ ok: true }))
      })
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    servers.push(() => server.close())
    const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const cloud = await CloudSession.signedIn({
      HOME: home(),
      XDG_CONFIG_HOME: home(),
      SMITHERS_API_ORIGIN: at,
      SMITHERS_TOKEN: "tok_2"
    })
    expect(await cloud!.post("/api/x", { title: "T", request: "r-1" })).toEqual({ ok: true })
    expect(seen).toEqual([{
      method: "POST",
      type: "application/json",
      auth: "token tok_2",
      body: "{\"title\":\"T\",\"request\":\"r-1\"}"
    }])
    await expect(cloud!.post("/api/no", {})).rejects.toMatchObject({ fault: "user", message: "/api/no: HTTP 403" })
    await expect(cloud!.post("//evil.example/x", {})).rejects.toThrow("Not a Cloud API path")
    expect(seen).toHaveLength(2)
  })

  it("never sends the token to another host, and refuses redirects", async () => {
    const at = await origin((path) => ({ status: 200, body: { path } }))
    const cloud = await CloudSession.signedIn({
      HOME: home(),
      XDG_CONFIG_HOME: home(),
      SMITHERS_API_ORIGIN: at,
      SMITHERS_TOKEN: "t"
    })
    await expect(cloud!.get("@evil.example/x")).rejects.toThrow("Not a Cloud API path")
    await expect(cloud!.get("//evil.example/x")).rejects.toThrow("Not a Cloud API path")
  })
})

describe("a saved login", () => {
  /** An origin that records each request's headers, and an environment whose login file names it. */
  const saved = async () => {
    const acts: Array<[string | undefined, string | undefined]> = []
    const server = createServer((request, response) => {
      acts.push([request.headers.authorization, request.headers["smithers-act"] as string | undefined])
      response.writeHead(200, { "content-type": "application/json" }).end("{}")
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    servers.push(() => server.close())
    const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const directory = home()
    const file = join(directory, "auth.json")
    writeFileSync(file, JSON.stringify({ api_url: at, token: "personal" }), { mode: 0o600 })
    const environment: Record<string, string> = {
      HOME: directory,
      XDG_CONFIG_HOME: directory,
      SMITHERS_AUTH_FILE: file,
      SMITHERS_API_ORIGIN: at,
      SMITHERS_DISABLE_SYSTEM_KEYRING: "1"
    }
    return { acts, environment, file }
  }

  it("is the person's: an agent acting for them is refused it before anything is sent", async () => {
    const { acts, environment } = await saved()
    await (await CloudSession.signedIn(environment))!.get("/api/x")
    expect(acts).toEqual([["token personal", undefined]])
    await expect(CloudSession.signedIn({ ...environment, SMITHERS_DELEGATE_ACT: "agent" })).rejects.toMatchObject({
      fault: "policy",
      code: "delegate_credential_required"
    })
    expect(acts).toHaveLength(1)
  })

  it("is not needed by an agent with a credential of its own, whose every request says it acts", async () => {
    const { acts, environment } = await saved()
    const cloud = await CloudSession.signedIn({
      ...environment,
      SMITHERS_DELEGATE_ACT: "agent",
      SMITHERS_TOKEN: "issued"
    })
    await cloud!.get("/api/x")
    await cloud!.post("/api/x", {})
    expect(acts).toEqual([["token issued", "agent"], ["token issued", "agent"]])
  })

  it.skipIf(process.platform !== "linux" && process.platform !== "darwin")(
    "in a locked keyring rejects: it is not the same as no login",
    async () => {
      const { environment, file } = await saved()
      // A login whose token is in the keyring, as a sign-in writes it.
      writeFileSync(file, JSON.stringify({ api_url: environment["SMITHERS_API_ORIGIN"], credential_store: "v2" }))
      const bin = home()
      const program = join(bin, process.platform === "darwin" ? "security" : "secret-tool")
      writeFileSync(program, "#!/bin/sh\necho 'the keyring is locked' >&2\nexit 1\n")
      chmodSync(program, 0o755)
      const locked = { ...environment, PATH: `${bin}:/usr/bin:/bin`, SMITHERS_DISABLE_SYSTEM_KEYRING: "0" }
      await expect(CloudSession.signedIn(locked)).rejects.toMatchObject({ code: "credential_storage_failed" })
      writeFileSync(program, "#!/bin/sh\necho 'could not be found' >&2\nexit 1\n")
      expect(await CloudSession.signedIn(locked)).toBeUndefined()
    }
  )
})

describe("CloudSession.isAuthenticationRefusal", () => {
  const old = { _tag: "/cli/Refused", code: "cloud_request_failed", fault: "user", message: "HTTP 503" } as const
  it("preserves absent-status typed compatibility without reading diagnostics or nested causes", () => {
    expect(CloudSession.isAuthenticationRefusal(new Refused(old))).toBe(true)
    expect(CloudSession.isAuthenticationRefusal(old)).toBe(true)
    for (const httpStatus of [401, 403]) expect(CloudSession.isAuthenticationRefusal({ ...old, httpStatus })).toBe(true)
    const denied = new Refused({ ...old, httpStatus: 401 })
    const uncertain = new Refused({ ...old, fault: "infra", httpStatus: 503 })
    expect(CloudSession.isAuthenticationRefusal(Object.assign(uncertain, { cause: denied }))).toBe(false)
    expect(CloudSession.isAuthenticationRefusal(Object.assign(denied, { cause: uncertain }))).toBe(true)
    for (
      const failure of [
        ...[408, 409, 429, 503, undefined, null, "401", 401.5, NaN, Infinity, 99, 600].map((httpStatus) => ({
          ...old,
          httpStatus
        })),
        { ...old, fault: "infra" },
        { ...old, code: "other_refusal", httpStatus: 401 },
        new Error("HTTP 401", { cause: { ...old, httpStatus: 401 } }),
        { httpStatus: 401 },
        null,
        undefined,
        "HTTP 403"
      ]
    ) expect(CloudSession.isAuthenticationRefusal(failure)).toBe(false)
  })
})

describe("CloudSession.repository", () => {
  it("names owner/name from a git remote, and nothing without one", () => {
    const dir = home()
    execFileSync("git", ["init", "-q", dir])
    expect(CloudSession.repository(dir, process.env)).toBeUndefined()
    execFileSync("git", ["-C", dir, "remote", "add", "origin", "https://github.com/smithersai/smithers.git"])
    expect(CloudSession.repository(dir, process.env)).toBe("smithersai/smithers")
    execFileSync("git", ["-C", dir, "remote", "set-url", "origin", "/srv/git/acme/secret-project.git"])
    expect(CloudSession.repository(dir, process.env)).toBeUndefined()
  })
})

describe("CloudSession response byte limit", () => {
  const limit = 4 * 1024 * 1024
  const signedIn = (at: string) =>
    CloudSession.signedIn({
      HOME: home(),
      XDG_CONFIG_HOME: home(),
      SMITHERS_API_ORIGIN: at,
      SMITHERS_TOKEN: "tok_limit"
    })

  it.each([limit - 1, limit])("accepts valid JSON with %i UTF-8 bytes", async (size) => {
    const body = "🙂".repeat(Math.floor((size - 2) / 4)) + "a".repeat((size - 2) % 4)
    expect(Buffer.byteLength(JSON.stringify(body))).toBe(size)
    const at = await origin(() => ({ status: 200, body }))
    const cloud = (await signedIn(at))!
    expect(await cloud.get("/api/limit")).toBe(body)
  })

  it.each(["a", "🙂"])("refuses an oversized %s body by byte count", async (character) => {
    const body = character.repeat(character === "a" ? limit - 1 : 1_500_000)
    const at = await origin(() => ({ status: 200, body }))
    const cloud = (await signedIn(at))!
    await expect(cloud.get("/api/limit")).rejects.toMatchObject({
      _tag: "/cli/Refused",
      fault: "infra",
      code: "cloud_response_too_large",
      message: "/api/limit: the response is larger than " + limit + " bytes"
    })
  })

  it("cancels an oversized stream before the server ends the response", async () => {
    let ended = false
    let disconnected!: () => void
    const closed = new Promise<void>((resolve) => {
      disconnected = resolve
    })
    const server = createServer((_request, response) => {
      response.once("close", () => {
        ended = response.writableEnded
        disconnected()
      })
      response.writeHead(200, { "content-type": "application/json" })
      // No Content-Length and no EOF: the reader must stop at the byte limit.
      response.write("\"" + "a".repeat(limit))
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    servers.push(() => {
      server.closeAllConnections()
      server.close()
    })
    const at = "http://127.0.0.1:" + (server.address() as AddressInfo).port
    const cloud = (await signedIn(at))!
    await expect(cloud.post("/api/stream", {})).rejects.toMatchObject({
      code: "cloud_response_too_large",
      fault: "infra"
    })
    await closed
    expect(ended).toBe(false)
  })

  it("reports an empty successful body as invalid JSON", async () => {
    const server = createServer((_request, response) => {
      response.writeHead(204)
      response.end()
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    servers.push(() => server.close())
    const cloud = (await signedIn("http://127.0.0.1:" + (server.address() as AddressInfo).port))!
    await expect(cloud.get("/api/empty")).rejects.toMatchObject({ code: "cloud_response_invalid" })
  })
})
