import { describe, expect, test } from "bun:test"
import { githubFilesUrl, githubRepository } from "../../src/github/githubRepository.ts"

describe("githubRepository", () => {
  test.each([
    ["https://github.com/acme/widgets.git", "acme/widgets"],
    ["https://github.com/acme/widgets", "acme/widgets"],
    ["https://github.com/acme/widgets/", "acme/widgets"],
    ["git@github.com:acme/widgets.git", "acme/widgets"],
    ["ssh://git@github.com/acme/widgets.git", "acme/widgets"],
    ["ssh://git@github.com:22/acme/widgets.git", "acme/widgets"],
    ["git://github.com/acme/widgets.js.git", "acme/widgets.js"]
  ])("reads %s", (url, repository) => expect(githubRepository(url)).toBe(repository))

  test("keeps no part of a credential written into the remote", () => {
    expect(githubRepository("https://x-access-token:dummy-secret@github.com/acme/widgets.git")).toBe("acme/widgets")
  })

  test.each([
    "https://gitlab.com/acme/widgets.git",
    "https://github.com.evil.example/acme/widgets",
    "https://evil.example/github.com/acme/widgets",
    "https://evil.example/?github.com/acme/widgets",
    "https://evil.example?@github.com/acme/widgets",
    "https://evil.example#@github.com/acme/widgets",
    "git@evil.example:github.com/acme/widgets",
    "https://github.com/acme/widgets/extra",
    "https://github.com/../widgets",
    "/srv/git/github.com/acme/widgets",
    "javascript:alert(1)//github.com/acme/widgets",
    ""
  ])("names no repository for %s", (url) => expect(githubRepository(url)).toBe(""))

  test("a files address needs both a repository and a commit", () => {
    expect(githubFilesUrl("acme/widgets", "abc")).toBe("https://github.com/acme/widgets/blob/abc")
    expect(githubFilesUrl("", "abc")).toBe("")
    expect(githubFilesUrl("acme/widgets", "")).toBe("")
  })
})
