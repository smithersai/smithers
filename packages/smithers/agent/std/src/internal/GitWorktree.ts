/**
 * Detached checkouts shared by checkpoint reads and baseline test runs.
 *
 * ## Host git never reads a file the agent can write that names a program
 *
 * The repository is the workspace's, and an agent can write its `.git`: a
 * containerised agent writes it through the bind mount. Git reads programs out
 * of that directory in more places than any list of `-c` overrides can close.
 * Hooks and `core.fsmonitor` can be overridden, but a filter driver
 * (`filter.<name>.clean`/`.smudge` in `.git/config`, selected by
 * `.git/info/attributes`) cannot: git has no switch that ignores repository
 * config or `$GIT_DIR/info/attributes`, and overriding each driver by name
 * races an agent that keeps rewriting the file.
 *
 * So the git that records and checks out trees runs against a **shadow**
 * `GIT_DIR`: a bare repository this module creates under the host's temporary
 * directory for one operation and deletes afterwards. The directory is made
 * owner-only before any workspace data is staged. Its config, hooks and
 * `info/attributes` are the ones `git init --template=` writes, which is none.
 * `GIT_CONFIG_NOSYSTEM` and `GIT_CONFIG_GLOBAL=/dev/null` drop the host's own
 * config files too, so the only settings are the ones on the command line.
 * `GIT_OBJECT_DIRECTORY` points at the workspace's object store, because objects
 * are data: git hashes and inflates them and never runs anything they say.
 *
 * What still touches the workspace repository is plain data:
 *
 * - `rev-parse` in the workspace, which resolves refs and paths and runs no
 *   hook, filter, fsmonitor or other configured program;
 * - the workspace's `config`, which is read through a descriptor checked
 *   against the file and copied to the host's temporary directory, where git
 *   reads or edits the copy and follows no `include`; an edit goes back by
 *   linking a new file in place, so no write follows a link (#4902);
 * - a copy of the workspace index into the shadow, so the recorded tree holds
 *   what the agent staged without the harness writing the agent's index; and
 * - a handful of `core.*` settings that change how bytes are hashed
 *   ({@link dataSettings}), each accepted only as a bare word.
 *
 * A materialized checkout gets its own standalone `.git`, written by this
 * module as files, so a container can still run git in it: `HEAD` names the
 * commit, `objects/info/alternates` points back at the workspace's objects by a
 * relative path, and `index` is the one the checkout was written from. Host git
 * never uses that directory; it is the container's.
 *
 * @since 1.0.0
 */

import { ambientEnvironment, type ChildProcessSpawner } from "@smthrs/kernel/ChildProcessSpawner"
import { Effect } from "effect"
import * as StdError from "../StdError.ts"
import * as Exec from "./Exec.ts"

const failed = (message: string, code: StdError.Code = "command_failed") => new StdError.StdError({ code, message })

/**
 * Settings that stop the workspace repository from naming a program for the
 * `rev-parse` this module runs in it. `rev-parse` runs none of them; these keep
 * that true if a later call is added beside it.
 */
const hostGitSettings = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false"] as const

/** Host config files git would otherwise read, removed from every shadow command. */
const isolated = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" } as const

/**
 * Workspace settings that change how a tree is hashed or compared, carried
 * onto the shadow so a checkpoint records what the agent's own git would.
 * None of them names a program.
 */
const dataSettings = /^core\.(autocrlf|eol|safecrlf|filemode|symlinks|ignorecase|precomposeunicode)$/

/** A setting value this module will repeat to git: a bare word, never a command. */
const bareWord = /^[A-Za-z0-9_-]+$/

/**
 * How long one host command of this module may run. A stalled mount or a
 * repository on a dead network filesystem would otherwise hang the tool call
 * that asked. Ten minutes is the `bash` flow's own default.
 */
const hostTimeoutMs = 600_000

/**
 * Bytes kept per stream of one host command. Every answer read here is a
 * path, a commit, or a config listing; more than this is refused, never cut,
 * because a cut answer would be parsed as a whole one.
 */
const hostCaptureBytes = 16 * 1024 * 1024

const run = (command: string, args: ReadonlyArray<string>, env?: Readonly<Record<string, string>>) =>
  Exec.exec(command, {
    args,
    ...(env === undefined ? {} : { env }),
    timeoutMs: hostTimeoutMs,
    maxCaptureBytes: hostCaptureBytes,
    overflow: "refuse"
  }).pipe(
    Effect.mapError((error) =>
      failed(`${command} could not run: ${error.message}`, error.code === "timeout" ? "timeout" : "command_failed")
    )
  )

