import { type BrowserContext, expect, type Route, test } from "@playwright/test"

/**
 * "No visible bearer credential on /app" smoke. It runs unchanged against a local build and
 * against the hosted site, and touches no real account in either:
 *
 * - The browser context is fresh: no storage state, no cookies, no profile.
 * - Every `/api/*` and `/auth/*` request is answered here with synthetic data, so the server
 *   never sees a sign-in, a mint or a token. WebSockets are answered here too.
 * - Only GETs for the site's own static files reach the network. Anything else is refused.
 * - Verdicts are booleans computed inside the page. The context is closed before any assertion,
 *   so a failure has no page to capture.
 */

/** Credential-shaped so the checks are real, and plainly not a credential. */
const b64u = (text: string): string => Buffer.from(text).toString("base64url")
const SYNTHETIC_TOKEN = `${b64u(
  JSON.stringify({ synthetic: true, id: "synthetic:1", login: "synthetic-smoke-user", exp: 0 }),
)}.${b64u("synthetic-signature-valid-nowhere")}`

const ALLOWED_ORIGIN = /^(https:\/\/smithers\.sh|http:\/\/(127\.0\.0\.1|localhost)(:\d+)?)$/

const user = { id: "synthetic:1", login: "synthetic-smoke-user", avatarUrl: "", role: "user" }
const quota = {
  activeSandboxes: 1,
  maxSandboxes: 2,
  forksToday: 0,
  maxForksPerDay: 5,
  computeMinutesToday: 0,
  maxComputeMinutesPerDay: 120,
  unlimited: false,
}
const sandbox = {
  id: "sb-synthetic",
  kind: "empty",
  repo: null,
  branch: "synthetic",
  isMain: false,
  parentSandboxId: null,
  ownerId: user.id,
  ownerLogin: user.login,
  status: "ready",
  headCommit: null,
  commits: [],
  lease: { driver: null, viewers: [], acquiredAt: null },
  createdAt: 0,
  updatedAt: 0,
}

interface Traffic {
  /** Requests that were neither a static GET nor a synthetic answer. Must stay empty. */
  readonly refused: Array<string>
}

const syntheticSite = async (
  context: BrowserContext,
  origin: string,
  signedIn: boolean,
): Promise<Traffic> => {
  const traffic: Traffic = { refused: [] }
  const json = (route: Route, body: unknown, status = 200) =>
    route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) })

  await context.routeWebSocket(/.*/, () => {
    // Answered here and never connected to a server.
  })
  await context.route("**/*", async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const method = request.method()
    const refuse = () => {
      traffic.refused.push(`${method} ${url.origin === origin ? url.pathname : "other-origin"}`)
      return route.abort()
    }
    if (url.origin !== origin) return refuse()
    const path = url.pathname
    if (!path.startsWith("/api/") && !path.startsWith("/auth/")) {
      return method === "GET" ? route.continue() : refuse()
    }
    if (path === "/api/session" && method === "GET") {
      return json(route, {
        authenticated: signedIn,
        user: signedIn ? user : null,
        quota: signedIn ? quota : null,
        authMode: "github",
      })
    }
    if (!signedIn) return refuse()
    if (path === "/api/sandboxes/open" && method === "POST") {
      return json(route, { sandbox, quota }, 201)
    }
    if (path === "/api/sandboxes" && method === "GET") {
      return json(route, { sandboxes: [sandbox], quota })
    }
    if (path === "/api/tokens" && method === "POST") {
      // The shape the server returns today, credential inside the example included.
      return json(route, {
        token: SYNTHETIC_TOKEN,
        user,
        mcpUrl: `${origin}/api/mcp`,
        cliAttachExample: `smithers-sh attach --url ${origin} --token ${SYNTHETIC_TOKEN}`,
      })
    }
    return refuse()
  })

  // A clipboard that lives in the page: nothing reaches the machine's clipboard.
  await context.addInitScript(() => {
    const state = { copied: [] as Array<string>, refuse: false }
    Object.assign(window, { __syntheticClipboard: state })
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          if (state.refuse) throw new Error("synthetic clipboard refusal")
          state.copied.push(text)
        },
      },
    })
  })
  return traffic
}

/** What the page shows, as booleans. Runs inside the page; no page text leaves it. */
const pageFacts = (token: string) => {
  const shaped =
    /sh1\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}|eyJ[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/
  const fields = [...document.querySelectorAll("input, textarea")].map(
    (el) => (el as HTMLInputElement).value,
  )
  const shown = [document.documentElement.outerHTML, document.body.innerText, ...fields]
  const clipboard = (
    window as unknown as { __syntheticClipboard: { copied: Array<string>; refuse: boolean } }
  ).__syntheticClipboard
  const box = document.querySelector(".sh-mcp-box")?.textContent ?? ""
  const origin = window.location.origin
  return {
    tokenShown: shown.some((text) => text.includes(token)),
    credentialShapedShown: shown.some((text) => shaped.test(text)),
    boxNamesMcpUrl: box.includes(`${origin}/api/mcp`),
    boxNamesCommand: box.includes(`smithers-sh attach --url ${origin}`),
    copiedToken: clipboard.copied[0] === token,
    copiedCommand:
      clipboard.copied[1] === `SMITHERS_TOKEN=${token} smithers-sh attach --url ${origin}`,
    copies: clipboard.copied.length,
    copyFailureShown: document.body.innerText.includes("Copy failed."),
    signInShown: document.body.innerText.includes("Sign in with GitHub"),
    pairingButtonShown: [...document.querySelectorAll("button")].some(
      (b) => b.textContent === "MCP / CLI",
    ),
  }
}

