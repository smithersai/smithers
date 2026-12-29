import { join } from "node:path"
import { githubRepository } from "../github/githubRepository.ts"
import { io, runIo } from "../io.ts"
import { runCommand } from "./runCommand.ts"
import { gitDiffFormat, runGit } from "./runGit.ts"

const DIFF_CONTEXT_LINES = 3

/**
 * Reads recorded revisions in the repository's own tool: jj where the
 * directory holds `.jj`, Git otherwise. A jj workspace beside its repository
 * has no `.git`, so commit and range reviews there can only read through jj;
 * a colocated repository reads through jj too, so a review takes the same
 * revisions its author's tool names.
 *
 * Every revision a caller passes is user text. Git reads it after
 * `--end-of-options`; jj reads it as an `=`-joined option value, so a ref
 * such as `--config=...` is a revset that fails to parse, never an option.
 *
 * @since 1.0.0
 * @category models
 */
export interface Revisions {
  /** Whether `commitDiff` reads a merge against all its parents merged, a state no commit holds. */
  readonly mergesParents: boolean
  /** The full commit id `rev` names; refuses a revision naming no commit or several. */
  readonly pin: (rev: string) => Promise<string>
  /** A commit's parents, first parent first; none for a root commit. */
  readonly parents: (commit: string) => Promise<Array<string>>
  /** Where `to` forked from `from`: Git's merge-base, jj's `fork_point`. */
  readonly forkPoint: (from: string, to: string) => Promise<string>
  /** A file's text at a commit, or `null` when no file is there. */
  readonly fileAt: (commit: string, path: string) => Promise<string | null>
  /**
   * The commit holding the working copy as it is now, or `null` where the tool
   * records none: jj snapshots the working copy into a commit, Git does not.
   */
  readonly workingCopy: () => Promise<string | null>
  /** The GitHub repository, as `owner/name`, a remote's last fetch shows holding `commit`; `""` when none does. */
  readonly publishedIn: (commit: string) => Promise<string>
  /**
   * One commit's change, as a Git-format diff. Git reads a merge against its
   * first parent; jj reads it against all its parents merged, as `jj diff` does.
   */
  readonly commitDiff: (commit: string) => Promise<string>
  /** The change from `base` to `to`, as a Git-format diff. */
  readonly rangeDiff: (base: string, to: string) => Promise<string>
}

const ids = (text: string) => text.split("\n").filter(Boolean)

/** `origin` first: it is where a clone's commits are read. */
const originFirst = (names: Array<string>) => [...names].sort((a, b) => Number(b === "origin") - Number(a === "origin"))

/** Asking every remote-tracking ref can be slow in a very large repository; a missing link is better than a long wait. */
const PUBLISHED_TIMEOUT_MS = 10_000

const gitParents = async (repoDir: string, commit: string) =>
  (await runGit(repoDir, ["rev-list", "--parents", "--max-count=1", "--end-of-options", commit])).trim().split(" ")
    .slice(1)

const git = (repoDir: string): Revisions => ({
  mergesParents: false,
  pin: async (rev) =>
    (await runGit(repoDir, ["rev-parse", "--verify", "--end-of-options", `${rev}^{commit}`], 30_000)).trim(),
  parents: (commit) => gitParents(repoDir, commit),
  forkPoint: async (from, to) => {
    const base = (await runGit(repoDir, ["merge-base", "--end-of-options", from, to])).trim()
    if (!base) throw new Error(`Cannot find merge-base between ${from} and ${to}.`)
    return base
  },
  fileAt: async (commit, path) => {
    const entry = (await runGit(repoDir, ["ls-tree", "--end-of-options", commit, "--", path])).trim()
    const [, type, sha] = entry.split(/\s+/)
    if (type !== "blob" || !sha) return null
    return runGit(repoDir, ["cat-file", "blob", sha])
  },
  workingCopy: async () => null,
  publishedIn: async (commit) => {
    const run = (args: Array<string>) => runCommand("git", args, repoDir, PUBLISHED_TIMEOUT_MS)
    const remotes = await run(["remote"])
    if (remotes.exitCode !== 0) return ""
    for (const remote of originFirst(ids(remotes.stdout))) {
      const url = await run(["remote", "get-url", "--", remote])
      const repository = url.exitCode === 0 ? githubRepository(url.stdout.trim()) : ""
      if (repository === "") continue
      const refs = await run([
        "for-each-ref",
        "--count=1",
        "--format=%(refname)",
        `--contains=${commit}`,
        `refs/remotes/${remote}/`
      ])
      if (refs.exitCode === 0 && refs.stdout.trim() !== "") return repository
    }
    return ""
  },
  commitDiff: (commit) =>
    // Without `-m`, `git show` prints nothing for a merge that needed no conflict resolved.
    runGit(repoDir, [
      "show",
      "-m",
      "--first-parent",
      ...gitDiffFormat,
      `-U${DIFF_CONTEXT_LINES}`,
      "--end-of-options",
      commit
    ]),
  rangeDiff: (base, to) =>
    runGit(repoDir, ["diff", ...gitDiffFormat, `-U${DIFF_CONTEXT_LINES}`, "--end-of-options", base, to, "--"])
})