/**
 * Runs host git in the workspace at `root`, for `rev-parse` only.
 *
 * @category utilities
 * @since 1.0.0
 */
const git = (root: string, args: ReadonlyArray<string>) => run("git", [...hostGitSettings, "-C", root, ...args])

const resolveCommit = (root: string, refs: ReadonlyArray<string>) =>
  Effect.gen(function*() {
    for (const ref of refs) {
      const answer = yield* git(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])
      const commit = answer.stdout.trim()
      if (answer.exitCode === 0 && commit !== "") return { ref, commit }
    }
    return yield* Effect.fail(failed(`No commit resolves from ${refs.join(" or ")} in ${root}.`, "not_found"))
  })

/**
 * Where one workspace repository keeps what the shadow needs, as its own git
 * reports it.
 *
 * @category models
 * @since 1.0.0
 */
export interface Repository {
  /** The root the caller named, without a trailing slash. */
  readonly root: string
  /** The same directory, as git canonicalizes it. */
  readonly toplevel: string
  /** The common git directory, which holds config and objects. */
  readonly common: string
  /** The workspace index. */
  readonly index: string
  readonly objectFormat: string
  /** {@link dataSettings} as `-c` arguments. */
  readonly settings: ReadonlyArray<string>
}

const temporaryRoot = (): string => {
  const env = ambientEnvironment()
  const configured = [env.TMPDIR, env.TEMP, env.TMP].find((value) => value !== undefined && value !== "")
  // Git for Windows and its shell have different /tmp roots. An absolute
  // drive path with forward slashes names the same directory to both.
  return configured === undefined ? "/tmp" : configured.replace(/\\/g, "/").replace(/\/+$/, "")
}

/** The exit status the config script refuses with; `git config` never uses it. */
const refusedStatus = 77

/**
 * `$1` is the workspace's common git directory as the host opened it, `$2` the
 * host's temporary directory, and `$3` `read` or `write`; the rest are
 * `git config` arguments.
 *
 * The agent can replace `config` with a symbolic link to any host file, and
 * git follows one both when it reads the file and when it renames its lock
 * file over it (#4902). So host git never opens the workspace's `config`. The
 * shell enters `$1` by its physical path and refuses unless that is still `$1`
 * (in either spelling Git for Windows uses),
 * opens `config` and refuses unless the open file is the one regular file
 * named there with one link, and copies it to a file in `$2`. Git reads or
 * edits that copy. An edit goes back as a new file beside `config`, linked
 * over that name by `ln -nf`, which replaces the name and never writes
 * through it. `stat -c` is GNU and BusyBox, `stat -f` is BSD, whose
 * `/dev/fd` reports another device, so BSD compares inode and links only.
 */
const configScript = [
  "set -eC",
  "cd -P -- \"$1\"",
  "here=$(pwd -P)",
  // Git for Windows prints `C:/...` where its shell prints `/c/...`; `pwd -W` is its spelling.
  `if [ "$here" != "$1" ] && [ "$(pwd -W 2>/dev/null)" != "$1" ]; then echo "$1 now resolves to $here, not the repository the host opened" >&2; exit ${refusedStatus}; fi`,
  "copy=$(mktemp -- \"$2/smithers-git-config-XXXXXXXX\")",
  "next=\"config.smithers-${copy##*-}\"",
  "trap 'rm -f -- \"$copy\" \"$copy.lock\" \"$next\"' EXIT",
  "ident() { stat -c '%d %i %h' \"$@\" 2>/dev/null || stat -f '%i %l' \"$@\"; }",
  `if [ -L config ]; then echo "$1/config is a symbolic link, which host git never follows" >&2; exit ${refusedStatus}; fi`,
  "if [ -e config ]; then",
  `  if [ ! -f config ]; then echo "$1/config is not a regular file" >&2; exit ${refusedStatus}; fi`,
  "  exec 3< config",
  "  opened=$(ident -L /dev/fd/3)",
  `  if [ -L config ] || [ "$opened" != "$(ident config)" ] || [ "\${opened##* }" != 1 ]; then echo "$1/config is linked elsewhere or was replaced while it was read" >&2; exit ${refusedStatus}; fi`,
  "  cat <&3 >| \"$copy\"",
  "  exec 3<&-",
  "fi",
  "mode=$3",
  "shift 3",
  "git --git-dir=/dev/null config --file \"$copy\" \"$@\"",
  "if [ \"$mode\" = write ]; then cat -- \"$copy\" > \"$next\"; ln -nf -- \"$next\" config; fi"
].join("\n")

