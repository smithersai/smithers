/**
 * An isolated Git adapter. Every operation runs in a private bare repository
 * under the host's state directory; the user's checkout is only ever fetched
 * from, so its tracked, untracked, ignored and dirty bytes, its index, refs,
 * hooks and configuration are never written. Hooks and user configuration are
 * disabled for every command.
 *
 * Local-first sync finds the latest certified common ancestor of a local and
 * a host tip and replays the local commits onto the host tip in a private
 * worktree, preserving authorship; a textual conflict moves nothing and keeps
 * both original tips.
 *
 * @since 1.0.0
 */

import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import { randomUUID } from "node:crypto"
import * as Fs from "node:fs"
import * as Path from "node:path"
import { gitArguments } from "../replay/GitArguments.ts"
import { type Exited, run, runBytes, type RunOptions, type SpawnError } from "./Process.ts"

/**
 * Why a Git command failed.
 *
 * @category errors
 * @since 1.0.0
 */
export class GitError extends Data.TaggedError("GitError")<{
  readonly args: string
  readonly code: number | null
  readonly stderr: string
}> {}

const devNull = "/dev/null"

const environment = (extra: Readonly<Record<string, string>>): Record<string, string> => ({
  PATH: String(process.env["PATH"]),
  HOME: devNull,
  LANG: "C",
  LC_ALL: "C",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: devNull,
  GIT_TERMINAL_PROMPT: "0",
  GIT_COMMITTER_NAME: "smithers-ci",
  GIT_COMMITTER_EMAIL: "ci@smithers.invalid",
  ...extra
})

/** Where and how one Git command runs. */
interface GitOptions {
  readonly gitDir?: string
  readonly cwd?: string
  readonly input?: string
  readonly env?: Readonly<Record<string, string>>
}

/** Run one Git command, answering its output as `start` collects it. */
const invoke = <A>(
  args: ReadonlyArray<string>,
  options: GitOptions,
  start: (
    command: string,
    argv: ReadonlyArray<string>,
    options: RunOptions
  ) => Effect.Effect<Omit<Exited, "stdout"> & { readonly stdout: A }, SpawnError>
): Effect.Effect<A, GitError> =>
  Effect.gen(function*() {
    const argv = [
      "-c",
      `core.hooksPath=${devNull}`,
      "-c",
      "protocol.file.allow=always",
      ...(options.gitDir === undefined ? [] : [`--git-dir=${options.gitDir}`]),
      ...args
    ]
    const exited = yield* Effect.mapError(
      start("git", gitArguments(argv), { cwd: options.cwd, env: environment(options.env ?? {}), input: options.input }),
      (error: SpawnError) => new GitError({ args: args.join(" "), code: null, stderr: error.detail })
    )
    if (exited.code !== 0) {
      return yield* new GitError({ args: args.join(" "), code: exited.code, stderr: exited.stderr })
    }
    return exited.stdout
  })

/**
 * Run one Git command against a private repository (`gitDir`) or in a private worktree (`cwd`).
 *
 * @category commands
 * @since 1.0.0
 * @throws {never}
 */
export const git = (args: ReadonlyArray<string>, options: GitOptions = {}): Effect.Effect<string, GitError> =>
  Effect.map(invoke(args, options, run), (stdout) => stdout.trim())

/**
 * Create the private bare repository at `gitDir` when it does not exist.
 *
 * @category repositories
 * @since 1.0.0
 * @throws {never}
 */
export const initPrivate = (gitDir: string): Effect.Effect<void, GitError> =>
  Fs.existsSync(Path.join(gitDir, "HEAD")) ? Effect.void : Effect.asVoid(git(["init", "--bare", "-q", gitDir]))

/**
 * Fetch a checkout's branches into the private repository under `refs/smithers/mirror/<name>/`; answer its `HEAD`.
 *
 * @category repositories
 * @since 1.0.0
 * @throws {never}
 */
