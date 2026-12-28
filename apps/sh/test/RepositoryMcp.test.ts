import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import type { AuthUpstreamFetcher } from "../worker/Auth.ts"
import { HubCore, makeMemoryHubStore } from "../worker/HubCore.ts"
import { classifyRouterRateRoute, createEdgeRateLimiter } from "../worker/RateLimit.ts"
import { isRepositoryMcpRoute } from "../worker/RepositoryMcp.ts"
import { handleRequest, type RouterDeps } from "../worker/Router.ts"
import { handleSiteRequest, type SiteFetcher } from "../worker/index.ts"

const origin = "https://smithers.test"
const unexpected = async (): Promise<Response> => { throw new Error("Unexpected service") }
const router = (chatApi?: AuthUpstreamFetcher, rateLimit?: RouterDeps["rateLimit"]): SiteFetcher => {
  const deps: RouterDeps = {
    auth: {
      sessionSecret: "repository-test", maintainerLogins: new Set(), allowDevLogin: false,
      ...(chatApi ? { chatApi } : {}),
    },
    hub: new HubCore({ store: makeMemoryHubStore() }),
    terminal: {
      exec: () => Effect.die("Unexpected exec"),
      screen: () => Effect.die("Unexpected screen"),
      send: () => Effect.die("Unexpected input"),
    },
    ws: { upgrade: () => Effect.die("Unexpected upgrade") },
    ...(rateLimit ? { rateLimit } : {}),
  }
  return { fetch: request => Effect.runPromise(handleRequest(request, deps)) }
}

describe("repository MCP at the terminal site", () => {
  it.each([
    ["/.well-known/oauth-authorization-server", "GET"],
    ["/.well-known/oauth-protected-resource", "GET"],
    ["/.well-known/oauth-protected-resource/acme/widget/mcp", "GET"],
    ["/api/mcp/oauth/register", "POST"],
    ["/api/mcp/oauth/authorize?client_id=one", "GET"],
    ["/api/mcp/oauth/authorize?client_id=one", "POST"],
    ["/api/mcp/oauth/token", "POST"],
    ["/api/me/mcp-tokens", "GET"],
    ["/api/me/mcp-tokens/one", "DELETE"],
    ["/api/repos/acme/widget/mcp", "POST"],
    ["/acme/widget/mcp?mode=rpc", "POST", "/api/repos/acme/widget/mcp?mode=rpc"],
    ["/acme/widget%2Ejs/mcp", "POST", "/api/repos/acme/widget%2Ejs/mcp"],
  ] as const)("preserves a ChatApi refusal through %s %s", async (path, method, rewritten?: string) => {
    const body = method === "POST" ? '{"decision":"deny"}' : undefined
    const request = new Request(origin + path, {
      method, headers: { cookie: "test=one", authorization: "Bearer rejected" }, ...(body ? { body } : {}),
    })
    const received: Request[] = []
    const response = await handleSiteRequest(request, {
      ASSETS: { fetch: unexpected },
      SH_API: router({ fetch: async input => {
        received.push(new Request(input))
        return new Response("rejected", { status: 401, headers: { "www-authenticate": "Bearer", "cache-control": "no-store" } })
      } }),
    })
    expect(received).toHaveLength(1)
    const upstream = received[0]!
    expect(upstream.url).toBe(origin + (rewritten ?? path))
    expect(upstream.method).toBe(method)
    expect(await upstream.text()).toBe(body ?? "")
    expect(upstream.headers.get("cookie")).toBe("test=one")
    expect(upstream.headers.get("authorization")).toBe("Bearer rejected")
    expect(upstream.headers.get("x-smithers-request-id")).toBe(response.headers.get("x-smithers-request-id"))
    expect(response.status).toBe(401)
    expect(response.headers.get("www-authenticate")).toBe("Bearer")
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.text()).toBe("rejected")
  })

  it.each(["/api/mcp", "/api/mcp/unknown", "/api/mcp/oauth/token/extra", "/api/repos/a//mcp",
    "/api/me/mcp-tokens/", "/api/me/mcp-tokens/a/b", "/.well-known/oauth-authorization-server-other",
  ])("leaves %s outside repository forwarding", path => {
    expect(isRepositoryMcpRoute(path)).toBe(false)
  })

  it("keeps terminal MCP local and rate limits both kinds of RPC", async () => {
    const response = await handleSiteRequest(new Request(origin + "/api/mcp", { method: "POST" }), {
      ASSETS: { fetch: unexpected }, SH_API: router({ fetch: unexpected }),
    })
    expect(response.status).toBe(401)
    for (const path of ["/api/mcp", "/api/repos/a/b/mcp"]) expect(classifyRouterRateRoute("POST", path)).toBe("sandbox_write")
    const rateLimit = createEdgeRateLimiter({ rules: { auth: { limit: 1, windowSeconds: 60 } } })
    const site = { ASSETS: { fetch: unexpected }, SH_API: router(undefined, rateLimit) }
    const send = () => handleSiteRequest(new Request(origin + "/api/mcp/oauth/token", {
      method: "POST", headers: { "cf-connecting-ip": "192.0.2.1" },
    }), site)
    expect((await send()).status).toBe(503)
    expect((await send()).status).toBe(429)
  })

  it.each(["missing", "failed"])("returns an explicit 503 for a %s service", async mode => {
    const result = await handleSiteRequest(new Request(origin + "/acme/widget/mcp"), {
      ASSETS: { fetch: unexpected }, SH_API: router(mode === "missing" ? undefined : { fetch: unexpected }),
    })
    expect(result.status).toBe(503)
    expect(result.headers.get("cache-control")).toBe("no-store")
    expect(await result.json()).toMatchObject({ error: "repository_mcp_unavailable" })
  })

  it("serves consent from the shell without passing its query to assets or caching the page", async () => {
    const response = await handleSiteRequest(new Request(origin + "/app/mcp/authorize?state=test"), {
      ASSETS: { fetch: async req => {
        expect(req.url).toBe(origin + "/index.html")
        return new Response("<!doctype html>")
      } },
      SH_API: { fetch: unexpected },
    })
    expect(response.headers.get("cache-control")).toBe("no-store, no-transform")
    expect(response.headers.get("referrer-policy")).toBe("no-referrer")
    expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'")
  })
})
