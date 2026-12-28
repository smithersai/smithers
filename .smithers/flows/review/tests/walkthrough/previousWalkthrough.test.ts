/** A second review of a change says what moved since the first, and is never told to skip something unread. */
import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, renameSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseGitDiff } from "../../src/git/parseGitDiff.ts"
import { loadReviewSnapshot } from "../../src/review/loadReviewSnapshot.ts"
import { preparedReviewOf } from "../../src/review/preparedReviewOf.ts"
import { editId } from "../../src/walkthrough/editId.ts"
import { previousWalkthrough } from "../../src/walkthrough/previousWalkthrough.ts"
import { manifestElement, readManifest, type ReviewManifest } from "../../src/walkthrough/reviewManifest.ts"
import { trackEdits } from "../../src/walkthrough/trackEdits.ts"
import { walkthroughPath } from "../../src/walkthrough/walkthroughPath.ts"
import { normalizeOpenCodeReviewInput } from "../../src/workflow/normalizeOpenCodeReviewInput.ts"
import { testIo } from "../io.ts"
import { tempRepos } from "../support/tempRepos.ts"

const { git, jj, write, track, initRepo, initJjRepo } = tempRepos()

const patch = (hunk: string, header = "index 1111111..2222222 100644") =>
  parseGitDiff(`diff --git a/a.ts b/a.ts\n${header}\n--- a/a.ts\n+++ b/a.ts\n${hunk}`)[0]!

describe("editId", () => {
  const edit = patch("@@ -10,3 +10,3 @@ function a() {\n one\n-two\n+TWO\n three\n")

  test("a rebase that only moves the edit keeps its id", () => {
    const moved = patch("@@ -90,3 +94,3 @@ function b() {\n one\n-two\n+TWO\n three\n", "index 3333333..4444444 100644")
    expect(editId(moved)).toBe(editId(edit))
  })

  test.each([
    ["the edit", "@@ -10,3 +10,3 @@\n one\n-two\n+Two\n three\n"],
    ["a line beside it", "@@ -10,3 +10,3 @@\n ONE\n-two\n+TWO\n three\n"],
    ["its whitespace", "@@ -10,3 +10,3 @@\n one\n-two\n+ TWO\n three\n"],
    ["which side a line is on", "@@ -10,3 +10,3 @@\n one\n+two\n-TWO\n three\n"]
  ])("changing %s changes the id", (_, hunk) => expect(editId(patch(hunk))).not.toBe(editId(edit)))

  test("text that looks like a header still counts inside a hunk", () => {
    const line = (text: string) => patch(`@@ -1 +1,2 @@\n one\n+${text}\n`)
    expect(editId(line("index aaaaaaa..bbbbbbb"))).not.toBe(editId(line("index ccccccc..ddddddd")))
    expect(editId(line("@@ -1 +1 @@"))).not.toBe(editId(line("@@ -2 +2 @@")))
  })

  test("the file that follows an edit in the diff does not change its id", () => {
    const text = "@@ -1 +1 @@\n-a\n+b"
    expect(editId(patch(`${text}\n\n\n`))).toBe(editId(patch(text)))
    expect(editId(patch("@@ -1 +1,2 @@\n-a\n+b\n+\n"))).not.toBe(editId(patch(text)))
    expect(editId(patch(`${text} `))).not.toBe(editId(patch(text)))
  })

  test("a mode change changes the id", () => {
    expect(editId(patch("@@ -1 +1 @@\n-a\n+b\n", "old mode 100644\nnew mode 100755\nindex 1..2")))
      .not.toBe(editId(patch("@@ -1 +1 @@\n-a\n+b\n", "index 1..2")))
  })

  test("a binary file is known by its blobs, and unknown without them", () => {
    const binary = (header: string) =>
      parseGitDiff(`diff --git a/i.png b/i.png\n${header}Binary files a/i.png and b/i.png differ`)[0]!
    expect(editId(binary("index 111..222 100644\n"))).not.toBe(editId(binary("index 111..333 100644\n")))
    expect(editId(binary(""))).toBe("")
  })

  test("over many random edits, moving one never changes its id and editing one always does", () => {
    let seed = 7
    const next = (limit: number) => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) % limit
    for (let round = 0; round < 500; round += 1) {
      const body = Array.from({ length: 1 + next(8) }, () => `${" +-"[next(3)]}${"abc@{ -+"[next(8)]}${next(50)}`)
      const at = (line: number) => patch(`@@ -${line},9 +${line + next(5)},9 @@ x${next(9)}\n${body.join("\n")}\n`)
      expect(editId(at(1 + next(900)))).toBe(editId(at(1 + next(900))))
      const changed = [...body]
      changed[next(body.length)] += "!"
      expect(editId(patch(`@@ -1,9 +1,9 @@\n${changed.join("\n")}\n`))).not.toBe(editId(at(1)))
    }
  })
})

