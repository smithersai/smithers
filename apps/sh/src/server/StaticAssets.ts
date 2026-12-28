/** The built site, served from disk the way Cloudflare Assets serves it. */
import { existsSync, readFileSync, statSync } from "node:fs"
import { extname, resolve, sep } from "node:path"
import type { SiteFetcher } from "../../worker/index.ts"

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".zip": "application/zip",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
}

export const makeDiskAssetsFetcher = (distDir: string): SiteFetcher => {
  const root = resolve(distDir)
  return {
    fetch: async (request: Request) => {
      const url = new URL(request.url)
      let decoded: string
      try {
        decoded = decodeURIComponent(url.pathname)
      } catch {
        return new Response("Bad request", { status: 400 })
      }
      // Match Cloudflare Assets’ extensionless HTML route in the local server.
      const page = /^\/(pricing|open-source|agents|brand)\/?$/.exec(decoded)
      const rel = page ? page[1] + ".html" : decoded.replace(/^\/+/, "") || "index.html"
      const target = resolve(root, rel)
      if ((target !== root && !target.startsWith(root + sep)) || !existsSync(target) || statSync(target).isDirectory()) {
        return new Response("Not found", { status: 404 })
      }
      const bytes = readFileSync(target)
      const ct = MIME_BY_EXT[extname(target).toLowerCase()] ?? "application/octet-stream"
      return new Response(bytes, { status: 200, headers: { "content-type": ct } })
    },
  }
}
