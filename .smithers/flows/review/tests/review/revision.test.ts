/** Every review names the commits its line numbers belong to, and links them only where they can be read. */
import { describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { loadReviewSnapshot } from "../../src/review/loadReviewSnapshot.ts"
import { normalizeOpenCodeReviewInput } from "../../src/workflow/normalizeOpenCodeReviewInput.ts"
import { testIo } from "../io.ts"
import { tempRepos } from "../support/tempRepos.ts"

const { git, jj, write, track, initRepo, initJjRepo } = tempRepos()
const id = (dir: string, rev = "HEAD") => execFileSync("git", ["rev-parse", rev], { cwd: dir, encoding: "utf8" }).trim()
const snapshotOf = (dir: string, input: { from?: string; to?: string; commit?: string } = {}) =>
  testIo(() => loadReviewSnapshot({ ...normalizeOpenCodeReviewInput({}), repo: dir, ...input }))
const revisionOf = async (...args: Parameters<typeof snapshotOf>) => (await snapshotOf(...args)).target.revision

function commit(dir: string, content: string) {
  write(join(dir, "app.ts"), content)
  git(dir, ["add", "."])
  git(dir, ["-c", "commit.gpgsign=false", "commit", "-m", content])
  return id(dir)
}

describe("the revision a review was read at", () => {
  test("a branch review keeps its fork point and head after the branch moves", async () => {
    const dir = initRepo()
    const fork = commit(dir, "one")
    git(dir, ["branch", "topic"])
    commit(dir, "two")
    git(dir, ["branch", "trunk"])
    git(dir, ["checkout", "topic"])
    const head = commit(dir, "three")
    const revision = await revisionOf(dir, { from: "trunk", to: "topic" })
    commit(dir, "four")
    expect(revision).toEqual({ base: { commit: fork, url: "" }, head: { commit: head, url: "" } })
  })

  test("a commit review names its parent, and a root commit has none", async () => {
    const dir = initRepo()
    const root = commit(dir, "one")
    const second = commit(dir, "two")
    expect(await revisionOf(dir, { commit: "HEAD" })).toMatchObject({
      base: { commit: root },
      head: { commit: second }
    })
    expect((await revisionOf(dir, { commit: root }))?.base).toEqual({ commit: "", url: "" })
  })

  test("uncommitted Git work has a base and no head, even before the first commit", async () => {
    const dir = initRepo()
    write(join(dir, "app.ts"), "new")
    expect(await revisionOf(dir)).toEqual({ base: { commit: "", url: "" }, head: { commit: "", url: "" } })
    const base = commit(dir, "one")
    write(join(dir, "app.ts"), "two")
    expect(await revisionOf(dir)).toEqual({ base: { commit: base, url: "" }, head: { commit: "", url: "" } })
  })

  test("links a commit only once a GitHub remote holds it", async () => {
    const dir = initRepo()
    const pushed = commit(dir, "one")
    git(dir, ["remote", "add", "origin", "https://user:dummy-secret@github.com/acme/widgets.git"])
    git(dir, ["update-ref", "refs/remotes/origin/main", pushed])
    const local = commit(dir, "two")
    expect(await revisionOf(dir, { commit: "HEAD" })).toEqual({
      base: { commit: pushed, url: `https://github.com/acme/widgets/blob/${pushed}` },
      head: { commit: local, url: "" }
    })
  })

  test("a remote on another host, or one whose name only starts the same, gives no link", async () => {
    const dir = initRepo()
    const only = commit(dir, "one")
    git(dir, ["remote", "add", "origin", "https://git.example.com/acme/widgets.git"])
    git(dir, ["remote", "add", "or", "https://github.com/acme/other.git"])
    git(dir, ["update-ref", "refs/remotes/origin/main", only])
    expect((await revisionOf(dir, { commit: "HEAD" }))?.head.url).toBe("")
  })

  test("a jj working copy is reviewed as the commit jj records it in", async () => {
    const dir = initJjRepo()
    write(join(dir, "app.ts"), "one\n")
    jj(dir, ["commit", "-m", "one"])
    write(join(dir, "app.ts"), "two\n")
    const revision = await revisionOf(dir)
    const at = (rev: string) => jj(dir, ["--ignore-working-copy", "log", "--no-graph", "-r", rev, "-T", "commit_id"])
    expect(revision).toEqual({ base: { commit: at("@-"), url: "" }, head: { commit: at("@"), url: "" } })
    // The commit it names holds the file as it was read, whatever is saved next.
    write(join(dir, "app.ts"), "three\n")
    jj(dir, ["status"])
    expect(jj(dir, ["--ignore-working-copy", "file", "show", "-r", revision!.head.commit, "app.ts"])).toBe("two\n")
  })

  test("a merge commit is read against its first parent, as the page says", async () => {
    const dir = initRepo()
    const root = commit(dir, "one")
    git(dir, ["checkout", "-b", "topic"])
    write(join(dir, "topic.ts"), "topic\n")
    git(dir, ["add", "."])
    git(dir, ["-c", "commit.gpgsign=false", "commit", "-m", "topic"])
    git(dir, ["checkout", "-b", "trunk", root])
    const first = commit(dir, "two")
    git(dir, ["-c", "commit.gpgsign=false", "merge", "--no-ff", "-m", "merge", "topic"])
    const snapshot = await snapshotOf(dir, { commit: "HEAD" })
    expect(snapshot.target.revision?.base.commit).toBe(first)
    expect(snapshot.diffs.map((diff) => diff.newPath)).toEqual(["topic.ts"])
  })

  test("a jj merge says its changes were read against the merged parents", async () => {
    const dir = initJjRepo()
    write(join(dir, "app.ts"), "one\n")
    jj(dir, ["commit", "-m", "one"])
    jj(dir, ["bookmark", "create", "one", "-r", "@-"])
    write(join(dir, "left.ts"), "left\n")
    jj(dir, ["commit", "-m", "left"])
    jj(dir, ["bookmark", "create", "left", "-r", "@-"])
    jj(dir, ["new", "one"])
    write(join(dir, "right.ts"), "right\n")
    jj(dir, ["commit", "-m", "right"])
    jj(dir, ["new", "@-", "left"])
    write(join(dir, "own.ts"), "own\n")
    const snapshot = await snapshotOf(dir)
    expect(snapshot.diffs.map((diff) => diff.newPath)).toEqual(["own.ts"])
    expect(snapshot.target.revision?.merged).toBe(true)
  })

  test("jj's first commit has no base, and links none", async () => {
    const dir = initJjRepo()
    write(join(dir, "app.ts"), "one\n")
    jj(dir, ["commit", "-m", "one"])
    // The root commit is an ancestor of every remote bookmark, so asking a remote about it always answers yes.
    jj(dir, ["git", "remote", "add", "origin", "https://github.com/acme/widgets.git"])
    git(join(dir, ".jj/repo/store/git"), [
      "update-ref",
      "refs/remotes/origin/main",
      jj(dir, ["log", "--no-graph", "-r", "@-", "-T", "commit_id"])
    ])
    jj(dir, ["git", "import"])
    const revision = await revisionOf(dir, { commit: "@-" })
    expect(revision?.head.url).toContain("https://github.com/acme/widgets/blob/")
    expect(revision?.base).toEqual({ commit: "", url: "" })
  })

  test("a jj commit is linked once a GitHub remote's bookmark holds it", async () => {
    const remote = mkdtempSync(join(tmpdir(), "ocr-remote-"))
    track(remote)
    execFileSync("git", ["init", "--bare", remote], { stdio: "pipe" })
    const dir = initJjRepo()
    write(join(dir, "app.ts"), "one\n")
    jj(dir, ["commit", "-m", "one"])
    jj(dir, ["bookmark", "create", "main", "-r", "@-"])
    jj(dir, ["git", "remote", "add", "origin", remote])
    jj(dir, ["git", "push", "--allow-new", "--bookmark", "main"])
    jj(dir, ["git", "remote", "set-url", "origin", "git@github.com:acme/widgets.git"])
    write(join(dir, "app.ts"), "two\n")
    const revision = await revisionOf(dir)
    expect(revision?.base.url).toBe(`https://github.com/acme/widgets/blob/${revision?.base.commit}`)
    expect(revision?.head.url).toBe("")
  })
})
