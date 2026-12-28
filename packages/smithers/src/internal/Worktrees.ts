/**
 * Worktrees for people and agents: one branch, one folder, no second copy of
 * the repository where the disk allows it.
 *
 * Every worktree is an ordinary Git linked worktree. Git, editors and agents
 * need to know nothing about it, and `git worktree remove` works. What this
 * module adds is kept in the repository's shared Git directory:
 *
 *     smithers/worktrees/
 *       records/NAME.json   what NAME is; written before its folder exists
 *       locks/NAME.sqlite   held while a process changes NAME
 *       bases/COMMIT/       one immutable checkout, shared by every worktree
 *       overlays/NAME/      the edits of one overlay worktree
 *
 * A record is written before its folder and removed after it, so a process
 * killed at any step leaves something `gc` can finish.
 *
 * @since 1.0.0
 */

import { createHash, randomBytes } from "node:crypto"
import { constants } from "node:fs"
import * as Fs from "node:fs/promises"
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import * as CliError from "../CliError.ts"
import * as Files from "./WorktreeFiles.ts"

const refuse = (code: string, message: string): CliError.Refused =>
  new CliError.Refused({ fault: "user", class: "conflict", code, message })

/** What is on disk for one worktree.
 * @category models
 * @since 1.0.0
 */
export interface Record {
  readonly version: 1
  readonly name: string
  readonly path: string
  readonly base: string
  readonly strategy: Files.Strategy
  readonly createdAt: string
  /** The branch it was created on. The folder may be on another one by now. */
  readonly branch: string | null
  /** The branch did not exist before, so an unused one goes with the folder. */
  readonly madeBranch: boolean
  readonly state: "creating" | "ready" | "removing"
  /** Where the folder's volume is attached, when it is not the repository's. */
  readonly volume?: string | undefined
  /** Where the folder moved before its files are deleted. */
  readonly trash?: string | undefined
}

/** One line of `list`.
 * @category models
 * @since 1.0.0
 */
export interface Entry {
  readonly name: string
  readonly branch: string | null
  readonly path: string
  readonly base: string
  readonly strategy: Files.Strategy
  readonly createdAt: string
  /** `busy`: another process is changing it. `interrupted`: such a process died. */
  readonly state: "ready" | "busy" | "interrupted" | "missing" | "unmounted" | "unreachable"
}

/** What one worktree holds that exists nowhere else.
 * @category models
 * @since 1.0.0
 */
export interface Status extends Entry {
  readonly commitsAhead: number
  readonly changedFiles: number
  readonly changedBytes: number
  /** What removing the folder would lose, one sentence each. */
  readonly unsaved: ReadonlyArray<string>
  /** Processes whose working directory is inside. */
  readonly inUseBy: ReadonlyArray<number>
  readonly removable: boolean
}

/** A new worktree.
 * @category models
 * @since 1.0.0
 */
export interface Created extends Entry {
  /** Why this strategy was chosen. */
  readonly storage: string
  readonly notes: ReadonlyArray<string>
}

/** The committed and uncommitted changes of one worktree against its base.
 * @category models
 * @since 1.0.0
 */
export interface Diff {
  readonly name: string
  readonly base: string
  readonly files: ReadonlyArray<
    { readonly path: string; readonly added: number | null; readonly removed: number | null }
  >
  readonly patch: string
}

/** Leftovers a collection found.
 * @category models
 * @since 1.0.0
 */
export interface Collected {
  readonly dryRun: boolean
  readonly removed: ReadonlyArray<string>
  readonly kept: ReadonlyArray<string>
}

/** How to create a worktree.
 * @category models
 * @since 1.0.0
 */
export interface CreateOptions {
  readonly from?: string | undefined
  readonly detach?: boolean | undefined
  readonly directory?: string | undefined
  readonly strategy?: Files.Strategy | undefined
}

// These package managers link every file from a store. A link cannot leave its
// filesystem, and an overlay mount is one of its own.
const linkedInstalls = new Set(["pnpm-lock.yaml", "bun.lock", "bun.lockb"])

// Folders a tool makes again from tracked files. Only these may go with a
// worktree without asking, and only where Git ignores them.
const rebuildable: ReadonlyArray<readonly [folder: RegExp, beside: string | undefined]> = [
  [/^(?:node_modules|\.next|\.turbo|\.parcel-cache)$/, "package.json"],
  [/^(?:\.?zig-cache|zig-out)$/, "build.zig"],
  [/^target$/, "Cargo.toml"],
  [/^__pycache__$/, undefined]
]

// A Git hook sets these for its own repository. They would lead every command
// here to that one.
const namesRepository = new Set([
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_COMMON_DIR",
  "GIT_DIR",
  "GIT_GRAFT_FILE",
  "GIT_IMPLICIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_NAMESPACE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_PREFIX",
  "GIT_QUARANTINE_PATH",
  "GIT_REPLACE_REF_BASE",
  "GIT_SHALLOW_FILE",
  "GIT_WORK_TREE"
])

// Git keeps these in the worktree's own folder until the operation ends. They
// may name commits and edits that nothing else does.
const unfinished: ReadonlyArray<readonly [file: string, operation: string]> = [
  ["rebase-merge", "rebase"],
  ["rebase-apply", "rebase"],
  ["MERGE_HEAD", "merge"],
  ["CHERRY_PICK_HEAD", "cherry-pick"],
  ["REVERT_HEAD", "revert"],
  ["BISECT_LOG", "bisect"]
]

const unmountedNote = "NOT-MOUNTED.txt"
// As long as the longest command another process may be waiting for.
const lockWaitMillis = 15 * 60 * 1000
const orphanWaitMillis = 10 * 1000
// A worktree cannot have this name: folder names never start with a dot.
const catalog = ".catalog"
const staleScratchMillis = 60 * 60 * 1000

