/**
 * smithers.sh Cloudflare site Worker (`Cloudflare.Website.Vite`):
 * - Forwards `/api/*` and `/auth/*` (including WebSocket upgrades) to `SH_API`.
 * - Serves static assets (`/assets/*`, icons, social card) from `ASSETS`.
 * - Serves the SPA `index.html` for `/`, `/app`, `/:org/:repo`, and `/:org/:repo/:sandboxId`
 *   so `/` renders the Smithers landing page and `/app` / `/:org/:repo` start the minimal terminal app.
 */
export interface SiteEnv {
  readonly ASSETS: Fetcher
  readonly SH_API: Fetcher
}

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

export default {
  async fetch(request: Request, env: SiteEnv): Promise<Response> {
    const url = new URL(request.url)

    if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/auth/")) {
      return env.SH_API.fetch(request)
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
  },
}
