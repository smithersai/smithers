import { Route } from "@effect/ui"
import { Schema } from "effect"

const RESERVED_TOP_LEVEL = new Set([
  "api",
  "auth",
  "docs",
  "changelogs",
  "assets",
  "app",
  "sw.js",
  "favicon.ico",
])

/**
 * Valid GitHub org/owner segment — explicitly excludes server-handled top-level prefixes
 * (`/api/*`, `/auth/*`, `/docs*`, `/assets/*`) so `@effect/ui`'s `BrowserRouter` never
 * intercepts clicks to server routes like `/api/auth/sign-in`, `/auth/logout`, or `/docs`.
 */
const RepoOrg = Schema.String.check(
  Schema.makeFilter((s) => !RESERVED_TOP_LEVEL.has(s.toLowerCase()), {
    title: "RepoOrg",
    description: "GitHub organization or owner name (excluding reserved server prefixes)",
  }),
)

export const AppRoute = Route.union({
  Landing: Route.make("/"),
  App: Route.make("/app"),
  AppSandbox: Route.make("/app/:sandboxId", { params: { sandboxId: Schema.String } }),
  Repo: Route.make("/:org/:repo", {
    params: {
      org: RepoOrg,
      repo: Schema.String,
    },
  }),
  RepoSandbox: Route.make("/:org/:repo/:sandboxId", {
    params: {
      org: RepoOrg,
      repo: Schema.String,
      sandboxId: Schema.String,
    },
  }),
})

export type AppRoute = typeof AppRoute.Type
