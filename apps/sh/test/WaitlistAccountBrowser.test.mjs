import { fileURLToPath } from "node:url"
import { materialize } from "../../gui-assets/release.mjs"
import { chromium, expect as see } from "@playwright/test"
import { Effect, Layer, ManagedRuntime } from "effect"
import { FetchHttpClient, HttpEffect } from "effect/http"
import { SqlClient } from "effect/sql"
import { expect, test } from "vitest"
import { makeFetchHubClient } from "../src/client/HubClient.ts"
import { startLocalServer } from "../src/server/LocalServer.ts"

test.skipIf(process.env.SH_WAITLIST_ACCOUNT_TEST !== "1")("the person who pressed Request owns the stored receipt", async () => {
  const { cookie, signInHarness } = await import("../../mvp/worker/test/signIn.ts")
  const { boundFetch } = await import("../../mvp/src/device/identity.vibe")
  const { submitWaitlist, waitlistErrorMessage } = await import("../../mvp/src/features/waitlist/api.vibe")
  const Waitlist = await import("../../mvp/worker/waitlist/Waitlist.vibe")
  const TestDatabase = await import("../../mvp/db/TestDatabase.ts")
  const runtime = ManagedRuntime.make(TestDatabase.layer("sh_waitlist_account"))
  try {
    const auth = await signInHarness(runtime)
    const sql = await runtime.runPromise(SqlClient.SqlClient)
    const join = HttpEffect.toWebHandler(auth.signIn.guard(Waitlist.join).pipe(
      Effect.provide(auth.sessions), Effect.provideService(SqlClient.SqlClient, sql),
    ))
    let sessionUnavailable = false
    let joins = 0
    const server = await startLocalServer({
      host: "127.0.0.1", port: 0, publicApprovedRepositories: "", repositoryProvisioners: "",
      staticDir: await materialize("terminal", fileURLToPath(new URL("..", import.meta.url))),
      auth: { chatApi: { fetch: async input => {
        const request = new Request(input)
        const path = new URL(request.url).pathname
        if (Waitlist.handles(path)) {
          joins++
          return join(request)
        }
        if (sessionUnavailable && path === "/api/auth/session") return new Response(null, { status: 503 })
        if (path === "/api/auth/session") return auth.fetch(path, { headers: request.headers })
        throw new Error("Unexpected test upstream route")
      } } },
    })
    try {
      const browser = await chromium.launch()
      try {
        const { cookies } = await auth.signInAs()
        const session = await auth.session(cookies)
        expect(session.signedIn).toBe(true)
        const context = await browser.newContext({ baseURL: server.url })
        await context.addCookies(Object.entries(cookies).map(([name, value]) => ({ name, value, url: server.url })))
        const page = await context.newPage()
        const showRepo = async (viewer = session) => {
          const loaded = page.waitForResponse(response => new URL(response.url()).pathname === "/api/session")
          await page.goto("/example/profile")
          expect((await (await loaded).json()).user.login).toBe(viewer.login)
        }
        const submit = async () => {
          const response = page.waitForResponse(res => new URL(res.url()).pathname === "/api/waitlist/join")
          await page.getByRole("button", { name: "Request to add repo", exact: true }).click()
          return response
        }
        sessionUnavailable = true
        const unavailable = page.waitForResponse(response => new URL(response.url()).pathname === "/api/session")
        await page.goto("/example/profile")
        expect((await unavailable).status()).toBe(503)
        await page.getByRole("button", { name: "Request to add repo", exact: true }).click()
        await see(page.getByRole("alert")).toHaveText("Check your account before requesting.")
        expect(joins).toBe(0)
        expect(await runtime.runPromise(sql`SELECT position FROM waitlist_entries`)).toEqual([])
        sessionUnavailable = false
        // A cached client may still submit its session cookie without the device-person header.
        const unbound = await context.request.post("/api/waitlist/join", { data: { repoUrl: "https://github.com/example/profile" } })
        expect(unbound.status()).toBe(401)
        expect(await unbound.json()).toEqual({ error: "authentication" })
        expect(await runtime.runPromise(sql`SELECT position FROM waitlist_entries`)).toEqual([])
        const recovered = page.waitForResponse(res => new URL(res.url()).pathname === "/api/session")
        await page.getByRole("button", { name: "Check account", exact: true }).click()
        expect((await (await recovered).json()).user.personId).toBe(session.personId)
        const first = await submit()
        expect(first.status()).toBe(200)
        const { position } = await first.json()
        await see(page.getByRole("status")).toHaveText(`Requested · #${position}`)
        const client = makeFetchHubClient({
          baseUrl: server.url,
          fetchImpl: (input, init) => {
            const headers = new Headers(init?.headers)
            if (init?.credentials !== "omit") headers.set("cookie", cookie(cookies))
            return fetch(input, { ...init, headers })
          },
        })
        const compatible = await runtime.runPromise(client.requestRepository("https://github.com/example/profile"))
        expect(compatible.position).toBe(position)
        const rows = () => runtime.runPromise(sql`SELECT position, requester FROM waitlist_entries ORDER BY position`)
        expect(await rows()).toEqual([{ position: BigInt(position), requester: `person:${session.personId}` }])
        await showRepo()
        expect((await (await submit()).json()).position).toBe(position)
        await showRepo()
        await context.clearCookies()
        expect((await submit()).status()).toBe(401)
        await see(page.getByRole("alert")).toHaveText("Check your account before requesting.")
        const firstRow = { position: BigInt(position), requester: `person:${session.personId}` }
        expect(await rows()).toEqual([firstRow])

        await context.addCookies(Object.entries(cookies).map(([name, value]) => ({ name, value, url: server.url })))
        await showRepo()
        auth.github.person = { id: 900002, login: "bob" }
        const other = await auth.signInAs()
        const otherSession = await auth.session(other.cookies)
        expect(otherSession.personId).not.toBe(session.personId)
        await context.addCookies(Object.entries(other.cookies).map(([name, value]) => ({ name, value, url: server.url })))
        expect((await submit()).status()).toBe(401)
        expect(await rows()).toEqual([firstRow])
        await showRepo(otherSession)
        const second = await submit()
        expect(second.status()).toBe(200)
        const secondPosition = (await second.json()).position
        expect(secondPosition).not.toBe(position)
        const signedInRows = [firstRow, { position: BigInt(secondPosition), requester: `person:${otherSession.personId}` }]
        expect(await rows()).toEqual(signedInRows)

        // Use the workbench's device-bound transport. Change only the browser's cookie.
        let workbenchCookie = cookie(other.cookies)
        const workbenchFetch = boundFetch(async (input, init) => {
          const request = new Request(input, init)
          request.headers.set("cookie", workbenchCookie)
          return fetch(request)
        }, { origin: new URL(server.url).origin, principal: () => otherSession.personId })
        const workbenchTransport = FetchHttpClient.layer.pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, workbenchFetch)))
        const workbenchJoin = submitWaitlist({ origin: server.url, repoUrl: "https://github.com/example/profile" }).pipe(
          Effect.provide(workbenchTransport),
        )
        const beforeWorkbench = joins
        expect((await runtime.runPromise(workbenchJoin)).position).toBe(secondPosition)
        expect(joins).toBe(beforeWorkbench + 1)
        expect(await rows()).toEqual(signedInRows)
        workbenchCookie = "smithers_session=expired"
        const rejection = await runtime.runPromise(Effect.flip(workbenchJoin))
        expect(joins).toBe(beforeWorkbench + 2)
        expect(rejection.status).toBe(401)
        expect(waitlistErrorMessage(rejection)).toBe("Sign in again to request repository hosting.")
        expect(await rows()).toEqual(signedInRows)

        await context.clearCookies()
        await context.addCookies([{ name: "smithers_session", value: "expired", url: server.url }])
        const signedOut = page.waitForResponse(res => new URL(res.url()).pathname === "/api/session")
        await page.goto("/example/profile")
        expect((await (await signedOut).json()).authenticated).toBe(false)
        const anonymous = await submit()
        expect(anonymous.status()).toBe(200)
        const anonymousPosition = (await anonymous.json()).position
        expect(await rows()).toEqual([...signedInRows, { position: BigInt(anonymousPosition), requester: "anonymous" }])
        expect(await (await page.request.get("/api/repos/example/profile/admission")).json()).toEqual({ approved: false })
      } finally { await browser.close() }
    } finally { await server.close() }
  } finally { await runtime.dispose() }
}, 90_000)
