// The site Worker (worker/index.ts): /api/* goes to ChatApi over its service binding, a bare docs folder on to its
// slashed form, and every other path to the app's assets. The bindings are Cloudflare's, so they are the seam: each
// answers with its own name.
import { expect, test, vi } from "vitest"
import site from "./index.ts"

const binding = (name: string, seen: Array<string>) =>
  ({
    fetch: async (request: Request) => {
      seen.push(`${name} ${request.method} ${new URL(request.url).pathname}`)
      return new Response(name)
    },
  }) as unknown as Fetcher

test.each([
  ["POST", "/api/questions", "CHAT_API"],
  ["POST", "/api/conversations/archive", "CHAT_API"],
  ["GET", "/api/shapes/my-conversations?offset=-1", "CHAT_API"],
  ["GET", "/api/shapes/messages?offset=-1", "CHAT_API"],
  ["POST", "/api/telemetry/v1/logs", "CHAT_API"],
  ["GET", "/app", "ASSETS"],
  ["GET", "/", "ASSETS"],
  ["GET", "/api", "ASSETS"],
  ["GET", "/apis/x", "ASSETS"],
  ["GET", "/docsify/docsify", "ASSETS"],
  ["GET", "/docs/installation/", "ASSETS"],
])("%s %s goes to %s, unchanged", async (method, path, to) => {
  const seen: Array<string> = []
  const env = { CHAT_API: binding("CHAT_API", seen), ASSETS: binding("ASSETS", seen) }
  const request = new Request(`https://smithers.test${path}`, { method })
  const response = await site.fetch(request as Parameters<typeof site.fetch>[0], env)
  expect(await response.text()).toBe(to)
  expect(seen).toEqual([`${to} ${method} ${path.split("?")[0]}`])
})

test.each([
  ["https://factory.smithers.test/", "https://factory.smithers.test/acme/widgets/-/factory"],
  ["https://factory.smithers.test/?x=1", "https://factory.smithers.test/acme/widgets/-/factory?x=1"],
])("an alias's /, %s, goes to its page, %s", async (url, location) => {
  const seen: Array<string> = []
  const env = {
    CHAT_API: binding("CHAT_API", seen),
    ASSETS: binding("ASSETS", seen),
    APP_ALIASES: "factory.smithers.test=/acme/widgets/-/factory",
  }
  const response = await site.fetch(new Request(url) as Parameters<typeof site.fetch>[0], env)
  expect(response.status).toBe(302)
  expect(response.headers.get("location")).toBe(location)
  expect(seen).toEqual([])
})

test.each([
  ["https://factory.smithers.test/app", "ASSETS GET /app"],
  ["https://factory.smithers.test/api/auth/session", "CHAT_API GET /api/auth/session"],
  ["https://smithers.test/", "ASSETS GET /"],
])("every other path on an alias, and / elsewhere, is the app's: %s", async (url, reached) => {
  const seen: Array<string> = []
  const env = {
    CHAT_API: binding("CHAT_API", seen),
    ASSETS: binding("ASSETS", seen),
    APP_ALIASES: "factory.smithers.test=/acme/widgets/-/factory",
  }
  await site.fetch(new Request(url) as Parameters<typeof site.fetch>[0], env)
  expect(seen).toEqual([reached])
})

test.each([
  ["/docs?ref=x", "https://smithers.test/docs/?ref=x"],
  ["/changelogs", "https://smithers.test/changelogs/"],
  ["/privacy?utm_source=a&b=c", "https://smithers.test/privacy/?utm_source=a&b=c"],
])("a bare docs folder, %s, goes on to %s, where the docs site's routes take it", async (path, location) => {
  const seen: Array<string> = []
  const env = { CHAT_API: binding("CHAT_API", seen), ASSETS: binding("ASSETS", seen) }
  const response = await site.fetch(new Request(`https://smithers.test${path}`) as Parameters<typeof site.fetch>[0], env)
  expect(response.status).toBe(301)
  expect(response.headers.get("location")).toBe(location)
  expect(seen).toEqual([])
})


// Real asset responses keep the shell's metadata, with the requesting origin substituted.
test.each(["text/html; charset=utf-8", "text/html"])("HTML response %s resolves the card origin", async (contentType) => {
  const { readFile } = await import("node:fs/promises")
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8")
  const response = new Response(html, { headers: {
    "content-type": contentType, "content-length": String(html.length), etag: '"asset"', "cache-control": "public, max-age=0",
  } })
  const env = { CHAT_API: binding("CHAT_API", []), ASSETS: { fetch: () => Promise.resolve(response) } as unknown as Fetcher }
  const result = await site.fetch(new Request("https://custom.example:8443/app") as Parameters<typeof site.fetch>[0], env)
  expect(await result.text()).toBe(html.replaceAll("__SMITHERS_ORIGIN__", "https://custom.example:8443"))
  expect(result.status).toBe(200)
  expect(result.headers.get("etag")).toBeNull()
  expect(result.headers.get("content-length")).toBeNull()
  expect(result.headers.get("cache-control")).toBe("public, max-age=0")
})

