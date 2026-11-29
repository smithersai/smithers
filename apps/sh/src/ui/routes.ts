import { Route } from "@effect/ui"
import { Schema } from "effect"

export const AppRoute = Route.union({
  Home: Route.make("/"),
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
