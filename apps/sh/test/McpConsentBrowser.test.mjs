import { createHash, randomBytes } from "node:crypto"
import { fileURLToPath } from "node:url"
import { chromium, expect as see } from "@playwright/test"
import { Effect, ManagedRuntime, Option } from "effect"
import { HttpEffect } from "effect/http"
import { expect, test } from "vitest"
import { startLocalServer } from "../src/server/LocalServer.ts"

// Compile the real worker modules at collection time on the browser runner only.
// A cold compiler cache should not consume the time budget for the browser journey.
const enabled = process.env.SH_MCP_BROWSER_TEST === "1"
const services = enabled && await Promise.all([
  import("../../mvp/worker/test/signIn.ts"),
  import("../../mvp/db/TestDatabase.ts"),
  import("../../mvp/worker/Actor.vibe"),
  import("../../mvp/worker/github/RepoRoles.vibe"),
  import("../../mvp/worker/github/Config.vibe"),
  import("../../mvp/worker/mcp/Api.vibe"),
  import("../../mvp/worker/mcp/Auth.vibe"),
  import("../../mvp/worker/mcp/Contract.vibe"),
  import("../../mvp/worker/mcp/Tools.vibe"),
])

// Real Postgres, a temporary schema and the existing scripted GitHub sign-in.
test.runIf(enabled)("a person can decline or approve a repository client on the terminal site", async () => {
  const [
    { signInHarness }, TestDatabase, { Sessions }, RepoRoles, { repositoryOf }, Api,
    { makeMcpAuthService }, { McpAuthService, McpToolRegistry }, { makeLiveToolDeps, makeMcpToolRegistry },
  ] = services
  const runtime = ManagedRuntime.make(TestDatabase.layer("sh_repository_consent"))
  try {
    const repo = "smithersai/smithers"
    const auth = await signInHarness(runtime)
    const { database } = await runtime.runPromise(TestDatabase.Scratch)
    const sessions = await runtime.runPromise(Effect.service(Sessions).pipe(Effect.provide(auth.sessions)))
    const roles = await runtime.runPromise(RepoRoles.make(database, { repository: repositoryOf(repo), app: Option.none() }))
    const service = await runtime.runPromise(makeMcpAuthService({ database, sessions, roles }))
    const registry = await runtime.runPromise(makeMcpToolRegistry(makeLiveToolDeps({})).pipe(
      Effect.provideService(McpAuthService, service),
    ))
    const mcp = HttpEffect.toWebHandler(Api.make().fetch.pipe(
      Effect.provideService(McpAuthService, service), Effect.provideService(McpToolRegistry, registry),
    ))
    const server = await startLocalServer({
      host: "127.0.0.1", port: 0, staticDir: fileURLToPath(new URL("../dist/", import.meta.url)),
      auth: { chatApi: { fetch: async input => {
        const request = new Request(input)
        const path = new URL(request.url).pathname
        if (path === "/api/auth/session") return auth.fetch(path, { headers: request.headers })
        if (Api.handles(path)) return mcp(request)
        throw new Error("Unexpected ChatApi route")
      } } },
    })
    try {
      const browser = await chromium.launch()
      try {
        const context = await browser.newContext({ baseURL: server.url })
        const resource = server.url + "/" + repo + "/mcp"
        const metadata = await context.request.get("/.well-known/oauth-protected-resource/" + repo + "/mcp")
        expect(await metadata.json()).toMatchObject({ resource, authorization_servers: [server.url] })
        const issuer = await context.request.get("/.well-known/oauth-authorization-server")
        const config = await issuer.json()
        expect(config.issuer).toBe(server.url)
        const callback = server.url + "/callback"
        const registered = await context.request.post(config.registration_endpoint, {
          data: { client_name: "Local CLI", redirect_uris: [callback] },
        })
        expect(registered.status()).toBe(201)
        const { client_id } = await registered.json()
        const { cookies } = await auth.signInAs()
        await context.addCookies(Object.entries(cookies).map(([name, value]) => ({ name, value, url: server.url })))
        const page = await context.newPage()
        const verifier = randomBytes(32).toString("base64url")
        const challenge = createHash("sha256").update(verifier).digest("base64url")
        const review = async state => {
          const query = new URLSearchParams({
            response_type: "code", client_id, redirect_uri: callback, state, repo, resource,
            code_challenge: challenge, code_challenge_method: "S256", scope: "mcp:read",
          })
          await page.goto(config.authorization_endpoint + "?" + query)
          await see(page.getByRole("heading", { level: 1 })).toContainText("Local CLI")
          await see(page.getByRole("main")).toContainText(repo)
        }
        for (const action of ["Cancel", "Authorize"]) {
          await review(action)
          const button = page.getByRole("button", { name: action, exact: true })
          if (action === "Cancel") await button.press("Enter")
          else await button.click()
          await page.waitForURL(callback + "?*")
          const result = new URL(page.url()).searchParams
          expect(result.get("state")).toBe(action)
          if (action === "Cancel") {
            expect(result.has("code")).toBe(false)
            expect(result.get("error")).toBe("access_denied")
            continue
          }
          const exchange = await context.request.post(config.token_endpoint, { form: {
            grant_type: "authorization_code", client_id, code: result.get("code"), redirect_uri: callback, code_verifier: verifier, resource,
          } })
          expect(exchange.status()).toBe(200)
          const token = await exchange.json()
          const rpc = await context.request.post(resource, {
            headers: { authorization: "Bearer " + token.access_token, accept: "application/json, text/event-stream" },
            data: { jsonrpc: "2.0", id: 1, method: "initialize", params: {
              protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "Local CLI", version: "1" },
            } },
          })
          expect(rpc.status()).toBe(200)
          expect((await rpc.json()).result.protocolVersion).toBe("2025-06-18")
        }

        await page.setViewportSize({ width: 360, height: 640 })
        await review("expired")
        await context.clearCookies()
        await page.keyboard.press("Tab")
        await see(page.getByRole("link", { name: "Smithers", exact: true })).toBeFocused()
        await page.keyboard.press("Tab")
        await see(page.getByRole("button", { name: "Cancel" })).toBeFocused()
        await page.keyboard.press("Tab")
        await see(page.getByRole("button", { name: "Authorize" })).toBeFocused()
        await page.keyboard.press("Enter")
        const recovery = page.getByRole("link", { name: "Sign in with GitHub" })
        await see(recovery).toBeFocused()
        await see(recovery).toBeInViewport()
        await see(recovery).toHaveAccessibleDescription("Sign in to authorize this agent")
        await see(page.getByRole("button")).toHaveCount(0)
      } finally { await browser.close() }
    } finally { await server.close() }
  } finally { await runtime.dispose() }
}, 90_000)
