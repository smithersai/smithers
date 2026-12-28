import { randomBytes } from "node:crypto"
import { join } from "node:path"
import { expect, test } from "vitest"
import { withGitServer } from "./gitServer.ts"

test("a real git clone then fetch negotiates gzip after 100 commits through a scoped proxy", () =>
  withGitServer({}, async ({ commit, exchanges, git, remote, root }) => {
    const guest = join(root, "guest")
    await commit(100)
    await git(root, "clone", "-q", remote, guest)
    expect(await git(guest, "rev-list", "--count", "HEAD")).toBe("100")
    const tip = await commit(1)
    await git(guest, "fetch", "origin")
    expect(await git(guest, "rev-parse", "origin/main")).toBe(tip)
    expect(await git(guest, "rev-list", "--count", "origin/main")).toBe("101")
    expect(exchanges.some((exchange) => exchange.encoding === "gzip")).toBe(true)
    expect(exchanges.every((exchange) => exchange.status === 200)).toBe(true)
  }))

test("a fetch whose negotiation git streams, after probing with a lone flush, goes through a scoped proxy", () =>
  withGitServer({}, async ({ commit, exchanges, git, remote, root }) => {
    const guest = join(root, "guest")
    await commit(5_000)
    await git(root, "clone", "-q", remote, guest)
    const tip = await commit(1)
    exchanges.length = 0
    // Git's smallest buffer, which this history passes. The default is 1 MiB, some 200,000 commits.
    await git(guest, "-c", "http.postBuffer=65520", "fetch", "-q", "origin")
    expect(await git(guest, "rev-parse", "origin/main")).toBe(tip)
    expect(exchanges.some((exchange) => exchange.chunked)).toBe(true)
    expect(exchanges.every((exchange) => exchange.status === 200)).toBe(true)
  }))

/** What a host that keeps the tips it advertised passes to the proxy. */
const keeping = () => {
  const servedTips: Array<string> = []
  return { servedTips, onAdvertise: (tip: string) => void servedTips.push(tip) }
}

test.each([true, false])("fetching one new commit downloads only that commit where the host keeps served tips: %s", (
  kept
) =>
  withGitServer(kept ? { options: keeping() } : {}, async ({ commit, exchanges, git, remote, root }) => {
    const guest = join(root, "guest")
    const size = 1024 * 1024
    await commit(40, randomBytes(size))
    await git(root, "clone", "-q", remote, guest)
    exchanges.length = 0
    const tip = await commit(1)
    await git(guest, "fetch", "-q", "origin")
    expect(await git(guest, "rev-parse", "origin/main")).toBe(tip)
    await git(guest, "fsck", "--full", "--strict")
    const downloaded = exchanges.reduce((sum, { bytes }) => sum + bytes, 0)
    // Without the host's tips every have is dropped, so git gets the whole branch again.
    if (kept) expect(downloaded).toBeLessThan(4_096)
    else expect(downloaded).toBeGreaterThan(size)
  }))

test.each([true, false])(
  "a clone survives its branch moving after discovery where the host keeps served tips: %s",
  async (
    kept
  ) => {
    let move = async () => {}
    const beforePack = () => move()
    await withGitServer({ beforePack, ...(kept ? { options: keeping() } : {}) }, async (server) => {
      const { commit, exchanges, git, remote, root } = server
      const guest = join(root, "guest")
      const advertised = await commit(3)
      move = async () => {
        move = async () => {}
        await commit(1)
      }
      const clone = git(root, "clone", "-q", remote, guest)
      if (kept) {
        await clone
        expect(await git(guest, "rev-parse", "HEAD")).toBe(advertised)
      } else await expect(clone).rejects.toThrow("403")
      expect(exchanges.map(({ method, status }) => `${method} ${status}`)).toEqual([
        "GET 200",
        `POST ${kept ? 200 : 403}`
      ])
    })
  }
)
