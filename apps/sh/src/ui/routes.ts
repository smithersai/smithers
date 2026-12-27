import { hasProfilePath } from "../protocol/RepositoryViews.ts"
import { Route } from "@effect/ui"
import { Schema } from "effect"
import { canonicalSlug, isPublicOwner, isRepositoryOwnerRoute } from "../protocol/Repository.ts"

/**
 * Valid GitHub org/owner segment — explicitly excludes server-handled top-level prefixes
 * (`/api/*`, `/auth/*`, `/docs*`, `/assets/*`) so `@effect/ui`'s `BrowserRouter` never
 * intercepts clicks to server routes like `/api/auth/sign-in`, `/auth/logout`, or `/docs`.
 */
const RepoOrg = Schema.String.check(
  Schema.makeFilter(isRepositoryOwnerRoute, {
    title: "RepoOrg",
    description: "GitHub organization or owner name (excluding reserved server prefixes)",
  }),
)

// Reserved owner names need a route that cannot be intercepted as a site or API endpoint.
const ReservedOwner = Schema.String.check(Schema.makeFilter(
  owner => !isRepositoryOwnerRoute(owner) && canonicalSlug(owner, "repo") !== undefined,
))

export const AppRoute = Route.union({
  Landing: Route.make("/"),
  Host: Route.make("/host"),
  App: Route.make("/app"),
  Owner: Route.make("/:owner", { params: { owner: Schema.String.check(Schema.makeFilter(hasProfilePath)) } }),
  ReservedProfile: Route.make("/app/owners/:owner", {
    params: { owner: Schema.String.check(Schema.makeFilter(owner => isPublicOwner(owner) && !hasProfilePath(owner))) },
  }),
  AppSandbox: Route.make("/app/:sandboxId", { params: { sandboxId: Schema.String } }),
  ReservedRepo: Route.make("/app/repos/:org/:repo", { params: { org: ReservedOwner, repo: Schema.String } }),
  ReservedRepoSandbox: Route.make("/app/repos/:org/:repo/:sandboxId", {
    params: { org: ReservedOwner, repo: Schema.String, sandboxId: Schema.String },
  }),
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

export const isProfileRoute = (route: AppRoute): route is Extract<AppRoute, { _tag: "Owner" | "ReservedProfile" }> =>
  route._tag === "Owner" || route._tag === "ReservedProfile"

export const isRepositorySandboxRoute = (route: AppRoute): route is Extract<AppRoute, { _tag: "RepoSandbox" | "ReservedRepoSandbox" }> =>
  route._tag === "RepoSandbox" || route._tag === "ReservedRepoSandbox"

export const isRepositoryRoute = (route: AppRoute): route is Extract<AppRoute, { _tag: "Repo" | "ReservedRepo" | "RepoSandbox" | "ReservedRepoSandbox" }> =>
  route._tag === "Repo" || route._tag === "ReservedRepo" || isRepositorySandboxRoute(route)

export const repositoryRoute = (org: string, repo: string, sandboxId?: string) => {
  if (sandboxId === undefined) return isRepositoryOwnerRoute(org)
    ? AppRoute.Repo({ params: { org, repo } }) : AppRoute.ReservedRepo({ params: { org, repo } })
  return isRepositoryOwnerRoute(org)
    ? AppRoute.RepoSandbox({ params: { org, repo, sandboxId } }) : AppRoute.ReservedRepoSandbox({ params: { org, repo, sandboxId } })
}
