/**
 * The revision a host records its sources at.
 *
 * Two halves are proved here. The decision — which tool answers, and when no
 * tool may — is proved against a scripted reader, so every branch is reached
 * without a repository. The commands themselves are proved against real
 * repositories in a temporary directory, because a decision table cannot
 * catch a wrong flag, and a wrong flag answers `undefined` forever.
 */
import { Effect } from "effect"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import * as SourceRevision from "../src/internal/SourceRevision.ts"

const ID = "a".repeat(40)
const TREE_ID = "b".repeat(40)

/** A reader that answers from a table, and records what it was asked. */
const scripted = (answers: Readonly<Record<string, string | undefined>>) => {
  const asked: Array<string> = []
  const reader: SourceRevision.Reader = (file, args) => {
    const command = [file, ...args].join(" ")
    asked.push(command)
    return Effect.succeed(answers[command])
  }
  return { reader, asked }
}

const JJ = "jj log -r @ --no-graph --color=never -T commit_id"
const FILES = `jj file list --ignore-working-copy -r ${ID} -T "1" -- .`
const STATUS = "git --no-optional-locks status --porcelain --untracked-files=normal"
const TREE = `git rev-parse --verify ${ID}:./`
const HEAD = "git rev-parse HEAD"

/** No jj, and a git commit that holds the directory. */
const COMMITTED = { [JJ]: undefined, [TREE]: `${TREE_ID}\n`, [HEAD]: `${ID}\n` }

describe("which tool names the tree", async () => {
  it("takes jj's working-copy commit, which holds uncommitted work", async () => {
    const { reader, asked } = scripted({ [JJ]: `${ID}\n`, [FILES]: "111" })

    expect(await Effect.runPromise(SourceRevision.read("/repo", reader))).toBe(ID)
    /* git is never asked: jj already named the tree on disk. */
    expect(asked).toEqual([JJ, FILES])
  })

  it("names nothing where jj's commit holds no file of the directory, and never asks git", async () => {
    /* Git has a clean answer on offer, so a fall through would name a commit. */
    const absent = scripted({ ...COMMITTED, [STATUS]: "", [JJ]: `${ID}\n`, [FILES]: "" })

    expect(await Effect.runPromise(SourceRevision.read("/repo/private", absent.reader))).toBeUndefined()
    expect(absent.asked).toEqual([JJ, FILES])
  })

  it("names nothing where jj's file list is inconclusive, and never asks git", async () => {
    for (const answer of [undefined, "Error: no such revision\n", "1\nflow.ts\n"]) {
      const unproved = scripted({ ...COMMITTED, [STATUS]: "", [JJ]: `${ID}\n`, [FILES]: answer })

      expect(await Effect.runPromise(SourceRevision.read("/repo", unproved.reader))).toBeUndefined()
      expect(unproved.asked).toEqual([JJ, FILES])
    }
  })

  it("falls to git's HEAD only where the tree still matches it", async () => {
    const clean = scripted({ ...COMMITTED, [STATUS]: "" })

    expect(await Effect.runPromise(SourceRevision.read("/repo", clean.reader))).toBe(ID)
    expect(clean.asked).toEqual([JJ, HEAD, TREE, STATUS, HEAD])
  })

  it("names nothing for a git tree that has moved off its commit", async () => {
    const edited = scripted({ ...COMMITTED, [STATUS]: " M flows/a/flow.ts\n" })
    const untracked = scripted({ ...COMMITTED, [STATUS]: "?? flows/new/flow.ts\n" })

    expect(await Effect.runPromise(SourceRevision.read("/repo", edited.reader))).toBeUndefined()
    expect(await Effect.runPromise(SourceRevision.read("/repo", untracked.reader))).toBeUndefined()
    /* HEAD is not asked for again: there is no answer it could make honest. */
    expect(edited.asked).toEqual([JJ, HEAD, TREE, STATUS])
  })

  it("asks for no status where git's commit does not hold the directory", async () => {
    /* A clean status and a HEAD are both on offer, and neither is about this directory. */
    const absent = scripted({ ...COMMITTED, [TREE]: undefined, [STATUS]: "" })

    expect(await Effect.runPromise(SourceRevision.read("/repo/workspace", absent.reader))).toBeUndefined()
    expect(absent.asked).toEqual([JJ, HEAD, TREE])
  })

  it.each([
    { change: "moves", later: `${"c".repeat(40)}\n` },
    { change: "vanishes", later: undefined }
  ])("names nothing where HEAD $change by the end of a clean status", async ({ later }) => {
    const answers: Record<string, string | undefined> = { ...COMMITTED, [STATUS]: "" }
    const { reader, asked } = scripted(answers)
    const changing: SourceRevision.Reader = (file, args, cwd) => {
      if (args.includes("status")) answers[HEAD] = later
      return reader(file, args, cwd)
    }

    expect(await Effect.runPromise(SourceRevision.read("/repo", changing))).toBeUndefined()
    expect(asked).toEqual([JJ, HEAD, TREE, STATUS, HEAD])
  })

  it("names nothing where neither tool answers", async () => {
    const { reader } = scripted({})

    expect(await Effect.runPromise(SourceRevision.read("/repo", reader))).toBeUndefined()
  })

  it("refuses an answer that is not an object id", async () => {
    expect(SourceRevision.objectId(undefined)).toBeUndefined()
    expect(SourceRevision.objectId("")).toBeUndefined()
    expect(SourceRevision.objectId("Error: not a repository")).toBeUndefined()
    /* An abbreviated id is not the id: a ref the far end cannot resolve. */
    expect(SourceRevision.objectId(ID.slice(0, 12))).toBeUndefined()
    expect(SourceRevision.objectId(`  ${ID}\n`)).toBe(ID)
  })
})