const configAccess = (repository: Pick<Repository, "common">, mode: "read" | "write", args: ReadonlyArray<string>) =>
  run("sh", ["-c", configScript, "sh", repository.common, temporaryRoot(), mode, ...args], isolated).pipe(
    Effect.flatMap((result) =>
      result.exitCode === refusedStatus
        ? Effect.fail(failed(result.stderr.trim(), "permission_denied"))
        : Effect.succeed(result)
    )
  )

/**
 * Reads the workspace's config file as a file, never as a repository, through
 * {@link configScript}.
 *
 * `--git-dir=/dev/null` stops git discovering any repository around the host's
 * working directory, and `--file` reads the one file without `include`s.
 *
 * @category utilities
 * @since 1.0.0
 */
const config = (repository: Pick<Repository, "common">, args: ReadonlyArray<string>) =>
  configAccess(repository, "read", args)

/**
 * Edits the workspace's config file as {@link config} reads it, and puts the
 * edit back without writing through a link.
 *
 * @category utilities
 * @since 1.0.0
 */
const writeConfig = (repository: Pick<Repository, "common">, args: ReadonlyArray<string>) =>
  configAccess(repository, "write", args)

const open = (root: string): Effect.Effect<Repository, StdError.StdError, ChildProcessSpawner> =>
  Effect.gen(function*() {
    const stripped = root.replace(/\/+$/, "")
    const answer = yield* git(stripped, [
      "rev-parse",
      "--path-format=absolute",
      "--show-toplevel",
      "--git-common-dir",
      "--git-path",
      "index",
      "--show-object-format"
    ])
    const [toplevel, common, index, objectFormat] = answer.stdout.split("\n").map((line) => line.trim())
    if (
      answer.exitCode !== 0 || toplevel === undefined || toplevel === "" || common === undefined || common === "" ||
      index === undefined || index === "" || objectFormat === undefined || !bareWord.test(objectFormat)
    ) {
      return yield* Effect.fail(failed(`${stripped} is not a git work tree: ${answer.stderr.trim()}`))
    }
    const found = yield* config({ common }, ["--get-regexp", dataSettings.source])
    const settings = found.exitCode === 0
      ? found.stdout.split("\n").flatMap((line) => {
        const [key, value] = line.trim().split(/\s+/)
        return key !== undefined && value !== undefined && dataSettings.test(key) && bareWord.test(value)
          ? ["-c", `${key}=${value}`]
          : []
      })
      : []
    return { root: stripped, toplevel, common, index, objectFormat, settings }
  })

const remove = (path: string) =>
  run("rm", ["-rf", "--", path]).pipe(
    Effect.flatMap((removed) => removed.exitCode === 0 ? Effect.void : Effect.fail(failed(removed.stderr.trim())))
  )

/**
 * A harness-owned `GIT_DIR` over one workspace's objects.
 *
 * @category models
 * @since 1.0.0
 */
export interface Shadow {
  readonly path: string
  readonly repository: Repository
  /** Runs host git with the shadow as `GIT_DIR`, and `workTree` as its work tree when given. */
  readonly git: (
    args: ReadonlyArray<string>,
    workTree?: string
  ) => Effect.Effect<Exec.ExecResult, StdError.StdError, ChildProcessSpawner>
  /**
   * Copies the workspace index into the shadow, with its modification time, so
   * the shadow never writes the agent's own.
   *
   * The time is part of what git reads. It trusts an entry's recorded stat
   * unless the entry is at least as new as the index file, in whole seconds;
   * a copy stamped at the moment of copying made every entry look older, and a
   * same-size edit from the second the index was written was recorded as the
   * committed bytes (#3431). The time is taken before the bytes are read, so
   * an index rewritten meanwhile leaves the copy looking older, never newer.
   */
  readonly adoptIndex: Effect.Effect<void, StdError.StdError, ChildProcessSpawner>
}

/** The `adoptIndex` script: `$1` is the workspace index, `$2` the shadow's. */
const adoptIndexScript = [
  "set -C",
  "if [ -e \"$1\" ]",
  "then : > \"$2.at\" && touch -r \"$1\" -- \"$2.at\" && cat -- \"$1\" > \"$2\" && touch -r \"$2.at\" -- \"$2\" && rm -f -- \"$2.at\"",
  "fi"
].join("; ")

