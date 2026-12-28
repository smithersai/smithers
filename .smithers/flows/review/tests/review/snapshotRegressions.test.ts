import { afterEach, expect, test } from "bun:test"
import { Effect, Stream } from "effect"
import { execFileSync, spawnSync } from "node:child_process"
import * as nodeFs from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { effectivePath } from "../../src/git/effectivePath.ts"
import { loadDiffs } from "../../src/git/loadDiffs.ts"
import { type ComparedFile, comparisonSnapshot } from "../../src/github/comparisonSnapshot.ts"
import { type Io, withIo } from "../../src/io.ts"
import { anchorFinding } from "../../src/review/anchorFinding.ts"
import { finalizeNativeReview } from "../../src/review/finalizeNativeReview.ts"
import { preparedReviewOf } from "../../src/review/preparedReviewOf.ts"
import type { NativeReviewAgentOutput } from "../../src/workflow/nativeReviewAgentOutputSchema.ts"
import type { OpenCodeReviewInput } from "../../src/workflow/openCodeReviewInputSchema.ts"
import type { ReviewComment } from "../../src/workflow/reviewCommentSchema.ts"

const input = (fields: { commit?: string; from?: string; to?: string } = {}) =>
  ({
    repo: ".",
    from: "",
    to: "",
    commit: "",
    rule: "",
    background: "",
    runReview: true,
    ...fields
  }) as OpenCodeReviewInput

const roots: Array<string> = []
afterEach(() => {
  for (const root of roots.splice(0)) nodeFs.rmSync(root, { recursive: true, force: true })
})

const tempDir = () => {
  const root = nodeFs.mkdtempSync(join(tmpdir(), "review-snapshot-"))
  roots.push(root)
  return root
}
const write = (root: string, path: string, text: string) => {
  nodeFs.mkdirSync(dirname(join(root, path)), { recursive: true })
  nodeFs.writeFileSync(join(root, path), text)
}
const git = (root: string, ...args: Array<string>) =>
  execFileSync(
    "git",
    ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args],
    { cwd: root, stdio: "pipe" }
  )
const commitAll = (root: string, message: string) => {
  git(root, "add", "-A")
  git(root, "commit", "-q", "-m", message)
}
const repository = (files: Record<string, string>) => {
  const root = tempDir()
  git(root, "init", "-q", "-b", "main")
  for (const [path, text] of Object.entries(files)) write(root, path, text)
  commitAll(root, "base")
  return root
}

type Spawned = { command: string; args: ReadonlyArray<string>; options: { cwd?: string } }
type Output = { stdout: Uint8Array; stderr: Uint8Array; status: number }

const runReal = (command: Spawned): Output => {
  const result = spawnSync(command.command, [...command.args], { cwd: command.options.cwd })
  return {
    stdout: new Uint8Array(result.stdout ?? []),
    stderr: new Uint8Array(result.stderr ?? []),
    status: result.status ?? 127
  }
}

/** The few host services loadDiffs uses, over the real filesystem. */
const host = (run: (command: Spawned) => Output = runReal) =>
  ({
    signal: new AbortController().signal,
    fs: {
      exists: (path: string) => Effect.sync(() => nodeFs.existsSync(path)),
      readLink: (path: string) =>
        Effect.try({ try: () => nodeFs.readlinkSync(path), catch: () => new Error("not a link") }),
      stat: (path: string) =>
        Effect.sync(() => {
          const stat = nodeFs.statSync(path)
          return { type: stat.isFile() ? "File" : "Directory", mode: stat.mode }
        }),
      readFile: (path: string) => Effect.sync(() => new Uint8Array(nodeFs.readFileSync(path)))
    },
    spawner: {
      spawn: (command: Spawned) =>
        Effect.sync(() => {
          const output = run(command)
          return {
            stdout: Stream.succeed(output.stdout),
            stderr: Stream.succeed(output.stderr),
            exitCode: Effect.succeed(output.status)
          }
        })
    }
  }) as unknown as Io

const changedPaths = async (repo: string, request = input(), own: Array<string> = []) =>
  (await withIo(host(), () => loadDiffs(repo, request, own))).map(effectivePath).sort()

const clean = { status: "success", message: "", comments: [], warnings: [] } as unknown as NativeReviewAgentOutput
const added = (filename: string, patch?: string): ComparedFile => ({
  filename,
  status: "added",
  additions: 1,
  deletions: 0,
  patch
})
const patch = "@@ -0,0 +1 @@\n+const a = 1"
const review = (files: Array<ComparedFile>, failed: Array<string> = []) => {
  const snapshot = comparisonSnapshot({
    input: input(),
    repository: "owner/name",
    base: "base",
    head: "head",
    files,
    truncated: false
  })
  const prepared = preparedReviewOf(snapshot)
  const results = prepared.prompt.files.map((file) => ({ file, output: failed.includes(file.path) ? null : clean }))
  return { prepared, output: finalizeNativeReview(snapshot.input, prepared.prompt, prepared.preview, results) }
}

