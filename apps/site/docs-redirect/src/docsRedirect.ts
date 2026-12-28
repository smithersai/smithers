import * as Effect from "effect/Effect"
import { home } from "./agent/Home"
import { DOCS_PAGES, DOCS_REDIRECTS } from "./docsRedirectMap"
import { Transport } from "./Http"

/*
 * The retired library docs sites (T-DOC-04, #3510): a separate Worker,
 * `smithers-docs-redirect` (alchemy.run.ts, entry src/worker.ts). README.md
 * is the runbook: inventory, routes, DNS.
 *
 * `<slug>.smithers.sh/<page path>` answers 301 to that page's file in the
 * slug's package docs/ folder on GitHub, and any other path to the folder.
 * `flows.smithers.sh/<sub>/<page path>` also names a page of the package
 * nested at packages/smithers/flows/<sub> (`aggregateSites` in the generator).
 * The Location is always a value of the generated maps: the Host picks a slug,
 * the path is only a lookup key into DOCS_PAGES, and the query is dropped, so
 * no request text reaches the answer and the target is always the
 * smithersai/smithers repository.
 *
 * The agent landing page and its static assets take precedence on the agent
 * host, and the Flows site's paths on the flows host once that site is bound.
 * Every other request passes through unchanged. The config attaches only the
 * per-slug routes, so nothing else reaches this Worker.
 */

/** The zone the retired sites are subdomains of, unless DOCS_REDIRECT_ZONE names another. */
const ZONE = "smithers.sh"

export interface DocsRedirectEnv {
  readonly FLOWS_STUDIO?: { fetch(request: Request): Promise<Response> }
  readonly DOCS_REDIRECT_ZONE?: string
}

/** Where every old site served its API reference; a path under it meant that page. */
const API_PAGE = "/reference/api/"

/**
 * A URL path in DOCS_PAGES key form: percent-decoded, a trailing `index.html`
 * dropped, ending in a slash. Undefined when it does not decode. The URL
 * parser has already resolved `.` and `..` segments.
 */
export const pageKey = (pathname: string): string | undefined => {
  let path: string
  try {
    path = decodeURIComponent(pathname)
  } catch {
    return undefined
  }
  if (path.endsWith("/index.html")) path = path.slice(0, -"index.html".length)
  return path.endsWith("/") ? path : `${path}/`
}

const pageLocation = (slug: string, pathname: string): string | undefined => {
  const pages = DOCS_PAGES.get(slug)
  const key = pageKey(pathname)
  if (pages === undefined || key === undefined) return undefined
  return pages.get(key) ?? (key.startsWith(API_PAGE) ? pages.get(API_PAGE) : undefined)
}

/**
 * The Location a request URL redirects to: the hostname picks the retired site
 * and the path picks a page of it. Undefined for every other hostname.
 */
export const locationFor = (url: URL, zone = ZONE): string | undefined => {
  if (!url.hostname.endsWith(`.${zone}`)) return undefined
  const slug = url.hostname.slice(0, -zone.length - 1)
  return pageLocation(slug, url.pathname) ?? DOCS_REDIRECTS.get(slug)
}

const permanent = (location: string): Response =>
  new Response(null, { status: 301, headers: { location, "cache-control": "public, max-age=3600" } })

/**
 * One JSON line per outage this Worker answers for, so Workers Logs can group
 * on `code` and `host`. A failure's message, and the request's path, query and
 * headers, can hold a visitor's data, so only the failure's name is logged.
 */
const logOutage = (code: "flows_unavailable" | "origin_unreachable", url: URL, cause: unknown) =>
  Effect.sync(() =>
    console.error(JSON.stringify({
      event: "docs_redirect.outage",
      code,
      host: url.hostname,
      failure: cause instanceof Error ? cause.name : typeof cause
    }))
  )

const flowsPath = (pathname: string): boolean =>
  ["/", "/index.html", "/agent-marks.txt", "/mcp"].includes(pathname) ||
  /^\/(?:api\/sessions(?:\/|$)|mcp\/s\/|fonts\/|[a-z-]+\.(?:mjs|svg|css)$)/.test(pathname)

export const handleDocsRedirect = (request: Request, env: DocsRedirectEnv): Effect.Effect<Response, never, Transport> =>
  Effect.gen(function* () {
    const url = new URL(request.url)
    const zone = env.DOCS_REDIRECT_ZONE ?? ZONE
    const agent = home(request, url, zone)
    if (agent !== undefined) return agent
    const studio = env.FLOWS_STUDIO
    if (studio !== undefined && url.hostname === `flows.${zone}` && flowsPath(url.pathname)) {
      return yield* Effect.tryPromise({ try: () => studio.fetch(request), catch: (cause) => cause }).pipe(
        Effect.catch((cause) =>
          Effect.as(logOutage("flows_unavailable", url, cause), new Response("Flows unavailable", { status: 503 })))
      )
    }
    const location = locationFor(url, zone)
    if (location !== undefined) return permanent(location)
    return yield* Transport.use((transport) => transport.fetch("pass-through", request)).pipe(
      Effect.catch((failure) =>
        Effect.as(logOutage("origin_unreachable", url, failure.cause), new Response("Bad Gateway", { status: 502 })))
    )
  })