const shadowOf = (repository: Repository, path: string): Shadow => ({
  path,
  repository,
  git: (args, workTree) =>
    run(
      "git",
      [
        `--git-dir=${path}`,
        ...(workTree === undefined ? [] : [`--work-tree=${workTree}`]),
        ...hostGitSettings,
        ...repository.settings,
        ...args
      ],
      { ...isolated, GIT_OBJECT_DIRECTORY: `${repository.common}/objects` }
    ),
  adoptIndex: run("sh", [
    "-c",
    adoptIndexScript,
    "sh",
    repository.index,
    `${path}/index`
  ]).pipe(
    Effect.flatMap((copied) =>
      copied.exitCode === 0
        ? Effect.void
        : Effect.fail(failed(`Could not read the workspace index: ${copied.stderr.trim()}`))
    )
  )
})

/**
 * Runs `use` with a fresh {@link Shadow} over `repository`, and deletes the
 * shadow however `use` ends.
 *
 * @category utilities
 * @since 1.0.0
 */
const withShadow = <A, E, R>(
  repository: Repository,
  use: (shadow: Shadow) => Effect.Effect<A, E, R>
): Effect.Effect<A, E | StdError.StdError, R | ChildProcessSpawner> =>
  Effect.gen(function*() {
    const path = `${temporaryRoot()}/smithers-git-${globalThis.crypto.randomUUID()}`
    return yield* Effect.acquireUseRelease(
      Effect.succeed(path),
      () =>
        Effect.gen(function*() {
          const created = yield* run(
            "git",
            ["init", "--quiet", "--bare", "--template=", `--object-format=${repository.objectFormat}`, path],
            isolated
          )
          if (created.exitCode !== 0) {
            return yield* Effect.fail(failed(`Could not create a shadow repository: ${created.stderr.trim()}`))
          }
          const secured = yield* run("chmod", ["--", "700", path])
          if (secured.exitCode !== 0) {
            return yield* Effect.fail(failed(`Could not secure a shadow repository: ${secured.stderr.trim()}`))
          }
          return yield* use(shadowOf(repository, path))
        }),
      () =>
        remove(path).pipe(
          Effect.catch((error) =>
            Effect.logWarning("could not remove a shadow repository").pipe(
              Effect.annotateLogs({ path, reason: error.message })
            )
          )
        )
    )
  })

/** `to` relative to `from`, both absolute POSIX paths. */
const relative = (from: string, to: string): string => {
  const source = from.split("/").filter((part) => part !== "")
  const target = to.split("/").filter((part) => part !== "")
  let shared = 0
  while (shared < source.length && shared < target.length && source[shared] === target[shared]) shared++
  return [...source.slice(shared).map(() => ".."), ...target.slice(shared)].join("/")
}

/**
 * The config of a checkout's own `.git`, for the container's git.
 *
 * Only {@link dataSettings}, already restricted to bare words, reach it.
 */
const checkoutConfig = (repository: Repository): string => {
  const sha1 = repository.objectFormat === "sha1"
  const lines = [
    "[core]",
    `\trepositoryformatversion = ${sha1 ? 0 : 1}`,
    "\tbare = false",
    ...repository.settings.filter((_, index) => index % 2 === 1).map((setting) => {
      const [key, value] = setting.split("=")
      return `\t${key?.slice("core.".length)} = ${value}`
    }),
    ...(sha1 ? [] : ["[extensions]", `\tobjectformat = ${repository.objectFormat}`])
  ]
  return `${lines.join("\n")}\n`
}

/** Fails with `message` and the command's stderr unless it exited 0. */
const succeeded = (result: Exec.ExecResult, message: string) =>
  result.exitCode === 0 ? Effect.void : Effect.fail(failed(`${message}: ${result.stderr.trim()}`))

/**
 * Measures which staging directory shares the filesystem of the checkout's
 * parent `$1`: the shadow `$2`, the workspace root's parent `$3`, or the host
 * cache directory `$4`. Prints one line each for the parent, the shadow, the
 * root's parent (`unwritable` when the host user cannot create a stage there)
 * and the cache (empty unless both others missed and it could be created).
 * `stat -c` is GNU and BusyBox, `stat -f` is BSD; an empty line means neither
 * answered.
 */