test("binary assets retain their response and validators", async () => {
  const response = new Response(new Uint8Array([137, 80, 78, 71]), { headers: { "content-type": "image/png", etag: '"png"' } })
  const env = { CHAT_API: binding("CHAT_API", []), ASSETS: { fetch: () => Promise.resolve(response) } as unknown as Fetcher }
  expect(await site.fetch(new Request("https://custom.example/social-card.png") as Parameters<typeof site.fetch>[0], env)).toBe(response)
})

test("conditional asset responses retain their empty body", async () => {
  const response = new Response(null, { status: 304, headers: { "content-type": "text/html" } })
  const env = { CHAT_API: binding("CHAT_API", []), ASSETS: { fetch: () => Promise.resolve(response) } as unknown as Fetcher }
  expect(await site.fetch(new Request("https://custom.example/") as Parameters<typeof site.fetch>[0], env)).toBe(response)
})

test.each(["/_definitely-missing-page", "/api", "/sitemap.xml", "/favicon.ico", "/app/conversations/missing", "/owner/repo/issues/0"])("the SPA fallback keeps recovery HTML with a true 404: %s", async (path) => {
  const env = { CHAT_API: binding("CHAT_API", []), ASSETS: { fetch: async () => new Response("<html>__SMITHERS_ORIGIN__</html>", { headers: { "content-type": "text/html" } }) } as unknown as Fetcher }
  const response = await site.fetch(new Request(`https://app.test${path}`) as Parameters<typeof site.fetch>[0], env)
  expect(response.status).toBe(404)
  expect(response.headers.get("x-robots-tag")).toBe("noindex")
  expect(await response.text()).toBe("<html>https://app.test</html>")
})


test("the real index HTML resource keeps its successful status and origin metadata", async () => {
  const env = { CHAT_API: binding("CHAT_API", []), ASSETS: {
    fetch: async () => new Response("<html>__SMITHERS_ORIGIN__</html>", { headers: { "content-type": "text/html", etag: '"shell"' } }),
  } as unknown as Fetcher }
  const response = await site.fetch(new Request("https://app.test/index.html") as Parameters<typeof site.fetch>[0], env)
  expect(response.status).toBe(200)
  expect(response.headers.get("x-robots-tag")).toBeNull()
  expect(response.headers.get("etag")).toBeNull()
  expect(await response.text()).toBe("<html>https://app.test</html>")
})

