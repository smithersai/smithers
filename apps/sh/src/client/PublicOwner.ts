import { Effect, Schema } from "effect"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import { canonicalSlug, isPublicOwner } from "../protocol/Repository.ts"

const Owner = Schema.Struct({
  login: Schema.String, name: Schema.NullOr(Schema.String), bio: Schema.NullOr(Schema.String),
  type: Schema.String, public_repos: Schema.Number,
})
const Repository = Schema.Struct({
  name: Schema.String, owner: Schema.Struct({ login: Schema.String }),
  private: Schema.Boolean, visibility: Schema.String, description: Schema.NullOr(Schema.String),
  language: Schema.NullOr(Schema.String), stargazers_count: Schema.Number, fork: Schema.Boolean,
})
export const PublicOwner = Schema.Struct({ owner: Owner, repositories: Schema.Array(Repository), page: Schema.Number })
export type PublicOwner = typeof PublicOwner.Type
export const pageSize = 30

/** Anonymous reads only. An account change in another tab cannot expand this view. */
export const loadPublicOwner = (login: string, page: number) => Effect.gen(function* () {
  if (!isPublicOwner(login) || !Number.isSafeInteger(page) || page < 1) return yield* Effect.fail("Invalid profile address.")
  const GitHub = yield* Effect.tryPromise({
    try: () => import("@smthrs/integrations/github/GitHubClient"),
    catch: () => "Could not load the GitHub client. Reload the page to retry.",
  })
  const client = yield* GitHub.make({ apiBaseUrl: "https://api.github.com" }, {})
  const path = "/users/" + login
  const owner = yield* client.request("GET", path, undefined, { schema: Owner })
  if (owner.login.toLowerCase() !== login.toLowerCase()) return yield* Effect.fail("GitHub returned a different owner.")
  const repos = yield* client.request("GET", path + "/repos", undefined, {
    schema: Schema.Array(Repository), query: { type: "owner", sort: "updated", per_page: pageSize, page },
  })
  const repositories = repos.filter(repo => !repo.private && repo.visibility === "public" &&
    repo.owner.login.toLowerCase() === login.toLowerCase() && canonicalSlug(owner.login, repo.name) === (login + "/" + repo.name).toLowerCase())
  return { owner, repositories, page }
}).pipe(
  Effect.provide(FetchHttpClient.layer),
  Effect.mapError(error => typeof error === "string" ? error
    : error.details?.status === 404 ? "This GitHub profile was not found."
    : error.details?.rateLimited || error.details?.status === 429 ? "GitHub’s public request limit was reached. Try again later."
    : "Could not load public repositories from GitHub. Check your connection and retry."),
  Effect.withSpan("profile.read.public"),
)