export const isolate = (
  gitDir: string,
  source: string,
  name: string
): Effect.Effect<string, GitError> =>
  Effect.gen(function*() {
    yield* initPrivate(gitDir)
    yield* git([
      "fetch",
      "--no-tags",
      "--quiet",
      "--no-write-fetch-head",
      "--update-shallow",
      source,
      `+refs/heads/*:refs/smithers/mirror/${name}/heads/*`,
      `+HEAD:refs/smithers/mirror/${name}/HEAD`
    ], { gitDir })
    return yield* git(["rev-parse", `refs/smithers/mirror/${name}/HEAD`], { gitDir })
  })

/**
 * A commit's tree and parents.
 *
 * @category objects
 * @since 1.0.0
 */
export interface CommitInfo {
  readonly oid: string
  readonly tree: string
  readonly parents: ReadonlyArray<string>
}

/**
 * Read one commit.
 *
 * @category objects
 * @since 1.0.0
 * @throws {never}
 */
export const commitInfo = (gitDir: string, oid: string): Effect.Effect<CommitInfo, GitError> =>
  Effect.map(git(["log", "-1", "--format=%H %T %P", oid], { gitDir }), (line) => {
    const [commit, tree, ...parents] = line.split(" ").filter((part) => part.length > 0)
    return { oid: commit!, tree: tree!, parents }
  })

/**
 * The first-parent chain after `base` (exclusive, or the root when `null`) up to `tip`, oldest first.
 *
 * @category objects
 * @since 1.0.0
 * @throws {never}
 */
export const firstParents = (
  gitDir: string,
  base: string | null,
  tip: string
): Effect.Effect<ReadonlyArray<string>, GitError> =>
  Effect.map(
    git(["rev-list", "--first-parent", "--reverse", base === null ? tip : `${base}..${tip}`], { gitDir }),
    (out) => out.split("\n").filter((line) => line.length > 0)
  )

/**
 * Whether `ancestor` is `descendant` or one of its ancestors (`git merge-base --is-ancestor`): a fast-forward from
 * `ancestor` to `descendant`. Diverged siblings and unrelated histories answer `false`; a missing object fails.
 *
 * @category objects
 * @since 1.0.0
 * @throws {never}
 */
export const isAncestor = (
  gitDir: string,
  ancestor: string,
  descendant: string
): Effect.Effect<boolean, GitError> =>
  Effect.catchTag(
    Effect.as(git(["merge-base", "--is-ancestor", ancestor, descendant], { gitDir }), true),
    "GitError",
    (error) => error.code === 1 ? Effect.succeed(false) : Effect.fail(error)
  )

/**
 * The value of a ref, or `null` when it does not exist.
 *
 * @category refs
 * @since 1.0.0
 * @throws {never}
 */
export const readRef = (gitDir: string, ref: string): Effect.Effect<string | null, GitError> =>
  Effect.catchTag(
    git(["rev-parse", "-q", "--verify", ref], { gitDir }),
    "GitError",
    (error) => error.code === 1 ? Effect.succeed(null) : Effect.fail(error)
  )

/**
 * The latest ancestor common to `local` and `remote` that `certified` holds, or `null` when none is.
 *
 * @category sync
 * @since 1.0.0
 * @throws {never}
 */
export const certifiedBase = (
  gitDir: string,
  local: string,
  remote: string,
  certified: ReadonlySet<string>
): Effect.Effect<string | null, GitError> =>
  Effect.gen(function*() {
    const common = yield* Effect.orElseSucceed(git(["merge-base", local, remote], { gitDir }), () => "")
    if (common === "") return null
    const chain = yield* firstParents(gitDir, null, common)
    return [...chain].reverse().find((oid) => certified.has(oid)) ?? null
  })

/**
 * One commit's replay: its source oid, the oid it was replayed as, and whether the new base already held its change
 * (it is kept as an empty commit, so the line keeps every commit in order and the map stays complete).
 *
 * @category models
 * @since 1.0.0
 */
export interface ReplayEntry {
  readonly source: string
  readonly target: string
  readonly empty: boolean
}