/** One review of the working copy, its walkthrough written where the next one looks. */
async function review(dir: string, input: { from?: string; to?: string; commit?: string } = {}, writes = true) {
  return testIo(async () => {
    const snapshot = await loadReviewSnapshot({ ...normalizeOpenCodeReviewInput({}), repo: dir, ...input })
    const out = walkthroughPath(dir, "")
    const previous = await previousWalkthrough(snapshot.target, out)
    const changes = trackEdits(preparedReviewOf(snapshot).changes, snapshot.diffs, previous)
    if (writes) write(out, `<html>${manifestElement(snapshot.target, changes, "2026-06-10T00:00:00.000Z")}</html>`)
    return { since: Object.fromEntries(changes.files.map((file) => [file.path, file.since])), changes, snapshot }
  })
}

const save = (dir: string, files: Record<string, string>) => {
  for (const [path, content] of Object.entries(files)) write(join(dir, path), content)
}
const commit = (dir: string, files: Record<string, string>) => {
  save(dir, { ".gitignore": ".smithers-review/\n", ...files })
  git(dir, ["add", "."])
  git(dir, ["-c", "commit.gpgsign=false", "commit", "-m", "c"])
}
const lines = (...changed: Array<string>) =>
  [...Array.from({ length: 20 }, (_, n) => `line ${n}`), ...changed, ""].join("\n")

