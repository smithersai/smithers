import { NodeServices } from "@effect/platform-node"
import { Effect, FileSystem } from "effect"
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { effectivePath } from "../review/src/git/effectivePath.ts"
import { loadDiffs } from "../review/src/git/loadDiffs.ts"
import { withIo } from "../review/src/io.ts"
import { normalizeOpenCodeReviewInput } from "../review/src/workflow/normalizeOpenCodeReviewInput.ts"

/** Reads a working-copy review's change set over the real filesystem and processes. */
const readWorkingCopy = (repo: string) =>
  Effect.runPromise(
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      return yield* Effect.tryPromise({
        try: (signal) => withIo({ fs, spawner, signal }, () => loadDiffs(repo, normalizeOpenCodeReviewInput({ repo }))),
        catch: (error) => error
      })
    }).pipe(Effect.provide(NodeServices.layer))
  )

/** A patch's lines below its first hunk header, whose spelling varies between jj versions. */
const hunkLines = (diff: string) => {
  const lines = diff.split("\n")
  const header = lines.findIndex((line) => line.startsWith("@@ "))
  assert.notEqual(header, -1, `no hunk in ${JSON.stringify(diff)}`)
  return lines.slice(header + 1)
}

test("the review flow exists", async () => {
  const body = await readFile(new URL("../review/flow.ts", import.meta.url), "utf8")
  assert.match(body, /Flow\.make\("review"/)
})

test("the review reader returns the working-copy diff of a fresh jj repo", async (t) => {
  const parent = await mkdtemp(join(tmpdir(), "smithers-1884-"))
  const savedConfig = process.env.JJ_CONFIG
  t.after(async () => {
    if (savedConfig === undefined) delete process.env.JJ_CONFIG
    else process.env.JJ_CONFIG = savedConfig
    await rm(parent, { recursive: true, force: true })
  })
  const config = join(parent, "jj.toml")
  await writeFile(config, "[user]\nname = \"Review test\"\nemail = \"review@example.invalid\"\n")
  // The reader runs jj with this process's environment.
  process.env.JJ_CONFIG = config

  const repo = join(parent, "repo")
  execFileSync("jj", ["git", "init", "--colocate", repo], { stdio: "pipe" })
  await mkdir(join(repo, "src"))
  await writeFile(join(repo, "src/changed.txt"), "first\nbefore\nlast\n")
  await writeFile(join(repo, "removed.txt"), "obsolete notes\n")
  await writeFile(join(repo, "unchanged.txt"), "already recorded\n")
  execFileSync("jj", ["commit", "-m", "base"], { cwd: repo, stdio: "pipe" })

  // No jj command runs after these edits: the reader must snapshot them itself.
  await writeFile(join(repo, "src/changed.txt"), "first\nafter\nlast\n")
  await writeFile(join(repo, "added.txt"), "review this change\n")
  await rm(join(repo, "removed.txt"))

  const diffs = await readWorkingCopy(repo)
  const records = diffs.map((diff) => ({
    path: effectivePath(diff),
    isNew: diff.isNew,
    isDeleted: diff.isDeleted,
    lines: hunkLines(diff.diff)
  })).sort((a, b) => a.path.localeCompare(b.path))
  assert.deepEqual(records, [
    { path: "added.txt", isNew: true, isDeleted: false, lines: ["+review this change"] },
    { path: "removed.txt", isNew: false, isDeleted: true, lines: ["-obsolete notes"] },
    { path: "src/changed.txt", isNew: false, isDeleted: false, lines: [" first", "-before", "+after", " last"] }
  ])
})