const plural = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? "" : "s"}`

/** The folder name of a branch. `feat/login` becomes `feat-login`.
 * @category constructors
 * @since 1.0.0
 */
export const folderName = (branch: string): string => {
  const name = branch.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[-.]+|[-.]+$/g, "")
  if (name === "" || name.length > 100) {
    throw new CliError.UsageError({ message: `Choose a shorter name with a letter or digit, not ${branch}` })
  }
  return name
}

/** Open the worktrees of the repository that contains `cwd`.
 * @category constructors
 * @since 1.0.0
 */
export const open = async (host: Files.Host, cwd: string) => {
  // Hooks and monitors belong to a person's checkout. Everything else in
  // their Git configuration applies, such as filters and safe.directory.
  const environment = {
    ...Object.fromEntries(Object.entries(host.environment).filter(([name]) => !namesRepository.has(name))),
    GIT_TERMINAL_PROMPT: "0",
    LC_ALL: "C"
  }
  const git = async (
    directory: string,
    args: ReadonlyArray<string>,
    options: { readonly index?: string; readonly tree?: string; readonly input?: string } = {}
  ): Promise<Buffer> =>
    host.run("git", [
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "core.fsmonitor=false",
      "-c",
      "maintenance.auto=false",
      "-c",
      "gc.auto=0",
      "-c",
      "checkout.workers=0",
      ...args
    ], {
      cwd: directory,
      env: {
        ...environment,
        ...(options.index === undefined ? {} : { GIT_INDEX_FILE: options.index }),
        ...(options.tree === undefined ? {} : { GIT_DIR: common, GIT_WORK_TREE: options.tree })
      },
      input: options.input
    })
  const ask = async (directory: string, ...args: Array<string>): Promise<string> =>
    (await git(directory, args)).toString().trim()
  const quiet = (work: Promise<string>): Promise<string | undefined> => work.then((said) => said, () => undefined)
  const zeros = async (directory: string, ...args: Array<string>): Promise<Array<string>> =>
    (await git(directory, args)).toString().split("\0").filter((field) => field !== "")

  let common = ""
  try {
    common = await Fs.realpath(resolve(cwd, await ask(cwd, "rev-parse", "--git-common-dir")))
  } catch (cause) {
    if (!await Files.present(cwd)) throw refuse("not_a_repository", `There is no folder ${cwd}.`)
    if (cause instanceof Files.CommandFailed && cause.missing) {
      throw refuse("git_missing", "Install Git first. Worktrees are Git worktrees.")
    }
    if (cause instanceof Error && !/not a git repository/i.test(cause.message)) throw cause
    throw refuse("not_a_repository", `No Git repository contains ${cwd}. Run this inside a checkout.`)
  }
  // A bare repository has no checkout of its own, and so no installs to reuse.
  const top = await quiet(ask(cwd, "rev-parse", "--show-toplevel").then((path) => Fs.realpath(path)))
  const main = basename(common) === ".git" ? dirname(common) : common
  const hashBytes = await quiet(ask(common, "rev-parse", "--show-object-format")) === "sha256" ? 32 : 20

  const state = join(common, "smithers", "worktrees")
  const records = join(state, "records")
  const locks = join(state, "locks")
  const bases = join(state, "bases")
  const overlays = join(state, "overlays")
  const scratches = join(state, "tmp")
  const recordFile = (name: string) => join(records, name + ".json")
  const baseTree = (commit: string) => join(bases, commit, "tree")
  const layersOf = (record: Record): Files.Layers => ({
    lower: baseTree(record.base),
    directory: join(overlays, record.name)
  })

  const prepare = async (): Promise<void> => {
    for (const path of [records, locks, bases, overlays, scratches]) {
      await Fs.mkdir(path, { recursive: true, mode: 0o700 })
    }
    if (await Fs.realpath(state) !== state) {
      throw refuse("redirected_state", `${state} is a link. Remove it, then retry.`)
    }
  }

  const withScratch = async <A>(use: (scratch: string) => Promise<A>): Promise<A> => {
    const scratch = await Fs.mkdtemp(join(scratches, "work-"))
    try {
      return await use(scratch)
    } finally {
      await Files.discard(scratch)
    }
  }

  // The kernel drops an SQLite lock when its process dies, however it dies.
  const { DatabaseSync } = await import("node:sqlite")
  const claim = (name: string): (() => void) | undefined => {
    const lock = new DatabaseSync(join(locks, name + ".sqlite"))
    try {
      lock.exec("BEGIN IMMEDIATE")
      return () => lock.close()
    } catch (cause) {
      lock.close()
      if ((cause as { readonly errcode?: number }).errcode === 5) return undefined
      throw cause
    }
  }
  const holding = async <A>(name: string, work: () => Promise<A>): Promise<A> => {
    const deadline = Date.now() + lockWaitMillis
    let release = claim(name)
    while (release === undefined) {
      if (Date.now() > deadline) {
        throw refuse(
          "worktree_busy",
          `Another process is still changing ${name === catalog ? "the shared checkouts" : name}. Retry later.`
        )
      }
      await sleep(25 + Math.random() * 50)
      release = claim(name)
    }
    try {
      return await work()
    } finally {
      release()
    }
  }
  const holdingCatalog = <A>(work: () => Promise<A>): Promise<A> => holding(catalog, work)

  const write = async (record: Record): Promise<void> => {
    const next = join(scratches, `${record.name}-${randomBytes(6).toString("hex")}.json`)
    const file = await Fs.open(next, "wx", 0o600)
    try {
      await file.writeFile(JSON.stringify(record, undefined, 2) + "\n")
      await file.sync()
    } finally {
      await file.close()
    }
    await Fs.rename(next, recordFile(record.name))
  }
  const read = async (name: string): Promise<Record | undefined> => {
    const text = await Fs.readFile(recordFile(name), "utf8").catch(() => undefined)
    if (text === undefined) return undefined
    try {
      const record = JSON.parse(text) as Record
      // `Fix` and `fix` are one file on most Macs.
      const same = record.name === name || record.name.toLowerCase() === name.toLowerCase()
      if (record.version === 1 && same && isAbsolute(record.path)) return record
    } catch { /* The same answer as for a record of a later version. */ }
    throw refuse("unknown_record", `This version of Smithers cannot read ${recordFile(name)}. Update Smithers.`)
  }
  const every = async (): Promise<Array<Record>> => {
    const names = (await Fs.readdir(records).catch(() => [])).filter((file) => file.endsWith(".json")).sort()
    const found = await Promise.all(names.map((file) => read(file.slice(0, -5))))
    return found.filter((record) => record !== undefined)
  }
  const existing = async (name: string): Promise<Record> => {
    const record = await read(folderName(name))
    if (record !== undefined) return record
    const known = (await every()).map((other) => other.name)
    throw refuse(
      "unknown_worktree",
      `No worktree is named ${name}. ${known.length === 0 ? "There are none yet." : `Known: ${known.join(", ")}.`}`
    )
  }

  /** Git's own folder for a worktree, by the link in its files. */
  const linkOf = async (record: Record): Promise<string | undefined> => {
    const link = await Fs.readFile(join(record.path, ".git"), "utf8").catch(() => undefined)
    const target = /^gitdir: (.*)$/m.exec(link ?? "")?.[1]
    const admin = target === undefined ? undefined : resolve(record.path, target)
    return admin?.startsWith(join(common, "worktrees") + sep) ? admin : undefined
  }
  /** The same folder by its link back, for a worktree whose files are gone. */
  const adminOf = async (record: Record): Promise<string | undefined> => {
    const linked = await linkOf(record)
    if (linked !== undefined) return linked
    for (const name of await Fs.readdir(join(common, "worktrees")).catch(() => [])) {
      const admin = join(common, "worktrees", name)
      const back = await Fs.readFile(join(admin, "gitdir"), "utf8").catch(() => undefined)
      if (back !== undefined && resolve(admin, back.trim()) === join(record.path, ".git")) return admin
    }
    return undefined
  }

  /** Where the volume of a folder is attached, when it is not the repository's. */
  const volumeOf = async (folder: string): Promise<string | undefined> => {
    const { device } = await host.volume(folder)
    if (device === (await host.volume(common)).device) return undefined
    let at = folder
    while (dirname(at) !== at && (await host.volume(dirname(at))).device === device) at = dirname(at)
    return at
  }
  const isAttached = async (volume: string): Promise<boolean> =>
    dirname(volume) === volume ||
    await Files.present(volume) && (await host.volume(volume)).device !== (await host.volume(dirname(volume))).device

  const noteUnmounted = (record: Record): Promise<void> =>
    Fs.writeFile(
      join(record.path, unmountedNote),
      "The files of this worktree are safe, but not mounted, usually since a restart.\n" +
        `Run: smithers worktrees status ${record.name}\n`
    )

  const heal = async (record: Record): Promise<void> => {
    if (record.strategy !== "overlay" || await Files.mounted(host, record.path)) return
    await Fs.mkdir(record.path, { recursive: true })
    await noteUnmounted(record)
    // Files written while the mount was gone would disappear below it.
    const strays = (await Fs.readdir(record.path)).filter((name) => name !== unmountedNote)
    if (strays.length > 0) {
      throw refuse(
        "unmounted_edits",
        `${record.path} was not mounted when ${strays.join(", ")} was written there. Move it away, then retry.`
      )
    }
    await Files.mount(host, record.path, layersOf(record))
  }

  const stateOf = async (record: Record): Promise<Entry["state"]> => {
    if (record.state !== "ready") {
      const release = claim(record.name)
      release?.()
      return release === undefined ? "busy" : "interrupted"
    }
    // Its edits are below the repository, even when the folder is deleted.
    if (record.strategy === "overlay" && !await Files.mounted(host, record.path)) return "unmounted"
    if (await linkOf(record) !== undefined) return "ready"
    return record.volume !== undefined && !await isAttached(record.volume) ? "unreachable" : "missing"
  }

  const entryOf = async (record: Record, at?: Entry["state"]): Promise<Entry> => {
    const now = at ?? await stateOf(record)
    const branch = now === "ready"
      ? await quiet(ask(record.path, "symbolic-ref", "--quiet", "--short", "HEAD")) ?? null
      : record.branch
    return {
      name: record.name,
      branch,
      path: record.path,
      base: record.base,
      strategy: record.strategy,
      createdAt: record.createdAt,
      state: now
    }
  }

  const list = async (): Promise<ReadonlyArray<Entry>> => Promise.all((await every()).map((record) => entryOf(record)))

  const isRebuildable = async (root: string, folder: string): Promise<boolean> => {
    const rule = rebuildable.find(([name]) => name.test(basename(folder)))
    return rule !== undefined && (rule[1] === undefined || await Files.present(join(root, dirname(folder), rule[1])))
  }

  const bytesOf = async (root: string, paths: ReadonlyArray<string>): Promise<number> => {
    const sizes = await Promise.all(paths.map((path) => Fs.lstat(join(root, path)).then((stat) => stat.size, () => 0)))
    return sizes.reduce((sum, size) => sum + size, 0)
  }

  /** Commits that go with the worktree, for each place that has some. */
  const lonelyCommits = async (record: Record, admin: string, head: string | undefined): Promise<Array<Lonely>> => {
    const lonely: Array<Lonely> = []
    // Git also keeps refs for one worktree alone, such as those of a bisect.
    const held = head === undefined ? undefined : await ask(
      common,
      "for-each-ref",
      "--count=1",
      "--format=%(refname)",
      "--contains",
      head,
      "refs/heads",
      "refs/tags",
      "refs/remotes"
    )
    if (held === "") {
      const ahead = Number(await ask(common, "rev-list", "--count", `${record.base}..${head}`))
      const short = head!.slice(0, 12)
      lonely.push({
        what: `${plural(Math.max(ahead, 1), "commit")} on no branch: ${short}`,
        keep: `Run \`git branch NAME ${short}\``
      })
    }
    // The repositories of submodules are in Git's folder for the worktree.
    const repositories = await repositoriesIn(join(admin, "modules"))
    if (repositories.length === 0) return lonely
    const published = (await zeros(common, "ls-tree", "-r", "-z", record.base))
      .filter((line) => line.startsWith("160000 ")).map((line) => line.split(/[ \t]/)[2]!)
    let count = 0
    for (const at of repositories) {
      const place = ["--git-dir", at, "--work-tree", at]
      const wanted = ["HEAD", "--branches", "--glob=refs/stash*", "--not", "--remotes", "--tags", ...published]
      count += Number(await ask(at, ...place, "rev-list", "--ignore-missing", "--count", ...wanted))
    }
    if (count > 0) {
      lonely.push({
        what: `${plural(count, "submodule commit")} on no remote`,
        keep: `Push from the repositories in ${join(admin, "modules")}`
      })
    }
    return lonely
  }

  const repositoriesIn = async (folder: string): Promise<Array<string>> => {
    const names = await Fs.readdir(folder, { withFileTypes: true }).catch(() => [])
    const isRepository = names.some(({ name }) => name === "HEAD")
    const inside = isRepository ? names.filter(({ name }) => name === "modules") : names
    const nested = inside.filter((entry) => entry.isDirectory()).map(({ name }) => repositoriesIn(join(folder, name)))
    return [...(isRepository ? [folder] : []), ...(await Promise.all(nested)).flat()]
  }

  interface Lonely {
    readonly what: string
    /** How to keep them. */
    readonly keep: string
  }
  interface Findings {
    readonly status: Status
    /** The part of `unsaved` that is never deleted. */
    readonly commits: ReadonlyArray<Lonely>
  }
  const inspect = async (record: Record, processes: ReadonlyArray<Files.Process>): Promise<Findings> => {
    const entry = await entryOf(record)
    const admin = await linkOf(record)
    if (entry.state !== "ready" || admin === undefined) return { status: unread(entry), commits: [] }
    const at = record.path
    const [head, porcelain, flags, ignored, operations] = await Promise.all([
      // A branch without a commit has none.
      quiet(ask(at, "rev-parse", "--verify", "--quiet", "HEAD^{commit}")),
      zeros(at, "--no-optional-locks", "status", "--porcelain", "--no-renames", "--untracked-files=all", "-z"),
      zeros(at, "ls-files", "-v", "-z"),
      zeros(at, "ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"),
      Fs.readdir(admin)
    ])
    const inUseBy = processes
      .filter(({ directory }) => directory === at || directory.startsWith(at + sep))
      .map(({ pid }) => pid)
    const changed = porcelain.map((line) => line.slice(3))
    // Git does not report edits to these files, so say that it cannot know.
    // Most files of a sparse checkout have the mark because they are absent.
    let hidden = 0
    for (const line of flags) if (/^[a-zS] /.test(line) && await Files.present(join(at, line.slice(2)))) hidden++
    const precious: Array<string> = []
    for (const path of ignored) if (!await isRebuildable(at, path)) precious.push(path)
    const operation = unfinished.find(([file]) => operations.includes(file))?.[1]
    // An overlay has a lock of our own.
    const locked = record.strategy !== "overlay" && operations.includes("locked")
    const commits = await lonelyCommits(record, admin, head)
    const unsaved = [
      ...(changed.length > 0 ? [`${plural(changed.length, "uncommitted file")}: ${sample(changed)}`] : []),
      ...(precious.length > 0 ? [`${plural(precious.length, "ignored path")}: ${sample(precious)}`] : []),
      ...(hidden > 0 ? [`${plural(hidden, "file")} marked assume-unchanged or skip-worktree`] : []),
      ...(operation === undefined ? [] : [`an unfinished ${operation}`]),
      ...(locked ? ["a lock from `git worktree lock`"] : []),
      ...commits.map(({ what }) => what)
    ]
    return {
      status: {
        ...entry,
        commitsAhead: head === undefined ? 0 : Number(await ask(at, "rev-list", "--count", `${record.base}..${head}`)),
        changedFiles: changed.length,
        changedBytes: await bytesOf(at, changed),
        unsaved,
        inUseBy,
        removable: unsaved.length === 0 && inUseBy.length === 0
      },
      commits
    }
  }
  const unread = (entry: Entry, problem?: string): Status => ({
    ...entry,
    commitsAhead: 0,
    changedFiles: 0,
    changedBytes: 0,
    unsaved: problem === undefined ? [] : [problem],
    inUseBy: [],
    removable: false
  })

  const status = async (name?: string): Promise<ReadonlyArray<Status>> => {
    const chosen = name === undefined ? await every() : [await existing(name)]
    const processes = await Files.processes(host)
    return Promise.all(chosen.map(async (record) => {
      // One worktree that cannot be read or mounted must not hide the others.
      try {
        if (record.state === "ready" && await stateOf(record) === "unmounted") {
          await holding(record.name, async () => {
            const current = await read(record.name)
            if (current?.state === "ready") await heal(current)
          })
        }
        return (await inspect(record, processes)).status
      } catch (cause) {
        return unread(await entryOf(record), (cause as Error).message)
      }
    }))
  }

  const locationOf = async (directory: string | undefined): Promise<string> => {
    if (directory !== undefined) {
      const chosen = resolve(cwd, directory)
      if (top !== undefined && (chosen === top || chosen.startsWith(top + sep))) {
        const ignored = await quiet(ask(top, "check-ignore", relative(top, chosen) + sep + "x"))
        if (ignored === undefined) {
          throw new CliError.UsageError({
            message:
              `${chosen} is inside the checkout, where Git would list it as untracked. Choose a folder outside it`
          })
        }
      }
      return chosen
    }
    const beside = main + ".worktrees"
    const writable = await Fs.access(
      await Files.present(beside) ? beside : dirname(beside),
      constants.W_OK
    ).then(() => true, () => false)
    if (writable) return beside
    const id = createHash("sha256").update(main).digest("hex").slice(0, 8)
    return join(host.home, ".smithers", "worktrees", `${basename(main)}-${id}`)
  }

  /** Files the commit has at paths Git's own checkout would write. */
  const publishBase = async (commit: string): Promise<void> => {
    if (await Files.present(baseTree(commit))) {
      const now = new Date()
      return Fs.utimes(join(bases, commit), now, now)
    }
    await withScratch(async (scratch) => {
      const next = join(scratch, "base")
      const tree = join(next, "tree")
      const index = join(scratch, "index")
      await Fs.mkdir(next)
      const older = await newestBase(commit)
      if (older === undefined) {
        const { free, needed } = await space(commit)
        if (free < needed + 64 * 1024 * 1024) {
          throw refuse("disk_full", `The first worktree needs ${Math.ceil(needed / 1048576)} MiB of free disk.`)
        }
        await Fs.mkdir(tree)
      } else {
        // Two commits of one repository share almost every file. Both trees
        // are immutable, and Git replaces a file rather than writing into it,
        // so ordinary links are safe here on every filesystem.
        await linkTree(baseTree(older), tree)
        await git(tree, ["-c", "index.version=2", "read-tree", older], { index, tree })
        // Git rewrites every file whose times it does not know, and a
        // rewritten file shares nothing.
        await freshen(index, tree)
      }
      await git(tree, ["read-tree", "--reset", "-u", commit], { index, tree })
      await Fs.rename(next, join(bases, commit))
    })
  }

  const space = async (commit: string): Promise<{ readonly free: number; readonly needed: number }> => {
    const volume = await Fs.statfs(state)
    let needed = 0
    for (const line of await zeros(common, "ls-tree", "-r", "-l", "-z", commit)) {
      const size = Number(line.slice(0, line.indexOf("\t")).split(/\s+/)[3])
      if (!Number.isNaN(size)) needed += size
    }
    return { free: volume.bavail * volume.bsize, needed }
  }

  const newestBase = async (commit: string): Promise<string | undefined> => {
    const found = await Promise.all(
      (await Fs.readdir(bases)).map(async (name) => [name, (await Fs.stat(join(bases, name))).mtimeMs] as const)
    )
    const newest = found.sort((a, b) => b[1] - a[1])[0]?.[0]
    if (newest === undefined) return undefined
    // Attributes decide how files are written. Where they differ, an unchanged
    // file may need other bytes, so start again.
    const changed = await quiet(ask(common, "diff-tree", "-r", "--name-only", newest, commit))
    return changed === undefined || /(?:^|\/)\.gitattributes$/m.test(changed) ? undefined : newest
  }

  const linkTree = async (from: string, to: string): Promise<void> => {
    await Fs.mkdir(to)
    const entries = await Fs.readdir(from, { withFileTypes: true })
    for (let at = 0; at < entries.length; at += 64) {
      await Promise.all(
        entries.slice(at, at + 64).map(async (entry) => {
          const [source, target] = [join(from, entry.name), join(to, entry.name)]
          if (entry.isDirectory()) await linkTree(source, target)
          else if (entry.isSymbolicLink()) await Fs.symlink(await Fs.readlink(source), target)
          else await Fs.link(source, target)
        })
      )
    }
  }

  const undo = async (record: Record): Promise<void> => {
    if (record.strategy === "overlay" && await Files.mounted(host, record.path)) await Files.unmount(host, record.path)
    // Something else may have taken the path since the record was written.
    const contents = await Fs.readdir(record.path).catch(() => [])
    const ours = await linkOf(record) !== undefined || contents.every((name) => name === unmountedNote)
    if (ours) await Files.discard(record.path)
    await quiet(ask(common, "worktree", "remove", "--force", "--force", record.path))
    if (record.madeBranch) await dropUnusedBranch(record)
    await Files.discard(join(overlays, record.name))
    await Files.discard(recordFile(record.name))
  }

  const dropUnusedBranch = async (record: Record): Promise<void> => {
    const ref = `refs/heads/${record.branch}`
    // Another checkout may be on it by now, or this one was moved with Git.
    const checkouts = await ask(common, "worktree", "list", "--porcelain")
    if (checkouts.split("\n").includes(`branch ${ref}`)) return
    // Compare and delete in one step: a commit made meanwhile keeps the branch.
    const dropped = await quiet(ask(common, "update-ref", "-d", ref, record.base))
    if (dropped !== undefined) await quiet(ask(common, "config", "--remove-section", `branch.${record.branch}`))
  }

  interface Point {
    readonly base: string
    readonly branch: string | null
    readonly madeBranch: boolean
    /** `git worktree add OPTIONS PATH REVISION` */
    readonly options: ReadonlyArray<string>
    readonly revision: string
    /** The branch on `origin` that a new branch follows. */
    readonly upstream?: string
  }
  const commit = async (revision: string): Promise<string | undefined> =>
    quiet(ask(top ?? common, "rev-parse", "--verify", "--quiet", "--end-of-options", `${revision}^{commit}`))
  const startingPoint = async (branch: string, options: CreateOptions): Promise<Point> => {
    const from = options.from ?? "HEAD"
    if (options.detach === true) {
      const base = await commit(from)
      if (base === undefined) throw noCommit(from, options.from !== undefined)
      return { base, branch: null, madeBranch: false, options: ["--detach"], revision: base }
    }
    if (await quiet(ask(common, "check-ref-format", "--branch", branch)) === undefined) {
      throw new CliError.UsageError({ message: `Git does not accept ${branch} as a branch name` })
    }
    const local = await commit(`refs/heads/${branch}`)
    if (local !== undefined) {
      if (options.from !== undefined) {
        throw refuse("branch_exists", `Branch ${branch} exists. Omit --from to open it, or choose another name.`)
      }
      return { base: local, branch, madeBranch: false, options: [], revision: branch }
    }
    const remote = options.from === undefined ? await commit(`refs/remotes/origin/${branch}`) : undefined
    if (remote !== undefined) {
      return {
        base: remote,
        branch,
        madeBranch: true,
        // By commit: a fetch may move the branch on origin at any time.
        options: ["--no-track", "-b", branch],
        revision: remote,
        upstream: `origin/${branch}`
      }
    }
    const base = await commit(from)
    if (base === undefined) throw noCommit(from, options.from !== undefined)
    return { base, branch, madeBranch: true, options: ["--no-track", "-b", branch], revision: base }
  }
  const noCommit = (from: string, asked: boolean) =>
    asked
      ? refuse("unknown_revision", `Git finds no commit named ${from}.`)
      : refuse("no_commits", "This repository has no commit yet. Commit once, then retry.")

  /**
   * pnpm and Bun install a dependency once for the whole filesystem. In an
   * overlay they would copy or download it for every worktree instead, which
   * costs far more than the overlay saves.
   */
  const suited = async (found: Files.Capability, commit: string): Promise<Files.Capability> => {
    if (found.strategy !== "overlay") return found
    const lockfile = (await zeros(common, "ls-tree", "--name-only", "-z", commit)).find((name) =>
      linkedInstalls.has(name)
    )
    return lockfile === undefined ? found : {
      strategy: "copy",
      reason: `${lockfile} means installs are links into a package store, and links cannot enter an overlay mount.`
    }
  }

  const choose = async (options: CreateOptions, base: string, location: string): Promise<Files.Capability> => {
    const { strategy } = options
    const sparse = await quiet(ask(top ?? common, "config", "--type=bool", "core.sparseCheckout")) === "true"
    if (strategy !== undefined) {
      const works = await withScratch((scratch) => Files.supports(host, strategy, scratch, location))
      if (!works || sparse && strategy !== "copy") {
        throw refuse(
          "strategy_unavailable",
          `${sparse ? "A sparse checkout" : location} cannot use ${strategy}. Omit --strategy to use what works.`
        )
      }
      return { strategy, reason: "Chosen with --strategy." }
    }
    if (sparse) return { strategy: "copy", reason: "This checkout is sparse, so Git writes only the chosen files." }
    return suited(await withScratch((scratch) => Files.capability(host, scratch, location)), base)
  }

  /** Whether a worktree is what `create` was asked for. */
  const answers = async (record: Record, path: string, branch: string, options: CreateOptions): Promise<boolean> =>
    record.path === path && record.branch === (options.detach === true ? null : branch) &&
    (options.detach !== true && options.from === undefined || await commit(options.from ?? "HEAD") === record.base)

  const create = async (branch: string, options: CreateOptions = {}): Promise<Created> => {
    const name = folderName(branch)
    await prepare()
    const location = await locationOf(options.directory)
    await Fs.mkdir(location, { recursive: true })
    const path = join(await Fs.realpath(location), name)
    const describe = async (record: Record, storage: string): Promise<Created> => ({
      ...await entryOf(record, "ready"),
      storage,
      notes: await Files.present(join(path, ".gitmodules"))
        ? ["Submodules are empty. Run `git submodule update --init` in the worktree."]
        : []
    })
    return holding(name, async () => {
      let storage = ""
      let record: Record | undefined
      let earlier: Record | undefined
      try {
        await holdingCatalog(async () => {
          await Fs.mkdir(dirname(path), { recursive: true })
          const before = await read(name)
          // We hold the lock of a process that had not finished, so it is dead.
          const standing = before === undefined || before.state === "ready" ? before : await finish(before)
          if (standing !== undefined) {
            if (before!.state === "creating" && await answers(standing, path, branch, options)) {
              earlier = standing
              return
            }
            throw refuse(
              "worktree_exists",
              await Files.present(standing.path)
                ? `${standing.name} exists at ${standing.path}, made for ${standing.branch ?? standing.base}.`
                : `The folder of ${standing.name} is gone. Run \`smithers worktrees gc\`, then retry.`
            )
          }
          if (await Files.present(path)) throw refuse("path_exists", `${path} exists and is not a worktree.`)
          const point = await startingPoint(branch, options)
          const { reason, strategy } = await choose(options, point.base, dirname(path))
          storage = reason
          if (strategy !== "copy") await publishBase(point.base)
          record = {
            version: 1,
            name,
            path,
            base: point.base,
            strategy,
            createdAt: new Date().toISOString(),
            branch: point.branch,
            madeBranch: point.madeBranch,
            volume: await volumeOf(dirname(path)),
            state: "creating"
          }
          await write(record)
          await git(top ?? common, [
            "worktree",
            "add",
            "--quiet",
            "--no-checkout",
            ...point.options,
            path,
            point.revision
          ])
          if (point.upstream !== undefined) {
            await git(common, ["branch", "--quiet", `--set-upstream-to=${point.upstream}`, branch])
          }
          if (point.revision !== point.base && await ask(path, "rev-parse", "HEAD") !== point.base) {
            throw refuse("branch_moved", `${branch} moved while its worktree was made. Retry.`)
          }
        })
        if (earlier !== undefined) {
          await heal(earlier)
          return await describe(earlier, "An interrupted command had already made it.")
        }
        // The record names its base, so no collection takes that.
        // Other processes may create worktrees while this one fills its own.
        await fill(record!)
        const ready: Record = { ...record!, state: "ready" }
        const made = await describe(ready, storage)
        // Last, so that a worktree with this state is always complete.
        await write(ready)
        return made
      } catch (cause) {
        const started = record
        if (started !== undefined) await holdingCatalog(() => undo(started))
        throw cause
      }
    })
  }
  const fill = async (record: Record): Promise<void> => {
    if (record.strategy === "copy") {
      await git(record.path, ["reset", "--hard", "--quiet"])
      return
    }
    if (record.strategy === "overlay") {
      const { directory } = layersOf(record)
      await Fs.mkdir(join(directory, "work"), { recursive: true })
      await Fs.mkdir(join(directory, "upper"))
      await Fs.copyFile(join(record.path, ".git"), join(directory, "upper", ".git"))
      // Without its .git file the bare folder is no checkout, so nobody can
      // commit the deletion of every file while the mount is gone.
      await Fs.rm(join(record.path, ".git"))
      await noteUnmounted(record)
      await Files.mount(host, record.path, layersOf(record))
      // Git prunes a worktree whose .git file it cannot find.
      await git(common, ["worktree", "lock", "--reason", "Smithers mounts this folder", record.path])
    } else {
      await Files.reproduceInto(host, record.strategy, baseTree(record.base), record.path)
    }
    await git(record.path, ["-c", "index.version=2", "read-tree", record.base])
    const index = resolve(record.path, await ask(record.path, "rev-parse", "--git-path", "index"))
    await freshen(index, record.path)
  }

  const freshen = async (index: string, tree: string): Promise<void> => {
    const fresh = await Files.freshIndex(await Fs.readFile(index), tree, hashBytes)
    if (fresh === undefined) return
    await Fs.writeFile(index + ".fresh", fresh)
    await Fs.rename(index + ".fresh", index)
  }

  const diff = async (name: string): Promise<Diff> => {
    const found = await existing(name)
    return holding(found.name, async () => {
      // It may have been removed or replaced while this waited.
      const record = await existing(found.name)
      const now = await stateOf({ ...record, state: "ready" })
      if (now === "unmounted") await heal(record)
      else if (now !== "ready") throw gone(record, now)
      return withScratch(async (scratch) => {
        // A private index lists new files without staging them for the person.
        const index = join(scratch, "index")
        const real = resolve(record.path, await ask(record.path, "rev-parse", "--git-path", "index"))
        await Fs.copyFile(real, index)
        // Git reads files as new as the index again, since their times prove
        // nothing. A copy with a later time would hide such an edit.
        const at = new Date(Math.floor((await Fs.stat(real)).mtimeMs))
        await Fs.utimes(index, at, at)
        await git(record.path, ["add", "--intent-to-add", "--", "."], { index })
        const compare = ["diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--no-color"]
        const [numbers, patch] = await Promise.all([
          git(record.path, [...compare, "--numstat", "-z", record.base, "--"], { index }),
          git(record.path, [...compare, "--binary", "--full-index", record.base, "--"], { index })
        ])
        const files = numbers.toString().split("\0").filter((line) => line !== "").map((line) => {
          const [added, removed, ...path] = line.split("\t")
          const count = (value: string | undefined) => value === "-" ? null : Number(value)
          return { path: path.join("\t"), added: count(added), removed: count(removed) }
        })
        return { name: record.name, base: record.base, files, patch: patch.toString() }
      })
    })
  }

  const gone = (record: Record, now: Entry["state"]) =>
    now === "unreachable"
      ? refuse("volume_missing", `${record.volume} has no volume. Attach it, then retry.`)
      : refuse("folder_missing", `The folder of ${record.name} is gone. Run \`smithers worktrees gc\`.`)

  /** Whether an interrupted command left a complete worktree. */
  const isWhole = async (record: Record): Promise<boolean> => {
    if (record.state === "removing") {
      return record.trash !== undefined && !await Files.present(record.trash) && await linkOf(record) !== undefined
    }
    // The index is written after the files.
    const admin = await adminOf(record)
    return admin !== undefined && Files.present(join(admin, "index"))
  }

  /**
   * Settle what a dead process left behind. Returns the worktree when it is
   * whole: somebody may already work in it.
   */
  const finish = async (record: Record): Promise<Record | undefined> => {
    if (await isWhole(record)) {
      const { trash: _, ...rest } = record
      const ready: Record = { ...rest, state: "ready" }
      await write(ready)
      return ready
    }
    if (record.state === "creating") {
      await outlive(record.path)
      await undo(record)
    } else {
      await unregister(record)
      await erase(record)
    }
    return undefined
  }

  /** Wait for the last command of a killed process, which may still write files. */
  const outlive = async (path: string): Promise<void> => {
    if (!await Files.present(path)) return
    const deadline = Date.now() + orphanWaitMillis
    for (;;) {
      const inside = (await Files.processes(host)).filter(({ directory }) =>
        directory === path || directory.startsWith(path + sep)
      )
      if (inside.length === 0) return
      if (Date.now() > deadline) {
        throw refuse("worktree_in_use", `Process ${inside[0]!.pid} still works in ${path}. End it, then retry.`)
      }
      await sleep(200)
    }
  }

  const erase = async (record: Record): Promise<void> => {
    if (record.trash !== undefined) await Files.discard(record.trash)
    await Files.discard(join(overlays, record.name))
    await Files.discard(recordFile(record.name))
  }

  const unregister = async (record: Record): Promise<void> => {
    if (record.strategy === "overlay") {
      if (await Files.mounted(host, record.path)) await Files.unmount(host, record.path)
      await Files.discard(join(record.path, unmountedNote))
    }
    // Its own files have moved by now, so a worktree here is somebody else's.
    if (await linkOf(record) === undefined) {
      // Git does not forget a worktree whose folder exists without its .git
      // file. rmdir takes an empty folder only.
      await Fs.rmdir(record.path).catch(() => {})
      await quiet(ask(common, "worktree", "remove", "--force", "--force", record.path))
    }
    if (record.madeBranch) await dropUnusedBranch(record)
  }

  const clean = async (name: string, options: { readonly force?: boolean } = {}): Promise<Status> => {
    const found = await existing(name)
    return holding(found.name, async () => {
      let record = await existing(found.name)
      if (record.state !== "ready") {
        const interrupted = record
        const standing = await holdingCatalog(() => finish(interrupted))
        if (standing === undefined) return unread(await entryOf(interrupted, "interrupted"))
        record = standing
      }
      const now = await stateOf(record)
      if (now === "missing" || now === "unreachable") throw gone(record, now)
      if (now === "unmounted") await heal(record)
      const { commits, status: before } = await inspect(record, await Files.processes(host))
      if (commits.length > 0) {
        const { keep, what } = commits[0]!
        throw refuse("unsaved_commits", `${record.name} has ${what}. ${keep}, then retry.`)
      }
      if (options.force !== true && before.unsaved.length > 0) {
        throw refuse(
          "unsaved_work",
          `${record.name} has ${before.unsaved.join("; ")}. Commit or move it, or pass --force to delete it.`
        )
      }
      if (options.force !== true && before.inUseBy.length > 0) {
        throw refuse(
          "worktree_in_use",
          `Process ${before.inUseBy.join(", ")} works in ${record.path}. End it, or pass --force.`
        )
      }
      // A rename is instant and complete, so no program sees half a folder.
      const trash = join(dirname(record.path), `.removing-${record.name}-${randomBytes(4).toString("hex")}`)
      const removing: Record = {
        ...record,
        state: "removing",
        ...(record.strategy === "overlay" ? {} : { trash })
      }
      await holdingCatalog(async () => {
        if (record.strategy === "overlay") {
          await Files.unmount(host, record.path, options.force).catch((cause: Error) => {
            if (!/busy/i.test(cause.message)) throw cause
            throw refuse("worktree_in_use", `A program has a file open in ${record.path}. End it, then retry.`)
          })
        }
        await write(removing)
        if (record.strategy !== "overlay") await Fs.rename(record.path, trash)
        await unregister(removing)
      })
      // Deleting a large tree takes seconds. Other worktrees need not wait.
      await erase(removing)
      await holdingCatalog(async () => {
        await collectShared(false)
        await Fs.rmdir(dirname(record.path)).catch(() => {})
      })
      return before
    })
  }

  const cleanAll = async (): Promise<{
    readonly removed: ReadonlyArray<string>
    readonly kept: ReadonlyArray<{ readonly name: string; readonly reason: string }>
  }> => {
    const removed: Array<string> = []
    const kept: Array<{ readonly name: string; readonly reason: string }> = []
    for (const record of await every()) {
      try {
        await clean(record.name)
        removed.push(record.name)
      } catch (cause) {
        kept.push({ name: record.name, reason: (cause as Error).message })
      }
    }
    return { removed, kept }
  }

  /** Shared checkouts and edits that no record names. Runs under the catalog lock. */
  const collectShared = async (dryRun: boolean): Promise<Array<string>> => {
    const live = await every()
    const removed: Array<string> = []
    const sweep = async (directory: string, noun: string, used: ReadonlySet<string>) => {
      for (const name of await Fs.readdir(directory)) {
        if (used.has(name)) continue
        removed.push(`${noun} ${name.slice(0, 12)}`)
        // Moved first, so that a tree with this name is always complete.
        if (!dryRun) await withScratch((scratch) => Fs.rename(join(directory, name), join(scratch, "old")))
      }
    }
    await sweep(bases, "shared checkout", new Set(live.map((record) => record.base)))
    await sweep(overlays, "edits of removed worktree", new Set(live.map((record) => record.name)))
    return removed
  }

  const gc = async (options: { readonly dryRun?: boolean } = {}): Promise<Collected> => {
    const dryRun = options.dryRun === true
    if (!await Files.present(state)) return { dryRun, removed: [], kept: [] }
    await prepare()
    const removed: Array<string> = []
    const kept: Array<string> = []
    for (const record of await every()) {
      const now = await stateOf(record)
      if (now === "unreachable") kept.push(`${record.name}: its volume is not attached at ${record.volume}`)
      if (now !== "missing" && now !== "interrupted") continue
      const reason = now === "missing" ? await whyKeep(record) : await isWhole(record) ? "it is complete" : undefined
      const what = `${now === "missing" ? "record of deleted" : "interrupted"} worktree ${record.name}`
      if (reason !== undefined) kept.push(`${record.name}: ${reason}`)
      else if (dryRun) removed.push(what)
      if (dryRun || now === "missing" && reason !== undefined) continue
      try {
        await holding(record.name, async () => {
          // Another process may have finished or replaced it meanwhile.
          const current = await read(record.name)
          if (JSON.stringify(current) !== JSON.stringify(record)) return
          if (now === "missing" && await stateOf(record) !== "missing") return
          const standing = await holdingCatalog(() =>
            finish(now === "missing" ? { ...record, state: "removing" } : record)
          )
          if (standing === undefined) removed.push(what)
        })
      } catch (cause) {
        kept.push(`${record.name}: ${(cause as Error).message}`)
      }
    }
    await holdingCatalog(async () => {
      removed.push(...await collectShared(dryRun))
      for (const name of await Fs.readdir(scratches)) {
        const stat = await Fs.stat(join(scratches, name)).catch(() => undefined)
        if (stat === undefined || Date.now() - stat.mtimeMs < staleScratchMillis) continue
        removed.push(`unfinished copy ${name}`)
        if (!dryRun) await Files.discard(join(scratches, name))
      }
    })
    return { dryRun, removed, kept }
  }

  /** What deleting the record of a deleted folder would lose. */
  const whyKeep = async (record: Record): Promise<string | undefined> => {
    const contents = await Fs.readdir(record.path).catch(() => [])
    if (contents.length > 0) return `${record.path} is no longer its worktree. Move that folder away`
    const admin = await adminOf(record)
    if (admin === undefined) return undefined
    if (await Files.present(join(admin, "locked"))) return "it has a lock from `git worktree lock`"
    const head = await quiet(ask(common, "--git-dir", admin, "rev-parse", "--verify", "--quiet", "HEAD^{commit}"))
    const lonely = (await lonelyCommits(record, admin, head))[0]
    return lonely === undefined ? undefined : `it has ${lonely.what}. ${lonely.keep}`
  }

  const storage = async (directory?: string): Promise<{ readonly location: string } & Files.Capability> => {
    await prepare()
    const location = await locationOf(directory)
    const parent = Files.existingParent(location)
    const found = await withScratch((scratch) => Files.capability(host, scratch, parent))
    const head = await quiet(ask(top ?? common, "rev-parse", "--verify", "--quiet", "HEAD^{commit}"))
    return { location, ...(head === undefined ? found : await suited(found, head)) }
  }

  return { create, list, status, diff, clean, cleanAll, gc, storage, state }
}

const sample = (paths: ReadonlyArray<string>): string =>
  paths.slice(0, 3).join(", ") + (paths.length > 3 ? `, and ${paths.length - 3} more` : "")