/**
 * The outcome of replaying commits onto a new base.
 *
 * @category models
 * @since 1.0.0
 */
export type Replayed =
  | {
    readonly tag: "replayed"
    readonly tip: string
    /** Every replayed commit, in order: none is ever left out. */
    readonly map: ReadonlyArray<ReplayEntry>
  }
  | { readonly tag: "conflict"; readonly at: string }

/**
 * Replay `commits` (oldest first) onto `onto` in a private worktree under `scratch`, preserving authorship. Each
 * replay has its own uniquely named worktree, so concurrent replays never collide; a merge commit is replayed as its
 * change against its first parent, and a commit whose change the new base already holds is kept as an empty commit
 * and marked empty, never silently dropped.
 *
 * @category sync
 * @since 1.0.0
 * @throws {never}
 */
export const replay = (
  gitDir: string,
  onto: string,
  commits: ReadonlyArray<string>,
  scratch: string
): Effect.Effect<Replayed, GitError> =>
  Effect.gen(function*() {
    const worktree = Path.join(scratch, `replay-${onto.slice(0, 12)}-${randomUUID()}`)
    yield* git(["worktree", "prune"], { gitDir })
    yield* git(["worktree", "add", "--detach", "--quiet", worktree, onto], { gitDir })
    // The worktree is scratch: failing to remove it never changes what the replay answered.
    const cleanup = Effect.ignore(git(["worktree", "remove", "--force", worktree], { gitDir }))
    return yield* Effect.ensuring(
      Effect.gen(function*() {
        const map: Array<ReplayEntry> = []
        let head = onto
        for (const oid of commits) {
          const merge = (yield* commitInfo(gitDir, oid)).parents.length > 1
          const picked = yield* Effect.result(
            git(["cherry-pick", "--keep-redundant-commits", "--allow-empty", ...(merge ? ["-m", "1"] : []), oid], {
              cwd: worktree
            })
          )
          if (picked._tag === "Failure") {
            yield* Effect.ignore(git(["cherry-pick", "--abort"], { cwd: worktree }))
            return { tag: "conflict" as const, at: oid }
          }
          const next = yield* git(["rev-parse", "HEAD"], { cwd: worktree })
          const empty = (yield* git(["rev-parse", `${next}^{tree}`], { cwd: worktree })) ===
            (yield* git(["rev-parse", `${head}^{tree}`], { cwd: worktree }))
          map.push({ source: oid, target: next, empty })
          head = next
        }
        return { tag: "replayed" as const, tip: head, map }
      }),
      cleanup
    )
  })

/**
 * Local-first sync: replay the commits `local` holds after the certified base onto `remote`.
 *
 * @category sync
 * @since 1.0.0
 * @throws {never}
 */
export const syncRebase = (options: {
  readonly gitDir: string
  readonly local: string
  readonly remote: string
  readonly certified: ReadonlySet<string>
  readonly scratch: string
}): Effect.Effect<
  { readonly base: string | null; readonly replayed: ReadonlyArray<string>; readonly result: Replayed | null },
  GitError
> =>
  Effect.gen(function*() {
    const { gitDir, local, remote } = options
    const base = yield* certifiedBase(gitDir, local, remote, options.certified)
    if (base === null) return { base, replayed: [], result: null }
    const mine = yield* firstParents(gitDir, base, local)
    const shared = new Set(yield* firstParents(gitDir, base, remote))
    const replayed = mine.filter((oid) => !shared.has(oid))
    const result = yield* replay(gitDir, remote, replayed, options.scratch)
    return { base, replayed, result }
  })

/**
 * Apply one `git update-ref --stdin` transaction; every line is verified before any ref moves.
 *
 * @category refs
 * @since 1.0.0
 * @throws {never}
 */
export const transaction = (gitDir: string, lines: ReadonlyArray<string>): Effect.Effect<void, GitError> =>
  Effect.asVoid(
    git(["update-ref", "--stdin"], { gitDir, input: ["start", ...lines, "prepare", "commit", ""].join("\n") })
  )

