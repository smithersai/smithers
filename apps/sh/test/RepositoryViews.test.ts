// Load the real integration before the first test starts its request deadline.
import "@smthrs/integrations/github/GitHubClient"
import { Effect, Option } from "effect"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import { describe, expect, it } from "vitest"
import { loadPublicOwner } from "../src/client/PublicOwner.ts"
import { profilePath, recordings, repositoryViews } from "../src/protocol/RepositoryViews.ts"
import { AppRoute } from "../src/ui/routes.ts"

describe("repository and owner links", () => {
  it("keeps the product and its generator on the same recording and dashboard", () => {
    for (const { owner, project, revision } of recordings) {
      const target = repositoryViews(owner.toUpperCase(), project)
      const generator = repositoryViews(owner, project + "-factory")
      expect(target?.code).toBe("https://github.com/" + owner + "/" + project)
      expect(target?.recording?.revision).toMatch(/^[0-9a-f]{40}$/)
      expect(generator?.recording?.revision).toBe(revision)
      expect(generator?.factory).toBe("https://factory.smithers.sh/" + project)
      expect(generator?.factory).toBe(target?.factory)
      expect(generator?.dashboard).toBe("https://factory.smithers.sh/" + owner + "/" + project + "/-/factory")
      expect(generator?.terminal).toBe("/" + owner + "/" + project + "-factory#terminal")
    }
    expect(repositoryViews("someone", "smithers")?.recording).toBeUndefined()
    expect(repositoryViews("api", "lib")?.terminal).toBe("/app/repos/api/lib#terminal")
    for (const name of ["..", "../app", "%2e", "repo; echo oops", "x#main"]) expect(repositoryViews("org", name)).toBeUndefined()
  })

  it("retains server and application routes, including reserved owner escapes", () => {
    expect(AppRoute.parse("/roninjin10")).toEqual(Option.some(AppRoute.Owner({ params: { owner: "roninjin10" } })))
    for (const owner of ["app", "host", "assets", "auth", "docs", "cloud", "pricing", "agents", "brand", "api", "ci"]) {
      expect(AppRoute.parse(profilePath(owner))).toEqual(Option.some(AppRoute.ReservedProfile({ params: { owner } })))
      expect(Option.getOrUndefined(AppRoute.parse("/" + owner))?._tag).not.toBe("Owner")
    }
    for (const path of ["/bad-", "/--example", "/bad.name", "/a%2Fb", "/" + "x".repeat(40)]) {
      expect(Option.isNone(AppRoute.parse(path))).toBe(true)
    }
  })

  it("refuses unrelated, private and malformed repositories even from a faulty public provider", async () => {
    const faulty: typeof fetch = async (input, init) => {
      const request = new Request(input, init)
      expect(request.headers.has("authorization")).toBe(false)
      const owner = { login: "Example", type: "User", name: null, bio: null, public_repos: 0 }
      const repo = { owner, name: "private", visibility: "public", private: true, description: null, fork: false, language: null, stargazers_count: 0 }
      return Response.json(request.url.includes("/repos?")
        ? [repo, { ...repo, private: false, visibility: "internal" }, { ...repo, private: false, owner: { login: "other" } },
            { ...repo, private: false, name: ".." }]
        : owner)
    }
    const profile = await Effect.runPromise(loadPublicOwner("example", 1).pipe(Effect.provideService(FetchHttpClient.Fetch, faulty)))
    expect(profile.repositories).toEqual([])
  })

  it.each([404, 429, 503])("shows actionable errors for GitHub %s without exposing provider bodies", async status => {
    const result = await Effect.runPromise(loadPublicOwner("example", 1).pipe(
      Effect.provideService(FetchHttpClient.Fetch, async () => Response.json({ message: "provider details" }, { status })),
      Effect.flip,
    ))
    expect(result).not.toContain("provider details")
    expect(result).toMatch(status === 404 ? /not found/ : status === 429 ? /limit/ : /retry/)
  })
})
