import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { describe, expect, spyOn, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { legacySites } from "../../../../.smithers/flows/docs-sync/package-docs.mjs"
import { handleDocsRedirect, locationFor, pageKey } from "./docsRedirect"
import type { DocsRedirectEnv } from "./docsRedirect"
import { DOCS_PAGES, DOCS_REDIRECTS } from "./docsRedirectMap"
import { Transport, transportFrom } from "./Http"
import * as ConfigProvider from "effect/ConfigProvider"
import { deployment } from "./deploymentConfig"

const REPO = "https://github.com/smithersai/smithers/"

type Seen = { readonly url: string; readonly host: string | null }

/** Runs the handler over a recording transport; `answer` stands in for the origin. */
const run = (request: Request, env: DocsRedirectEnv, answer: (url: URL) => Response = () => new Response("origin", { status: 200 })) => {
  const seen: Array<Seen> = []
  const transport = transportFrom((input) => {
    const outgoing = input instanceof Request ? input : new Request(input)
    seen.push({ url: outgoing.url, host: new URL(outgoing.url).host })
    return Promise.resolve(answer(new URL(outgoing.url)))
  })
  return Effect.runPromise(handleDocsRedirect(request, env).pipe(Effect.provide(Layer.succeed(Transport, transport))))
    .then(response => ({ response, seen }))
}

const ENV: DocsRedirectEnv = {}

/** What `answer` answers, with every line it logged. */
const logged = async (answer: () => Promise<Response>) => {
  const spy = spyOn(console, "error").mockImplementation(() => {})
  try {
    const response = await answer()
    return { response, lines: spy.mock.calls.map(([line]) => JSON.parse(String(line)) as unknown) }
  } finally {
    spy.mockRestore()
  }
}

const FLOWS = `${REPO}blob/main/packages/smithers/flows/docs`
const FLOWS_FOLDER = `${REPO}tree/main/packages/smithers/flows/docs`

/** The Location one request answers with, asserting a 301 that never reached the network. */
const locationOf = async (url: string) => {
  const { response, seen } = await run(new Request(url), ENV)
  expect(response.status).toBe(301)
  expect(seen).toEqual([])
  return response.headers.get("location")
}

describe("pages", () => {
  test("each kind of old page path lands on its file in the package's docs folder", async () => {
    for (const [path, location] of [
      ["/quickstart/", `${FLOWS}/quickstart.md`],
      ["/installation/", `${FLOWS}/installation.md`],
      ["/troubleshooting/", `${FLOWS}/troubleshooting.md`],
      ["/guides/stand-up-a-node-runtime/", `${FLOWS}/guides/stand-up-a-node-runtime.md`],
      ["/concepts/aggregate-surface/", `${FLOWS}/concepts/aggregate-surface.md`],
      ["/reference/api/", `${FLOWS}/api.md`],
      ["/", FLOWS_FOLDER]
    ]) expect(await locationOf(`https://flows.smithers.sh${path}`)).toBe(location!)
  })

  test("a flows path that starts with a nested package's directory lands in that package's docs folder", async () => {
    const nested = `${REPO}blob/main/packages/smithers/flows`
    for (const [path, location] of [
      ["/time-travel/quickstart/", `${nested}/time-travel/docs/quickstart.md`],
      ["/time-travel/guides/rewind-a-run/", `${nested}/time-travel/docs/guides/rewind-a-run.md`],
      ["/flow/guides/inspect-the-plan/", `${nested}/flow/docs/guides/inspect-the-plan.md`],
      ["/time-travel/reference/api/", `${nested}/time-travel/docs/api.md`],
      ["/time-travel/quickstart", `${nested}/time-travel/docs/quickstart.md`],
      ["/time-travel/", `${REPO}tree/main/packages/smithers/flows/time-travel/docs`]
    ]) expect(await locationOf(`https://flows.smithers.sh${path}`)).toBe(location!)
    // Not a package under packages/smithers/flows, or no page of one: the flows folder, as before.
    for (const path of ["/model/quickstart/", "/time-travel/no-such-page/"]) {
      expect(await locationOf(`https://flows.smithers.sh${path}`)).toBe(FLOWS_FOLDER)
    }
    // Only flows answers for nested packages.
    expect(await locationOf("https://agent.smithers.sh/model/quickstart/")).toBe(DOCS_REDIRECTS.get("agent")!)
  })

  test("a path with or without its trailing slash or index.html names the same page", async () => {
    for (const path of ["/quickstart", "/quickstart/", "/quickstart/index.html"]) {
      expect(await locationOf(`https://flows.smithers.sh${path}`)).toBe(`${FLOWS}/quickstart.md`)
    }
    for (const path of ["", "/", "/index.html"]) expect(await locationOf(`https://flows.smithers.sh${path}`)).toBe(FLOWS_FOLDER)
  })

  test("any path under /reference/api/ was the API page", async () => {
    for (const path of ["/reference/api", "/reference/api/flow/", "/reference/api/a/b/c/index.html"]) {
      expect(await locationOf(`https://flows.smithers.sh${path}`)).toBe(`${FLOWS}/api.md`)
    }
  })

  test("a nested README lands on its folder; another package's pages land in that package", async () => {
    expect(await locationOf("https://cli.smithers.sh/reference/cli/")).toBe(`${REPO}tree/main/packages/smithers/docs/reference/cli`)
    expect(await locationOf("https://cli.smithers.sh/reference/cli/seats/")).toBe(`${REPO}blob/main/packages/smithers/docs/reference/cli/seats.md`)
    expect(await locationOf("https://engine.smithers.sh/concepts/retries/?x=1#y"))
      .toBe(`${REPO}blob/main/packages/smithers/flows/engine/docs/concepts/retries.md`)
  })

  test("a path that names no page lands on the docs folder", async () => {
    for (const path of ["/nope/", "/guides/", "/quickstart/extra/", "/QUICKSTART/", "/quickstart.md", "//quickstart/"]) {
      expect(await locationOf(`https://flows.smithers.sh${path}`)).toBe(FLOWS_FOLDER)
    }
  })

  test("the query never reaches the Location", async () => {
    for (const query of ["?x=1", "?next=//evil.example", "?%0d%0aSet-Cookie:x=1", "?/../../x/"]) {
      expect(await locationOf(`https://flows.smithers.sh/quickstart/${query}`)).toBe(`${FLOWS}/quickstart.md`)
      expect(await locationOf(`https://flows.smithers.sh/nope/${query}`)).toBe(FLOWS_FOLDER)
    }
  })

  test("encoded characters decode to a lookup key and nothing more", async () => {
    // An encoded letter is the page it spells; the URL parser resolves %2e%2e as `..`.
    expect(await locationOf("https://flows.smithers.sh/quick%73tart/")).toBe(`${FLOWS}/quickstart.md`)
    expect(await locationOf("https://flows.smithers.sh/guides%2Fstand-up-a-node-runtime/")).toBe(`${FLOWS}/guides/stand-up-a-node-runtime.md`)
    expect(await locationOf("https://flows.smithers.sh/%2e%2e/%2e%2e/quickstart/")).toBe(`${FLOWS}/quickstart.md`)
    // Decoded traversal, malformed escapes and control characters name no page.
    for (const path of ["/..%2f..%2fquickstart/", "/guides/..%2Fquickstart/", "/%E0%A4%A/", "/%ZZ/", "/quickstart%00/", "/%0d%0aSet-Cookie:x=1/"]) {
      expect(await locationOf(`https://flows.smithers.sh${path}`)).toBe(FLOWS_FOLDER)
    }
  })

  test("path traversal resolves before the lookup and never leaves the map", async () => {
    expect(await locationOf("https://flows.smithers.sh/../../x/")).toBe(FLOWS_FOLDER)
    expect(await locationOf("https://flows.smithers.sh/guides/../quickstart/")).toBe(`${FLOWS}/quickstart.md`)
    expect(await locationOf("https://flows.smithers.sh/../../../../etc/passwd")).toBe(FLOWS_FOLDER)
  })

  test("pageKey decodes, drops index.html and ends in a slash", () => {
    expect(pageKey("/quickstart")).toBe("/quickstart/")
    expect(pageKey("/quickstart/index.html")).toBe("/quickstart/")
    expect(pageKey("/index.html")).toBe("/")
    expect(pageKey("/a%2Fb")).toBe("/a/b/")
    expect(pageKey("/%E0%A4%A")).toBeUndefined()
  })
})

describe("known slugs", () => {

  test("the legacy aliases keep their old hostnames", async () => {
    for (const [host, dir] of [["smithers-patterns", "packages/smithers/flows/patterns"], ["smithers-sync", "packages/smithers/flows/sync"], ["cli", "packages/smithers"]]) {
      const { response } = await run(new Request(`https://${host}.smithers.sh/`), ENV)
      expect(response.headers.get("location")).toBe(`${REPO}tree/main/${dir}/docs`)
    }
  })

  test("the path never reaches the Location: traversal, encoded and scheme-relative paths", async () => {
    const expected = DOCS_REDIRECTS.get("flow")
    for (const path of ["/../../evil", "/%2e%2e/%2e%2e/evil", "/..%2f..%2fevil", "//evil.example/x", "/%0d%0aSet-Cookie:x=1", "/@evil.example", "/\\evil.example"]) {
      const { response } = await run(new Request(`https://flow.smithers.sh${path}`), ENV)
      expect(response.status).toBe(301)
      expect(response.headers.get("location")).toBe(expected!)
    }
  })

  test("every Location is the repository, built from the map, never from the Host", () => {
    for (const [slug, location] of DOCS_REDIRECTS) {
      expect(location.startsWith(`${REPO}tree/main/`)).toBe(true)
      expect(location.endsWith("/docs")).toBe(true)
      expect(location).not.toContain(`${slug}.smithers.sh`)
      expect(new URL(location).host).toBe("github.com")
    }
  })

  test("every page Location is a file or folder inside that slug's own docs folder, or for flows a nested package's", () => {
    expect([...DOCS_PAGES.keys()]).toEqual([...DOCS_REDIRECTS.keys()])
    for (const [slug, pages] of DOCS_PAGES) {
      expect(pages.get("/")).toBe(DOCS_REDIRECTS.get(slug)!)
      for (const [path, location] of pages) {
        expect(path).toMatch(/^\/(?:[a-z0-9_.-]+\/)*$/)
        // flows also answers for each package nested under it, at /<directory name>/.
        const folders = [DOCS_REDIRECTS.get(slug)!]
        if (slug === "flows") folders.push(`${REPO}tree/main/packages/smithers/flows/${path.split("/")[1]}/docs`)
        expect(folders.some(folder => location === folder || location.startsWith(`${folder}/`) ||
          (location.startsWith(`${folder.replace("/tree/main/", "/blob/main/")}/`) && location.endsWith(".md")))).toBe(true)
        expect(location).not.toContain("..")
        expect(new URL(location).host).toBe("github.com")
      }
    }
  })

  test("hostname casing and an explicit default port select the same slug", async () => {
    const { response } = await run(new Request("https://FLOW.Smithers.SH:443/"), ENV)
    expect(response.headers.get("location")).toBe(DOCS_REDIRECTS.get("flow")!)
  })
})

describe("every other hostname passes through unchanged", () => {
  test("non-slug hosts, look-alikes and deeper names reach their origin untouched", async () => {
    for (const url of ["https://smithers.sh/docs", "https://build.smithers.sh/cache", "https://status.smithers.sh/",
      "https://flow.smithers.sh.evil.example/", "https://evilflow.smithers.sh/", "https://x.flow.smithers.sh/",
      "https://unknown-docs-slug.smithers.sh/deep", "https://flow.smithers.sh./", "https://flow.example.com/"]) {
      const { response, seen } = await run(new Request(url, { method: "POST", body: "payload" }), ENV,
        () => new Response("origin", { status: 207 }))
      expect(response.status).toBe(207)
      expect(await response.text()).toBe("origin")
      expect(seen).toEqual([{ url, host: new URL(url).host }])
    }
  })

  test("a method, body and headers arrive at the origin as sent", async () => {
    let received: { method: string; body: string; cookie: string | null } | undefined
    const transport = transportFrom(async (input) => {
      const request = input as Request
      received = { method: request.method, body: await request.text(), cookie: request.headers.get("cookie") }
      return new Response(null, { status: 204 })
    })
    const response = await Effect.runPromise(handleDocsRedirect(
      new Request("https://status.smithers.sh/api", { method: "PUT", body: "x=1", headers: { cookie: "a=b" } }), ENV
    ).pipe(Effect.provide(Layer.succeed(Transport, transport))))
    expect(response.status).toBe(204)
    expect(received).toEqual({ method: "PUT", body: "x=1", cookie: "a=b" })
  })

  test("an unreachable origin is a 502, not a redirect, and one log line that names the host and the failure", async () => {
    const transport = transportFrom(() => Promise.reject(new TypeError("connect refused by 10.0.0.7 for token=private")))
    const { response, lines } = await logged(() =>
      Effect.runPromise(handleDocsRedirect(new Request("https://status.smithers.sh/private?token=private"), ENV)
        .pipe(Effect.provide(Layer.succeed(Transport, transport)))))
    expect(response.status).toBe(502)
    expect(lines).toEqual([
      { event: "docs_redirect.outage", code: "origin_unreachable", host: "status.smithers.sh", failure: "TypeError" }
    ])
  })
})

describe("the map, the routes and the package list agree", () => {
  const config = Effect.runSync(deployment.pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ DOCS_REDIRECT_ZONE: "smithers.sh" })))))

  // .smithers/flows/docs-sync/package-docs-redirect.test.mjs holds docsRedirectMap.ts to a fresh generation:
  // its target declares every docs file the map is built from.
  test("the Worker claims exactly the retired docs-site hostnames: no wildcard, no other host", () => {
    expect(config.name).toBe("smithers-docs-redirect")
    expect(config.main).toBe("src/worker.ts")
    expect(config.routes).toEqual(legacySites.map(([slug]) => ({ pattern: `${slug}.smithers.sh/*`, zoneName: "smithers.sh" })))
    expect([...DOCS_REDIRECTS.keys()]).toEqual(legacySites.map(([slug]) => slug))
    expect(config.env).toEqual({ DOCS_REDIRECT_ZONE: "smithers.sh" })
  })

  test("a configured zone serves the retired sites and passes other zones through", async () => {
    const env = { DOCS_REDIRECT_ZONE: "example.org" }
    const match = await run(new Request("https://flow.example.org/"), env)
    expect(match.response.headers.get("location")).toBe(DOCS_REDIRECTS.get("flow")!)
    const other = await run(new Request("https://flow.smithers.sh/"), env)
    expect(other.seen.map(call => call.host)).toEqual(["flow.smithers.sh"])
  })

  test("the config names the zone, never a hosted account's zone ID", () => {
    const source = readFileSync(fileURLToPath(new URL("./deploymentConfig.ts", import.meta.url)), "utf8")
    expect(source).not.toMatch(/zone_id|\b[0-9a-f]{32}\b/)
  })

  test("no route names a hostname that serves something other than a docs site", () => {
    // Inventoried 2026-10-06 (README.md); each answers for another service.
    const others = ["smithers.sh", "www", "canary", "api", "aomi", "backend.aomi", "automate", "baml-unplugin-pr", "billing",
      "bug", "bugs", "build", "capabilities-and-segments", "chat", "code", "connectors", "cron", "cron-schedules", "ddd",
      "deck", "docs-next", "download", "eliza", "ferric", "hermes", "identity", "init", "kimibenchmarks", "monitor",
      "openclaw", "plugins", "reco", "self-healing", "signal", "status", "storybook", "sync", "technical-deck",
      "telegram", "ui", "ui-preview", "webhooks", "patterns", "build-cli", "targets"]
    const hosts = config.routes.map(route => route.pattern.replace(/\/\*$/, ""))
    for (const other of others) expect(hosts).not.toContain(other === "smithers.sh" ? other : `${other}.smithers.sh`)
  })

  test("the hostname picks the site, the path only a page of it", () => {
    expect(locationFor(new URL("https://flow.smithers.sh/anything"))).toBe(DOCS_REDIRECTS.get("flow")!)
    expect(locationFor(new URL("https://flow.smithers.sh/quickstart/"))).toBe(DOCS_PAGES.get("flow")!.get("/quickstart/")!)
    for (const host of ["build.smithers.sh", "nope.smithers.sh", "a.b.smithers.sh", "x.flow.smithers.sh", "smithers.sh"]) {
      expect(locationFor(new URL(`https://${host}/quickstart/`))).toBeUndefined()
    }
  })
})