test("filesReviewed leaves out failed and truncated files once each", () => {
  const long = `@@ -0,0 +1 @@\n+${"x".repeat(60_001)}`
  const { output } = review(
    [added("ok.ts", patch), added("failed.ts", patch), added("both.ts", long)],
    ["failed.ts", "both.ts"]
  )
  expect(output.summary?.filesReviewed).toBe(1)
})

test("Java test names are excluded by their capitalization", () => {
  const names = ["app/FooTest.java", "app/FooTests.java", "app/Latest.java"]
  const { prepared } = review(names.map((name) => added(name, patch)))
  expect(prepared.preview.entries.map((entry) => entry.excludeReason)).toEqual(["default_path", "default_path", ""])
})

const snippet = (startLine: number) =>
  ({ existingCode: "const a = 1\n\nreturn a", startLine, endLine: startLine }) as ReviewComment

test("a snippet with a blank line anchors on the new side", () => {
  const diff = "@@ -0,0 +1,3 @@\n+const a = 1\n+\n+return a"
  expect(anchorFinding(snippet(0), diff)).toMatchObject({ startLine: 1, endLine: 3 })
})

test("a deleted snippet with a blank line stays unanchored", () => {
  const diff = "@@ -1,4 +1 @@\n-const a = 1\n-\n-return a\n keep()"
  expect(anchorFinding(snippet(1), diff)).toMatchObject({ startLine: 0, endLine: 0 })
})

for (const [key, value] of [["diff.noprefix", "true"], ["diff.mnemonicPrefix", "true"], ["diff.external", "echo"]]) {
  test(`${key} does not change what a review reads`, async () => {
    const root = repository({ "a.ts": "one\n" })
    git(root, "config", key!, value!)
    write(root, "a.ts", "two\n")
    expect(await changedPaths(root)).toEqual(["a.ts"])
    commitAll(root, "change")
    expect(await changedPaths(root, input({ commit: "HEAD" }))).toEqual(["a.ts"])
    expect(await changedPaths(root, input({ from: "HEAD~1", to: "HEAD" }))).toEqual(["a.ts"])
  })
}

test("a jj workspace diff is requested without color", async () => {
  const root = tempDir()
  nodeFs.mkdirSync(join(root, ".jj"))
  const run = (command: Spawned): Output => {
    const header = "diff --git a/a.ts b/a.ts"
    const text = command.args.includes("--color=never") ? header : `\u001b[1m${header}\u001b[0m`
    return { stdout: new TextEncoder().encode(text), stderr: new Uint8Array(), status: 0 }
  }
  const diffs = await withIo(host(run), () => loadDiffs(root, input()))
  expect(diffs.map(effectivePath)).toEqual(["a.ts"])
})

test("a Git subdirectory reviews the whole repository by root path, without the run's own output", async () => {
  const root = repository({ "other.ts": "one\n", "packages/foo/tracked.ts": "one\n" })
  write(root, "other.ts", "two\n")
  write(root, "packages/foo/tracked.ts", "two\n")
  write(root, "packages/foo/new.ts", "new\n")
  write(root, "root-new.ts", "new\n")
  write(root, "packages/foo/out.html", "own output\n")
  write(root, "packages/foo/.smithers-review/state.json", "{}\n")
  expect(await changedPaths(join(root, "packages/foo"), input(), ["out.html"])).toEqual(
    ["other.ts", "packages/foo/new.ts", "packages/foo/tracked.ts", "root-new.ts"]
  )
})

test("Git merge commits are reviewed against their first parent", async () => {
  const root = repository({ "a.ts": "base\n" })
  git(root, "checkout", "-q", "-b", "side")
  write(root, "b.ts", "side\n")
  commitAll(root, "side adds b")
  git(root, "checkout", "-q", "main")
  write(root, "a.ts", "main\n")
  commitAll(root, "main edits a")
  git(root, "merge", "-q", "--no-ff", "-m", "clean merge", "side")
  expect(await changedPaths(root, input({ commit: "HEAD" }))).toEqual(["b.ts"])

  git(root, "checkout", "-q", "side")
  write(root, "a.ts", "side\n")
  commitAll(root, "side edits a")
  git(root, "checkout", "-q", "main")
  expect(() => git(root, "merge", "side")).toThrow()
  write(root, "a.ts", "resolved\n")
  commitAll(root, "conflicted merge")
  expect(await changedPaths(root, input({ commit: "HEAD" }))).toEqual(["a.ts"])
})
