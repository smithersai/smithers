import { browser, download } from "./Example"
import { favicon } from "./Mark"
import { html, text } from "./Page"
import { css } from "./Style"

const page = { kind: "text/html", body: html }
const files = new Map([
  ["/", page],
  ["/index.html", page],
  ["/agent.css", { kind: "text/css", body: css }],
  ["/agent.mjs", { kind: "text/javascript", body: browser }],
  ["/agent.svg", { kind: "image/svg+xml", body: favicon }],
  ["/llms.txt", { kind: "text/plain", body: text }],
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
    "cache-control": "public, max-age=0, must-revalidate, no-transform",
    "content-type": file.kind + "; charset=utf-8",
    "content-security-policy": "default-src 'none'; style-src 'self'; script-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff"
  })
  if (url.pathname === "/import.test.mjs") headers.set("content-disposition", 'attachment; filename="import.test.mjs"')
  return new Response(request.method === "HEAD" ? null : file.body, { headers })
}