test("the Flows service handles the canvas, assets and MCP while keeping library docs and other hosts", async () => {
  const env = { FLOWS_STUDIO: { fetch: async (request: Request) => new Response(request.url) } }
  for (const path of ["/?pattern=build", "/studio.mjs", "/agent-marks.txt", "/fonts/Geist.woff2", "/mcp", "/api/sessions/1/ws"]) {
    const url = "https://flows.smithers.sh" + path
    expect(await (await run(new Request(url), env)).response.text()).toBe(url)
  }
  for (const url of ["https://flows.smithers.sh/quickstart/", "https://flows.smithers.sh/other.txt", "https://engine.smithers.sh/"]) {
    const { response } = await run(new Request(url), env)
    expect(response.status).toBe(301)
    expect(response.headers.get("location")).toStartWith(REPO)
  }
})

test("an unavailable Flows service is a 503 and one log line without the request's path, query or the failure's message", async () => {
  const env = { FLOWS_STUDIO: { fetch: async () => { throw new RangeError("session 4f2a is gone") } } }
  const { response, lines } = await logged(async () =>
    (await run(new Request("https://flows.smithers.sh/api/sessions/4f2a/ws?key=private"), env)).response)
  expect(response.status).toBe(503)
  expect(await response.text()).toBe("Flows unavailable")
  expect(lines).toEqual([
    { event: "docs_redirect.outage", code: "flows_unavailable", host: "flows.smithers.sh", failure: "RangeError" }
  ])
})

