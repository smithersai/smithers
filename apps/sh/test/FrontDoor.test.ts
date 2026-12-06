import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Effect } from "effect"
import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { App, AppMessage, CheckRepositoryAdmission, LoadSession } from "../src/ui/App.ts"
import { ADMISSION_REASON, LOCAL_NO_LIMIT } from "../src/ui/GateView.ts"
import { CI_URL, FLOWS_GUIDE_URL, HOSTED_ENVELOPE, LANDING_EYEBROW, LANDING_THESIS, LANDING_TITLE, PATTERNS_URL } from "../src/ui/LandingView.ts"
import { AppRoute } from "../src/ui/routes.ts"

const indexHtml = readFileSync(new URL("../index.html", import.meta.url), "utf8")
/** Matches text that contains `text` anywhere. */
const containing = (text: string) => new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
const signedOut = { authenticated: false, authMode: "github" as const, quota: null, user: null }

describe("index.html for crawlers and link previews", () => {
  it("carries the 1.0 title, description and cards", () => {
    expect(indexHtml).toContain(`<title>${LANDING_TITLE}</title>`)
    for (const tag of ['name="description"', 'property="og:description"', 'name="twitter:description"']) {
      expect(indexHtml).toContain(`<meta ${tag} content="${LANDING_THESIS}" />`)
    }
    for (const tag of ['property="og:title"', 'name="twitter:title"']) {
      expect(indexHtml).toContain(`<meta ${tag} content="${LANDING_TITLE}" />`)
    }
    expect(indexHtml).not.toContain("Automate maintaining your codebase")
  })

  it("renders the landing copy inside #root before any script runs", () => {
    const root = indexHtml.slice(indexHtml.indexOf('<div id="root">'), indexHtml.indexOf("<script"))
    for (const text of [LANDING_EYEBROW, LANDING_THESIS, HOSTED_ENVELOPE, "effect@4.1.1", "bunx smithers-ci --commits 5", "2 of 2 steps ran"]) {
      expect(root).toContain(text)
    }
    for (const href of ["/docs", "/app", CI_URL, PATTERNS_URL, FLOWS_GUIDE_URL]) expect(root).toContain(`href="${href}"`)
    expect(root).not.toContain('href="/smithersai/smithers"')
  })
})

describe("landing page", () => {
  it("shows the thesis, both quickstarts and the labelled hosted preview without signing in", () => {
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(App, { route: AppRoute.Landing() })
      const quickstart = HtmlLocator.role("region", { name: "Quickstart" })
      scene
        .resolve(LoadSession, AppMessage.SessionLoaded({ info: signedOut }))
        .expect(HtmlLocator.role("heading", { name: "Smithers" })).toExist()
        .expect(HtmlLocator.role("main")).toHaveText(containing(LANDING_EYEBROW))
        .expect(HtmlLocator.role("main")).toHaveText(containing(LANDING_THESIS))
        .expect(quickstart).toHaveText(containing("effect@4.1.1"))
        .expect(quickstart).toHaveText(containing("node fix.ts --plan"))
        .expect(quickstart).toHaveText(containing("2 of 2 steps ran"))
        .expect(quickstart).toHaveText(containing("bunx smithers-ci --commits 5"))
        .expect(HtmlLocator.role("link", { name: "Change a flow and keep the work →" })).toHaveAttribute("href", FLOWS_GUIDE_URL)
        .expect(HtmlLocator.role("region", { name: "Hosted Sandbox Preview" })).toHaveText(containing(HOSTED_ENVELOPE))
        .expect(HtmlLocator.role("region", { name: "Hosted Sandbox Preview" })).toHaveText(containing("Sign in with GitHub"))
        .expect(HtmlLocator.role("link", { name: "Open a sandbox" })).toHaveAttribute("href", "/app")
        .expect(HtmlLocator.role("link", { name: "Read the docs" })).toHaveAttribute("href", "/docs")
        .expect(HtmlLocator.role("link", { name: "Smithers CI" })).toHaveAttribute("href", CI_URL)
        .expect(HtmlLocator.role("link", { name: "Patterns" })).toHaveCount(2)
        .expect(HtmlLocator.role("link", { name: "Explore live repo" })).toBeAbsent()
        .expect(HtmlLocator.role("link", { name: "Get started for free" })).toBeAbsent()
        .expectNone()
    }).pipe(Effect.scoped, Effect.runSync)
  })

  it("drops the sign-in link and badge for a signed-in person", () => {
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(App, { route: AppRoute.Landing() })
      scene
        .resolve(LoadSession, AppMessage.SessionLoaded({
          info: { ...signedOut, authenticated: true, user: { id: "gh:1", login: "ada", role: "user", avatarUrl: "" } },
        }))
        .expect(HtmlLocator.role("link", { name: "Open a sandbox" })).toHaveAttribute("href", "/app")
        .expect(HtmlLocator.role("link", { name: "Sign in with GitHub" })).toBeAbsent()
        .expect(HtmlLocator.role("region", { name: "Hosted Sandbox Preview" })).toHaveText(/^(?!.*Sign in with GitHub)/s)
    }).pipe(Effect.scoped, Effect.runSync)
  })
})

describe("dead-end screens", () => {
  it("explains admission on an unadded repository and keeps the request and local paths", () => {
    Effect.gen(function* () {
      const route = AppRoute.Repo({ params: { org: "pallets", repo: "click" } })
      const scene = yield* HtmlScene.make(App, { route })
      scene
        .resolve(LoadSession, AppMessage.SessionLoaded({ info: signedOut }))
        .resolve(CheckRepositoryAdmission, AppMessage.AdmissionLoaded({ routeVersion: 0, approved: false }))
        .expect(HtmlLocator.role("heading", { name: "pallets/click" })).toHaveText("pallets/click")
        .expect(HtmlLocator.role("main")).toHaveText(containing(ADMISSION_REASON))
        .expect(HtmlLocator.role("button", { name: "Request to add repo" })).toHaveText("Request to add repo")
        .expect(HtmlLocator.role("navigation", { name: "Run locally" })).toHaveText(containing(LOCAL_NO_LIMIT))
        .expect(HtmlLocator.role("link", { name: "smithers-ci" })).toHaveAttribute("href", CI_URL)
        .expect(HtmlLocator.role("link", { name: "Docs" })).toHaveAttribute("href", "/docs")
        .expect(HtmlLocator.role("link", { name: "Smithers" })).toHaveAttribute("href", "/")
    }).pipe(Effect.scoped, Effect.runSync)
  })

  it("labels the signed-out sandbox screen and keeps sign-in first", () => {
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(App, { route: AppRoute.App() })
      scene
        .resolve(LoadSession, AppMessage.SessionLoaded({ info: signedOut }))
        .expect(HtmlLocator.role("heading", { name: "Terminal sandbox" })).toHaveText("Terminal sandbox")
        .expect(HtmlLocator.role("main")).toHaveText(containing("Hosted Sandbox Preview"))
        .expect(HtmlLocator.role("main")).toHaveText(containing("Sign in with GitHub to open a terminal sandbox."))
        .expect(HtmlLocator.role("link", { name: "Sign in with GitHub" })).toHaveAttribute("href", "/api/auth/sign-in?return=%2Fapp")
        .expect(HtmlLocator.role("link", { name: "Durable flows" })).toHaveAttribute("href", FLOWS_GUIDE_URL)
    }).pipe(Effect.scoped, Effect.runSync)
  })
})
