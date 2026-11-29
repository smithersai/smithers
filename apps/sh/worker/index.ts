/**
 * smithers.sh Cloudflare site Worker (`Cloudflare.Website.Vite`):
 * - Serves `/sw.js` as a no-store kill-switch that clears legacy apps/mvp Workbox caches and unregisters itself.
 * - Forwards `/api/*` and `/auth/*` (including WebSocket upgrades) to `SH_API`.
 * - Serves static assets (`/assets/*`, icons, social card) from `ASSETS`.
 * - Serves the SPA `index.html` for `/`, `/app`, `/:org/:repo`, and `/:org/:repo/:sandboxId`
 *   so `/` renders the Smithers landing page and `/app` / `/:org/:repo` start the minimal terminal app.
 */
export interface SiteFetcher {
  readonly fetch: (request: Request) => Promise<Response>
}

export interface SiteEnv {
  readonly ASSETS: SiteFetcher
  readonly SH_API: SiteFetcher
}

export const SW_KILL_SWITCH_JS = `self.addEventListener("install", () => { self.skipWaiting(); });
self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    try {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    } catch {}
    await self.registration.unregister();
    const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const c of clients) { try { await c.navigate(c.url); } catch {} }
  })());
});
`

const STATIC_EXTENSIONS = new Set([
  "js",
  "mjs",
  "cjs",
  "css",
  "wasm",
  "map",
  "svg",
  "png",
  "jpg",
  "jpeg",
  "ico",
  "webp",
  "woff2",
  "json",
  "txt",
])

const isMissingAssetPath = (pathname: string): boolean => {
  if (pathname.startsWith("/assets/")) return true
  const segment = pathname.slice(pathname.lastIndexOf("/") + 1)
  const dot = segment.lastIndexOf(".")
  if (dot <= 0) return false
  return STATIC_EXTENSIONS.has(segment.slice(dot + 1).toLowerCase())
}

export const handleSiteRequest = async (request: Request, env: SiteEnv): Promise<Response> => {
  const url = new URL(request.url)
  const requestId = request.headers.get("x-smithers-request-id") || crypto.randomUUID()

  // Always serve a fresh kill-switch for /sw.js so browsers stuck on the old apps/mvp Workbox PWA
  // immediately clear their old precache, unregister the legacy service worker, and reload cleanly.
  if (url.pathname === "/sw.js") {
    return new Response(SW_KILL_SWITCH_JS, {
      status: 200,
      headers: {
        "content-type": "application/javascript; charset=utf-8",
        "cache-control": "no-store, no-cache, must-revalidate",
        "service-worker-allowed": "/",
        "x-smithers-request-id": requestId,
      },
    })
  }

  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/auth/")) {
    const started = Date.now()
    const isUpgrade = request.headers.get("upgrade")?.toLowerCase() === "websocket"
    try {
      const forwarded = isUpgrade
        ? request
        : (() => {
            const headers = new Headers(request.headers)
            headers.set("x-smithers-request-id", requestId)
            return new Request(request, { headers })
          })()
      const res = await env.SH_API.fetch(forwarded)
      if (res.status === 101) {
        return res
      }
      if (res.status >= 500) {
        console.error(
          JSON.stringify({
            ts: new Date().toISOString(),
            level: "error",
            event: "site.api_5xx",
            requestId,
            method: request.method,
            path: url.pathname,
            status: res.status,
            durationMs: Date.now() - started,
          }),
        )
      }
      const outHeaders = new Headers(res.headers)
      if (!outHeaders.has("x-smithers-request-id")) {
        outHeaders.set("x-smithers-request-id", requestId)
      }
      return new Response(res.body, {
        status: res.status,
        statusText: res.statusText,
        headers: outHeaders,
      })
    } catch (err) {
      console.error(
        JSON.stringify({
          ts: new Date().toISOString(),
          level: "error",
          event: "site.api_exception",
          requestId,
          method: request.method,
          path: url.pathname,
          durationMs: Date.now() - started,
          errorName: err instanceof Error ? err.name : typeof err,
          errorMessage: err instanceof Error ? err.message : String(err),
        }),
      )
      return new Response(
        JSON.stringify({
          error: "upstream_error",
          stage: "site.sh_api",
          requestId,
          message: "Upstream API request failed.",
        }),
        {
          status: 502,
          headers: {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store",
            "x-smithers-request-id": requestId,
          },
        },
      )
    }
  }

  // Serve exact static files directly if they exist (except `/` and `/index.html`)
  if (url.pathname !== "/" && url.pathname !== "/index.html") {
    const assetRes = await env.ASSETS.fetch(request)
    if (assetRes.status !== 404) return assetRes
    if (isMissingAssetPath(url.pathname)) {
      return new Response("Not found", { status: 404 })
    }
  }

  // Serve SPA shell for `/`, `/app`, `/:org/:repo`, `/:org/:repo/:sandboxId`
  const indexUrl = new URL("/index.html", url.origin)
  const htmlRes = await env.ASSETS.fetch(new Request(indexUrl, { method: "GET" }))
  const headers = new Headers(htmlRes.headers)
  headers.set("cache-control", "public, max-age=0, must-revalidate")
  headers.set("content-security-policy", "frame-ancestors 'none'")
  headers.set("x-frame-options", "DENY")
  return new Response(htmlRes.body, { status: htmlRes.status, headers })
}

export default {
  fetch: handleSiteRequest,
}