test.describe("No visible bearer credential on /app (synthetic session only)", () => {
  test("the served bundle no longer renders a bearer credential", async ({ playwright, baseURL }) => {
    expect(ALLOWED_ORIGIN.test(new URL(baseURL!).origin), "smoke origin is allowed").toBe(true)
    const anonymous = await playwright.request.newContext({ baseURL: baseURL! })
    const html = await (await anonymous.get("/app")).text()
    const bundlePath = html.match(/\/assets\/index-[A-Za-z0-9_-]+\.js/)?.[0]
    const bundle = bundlePath ? await (await anonymous.get(bundlePath)).text() : ""
    await anonymous.dispose()

    expect(bundle.length > 0, "bundle found").toBe(true)
    expect(bundle.includes("Bearer: "), "bundle renders a `Bearer: <token>` line").toBe(false)
    expect(bundle.includes("Copy token"), "bundle has the copy control").toBe(true)
  })

  test("signed out: /app shows the sign-in gate and no credential", async ({ browser, baseURL }) => {
    const origin = new URL(baseURL!).origin
    expect(ALLOWED_ORIGIN.test(origin), "smoke origin is allowed").toBe(true)
    const context = await browser.newContext({ baseURL: origin, serviceWorkers: "block" })
    let step = "open"
    let failedAt: string | null = null
    let facts: ReturnType<typeof pageFacts> | null = null
    let refused: ReadonlyArray<string> = []
    try {
      const traffic = await syntheticSite(context, origin, false)
      const page = await context.newPage()
      await page.goto("/app")
      step = "sign-in gate"
      await page.locator(".sh-auth-gate a.sh-btn.primary").waitFor({ timeout: 15_000 })
      facts = await page.evaluate(pageFacts, SYNTHETIC_TOKEN)
      refused = traffic.refused
    } catch {
      failedAt = step
    } finally {
      await context.close()
    }
    expect(failedAt, "step that did not complete").toBeNull()
    expect(facts).toMatchObject({
      signInShown: true,
      pairingButtonShown: false,
      credentialShapedShown: false,
      copies: 0,
    })
    expect(refused).toEqual([])
  })

  test("signed in: pairing shows where to connect, copies on request, never shows the credential", async ({
    browser,
    baseURL,
  }) => {
    const origin = new URL(baseURL!).origin
    expect(ALLOWED_ORIGIN.test(origin), "smoke origin is allowed").toBe(true)
    const context = await browser.newContext({ baseURL: origin, serviceWorkers: "block" })
    let step = "open"
    let failedAt: string | null = null
    let minted: ReturnType<typeof pageFacts> | null = null
    let copied: ReturnType<typeof pageFacts> | null = null
    let refusedCopy: ReturnType<typeof pageFacts> | null = null
    let consoleHasToken = false
    let refused: ReadonlyArray<string> = []
    try {
      const traffic = await syntheticSite(context, origin, true)
      const page = await context.newPage()
      page.on("console", (message) => {
        if (message.text().includes(SYNTHETIC_TOKEN)) consoleHasToken = true
      })
      await page.goto("/app")

      step = "MCP / CLI"
      await page.locator("button", { hasText: "MCP / CLI" }).click({ timeout: 15_000 })
      await page.locator(".sh-mcp-box").waitFor({ timeout: 10_000 })
      minted = await page.evaluate(pageFacts, SYNTHETIC_TOKEN)

      step = "Copy token"
      await page.locator("button", { hasText: "Copy token" }).click({ timeout: 5_000 })
      await page.locator("button", { hasText: "Copied token" }).waitFor({ timeout: 5_000 })
      step = "Copy command"
      await page.locator("button", { hasText: "Copy command" }).click({ timeout: 5_000 })
      await page.locator("button", { hasText: "Copied command" }).waitFor({ timeout: 5_000 })
      copied = await page.evaluate(pageFacts, SYNTHETIC_TOKEN)

      step = "refused copy"
      await page.evaluate(() => {
        ;(
          window as unknown as { __syntheticClipboard: { refuse: boolean } }
        ).__syntheticClipboard.refuse = true
      })
      await page.locator("button", { hasText: "Copy token" }).click({ timeout: 5_000 })
      await page.locator(".sh-error-banner").waitFor({ timeout: 5_000 })
      refusedCopy = await page.evaluate(pageFacts, SYNTHETIC_TOKEN)
      refused = traffic.refused
    } catch {
      failedAt = step
    } finally {
      await context.close()
    }

    expect(failedAt, "step that did not complete").toBeNull()
    const hidden = { tokenShown: false, credentialShapedShown: false }
    expect(minted).toMatchObject({ ...hidden, boxNamesMcpUrl: true, boxNamesCommand: true, copies: 0 })
    expect(copied).toMatchObject({ ...hidden, copiedToken: true, copiedCommand: true, copies: 2 })
    expect(refusedCopy).toMatchObject({ ...hidden, copyFailureShown: true, copies: 2 })
    expect(consoleHasToken, "credential in the browser console").toBe(false)
    expect(refused).toEqual([])
  })
})