test("Flows forwards a Cloud run POST with its body intact", async () => {
  const url = "https://flows.smithers.sh/api/sessions/cloud/run"
  const body = JSON.stringify({ workspace: "cloud-session", id: "simple-workflow", input: "Ada" })
  const request = new Request(url, { method: "POST", body, headers: { origin: new URL(url).origin } })
  const { response, seen } = await run(request, {
    FLOWS_STUDIO: { fetch: async incoming => new Response(await incoming.text(), {
      headers: { "x-received-method": incoming.method, "x-received-url": incoming.url }
    }) }
  })
  expect(seen).toEqual([])
  expect(response.headers.get("x-received-method")).toBe("POST")
  expect(response.headers.get("x-received-url")).toBe(url)
  expect(await response.text()).toBe(body)
})

describe("Smithers Agent", () => {
  test("serves only the product paths on the configured agent host", async () => {
    for (const [path, contentType] of [
      ["/", "text/html"], ["/index.html", "text/html"], ["/agent.svg", "image/svg+xml"],
      ["/agent.css", "text/css"], ["/agent.mjs", "text/javascript"], ["/llms.txt", "text/plain"],
      ["/apple-touch-icon.png", "image/png"], ["/fonts/Geist.woff2", "font/woff2"],
      ["/fonts/GeistMono.woff2", "font/woff2"], ["/fonts/OFL.txt", "text/plain"],
      ["/import.test.mjs", "text/javascript"]
    ] as const) {
      const url = "https://agent.example.org" + path + "?test=NEVER_REFLECT"
      const env = { DOCS_REDIRECT_ZONE: "example.org" }
      const { response, seen } = await run(new Request(url), env)
      expect(seen).toEqual([])
      expect(response.status).toBe(200)
      expect(response.headers.get("content-type")).toStartWith(contentType)
      expect(response.headers.get("content-security-policy")).toContain("default-src 'none'")
      expect(response.headers.get("content-security-policy")).toContain("script-src 'self'")
      expect(response.headers.get("content-security-policy")).toContain("font-src 'self'")
      expect(response.headers.get("cache-control")?.split(", ")).toContain("no-transform")
      expect(await response.text()).not.toContain("NEVER_REFLECT")
      const { response: head } = await run(new Request(url, { method: "HEAD" }), env)
      expect(head.status).toBe(200)
      expect(await head.text()).toBe("")
    }
    const { response } = await run(new Request("https://agent.smithers.sh/", { method: "POST" }), ENV)
    expect(response.status).toBe(405)
    expect(response.headers.get("allow")).toBe("GET, HEAD")
    expect(await locationOf("https://agent.smithers.sh/quickstart/")).toBe(DOCS_PAGES.get("agent")!.get("/quickstart/")!)
    expect(await locationOf("https://agent.smithers.sh/unknown")).toBe(DOCS_REDIRECTS.get("agent")!)
    expect(await locationOf("https://flow.smithers.sh/agent.mjs")).toBe(DOCS_REDIRECTS.get("flow")!)
  })
})
