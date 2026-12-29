import { geist, geistMono, license, touchIcon } from "./Assets"
import { browser, download, practice } from "./Example"
import { favicon } from "./Mark"
import { html, text } from "./Page"
import { css } from "./Style"

const page = { kind: "text/html", body: html }
// Decode once per isolate. The page's self-only policy keeps these on this host.
const binary = (kind: string, base64: string) => ({
  kind,
  body: Uint8Array.from(atob(base64), character => character.charCodeAt(0)),
  cache: "public, max-age=86400, no-transform"
})
interface File { readonly kind: string; readonly body: string | Uint8Array<ArrayBuffer>; readonly cache?: string }
const files = new Map<string, File>([
  ["/", page],
  ["/index.html", page],
  ["/agent.css", { kind: "text/css", body: css }],
  ["/agent.mjs", { kind: "text/javascript", body: browser }],
  ["/apple-touch-icon.png", binary("image/png", touchIcon)],
  ["/agent.svg", { kind: "image/svg+xml", body: favicon }],
  ["/llms.txt", { kind: "text/plain", body: text }],
  ["/fonts/Geist.woff2", binary("font/woff2", geist)],
  ["/fonts/GeistMono.woff2", binary("font/woff2", geistMono)],
  ["/fonts/OFL.txt", { kind: "text/plain", body: license }],
  ["/repair.test.mjs", { kind: "text/javascript", body: practice }],
  ["/import.test.mjs", { kind: "text/javascript", body: download }]
])

/** Only these static paths belong to the product. All docs keep the usual routing. */
export const home = (request: Request, url: URL, zone: string): Response | undefined => {
  if (url.hostname !== "agent." + zone) return
  const file = files.get(url.pathname)
  if (file === undefined) return
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, { status: 405, headers: { allow: "GET, HEAD" } })
  }
  const headers = new Headers({
    // Preserve the self-only script policy when a proxy offers automatic analytics injection.
    "cache-control": file.cache ?? "public, max-age=0, must-revalidate, no-transform",
    "content-type": typeof file.body === "string" ? file.kind + "; charset=utf-8" : file.kind,
    "content-security-policy": "default-src 'none'; style-src 'self'; script-src 'self'; img-src 'self'; font-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff"
  })
  if (url.pathname === "/import.test.mjs" || url.pathname === "/repair.test.mjs") {
    headers.set("content-disposition", `attachment; filename="${url.pathname.slice(1)}"`)
  }
  return new Response(request.method === "HEAD" ? null : file.body, { headers })
}