/** A git repository with one commit, and nothing else in the tree. */
const gitRepository = async () => {
  const root = await mkdtemp(join(tmpdir(), "smithers-source-revision-"))
  const git = (...args: ReadonlyArray<string>) =>
    execFileSync("git", [
      "-c",
      "user.email=test@smithers.test",
      "-c",
      "user.name=Test",
      "-c",
      "commit.gpgsign=false",
      ...args
    ], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"]
    })
  git("init", "--quiet")
  await writeFile(join(root, "flow.ts"), "export const flow = 1\n")
  git("add", "-A")
  git("commit", "--quiet", "-m", "one")
  return { root, git, head: git("rev-parse", "HEAD").trim() }
}

const hasJj = spawnSync("jj", ["--version"]).status === 0

describe("against a real repository", async () => {
  it("reads git's HEAD, and stops naming it once the tree moves", async () => {
    const { root, head } = await gitRepository()
    try {
      expect(await Effect.runPromise(SourceRevision.read(root))).toBe(head)

      await writeFile(join(root, "flow.ts"), "export const flow = 2\n")
      expect(await Effect.runPromise(SourceRevision.read(root))).toBeUndefined()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 60_000)

  it("never takes the index lock: a stale index stays unwritten, and a held lock doesn't block the read", async () => {
    const { root, head } = await gitRepository()
    try {
      // A tracked file touched but unchanged: a status that may take `.git/index.lock` refreshes its stat data and
      // writes the index, holding the lock every other git and jj command in the checkout then fails on.
      const index = join(root, ".git", "index")
      const later = new Date(Date.now() + 60_000)
      await utimes(join(root, "flow.ts"), later, later)
      const before = await readFile(index)

      expect(await Effect.runPromise(SourceRevision.read(root))).toBe(head)
      expect((await readFile(index)).equals(before)).toBe(true)

      // Another process holds the lock: the revision is read all the same.
      await writeFile(join(root, ".git", "index.lock"), "")
      expect(await Effect.runPromise(SourceRevision.read(root))).toBe(head)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 60_000)

  it("names no revision for an ignored directory inside a clean checkout", async () => {
    const { root, git } = await gitRepository()
    try {
      await writeFile(join(root, ".gitignore"), "/workspace/\n")
      git("add", "-A")
      git("commit", "--quiet", "-m", "ignore the workspace")
      const workspace = join(root, "workspace")
      await mkdir(workspace)
      await writeFile(join(workspace, "flow.ts"), "export const flow = 1\n")

      // The checkout itself is clean and has a revision. It does not hold the workspace's files.
      expect(await Effect.runPromise(SourceRevision.read(root))).toBe(git("rev-parse", "HEAD").trim())
      expect(await Effect.runPromise(SourceRevision.read(workspace))).toBeUndefined()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 60_000)

  it("names no revision where HEAD moves mid-read to a commit without the directory", async () => {
    const { root, git } = await gitRepository()
    try {
      const workspace = join(root, "workspace")
      await mkdir(workspace)
      await writeFile(join(workspace, "flow.ts"), "export const flow = 1\n")
      await writeFile(join(root, ".gitignore"), "/workspace/\n")
      git("add", "--force", "-A")
      git("commit", "--quiet", "-m", "hold the workspace")
      const held = git("rev-parse", "HEAD").trim()
      expect(await Effect.runPromise(SourceRevision.read(workspace))).toBe(held)

      // Right after the directory is proved, a commit drops it and leaves its files on disk, ignored.
      const moving: SourceRevision.Reader = (file, args, cwd) =>
        SourceRevision.spawnReader(file, args, cwd).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              if (!args.includes("--verify")) return
              git("rm", "-r", "--cached", "--quiet", "workspace")
              git("commit", "--quiet", "-m", "drop the workspace")
            })
          )
        )

      expect(await Effect.runPromise(SourceRevision.read(workspace, moving))).toBeUndefined()
      // The new commit is clean, so only the moved HEAD refuses it.
      expect(git("rev-parse", "HEAD").trim()).not.toBe(held)
      expect(git("status", "--porcelain")).toBe("")
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 60_000)

  it("reads HEAD for a committed nested directory, until a file outside it changes", async () => {
    const { root, git } = await gitRepository()
    try {
      const nested = join(root, "packages", "app")
      await mkdir(nested, { recursive: true })
      await writeFile(join(nested, "flow.ts"), "export const flow = 1\n")
      git("add", "-A")
      git("commit", "--quiet", "-m", "two")

      expect(await Effect.runPromise(SourceRevision.read(nested))).toBe(git("rev-parse", "HEAD").trim())

      await writeFile(join(root, "flow.ts"), "export const flow = 2\n")
      expect(await Effect.runPromise(SourceRevision.read(nested))).toBeUndefined()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 60_000)

  it("names no revision for an untracked flow the checkout's own config hides from status", async () => {
    const { root, git } = await gitRepository()
    try {
      const flows = join(root, "flows")
      await mkdir(flows)
      await writeFile(join(flows, "tracked.ts"), "export const tracked = 1\n")
      git("add", "-A")
      git("commit", "--quiet", "-m", "two")
      git("config", "--local", "status.showUntrackedFiles", "no")
      expect(await Effect.runPromise(SourceRevision.read(flows))).toBe(git("rev-parse", "HEAD").trim())

      await writeFile(join(flows, "flow.ts"), "export const flow = 1\n")
      // The config really hides the new file: only an explicit flag lists it.
      expect(git("status", "--porcelain")).toBe("")
      expect(git("status", "--porcelain", "--untracked-files=normal")).toBe("?? flows/flow.ts\n")

      expect(await Effect.runPromise(SourceRevision.read(flows))).toBeUndefined()
      expect(await Effect.runPromise(SourceRevision.read(root))).toBeUndefined()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 60_000)

  it.skipIf(!hasJj)("names jj's commit for a directory it holds, and nothing for an ignored one", async () => {
    const root = await mkdtemp(join(tmpdir(), "smithers-source-revision-jj-"))
    try {
      const jj = (cwd: string, ...args: ReadonlyArray<string>) =>
        execFileSync("jj", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
      const commit = (cwd: string) => jj(cwd, "log", "-r", "@", "--no-graph", "--color=never", "-T", "commit_id").trim()
      jj(root, "git", "init")
      const flows = join(root, "flows")
      const workspace = join(root, "private", "workspace")
      await mkdir(flows)
      await mkdir(workspace, { recursive: true })
      await writeFile(join(root, ".gitignore"), "/private/\n")
      await writeFile(join(flows, "flow.ts"), "export const flow = 1\n")
      await writeFile(join(workspace, "flow.ts"), "export const flow = 1\n")

      const id = commit(root)
      expect(id).toMatch(/^[0-9a-f]{40}$/)
      expect(await Effect.runPromise(SourceRevision.read(root))).toBe(id)
      expect(await Effect.runPromise(SourceRevision.read(flows))).toBe(id)

      // jj answers the enclosing checkout's id here too, but that commit holds none of these files.
      expect(commit(workspace)).toBe(id)
      expect(await Effect.runPromise(SourceRevision.read(workspace))).toBeUndefined()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 60_000)

  it("names no revision for a directory under no version control", async () => {
    const root = await mkdtemp(join(tmpdir(), "smithers-source-revision-bare-"))
    try {
      expect(await Effect.runPromise(SourceRevision.read(root))).toBeUndefined()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 60_000)
})

describe("the scoped revision reader", () => {
  it("drains stderr and returns only successful stdout", async () => {
    const output = await Effect.runPromise(
      SourceRevision.spawnReader(process.execPath, [
        "-e",
        "process.stderr.write('diagnostic'.repeat(10000)); process.stdout.write('résumé\\n')"
      ], process.cwd())
    )
    expect(output).toBe("résumé\n")
  })

  it("refuses a nonzero exit and output exceeding the byte limit", async () => {
    for (
      const program of [
        "process.stdout.write('not a revision'); process.exitCode=2",
        "process.stdout.write('x'.repeat(1000001))"
      ]
    ) {
      expect(await Effect.runPromise(SourceRevision.spawnReader(process.execPath, ["-e", program], process.cwd())))
        .toBeUndefined()
    }
  })
})