describe("reviewing a change again", () => {
  test("names each file as the same, edited again, new, or gone", async () => {
    const dir = initRepo()
    commit(dir, { "same.ts": "1\n", "edited.ts": "1\n", "gone.ts": "1\n" })
    save(dir, { "same.ts": "2\n", "edited.ts": "2\n", "gone.ts": "2\n" })
    expect((await review(dir)).since).toEqual({ "same.ts": undefined, "edited.ts": undefined, "gone.ts": undefined })

    save(dir, { "edited.ts": "3\n", "gone.ts": "1\n", "added.ts": "1\n" })
    const again = await review(dir)
    expect(again.since).toEqual({ "same.ts": "same", "edited.ts": "edited", "added.ts": "new" })
    expect(again.changes.previous).toEqual({ generatedAt: "2026-06-10T00:00:00.000Z", head: "", dropped: ["gone.ts"] })
  })

  test("a branch rebased onto a moved trunk is still the change the reader has seen", async () => {
    const dir = initRepo()
    commit(dir, { "a.ts": lines("old"), "b.ts": lines("old") })
    git(dir, ["branch", "-M", "trunk"])
    git(dir, ["checkout", "-b", "topic"])
    commit(dir, { "a.ts": lines("new"), "b.ts": lines("new") })
    await review(dir, { from: "trunk", to: "topic" })

    git(dir, ["checkout", "trunk"])
    commit(dir, { "a.ts": `inserted above\n${lines("old")}` })
    git(dir, ["checkout", "topic"])
    git(dir, ["-c", "commit.gpgsign=false", "rebase", "trunk"])
    commit(dir, { "b.ts": lines("newer") })
    expect((await review(dir, { from: "trunk", to: "topic" })).since).toEqual({ "a.ts": "same", "b.ts": "edited" })
  })

  test("another target, or the commit after the reviewed one, starts afresh", async () => {
    const dir = initRepo()
    commit(dir, { "a.ts": "1\n" })
    commit(dir, { "a.ts": "2\n" })
    await review(dir, { commit: "HEAD" })
    commit(dir, { "a.ts": "3\n" })
    expect((await review(dir, { commit: "HEAD" }, false)).since).toEqual({ "a.ts": undefined })
    expect((await review(dir, { from: "HEAD~1", to: "HEAD" }, false)).since).toEqual({ "a.ts": undefined })
  })

  test("an amended commit is compared with what it replaced", async () => {
    const dir = initRepo()
    commit(dir, { "a.ts": "1\n", "b.ts": "1\n" })
    commit(dir, { "a.ts": "2\n", "b.ts": "2\n" })
    await review(dir, { commit: "HEAD" })
    save(dir, { "b.ts": "3\n" })
    git(dir, ["-c", "commit.gpgsign=false", "commit", "-a", "--amend", "--no-edit"])
    expect((await review(dir, { commit: "HEAD" })).since).toEqual({ "a.ts": "same", "b.ts": "edited" })
  })

  test("a walkthrough committed by the change's author never marks their edits as read", async () => {
    const dir = initRepo()
    commit(dir, { "a.ts": "1\n" })
    git(dir, ["branch", "-M", "trunk"])
    git(dir, ["checkout", "-b", "topic"])
    commit(dir, { "a.ts": "2\n" })
    // The author reviews their own branch, then commits the page that lists every edit as read.
    await review(dir, { from: "trunk", to: "topic" })
    git(dir, ["add", "-f", ".smithers-review"])
    git(dir, ["-c", "commit.gpgsign=false", "commit", "-m", "page"])
    expect((await review(dir, { from: "trunk", to: "topic" })).since).toEqual({ "a.ts": undefined })
  })

  test("a walkthrough committed on any parent of a jj merge is ignored", async () => {
    const dir = initJjRepo()
    save(dir, { "a.ts": "1\n" })
    jj(dir, ["commit", "-m", "one"])
    jj(dir, ["bookmark", "create", "one", "-r", "@-"])
    save(dir, { "a.ts": "2\n" })
    await review(dir)
    jj(dir, ["commit", "-m", "the author's page"])
    jj(dir, ["bookmark", "create", "theirs", "-r", "@-"])
    jj(dir, ["new", "one"])
    save(dir, { "b.ts": "1\n" })
    jj(dir, ["commit", "-m", "mine"])
    jj(dir, ["new", "@-", "theirs"])
    save(dir, { "a.ts": "3\n" })
    expect((await review(dir)).since).toEqual({ "a.ts": undefined })
  })

  test("a symlinked or unreadable walkthrough counts as none", async () => {
    const dir = initRepo()
    commit(dir, { "a.ts": "1\n" })
    save(dir, { "a.ts": "2\n" })
    await review(dir)
    const elsewhere = mkdtempSync(join(tmpdir(), "ocr-elsewhere-"))
    track(elsewhere)
    const out = walkthroughPath(dir, "")
    renameSync(out, join(elsewhere, "w.html"))
    symlinkSync(join(elsewhere, "w.html"), out)
    expect((await review(dir, {}, false)).since).toEqual({ "a.ts": undefined })
    renameSync(join(elsewhere, "w.html"), join(elsewhere, "moved.html"))
    expect(existsSync(out)).toBe(false)
    expect((await review(dir, {}, false)).since).toEqual({ "a.ts": undefined })
  })

  test("a directory where the walkthrough goes counts as none", async () => {
    const dir = initRepo()
    commit(dir, { "a.ts": "1\n" })
    save(dir, { "a.ts": "2\n" })
    mkdirSync(walkthroughPath(dir, ""), { recursive: true })
    expect((await review(dir, {}, false)).since).toEqual({ "a.ts": undefined })
  })

  test("a jj working copy is compared although jj records the walkthrough in it", async () => {
    const dir = initJjRepo()
    save(dir, { "a.ts": "1\n", "b.ts": "1\n" })
    jj(dir, ["commit", "-m", "one"])
    save(dir, { "a.ts": "2\n", "b.ts": "2\n" })
    await review(dir)
    save(dir, { "b.ts": "3\n" })
    expect((await review(dir)).since).toEqual({ "a.ts": "same", "b.ts": "edited" })
  })
})

describe("the manifest", () => {
  const manifest: ReviewManifest = {
    version: 1,
    mode: "workspace",
    ref: "workspace",
    revision: { base: { commit: "a", url: "" }, head: { commit: "", url: "" } },
    generatedAt: "2026-06-10T00:00:00.000Z",
    files: [{ path: "</script><script>alert(1)</script>.ts", edit: "e" }]
  }
  const element = manifestElement(
    { repoDir: "/r", mode: "workspace", ref: "workspace", revision: manifest.revision },
    {
      files: manifest.files.map((file) => ({
        ...file,
        status: "modified",
        insertions: 0,
        deletions: 0,
        diff: "",
        reviewed: true,
        excludeReason: ""
      })),
      totalFiles: 1,
      totalInsertions: 0,
      totalDeletions: 0
    },
    manifest.generatedAt
  )

  test("a path cannot end its element, and reads back whole", () => {
    expect(element.match(/<\/script>/g)).toHaveLength(1)
    expect(readManifest(`<head>${element}</head>`)).toEqual(manifest)
  })

  test.each([
    ["no manifest", "<html></html>"],
    ["an unfinished one", element.slice(0, -20)],
    ["another version", element.replace("\"version\":1", "\"version\":2")],
    ["broken JSON", element.replace("{", "")]
  ])("reads nothing from %s", (_, html) => expect(readManifest(html)).toBeNull())
})
