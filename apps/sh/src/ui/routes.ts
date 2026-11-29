import { Route } from "@effect/ui"
import { Schema } from "effect"

export const AppRoute = Route.union({
  Landing: Route.make("/"),
  App: Route.make("/app"),
  Repo: Route.make("/:org/:repo", {
    params: {
      org: Schema.String,
      repo: Schema.String,
    },
  }),
  RepoSandbox: Route.make("/:org/:repo/:sandboxId", {
    params: {
      org: Schema.String,
      repo: Schema.String,
      sandboxId: Schema.String,
    },
  }),
  NotFound: Route.make("/*"),
})

export type AppRoute = typeof AppRoute.Type