const measure = [
  "set -e",
  "mkdir -p -- \"$1\"",
  "dev() { stat -c %d -- \"$1\" 2>/dev/null || stat -f %d -- \"$1\" 2>/dev/null || echo; }",
  "t=$(dev \"$1\")",
  "s=$(dev \"$2\")",
  "if [ -w \"$3\" ]; then b=$(dev \"$3\"); else b=unwritable; fi",
  "c=",
  "if [ -n \"$t\" ] && [ \"$t\" != \"$s\" ] && [ \"$t\" != \"$b\" ] && [ -n \"$4\" ] && mkdir -p -m 700 -- \"$4\" 2>/dev/null; then c=$(dev \"$4\"); fi",
  "printf '%s\\n' \"$t\" \"$s\" \"$b\" \"$c\""
].join("; ")

/**
 * The host user's cache directory for checkout stages: `$XDG_CACHE_HOME`, or
 * `~/.cache`, under `smithers`. Empty when neither is an absolute path.
 */
const cacheRoot = (windows: boolean): string => {
  const env = ambientEnvironment()
  const absolute = (value: string | undefined) => {
    if (value === undefined) return undefined
    // A drive-relative path would depend on the process's current directory.
    // A Windows drive prefix is an ordinary relative name on POSIX hosts.
    if (windows && /^(?:[a-z]:[\\/]|\\\\[^\\]+\\[^\\]+)/i.test(value)) {
      return value.replaceAll("\\", "/").replace(/\/+$/, "")
    }
    return value.startsWith("/") ? value.replace(/\/+$/, "") : undefined
  }
  const xdg = absolute(env.XDG_CACHE_HOME)
  if (xdg) return `${xdg}/smithers`
  const home = absolute(env.HOME)
  return home ? `${home}/.cache/smithers` : ""
}

/**
 * Moves the staged checkout `$1` into the directory `$2` under the name `$3`
 * in one `rename`, then proves the directory there is the one that was staged.
 * The staging directory is on the same filesystem, so `mv` renames and never
 * copies.
 *
 * The shell first enters `$2` by its physical path and refuses unless that
 * lies under the real path of the workspace root `$4`. The rename then names
 * the target relative to that directory, so a parent the agent swaps for a
 * symlink, before or after the check, cannot carry the checkout out of the
 * workspace.
 */
const publish = [
  "set -e",
  "root=$(cd -P -- \"$4\" && pwd -P)",
  "cd -P -- \"$2\"",
  "here=$(pwd -P)",
  "case \"$here\" in \"$root\"|\"$root\"/*) ;; *) echo \"$2 resolves to $here, outside the workspace $root\" >&2; exit 1 ;; esac",
  "if [ -e \"./$3\" ] || [ -L \"./$3\" ]; then echo \"$2/$3 already exists\" >&2; exit 1; fi",
  "staged=$(ls -di -- \"$1\" | awk '{print $1}')",
  "mv -- \"$1\" \"./$3\"",
  "if [ -L \"./$3\" ] || [ ! -d \"./$3\" ]; then echo \"$2/$3 was replaced while it was written\" >&2; exit 1; fi",
  "moved=$(ls -di -- \"./$3\" | awk '{print $1}')",
  "if [ \"$staged\" != \"$moved\" ]; then echo \"$2/$3 was replaced while it was written\" >&2; exit 1; fi"
].join("; ")

/**
 * Checks `commit`'s tree out at the new directory `host`, with a standalone
 * `.git` the container's git can use.
 *
 * Host git never writes into an agent-writable directory. The tree and its
 * `.git` are written into a staging directory the agent cannot reach: inside
 * the shadow, or, when the host's temporary directory is another filesystem,
 * beside the workspace root or under the host user's cache directory. One
 * `rename` then gives the finished directory its name under the workspace. A
 * path the agent swaps for a symlink cannot redirect a write: a symlink at
 * `host` fails the call before the rename, and a parent that resolves outside
 * the workspace root fails it before the rename too.
 */
