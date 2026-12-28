import { NodeServices } from "@effect/platform-node"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { effectivePath } from "../review/src/git/effectivePath.ts"
import { loadDiffs } from "../review/src/git/loadDiffs.ts"
import { withIo } from "../review/src/io.ts"
import { normalizeOpenCodeReviewInput } from "../review/src/workflow/normalizeOpenCodeReviewInput.ts"

/** Reads the change set a review of `repo` with no revision named would see. */
const uncommittedChange = (repo: string) =>
  Effect.runPromise(
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      return yield* Effect.tryPromise((signal) =>
        withIo({ fs, spawner, signal }, () => loadDiffs(repo, normalizeOpenCodeReviewInput({ repo })))
      )
    }).pipe(Effect.provide(NodeServices.layer))
  )

// A secondary jj workspace holds no `.git`, so a Git read there finds nothing to review.
for (const layout of ["--colocate", "--no-colocate"]) {
  test(`a review reads an uncommitted change in a jj repository (${layout})`, async (t) => {
    const repo = await mkdtemp(join(tmpdir(), "smithers-1884-"))
    t.after(() => rm(repo, { recursive: true, force: true }))
    const jj = (...args: Array<string>) => execFileSync("jj", args, { cwd: repo, stdio: "pipe" })
    jj("git", "init", layout, ".")
    await writeFile(join(repo, "edited.txt"), "before\n")
    jj("commit", "-m", "base")
    await writeFile(join(repo, "edited.txt"), "after\n")
    await writeFile(join(repo, "added.txt"), "review this change\n")

    const diffs = await uncommittedChange(repo)

    assert.deepEqual(diffs.map(effectivePath).sort(), ["added.txt", "edited.txt"])
    const text = JSON.stringify(diffs)
    assert.match(text, /\+review this change/)
    assert.match(text, /-before/)
    assert.match(text, /\+after/)
  })
}