/**
 * Runs one jj command over recorded commits, throwing on a non-zero exit.
 * `--ignore-working-copy` keeps a read from snapshotting the working copy, so
 * `@` names the working-copy commit as last recorded; `snapshot` records it first.
 */
async function runJj(repoDir: string, args: Array<string>, { snapshot = false, timeoutMs = 120_000 } = {}) {
  const result = await runCommand(
    "jj",
    [...(snapshot ? [] : ["--ignore-working-copy"]), "--color=never", "--no-pager", ...args],
    repoDir,
    timeoutMs
  )
  if (result.exitCode !== 0) throw new Error(result.stderr || result.stdout || `jj ${args.join(" ")} failed`)
  return result.stdout
}

const jj = (repoDir: string): Revisions => {
  // A jj file set; `root-file:` names one file from the workspace root, never a directory.
  const file = (path: string) => `root-file:${JSON.stringify(path)}`
  const pin = async (rev: string) => {
    const found = ids(
      await runJj(repoDir, ["log", "--no-graph", `--revisions=${rev}`, "--template", "commit_id ++ \"\\n\""])
    )
    if (found.length !== 1) throw new Error(`${rev} names ${found.length} commits; a review reads one.`)
    return found[0]!
  }
  return {
    mergesParents: true,
    pin,
    parents: async (commit) =>
      ids(
        await runJj(repoDir, [
          "log",
          "--no-graph",
          `--revisions=${commit}`,
          "--template",
          "parents.map(|p| p.commit_id() ++ \"\\n\").join(\"\")"
        ])
      ),
    forkPoint: async (from, to) => pin(`fork_point(${await pin(from)} | ${await pin(to)})`),
    fileAt: async (commit, path) =>
      ids(await runJj(repoDir, ["file", "list", `--revision=${commit}`, "--", file(path)])).length === 0
        ? null
        : runJj(repoDir, ["file", "show", `--revision=${commit}`, "--", file(path)]),
    workingCopy: async () =>
      ids(
        await runJj(repoDir, ["log", "--no-graph", "--revisions=@", "--template", "commit_id ++ \"\\n\""], {
          snapshot: true
        })
      )[0] ??
        null,
    publishedIn: async (commit) => {
      const run = (args: Array<string>) => runJj(repoDir, args, { timeoutMs: PUBLISHED_TIMEOUT_MS })
      const remotes = ids(await run(["git", "remote", "list"])).map((line) => {
        // `name url`, then the push URL in parentheses when it differs.
        const [name, url] = line.split(" ")
        return { name: name!, repository: githubRepository(url ?? "") }
      })
      for (
        const name of originFirst(remotes.filter((remote) => remote.repository !== "").map((remote) => remote.name))
      ) {
        const held = await run([
          "log",
          "--no-graph",
          "--limit=1",
          `--revisions=${commit} & ::remote_bookmarks(remote=exact:${JSON.stringify(name)})`,
          "--template",
          "commit_id ++ \"\\n\""
        ])
        if (ids(held).length > 0) return remotes.find((remote) => remote.name === name)!.repository
      }
      return ""
    },
    commitDiff: (commit) =>
      runJj(repoDir, ["diff", "--git", `--context=${DIFF_CONTEXT_LINES}`, `--revisions=${commit}`]),
    rangeDiff: (base, to) =>
      runJj(repoDir, ["diff", "--git", `--context=${DIFF_CONTEXT_LINES}`, `--from=${base}`, `--to=${to}`])
  }
}

/**
 * The {@link Revisions} reader for `repoDir`: jj when it holds `.jj`, Git otherwise.
 *
 * @since 1.0.0
 * @category constructors
 */
export async function revisionsFor(repoDir: string): Promise<Revisions> {
  return await runIo(io().fs.exists(join(repoDir, ".jj"))) ? jj(repoDir) : git(repoDir)
}