const checkout = (shadow: Shadow, host: string, commit: string) =>
  Effect.gen(function*() {
    const repository = shadow.repository
    const parent = host.slice(0, host.lastIndexOf("/"))
    const name = host.slice(host.lastIndexOf("/") + 1)
    // Git prints absolute drive paths with forward slashes. The caller may
    // have opened the very same workspace with native Windows separators.
    const windows = /^(?:[a-z]:[\\/]|\\\\|\/\/)/i.test(repository.toplevel)
    const root = windows ? repository.root.replaceAll("\\", "/") : repository.root
    const directory = root.slice(0, root.lastIndexOf("/")) || "/"
    const beside = windows && /^[a-z]:$/i.test(directory) ? `${directory}/` : directory
    const cache = cacheRoot(windows)
    const stage = `checkout-${globalThis.crypto.randomUUID()}`
    const besideStage = `${beside.replace(/\/+$/, "")}/.smithers-${stage}`
    const cacheStage = `${cache}/${stage}`
    const measured = yield* run("sh", ["-c", measure, "sh", parent, shadow.path, beside, cache])
    yield* succeeded(measured, `Could not check out ${commit}`)
    const [target, inShadow, besideRoot, inCache] = measured.stdout.split("\n").map((line) => line.trim())
    const scratch = target === undefined || target === "" || target === inShadow
      ? undefined
      : target === besideRoot
      ? besideStage
      : target === inCache
      ? cacheStage
      : undefined
    const base = target === undefined || target === ""
      ? undefined
      : target === inShadow
      ? shadow.path
      : scratch
    if (base === undefined) {
      const unwritable = besideRoot === "unwritable" ? " (not writable by this user)" : ""
      return yield* Effect.fail(
        failed(
          `Could not check out ${commit}: neither ${shadow.path} nor ${beside}${unwritable} nor ${
            cache === "" ? "a cache directory" : cache
          } is on the filesystem of ${parent}`
        )
      )
    }
    const staged = `${base}/${name}`
    const objects = relative(
      `${repository.toplevel}${host.slice(repository.root.length)}/.git/objects`,
      `${repository.common}/objects`
    )
    const write = Effect.gen(function*() {
      const prepared = yield* run("sh", [
        "-c",
        [
          "set -eC",
          ...(scratch !== undefined ? ["mkdir -m 700 -- \"$1\""] : []),
          "mkdir -- \"$2\" \"$2/.git\" \"$2/.git/objects\" \"$2/.git/objects/info\" \"$2/.git/refs\"",
          "printf '%s\\n' \"$3\" > \"$2/.git/HEAD\"",
          "printf '%s\\n' \"$4\" > \"$2/.git/objects/info/alternates\"",
          "printf '%s' \"$5\" > \"$2/.git/config\""
        ].join("; "),
        "sh",
        base,
        staged,
        commit,
        objects,
        checkoutConfig(repository)
      ])
      yield* succeeded(prepared, `Could not check out ${commit}`)
      const written = yield* shadow.git(["read-tree", "--reset", "-u", "--end-of-options", commit], staged)
      yield* succeeded(written, `Could not check out ${commit}`)
      const indexed = yield* run("sh", [
        "-c",
        "set -C; cat -- \"$1\" > \"$2\"",
        "sh",
        `${shadow.path}/index`,
        `${staged}/.git/index`
      ])
      yield* succeeded(indexed, `Could not check out ${commit}`)
      const moved = yield* run("sh", ["-c", publish, "sh", staged, parent, name, repository.root])
      yield* succeeded(moved, `Could not check out ${commit}`)
    })
    return yield* scratch !== undefined
      ? write.pipe(Effect.ensuring(remove(scratch).pipe(Effect.ignore)))
      : write
  })

const withDetachedWorktree = <A, E, R>(
  repository: Repository,
  prefix: string,
  commit: string,
  use: (host: string) => Effect.Effect<A, E, R>
): Effect.Effect<A, E | StdError.StdError, R | ChildProcessSpawner> =>
  Effect.gen(function*() {
    // Allocate on execution, including when the same Effect is run twice.
    // Never remove an existing checkout: another call may still be using it.
    const host = `${repository.root}/${prefix}-${globalThis.crypto.randomUUID()}`
    return yield* Effect.acquireUseRelease(
      Effect.succeed(host),
      () =>
        Effect.gen(function*() {
          yield* withShadow(repository, (shadow) => checkout(shadow, host, commit))
          return yield* use(host)
        }),
      // A checkout left behind is a stale copy of the repository inside the
      // workspace. Walks prune it, but the operator must still hear about it.
      () =>
        remove(host).pipe(
          Effect.catch((error) =>
            Effect.logWarning("could not remove a scratch checkout").pipe(
              Effect.annotateLogs({ path: host, reason: error.message })
            )
          )
        )
    )
  })

/**
 * Internal Git operations used by both checkpoint and baseline leases.
 *
 * @category utilities
 * @since 1.0.0
 */
export const GitWorktree = { config, git, open, resolveCommit, withDetachedWorktree, withShadow, writeConfig }