test("an active custom domain redirects / to its repository page, preserving query, and skips APP_DOMAIN", async () => {
  const seen: Array<string> = []
  const chatApi = {
    fetch: async (request: Request) => {
      const url = new URL(request.url)
      seen.push(`CHAT_API ${request.method} ${url.pathname}${url.search}`)
      if (url.searchParams.get("host") === "code.acme.test") {
        return new Response(JSON.stringify({ path: "/acme/widgets" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      }
      if (url.searchParams.get("host") === "bad.acme.test") {
        return new Response(JSON.stringify({ path: "//evil.test" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      }
      if (url.searchParams.get("host") === "down.acme.test") {
        throw new Error("binding offline")
      }
      return new Response(null, { status: 404 })
    },
  } as unknown as Fetcher
  const env = { CHAT_API: chatApi, ASSETS: binding("ASSETS", seen), APP_DOMAIN: "smithers.test" }

  // Active custom domain redirects / to its repository path with query preserved
  const active = await site.fetch(new Request("https://code.acme.test/?ref=main") as Parameters<typeof site.fetch>[0], env)
  expect(active.status).toBe(302)
  expect(active.headers.get("location")).toBe("https://code.acme.test/acme/widgets?ref=main")

  // APP_DOMAIN itself never calls /api/domains/resolve
  seen.length = 0
  const home = await site.fetch(new Request("https://smithers.test/") as Parameters<typeof site.fetch>[0], env)
  expect(await home.text()).toBe("ASSETS")
  expect(seen).toEqual(["ASSETS GET /"])

  // Unknown, malformed, or unreachable custom domains fall back safely to ASSETS
  for (const host of ["pending.acme.test", "bad.acme.test", "down.acme.test"]) {
    const fallback = await site.fetch(new Request(`https://${host}/`) as Parameters<typeof site.fetch>[0], env)
    expect(await fallback.text()).toBe("ASSETS")
  }
})

test("public GET /api/repos/:owner/:name/about is served from Cloudflare edge cache when caches.default exists", async () => {
  const store = new Map<string, Response>()
  const prev = (globalThis as { caches?: unknown }).caches
  ;(globalThis as { caches?: unknown }).caches = {
    default: {
      match: async (req: Request) => store.get(req.url)?.clone(),
      put: async (req: Request, res: Response) => {
        store.set(req.url, res.clone())
      },
    },
  }
  try {
    let calls = 0
    const env = {
      CHAT_API: {
        fetch: async () => {
          calls++
          return new Response(JSON.stringify({ name: "acme/app" }), {
            status: 200,
            headers: { "content-type": "application/json", "cache-control": "public, max-age=60" },
          })
        },
      } as unknown as Fetcher,
      ASSETS: binding("ASSETS", []),
    }
    const first = await site.fetch(
      new Request("https://smithers.test/api/repos/Acme/App/about") as Parameters<typeof site.fetch>[0],
      env,
    )
    expect(first.status).toBe(200)
    expect(calls).toBe(1)

    const second = await site.fetch(
      new Request("https://smithers.test/api/repos/acme/app/about") as Parameters<typeof site.fetch>[0],
      env,
    )
    expect(await second.json()).toEqual({ name: "acme/app" })
    expect(calls).toBe(1)
  } finally {
    ;(globalThis as { caches?: unknown }).caches = prev
  }
})

test("GET and HEAD /api/health answer 200 JSON with no-store at the edge without touching CHAT_API", async () => {
  let called = 0
  const env = {
    ASSETS: { fetch: async () => new Response("unexpected", { status: 500 }) } as unknown as Fetcher,
    CHAT_API: { fetch: async () => { called += 1; return new Response("unexpected", { status: 500 }) } } as unknown as Fetcher,
  }
  const getRes = await site.fetch(new Request("https://smithers.test/api/health") as Parameters<typeof site.fetch>[0], env)
  expect(getRes.status).toBe(200)
  expect(getRes.headers.get("cache-control")).toBe("no-store")
  expect(await getRes.json()).toEqual({ ok: true, service: "smithers" })
  const headRes = await site.fetch(new Request("https://smithers.test/api/health", { method: "HEAD" }) as Parameters<typeof site.fetch>[0], env)
  expect(headRes.status).toBe(200)
  expect(await headRes.text()).toBe("")
  expect(called).toBe(0)
})

const noneModeAssets = (seen: Array<string>) =>
  ({
    fetch: async (request: Request) => {
      const { pathname } = new URL(request.url)
      seen.push(`${request.method} ${pathname}`)
      if (pathname === "/") {
        return new Response(request.method === "HEAD" ? null : "<html>__SMITHERS_ORIGIN__</html>", {
          status: 200,
          headers: {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "public, max-age=0, must-revalidate",
            "x-frame-options": "DENY",
            etag: '"shell"',
          },
        })
      }
      // Mirrors Cloudflare Workers Assets attaching public/_headers rules even to 404 misses.
      const headers: Record<string, string> = { "x-frame-options": "DENY" }
      if (pathname.startsWith("/assets/")) headers["cache-control"] = "public, max-age=31536000, immutable"
      return new Response(null, { status: 404, headers })
    },
  }) as unknown as Fetcher

test.each([
  ["GET", "/assets/retired-12345678.js", { accept: "*/*", "sec-fetch-dest": "script" }],
  ["HEAD", "/assets/retired-12345678.js", { accept: "*/*", "sec-fetch-dest": "script" }],
  ["POST", "/assets/retired-12345678.js", {}],
  ["GET", "/assets/retired-12345678.js", { accept: "text/html", "sec-fetch-dest": "document" }],
  ["GET", "/assets/retired-12345678.css", { accept: "text/css,*/*;q=0.1", "sec-fetch-dest": "style" }],
  ["GET", "/%61ssets/retired-12345678.js", { accept: "*/*" }],
  ["GET", "//assets/retired-12345678.js", { accept: "*/*" }],
  ["GET", "/assets/%E0%A4%A.js", { accept: "*/*" }],
  ["GET", "/workbox-oldhash.js", { accept: "*/*" }],
  ["GET", "/retired.css", { accept: "text/html" }],
  ["GET", "/retired.wasm", { accept: "*/*" }],
  ["GET", "/retired.js.map", { accept: "*/*" }],
  ["GET", "/favicon.ico", { accept: "image/webp,*/*" }],
  ["GET", "/favicon.ico", {}],
  ["GET", "/sitemap.xml", { accept: "*/*" }],
  ["GET", "/owner/repo/blob/main/app.js", { accept: "*/*", "sec-fetch-dest": "script" }],
  ["POST", "/_definitely-missing-page", {}],
])("notFoundHandling=none returns a non-immutable empty 404 for missing asset %s %s", async (method, path, headers) => {
  const seen: Array<string> = []
  const env = { CHAT_API: binding("CHAT_API", []), ASSETS: noneModeAssets(seen) }
  const response = await site.fetch(new Request(`https://app.test${path}`, { method, headers }) as Parameters<typeof site.fetch>[0], env)
  expect(response.status).toBe(404)
  expect(response.headers.get("cache-control")).toBe("no-store")
  expect(response.headers.get("content-type")).toBeNull()
  expect(response.headers.get("x-frame-options")).toBe("DENY")
  expect(await response.text()).toBe("")
  expect(seen).toEqual([`${method} ${path}`])
})

test.each([
  "/app",
  "/evmts/zevm/pull/63",
  "/owner/repo/blob/main/src/file.ts",
  "/owner/my.repo",
  "/owner/repo/blob/main/app.js",
])("notFoundHandling=none serves decorated 200 HTML for app deep link %s", async (path) => {
  const seen: Array<string> = []
  const env = { CHAT_API: binding("CHAT_API", []), ASSETS: noneModeAssets(seen) }
  const response = await site.fetch(new Request(`https://app.test${path}`) as Parameters<typeof site.fetch>[0], env)
  expect(response.status).toBe(200)
  expect(response.headers.get("x-robots-tag")).toBeNull()
  expect(response.headers.get("etag")).toBeNull()
  expect(response.headers.get("cache-control")).toBe("public, max-age=0, must-revalidate")
  expect(await response.text()).toBe("<html>https://app.test</html>")
  expect(seen).toEqual([`GET ${path}`, "GET /"])
})

test.each([
  ["/_definitely-missing-page", {}],
  ["/app/conversations/missing", {}],
  ["/owner/repo/issues/0", {}],
  ["/api", {}],
  ["/_missing.html", {}],
  ["/%E0%A4%A", {}],
  ["/sitemap.xml", { accept: "text/html" }],
])("notFoundHandling=none keeps recovery HTML with 404 and noindex for unknown page %s", async (path, headers) => {
  const seen: Array<string> = []
  const env = { CHAT_API: binding("CHAT_API", []), ASSETS: noneModeAssets(seen) }
  const response = await site.fetch(new Request(`https://app.test${path}`, { headers }) as Parameters<typeof site.fetch>[0], env)
  expect(response.status).toBe(404)
  expect(response.headers.get("x-robots-tag")).toBe("noindex")
  expect(response.headers.get("cache-control")).toBe("public, max-age=0, must-revalidate")
  expect(await response.text()).toBe("<html>https://app.test</html>")
  expect(seen).toEqual([`GET ${path}`, "GET /"])
})

test("HEAD on app routes and unknown pages skips body and edge first-paint while preserving status", async () => {
  const apiSeen: Array<string> = []
  const assetsSeen: Array<string> = []
  const env = { CHAT_API: binding("CHAT_API", apiSeen), ASSETS: noneModeAssets(assetsSeen) }
  const ok = await site.fetch(new Request("https://app.test/owner/repo", { method: "HEAD" }) as Parameters<typeof site.fetch>[0], env)
  expect(ok.status).toBe(200)
  expect(ok.headers.get("content-type")).toContain("text/html")
  expect(await ok.text()).toBe("")
  const missing = await site.fetch(new Request("https://app.test/_missing", { method: "HEAD" }) as Parameters<typeof site.fetch>[0], env)
  expect(missing.status).toBe(404)
  expect(missing.headers.get("x-robots-tag")).toBe("noindex")
  expect(await missing.text()).toBe("")
  expect(apiSeen).toEqual([])
})

test("a repository's page whose first paint fails is still the app's shell", async () => {
  const shell = '<!doctype html><html><body><div id="root"></div></body></html>'
  const env = {
    // An `/about` whose name isn't text is what the renderer can't paint.
    CHAT_API: { fetch: async (request: Request) => Response.json(new URL(request.url).pathname.endsWith("/role") ? { public: true } : { name: 5 }) } as unknown as Fetcher,
    ASSETS: { fetch: async (request: Request) => new URL(request.url).pathname === "/"
      ? new Response(shell, { headers: { "content-type": "text/html" } })
      : new Response(null, { status: 404 }) } as unknown as Fetcher,
  }
  const failures = vi.spyOn(console, "error").mockImplementation(() => undefined)
  try {
    const response = await site.fetch(new Request("https://smithers.test/acme/widgets", { headers: { accept: "text/html" } }) as Parameters<typeof site.fetch>[0], env)
    expect(response.status).toBe(200)
    expect(await response.text()).toBe(shell)
    expect(failures.mock.calls).toEqual([[JSON.stringify({ message: "edge.first_paint.failed", error: "TypeError" })]])
  } finally {
    failures.mockRestore()
  }
})