/**
 * Store text as a blob and answer its oid.
 *
 * @category objects
 * @since 1.0.0
 * @throws {never}
 */
export const writeBlob = (gitDir: string, text: string): Effect.Effect<string, GitError> =>
  git(["hash-object", "-w", "--stdin"], { gitDir, input: text })

/**
 * Read a blob's text.
 *
 * @category objects
 * @since 1.0.0
 * @throws {never}
 */
export const readBlob = (gitDir: string, oid: string): Effect.Effect<string, GitError> =>
  git(["cat-file", "blob", oid], { gitDir })

const OBJECT_ID = /^[0-9a-f]{4,64}$/

/**
 * Read many blobs' text through one `git cat-file --batch`, each requested once, by oid. The answer is framed by each
 * object's byte count, so multi-byte text decodes exactly; a missing object or one that is not a blob fails.
 *
 * @category objects
 * @since 1.0.0
 * @throws {never}
 */
export const readBlobs = (
  gitDir: string,
  oids: Iterable<string>
): Effect.Effect<ReadonlyMap<string, string>, GitError> => {
  const wanted = [...new Set(oids)]
  const args = ["cat-file", "--batch"]
  const failure = (detail: string) => new GitError({ args: args.join(" "), code: null, stderr: detail })
  if (wanted.length === 0) return Effect.succeed(new Map())
  const malformed = wanted.find((oid) => !OBJECT_ID.test(oid))
  if (malformed !== undefined) return Effect.fail(failure(`not an object id: ${JSON.stringify(malformed)}`))
  return Effect.flatMap(invoke(args, { gitDir, input: `${wanted.join("\n")}\n` }, runBytes), (bytes) => {
    const out = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const blobs = new Map<string, string>()
    let at = 0
    // Git answers in request order: `<oid> <type> <size>\n<content>\n`, or `<name> missing\n`.
    for (const oid of wanted) {
      const eol = out.indexOf(0x0a, at)
      const header = out.toString("utf8", at, eol < 0 ? out.length : eol)
      const [, type, size] = header.split(" ")
      const start = eol + 1
      const end = start + Number(size)
      if (eol < 0 || type !== "blob" || !/^\d+$/.test(size ?? "") || out[end] !== 0x0a) {
        return Effect.fail(failure(`${oid}: ${header.length > 0 ? header : "no answer"}`))
      }
      blobs.set(oid, out.toString("utf8", start, end))
      at = end + 1
    }
    return Effect.succeed(blobs)
  })
}

/**
 * The patch a commit makes to its first parent, for a change digest.
 *
 * @category objects
 * @since 1.0.0
 * @throws {never}
 */
export const patchOf = (gitDir: string, oid: string): Effect.Effect<string, GitError> =>
  git(["diff-tree", "-p", "--root", "--no-commit-id", "-r", oid], { gitDir })

/**
 * Check a commit out into a fresh private worktree at `directory`.
 *
 * @category repositories
 * @since 1.0.0
 * @throws {never}
 */
export const materialize = (gitDir: string, oid: string, directory: string): Effect.Effect<void, GitError> =>
  Effect.gen(function*() {
    Fs.rmSync(directory, { recursive: true, force: true })
    yield* git(["worktree", "prune"], { gitDir })
    yield* git(["worktree", "add", "--detach", "--quiet", directory, oid], { gitDir })
  })

/**
 * Remove a private worktree and its directory; a worktree already gone is removed.
 *
 * @category repositories
 * @since 1.0.0
 * @throws {never}
 */
export const removeWorktree = (gitDir: string, directory: string): Effect.Effect<void, GitError> =>
  Effect.gen(function*() {
    yield* Effect.ignore(git(["worktree", "remove", "--force", directory], { gitDir }))
    yield* Effect.try({
      try: () => Fs.rmSync(directory, { recursive: true, force: true }),
      catch: (cause) => new GitError({ args: "worktree remove", code: null, stderr: String(cause) })
    })
    yield* git(["worktree", "prune"], { gitDir })
  })
