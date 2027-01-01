import { execFile, execFileSync, spawn } from "node:child_process"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it, onTestFinished } from "vitest"
import * as Files from "../src/internal/WorktreeFiles.ts"
import * as Worktrees from "../src/internal/Worktrees.ts"

const environment = {
  PATH: process.env["PATH"],
  HOME: "/nonexistent",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "tests@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "tests@example.invalid"
}

const git = (cwd: string, ...args: Array<string>): string =>
  execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], { cwd, env: environment, encoding: "utf8" }).trim()

const put = (file: string, text: string | Buffer): void => {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
}

/** A repository with a commit and an install that Git ignores. */
const repository = () => {
  const outer = realpathSync(mkdtempSync(join(tmpdir(), "smithers-worktrees-")))
  const root = join(outer, "app")
  onTestFinished(() => {
    for (const line of execFileSync("mount", { encoding: "utf8" }).split("\n")) {
      const at = /^smithers-worktree on (\S+) type overlay/.exec(line)?.[1]
      if (at?.startsWith(outer)) execFileSync("umount", [at])
    }
    rmSync(outer, { recursive: true, force: true })
  })
  mkdirSync(root)
  git(root, "init", "--quiet", "--initial-branch=main")
  put(join(root, ".gitignore"), "node_modules\n.env\ndist\n")
  put(join(root, "package.json"), "{\"name\":\"app\"}\n")
  put(join(root, "package-lock.json"), "{\"lockfileVersion\":3}\n")
  put(join(root, "src/index.js"), "export const one = 1\n")
  put(join(root, "src/deep/other.js"), "export const two = 2\n")
  symlinkSync("src/index.js", join(root, "alias"))
  git(root, "add", ".")
  git(root, "commit", "--quiet", "-m", "base")
  put(join(root, "node_modules/left/index.js"), "left\n")
  return { outer, root, location: join(outer, "app.worktrees") }
}

const machine = (replaced: Partial<Files.Host> = {}): Files.Host => ({
  ...Files.nodeHost(environment, "/nonexistent"),
  ...replaced
})
const opened = (root: string, host = machine()) => Worktrees.open(host, root)

const move = (from: string, to: string) => {
  for (const name of readdirSync(from)) renameSync(join(from, name), join(to, name))
}
const copyTree = (from: string, to: string) => execFileSync("cp", ["-a", from, to])

/** Hosts that promise a filesystem this machine may not have. */
const strategies: Record<Files.Strategy, () => Files.Host> = {
  copy: () => machine({ platform: "linux", root: false, run: withoutReflinks(machine().run) }),
  reflink: () => {
    const real = machine()
    return machine({
      platform: "linux",
      run: (file, args, options) => real.run(file, args.filter((arg) => arg !== "--reflink=always"), options)
    })
  },
  clone: () => {
    const real = machine()
    return machine({
      platform: "darwin",
      volume: async () => ({ type: 26, device: 1 }),
      run: async (file, args, options) => {
        if (file === "/bin/sh") return Buffer.from("p1\nn/elsewhere\n")
        if (file !== "/usr/bin/perl") return real.run(file, args, options)
        const paths = options!.input!.split("\0")
        for (let at = 0; at < paths.length; at += 2) copyTree(paths[at]!, paths[at + 1]!)
        return Buffer.alloc(0)
      }
    })
  },
  overlay: () => {
    // The kernel's part, with copies: enough to follow every step around it.
    const real = machine()
    const mounts = new Map<string, { readonly upper: string; readonly below: string }>()
    return machine({
      platform: "linux",
      root: true,
      mounts: async () => [...mounts.keys()].map((path) => `1 1 0:1 / ${path} rw - overlay x rw`).join("\n"),
      run: async (file, args, options) => {
        if (file === "mount") {
          const path = args.at(-1)!
          const fields = Object.fromEntries(args.at(-2)!.split(",").map((option) => option.split("=")))
          // A mount hides what the folder holds until it is unmounted.
          const below = mkdtempSync(join(tmpdir(), "smithers-below-"))
          onTestFinished(() => rmSync(below, { recursive: true, force: true }))
          move(path, below)
          for (const layer of [fields["lowerdir"], fields["upperdir"]]) copyTree(`${layer}/.`, path)
          mounts.set(path, { upper: fields["upperdir"], below })
          return Buffer.alloc(0)
        }
        if (file === "umount") {
          const path = args.at(-1)!
          const { below, upper } = mounts.get(path)!
          rmSync(upper, { recursive: true })
          mkdirSync(upper)
          move(path, upper)
          move(below, path)
          mounts.delete(path)
          return Buffer.alloc(0)
        }
        return withoutReflinks(real.run)(file, args, options)
      }
    })
  }
}
function withoutReflinks(run: Files.Host["run"]): Files.Host["run"] {
  return async (file, args, options) => {
    if (file === "cp" && args.includes("--reflink=always")) throw new Error("Operation not supported")
    return run(file, args, options)
  }
}

describe.each(Object.keys(strategies) as Array<Files.Strategy>)("a worktree stored by %s", (strategy) => {
  it("is a clean branch outside the repository, ready to use and private", async () => {
    const { location, root } = repository()
    const worktrees = await opened(root, strategies[strategy]())
    const made = await worktrees.create("feat/login")
    expect(made).toMatchObject({
      name: "feat-login",
      branch: "feat/login",
      path: join(location, "feat-login"),
      strategy,
      state: "ready",
      notes: []
    })
    expect(git(made.path, "status", "--porcelain")).toBe("")
    expect(git(made.path, "symbolic-ref", "--short", "HEAD")).toBe("feat/login")
    expect(readlinkSync(join(made.path, "alias"))).toBe("src/index.js")

    // Edits in place reach neither the checkout, nor another worktree.
    const peer = await worktrees.create("peer")
    writeFileSync(join(made.path, "src/index.js"), "changed\n")
    for (const other of [root, peer.path]) {
      expect(readFileSync(join(other, "src/index.js"), "utf8")).toBe("export const one = 1\n")
    }
    // Installed dependencies stay with the checkout that installed them.
    expect(existsSync(join(made.path, "node_modules"))).toBe(false)
    expect(git(made.path, "status", "--porcelain")).toBe("M src/index.js")
    expect(git(peer.path, "status", "--porcelain")).toBe("")
    expect(git(root, "status", "--porcelain")).toBe("")
  })

  it("lets Git trust the files without reading them", async () => {
    const { root } = repository()
    const { path } = await (await opened(root, strategies[strategy]())).create("fresh")
    // diff-files lists every file whose recorded times differ, unchanged or not.
    expect(git(path, "diff-files")).toBe("")
    writeFileSync(join(path, "src/deep/other.js"), "export const two = 3\n")
    expect(git(path, "diff-files", "--name-only")).toBe("src/deep/other.js")
  })

  it("shows commits, edits, new and deleted files, and applies as a patch", async () => {
    const { outer, root } = repository()
    const worktrees = await opened(root, strategies[strategy]())
    const { path } = await worktrees.create("work")
    expect((await worktrees.diff("work")).files).toEqual([])
    writeFileSync(join(path, "src/index.js"), "export const one = 11\n")
    git(path, "commit", "--quiet", "-am", "edit")
    rmSync(join(path, "src/deep/other.js"))
    put(join(path, "new file.bin"), Buffer.from([0, 1, 255]))
    const before = git(path, "status", "--porcelain")
    const found = await worktrees.diff("work")
    expect(found.files).toEqual([
      { path: "new file.bin", added: null, removed: null },
      { path: "src/deep/other.js", added: 0, removed: 1 },
      { path: "src/index.js", added: 1, removed: 1 }
    ])
    expect(git(path, "status", "--porcelain")).toBe(before)
    const patch = join(outer, "work.patch")
    writeFileSync(patch, found.patch)
    git(root, "apply", patch)
    expect(readFileSync(join(root, "new file.bin"))).toEqual(Buffer.from([0, 1, 255]))
    expect(existsSync(join(root, "src/deep/other.js"))).toBe(false)
  })

  it("is removed only when nothing would be lost, and leaves nothing behind", async () => {
    const { location, root } = repository()
    const host = strategies[strategy]()
    const worktrees = await opened(root, host)
    const before = git(root, "for-each-ref")
    const { path } = await worktrees.create("work")
    // An install can be made again. A secret or an edit cannot.
    put(join(path, "node_modules/more/index.js"), "more\n")
    expect((await worktrees.status("work"))[0]).toMatchObject({ removable: true, unsaved: [], changedFiles: 0 })
    put(join(path, ".env"), "KEY=1\n")
    writeFileSync(join(path, "src/index.js"), "edit\n")
    const [held] = await worktrees.status()
    expect(held).toMatchObject({ removable: false, changedFiles: 1, changedBytes: 5 })
    expect(held!.unsaved).toEqual(["1 uncommitted file: src/index.js", "1 ignored path: .env"])
    await expect(worktrees.clean("work")).rejects.toThrow(/1 uncommitted file: src\/index.js; 1 ignored path: .env/)
    expect(readFileSync(join(path, ".env"), "utf8")).toBe("KEY=1\n")
    await worktrees.clean("work", { force: true })
    expect(existsSync(location)).toBe(false)
    expect(git(root, "worktree", "list").split("\n")).toHaveLength(1)
    expect(git(root, "for-each-ref")).toBe(before)
    for (const kind of ["records", "bases", "overlays", "tmp"]) {
      expect(readdirSync(join(worktrees.state, kind))).toEqual([])
    }
  })
})

describe("creating a worktree", () => {
  it("opens an existing branch and one that only origin has", async () => {
    const { outer, root } = repository()
    git(root, "branch", "existing")
    git(root, "clone", "--quiet", root, join(outer, "clone"))
    const worktrees = await opened(join(outer, "clone"))
    const made = await worktrees.create("existing")
    expect(git(made.path, "rev-parse", "--abbrev-ref", "@{upstream}")).toBe("origin/existing")
    // Detached Git maintenance can still be working in this directory when clean checks for processes.
    git(made.path, "-c", "maintenance.autoDetach=false", "commit", "--quiet", "--allow-empty", "-m", "more")
    await worktrees.clean("existing")
    // The commit keeps the branch, and the branch keeps the commit.
    const again = await worktrees.create("existing")
    expect(git(again.path, "log", "-1", "--format=%s")).toBe("more")
    await expect(worktrees.create("existing")).rejects.toThrow(/existing exists at/)
    await expect(worktrees.create("main")).rejects.toThrow(/already (?:used|checked out)/)
    expect((await worktrees.list()).map((entry) => entry.name)).toEqual(["existing"])
  })

  it("has the files of its commit when a branch moves meanwhile", async () => {
    const { root } = repository()
    const first = git(root, "rev-parse", "HEAD")
    writeFileSync(join(root, "src/index.js"), "export const one = 2\n")
    git(root, "commit", "--quiet", "-am", "second")
    const second = git(root, "rev-parse", "HEAD")
    git(root, "remote", "add", "origin", root)
    git(root, "update-ref", "refs/remotes/origin/theirs", first)
    git(root, "branch", "ours", first)
    const host = strategies.reflink()
    const worktrees = await opened(root, {
      ...host,
      run: async (file, args, options) => {
        if (args.includes("add") && args.includes("worktree")) {
          git(root, "update-ref", "refs/remotes/origin/theirs", second)
          git(root, "update-ref", "refs/heads/ours", second)
        }
        return host.run(file, args, options)
      }
    })
    const made = await worktrees.create("theirs")
    expect(git(made.path, "rev-parse", "HEAD")).toBe(first)
    expect(readFileSync(join(made.path, "src/index.js"), "utf8")).toBe("export const one = 1\n")
    expect(git(made.path, "status", "--porcelain")).toBe("")
    git(root, "update-ref", "refs/heads/ours", first)
    await expect(worktrees.create("ours")).rejects.toThrow(/ours moved while/)
    expect((await worktrees.list()).map((entry) => entry.name)).toEqual(["theirs"])
    expect(git(root, "rev-parse", "ours")).toBe(second)
  })

  it("starts where --from says and can stay detached", async () => {
    const { root } = repository()
    const first = git(root, "rev-parse", "HEAD")
    git(root, "commit", "--quiet", "--allow-empty", "-m", "second")
    const worktrees = await opened(root)
    expect((await worktrees.create("old", { from: "HEAD~1" })).base).toBe(first)
    const loose = await worktrees.create("loose", { detach: true, from: first })
    expect(loose).toMatchObject({ branch: null, base: first })
    git(loose.path, "commit", "--quiet", "--allow-empty", "-m", "on no branch")
    await expect(worktrees.clean("loose", { force: true })).rejects.toThrow(/1 commit on no branch.*branch NAME/)
    git(loose.path, "branch", "kept")
    await worktrees.clean("loose")
    expect(git(root, "log", "-1", "--format=%s", "kept")).toBe("on no branch")
    git(root, "branch", "taken")
    await expect(worktrees.create("taken", { from: first })).rejects.toThrow(/Branch taken exists/)
    await expect(worktrees.create("x", { from: "nowhere" })).rejects.toThrow(/no commit named nowhere/)
    await expect(worktrees.create("x", { from: "nowhere", detach: true })).rejects.toThrow(/no commit named nowhere/)
  })

  it("answers in one sentence when it cannot start", async () => {
    const { outer, root } = repository()
    const empty = join(outer, "empty")
    mkdirSync(empty)
    await expect(opened(empty)).rejects.toThrow(/No Git repository contains/)
    await expect(opened(join(outer, "nowhere"))).rejects.toThrow(/There is no folder .*nowhere/)
    await expect(opened(
      root,
      machine({
        run: async () => {
          throw new Files.CommandFailed("git", "", Object.assign(new Error("spawn git ENOENT"), { code: "ENOENT" }))
        }
      })
    )).rejects.toThrow(/Install Git first/)
    await expect(opened(
      root,
      machine({
        run: async () => {
          throw new Files.CommandFailed("git", "fatal: detected dubious ownership", new Error("exit 128"))
        }
      })
    )).rejects.toThrow(/dubious ownership/)
    git(empty, "init", "--quiet")
    const unborn = await opened(empty)
    await expect(unborn.create("x")).rejects.toThrow(/no commit yet/)
    await expect(unborn.create("x", { detach: true })).rejects.toThrow(/no commit yet/)
    const worktrees = await opened(root)
    await expect(worktrees.create("///")).rejects.toThrow(/letter or digit/)
    await expect(worktrees.create("bad..name")).rejects.toThrow(/branch name/)
    await expect(worktrees.create("x", { directory: "src" })).rejects.toThrow(/inside the checkout/)
    mkdirSync(join(outer, "app.worktrees/taken"), { recursive: true })
    await expect(worktrees.create("taken")).rejects.toThrow(/is not a worktree/)
    await expect(worktrees.status("nobody")).rejects.toThrow(/There are none yet/)
    await worktrees.create("known")
    await expect(worktrees.diff("nobody")).rejects.toThrow(/Known: known/)
  })

  it("puts worktrees in the home folder when it cannot write beside the repository", async () => {
    const { outer, root } = repository()
    if (process.getuid?.() === 0) return
    const home = mkdtempSync(join(tmpdir(), "smithers-home-"))
    onTestFinished(() => rmSync(home, { recursive: true, force: true }))
    chmodSync(outer, 0o555)
    try {
      const made = await (await opened(root, machine({ home }))).create("x")
      expect(made.path.startsWith(realpathSync(home))).toBe(true)
    } finally {
      chmodSync(outer, 0o755)
    }
  })

  it("puts worktrees in a folder Git ignores, or in one that is named", async () => {
    const { outer, root } = repository()
    const worktrees = await opened(root)
    expect((await worktrees.create("a", { directory: "dist" })).path).toBe(join(root, "dist/a"))
    const elsewhere = await worktrees.create("b", { directory: join(outer, "deep/er") })
    expect(elsewhere.path).toBe(join(outer, "deep/er/b"))
    // From inside a worktree the default stays beside the repository.
    const nested = await opened(elsewhere.path)
    expect((await nested.create("c")).path).toBe(join(outer, "app.worktrees/c"))
  })

  it("works in a bare repository, in a sparse checkout, with submodules and with SHA-256", async () => {
    const { outer, root } = repository()
    git(root, "clone", "--quiet", "--bare", root, join(outer, "bare.git"))
    const bare = await (await opened(join(outer, "bare.git"), strategies.reflink())).create("x")
    expect(bare.path).toBe(join(outer, "bare.git.worktrees/x"))
    expect(git(bare.path, "diff-files")).toBe("")

    const head = git(root, "rev-parse", "HEAD")
    git(root, "update-index", "--add", "--cacheinfo", `160000,${head},nested`)
    put(join(root, ".gitmodules"), "[submodule \"nested\"]\n\tpath = nested\n\turl = ./nested\n")
    git(root, "add", ".gitmodules")
    git(root, "commit", "--quiet", "-m", "submodule")
    const nested = await (await opened(root, strategies.reflink())).create("nested")
    expect(nested.notes).toEqual([expect.stringContaining("git submodule update --init")])
    expect(git(nested.path, "status", "--porcelain")).toBe("")

    git(root, "config", "core.sparseCheckout", "true")
    const sparse = await (await opened(root, strategies.reflink())).create("sparse")
    expect(sparse).toMatchObject({ strategy: "copy", storage: expect.stringContaining("sparse") })
    await expect((await opened(root, strategies.reflink())).create("full", { strategy: "reflink" })).rejects
      .toThrow(/A sparse checkout cannot use reflink/)
    // Git marks every file it leaves out. Those hold nothing.
    git(sparse.path, "sparse-checkout", "set", "--no-cone", "/src/")
    expect(git(sparse.path, "ls-files", "-v")).toMatch(/^S /m)
    await (await opened(root)).clean("sparse")

    const modern = join(outer, "modern")
    mkdirSync(modern)
    git(modern, "init", "--quiet", "--object-format=sha256")
    put(join(modern, "file"), "text\n")
    git(modern, "add", ".")
    git(modern, "commit", "--quiet", "-m", "base")
    const long = await (await opened(modern, strategies.reflink())).create("x")
    expect(long.base).toHaveLength(64)
    expect(git(long.path, "diff-files")).toBe("")
  })
})

describe("a difference", () => {
  it("includes an edit of the same size in the second of the checkout", async () => {
    const { root } = repository()
    git(root, "config", "core.trustctime", "false")
    const worktrees = await opened(root, strategies.copy())
    const { path } = await worktrees.create("work")
    const file = join(path, "src/index.js")
    const { atime, mtime } = statSync(file)
    writeFileSync(file, "export const one = 7\n")
    for (const at of [file, git(path, "rev-parse", "--path-format=absolute", "--git-path", "index")]) {
      utimesSync(at, atime, mtime)
    }
    expect((await worktrees.diff("work")).files).toEqual([{ path: "src/index.js", added: 1, removed: 1 }])
  })
})

describe("space", () => {
  it("shares unchanged files between the checkouts of two commits", async () => {
    const { root } = repository()
    const worktrees = await opened(root, strategies.reflink())
    const first = await worktrees.create("first")
    writeFileSync(join(root, "src/index.js"), "export const one = 100\n")
    git(root, "rm", "--quiet", "alias")
    git(root, "commit", "--quiet", "-am", "second")
    const second = await worktrees.create("second")
    const shared = (base: string, file: string) => statSync(join(worktrees.state, "bases", base, "tree", file)).ino
    expect(shared(first.base, "src/deep/other.js")).toBe(shared(second.base, "src/deep/other.js"))
    expect(shared(first.base, "src/index.js")).not.toBe(shared(second.base, "src/index.js"))
    expect(readFileSync(join(first.path, "src/index.js"), "utf8")).toBe("export const one = 1\n")
    expect(readFileSync(join(second.path, "src/index.js"), "utf8")).toBe("export const one = 100\n")
    expect(existsSync(join(second.path, "alias"))).toBe(false)

    // Attributes change the bytes of files that did not change themselves.
    writeFileSync(join(root, ".gitattributes"), "*.js text eol=crlf\n")
    git(root, "add", ".")
    git(root, "commit", "--quiet", "-m", "attributes")
    const third = await worktrees.create("third")
    expect(readFileSync(join(third.path, "src/deep/other.js"), "utf8")).toBe("export const two = 2\r\n")
    await worktrees.clean("first")
    expect(readdirSync(join(worktrees.state, "bases")).sort()).toEqual([second.base, third.base].sort())
  })
})

describe("choosing a strategy", () => {
  const choose = async (host: Files.Host) => {
    const scratch = realpathSync(mkdtempSync(join(tmpdir(), "smithers-capability-")))
    onTestFinished(() => rmSync(scratch, { recursive: true, force: true }))
    return Files.capability(host, scratch, dirname(scratch))
  }
  it("says why files are copied", async () => {
    const copies = withoutReflinks(machine().run)
    const answers = await Promise.all([
      choose(machine({ platform: "darwin", volume: async () => ({ type: 17, device: 1 }) })),
      choose(machine({
        platform: "darwin",
        volume: async (path) => ({ type: 26, device: path.includes("capability") ? 1 : 2 })
      })),
      choose(machine({ platform: "linux", root: false, run: copies })),
      choose(machine({
        platform: "linux",
        root: true,
        run: async (file, args, options) => {
          if (file === "mount") throw new Error("mount: wrong fs type")
          return copies(file, args, options)
        }
      })),
      // An overlay that cannot rename a committed folder is not good enough.
      choose(machine({
        platform: "linux",
        root: true,
        run: async (file, args, options) => file.endsWith("mount") ? Buffer.alloc(0) : copies(file, args, options)
      })),
      choose(machine({ platform: "win32" }))
    ])
    expect(answers.map((answer) => answer.strategy)).toEqual(Array(6).fill("copy"))
    expect(answers.map((answer) => answer.reason)).toEqual([
      expect.stringContaining("not APFS"),
      expect.stringContaining("another volume"),
      expect.stringContaining("need root"),
      expect.stringContaining("refuses overlay"),
      expect.stringContaining("refuses overlay"),
      expect.stringContaining("win32")
    ])
  })

  it("obeys --strategy and reports where new worktrees go", async () => {
    const { location, root } = repository()
    const worktrees = await opened(root, strategies.reflink())
    expect(await worktrees.storage()).toMatchObject({ location, strategy: "reflink" })
    const made = await worktrees.create("x", { strategy: "copy" })
    expect(made).toMatchObject({ strategy: "copy", storage: expect.stringContaining("--strategy") })
    expect(readdirSync(join(worktrees.state, "bases"))).toEqual([])
    const plain = await opened(root, strategies.copy())
    for (const strategy of ["clone", "reflink", "overlay"] as const) {
      await expect(plain.create("y", { strategy })).rejects.toThrow(`cannot use ${strategy}`)
    }
    const mac = await opened(root, strategies.clone())
    await expect(mac.create("y", { strategy: "overlay" })).rejects.toThrow(/cannot use overlay/)
    expect(await mac.create("y", { strategy: "clone" })).toMatchObject({ strategy: "clone" })
    expect((await plain.list()).map((entry) => entry.name)).toEqual(["x", "y"])
  })

  it("clones file by file where a whole folder cannot be cloned", async () => {
    const { root } = repository()
    const host = strategies.clone()
    const used: Array<string> = []
    const made = await (await opened(root, {
      ...host,
      run: async (file, args, options) => {
        if (file === "/usr/bin/perl") throw new Error("no perl")
        if (file !== "/bin/cp") return host.run(file, args, options)
        used.push(args[0]!)
        copyTree(args[1]!, args[2]!)
        return Buffer.alloc(0)
      }
    })).create("x")
    expect(new Set(used)).toEqual(new Set(["-cRp"]))
    expect(git(made.path, "status", "--porcelain")).toBe("")
  })

  it("keeps pnpm and Bun installs on the filesystem of their store", async () => {
    const { root } = repository()
    put(join(root, "bun.lock"), "{}\n")
    git(root, "add", "bun.lock")
    git(root, "commit", "--quiet", "-m", "bun")
    const worktrees = await opened(root, strategies.overlay())
    expect(await worktrees.storage()).toMatchObject({ strategy: "copy", reason: expect.stringContaining("bun.lock") })
    expect(await worktrees.create("x")).toMatchObject({ strategy: "copy" })
    expect(await worktrees.create("before", { from: "HEAD~1" })).toMatchObject({ strategy: "overlay" })
    expect(await worktrees.create("forced", { strategy: "overlay" })).toMatchObject({ strategy: "overlay" })
  })

  it("leaves an index it does not know to Git", async () => {
    expect(await Files.freshIndex(Buffer.from("other"), "/", 20)).toBeUndefined()
    const fourth = Buffer.alloc(40)
    fourth.write("DIRC")
    fourth.writeUInt32BE(4, 4)
    expect(await Files.freshIndex(fourth, "/", 20)).toBeUndefined()
  })
})

describe("overlay mounts", () => {
  it("come back after a restart with their edits, and never hide files", async () => {
    const { root } = repository()
    const host = strategies.overlay()
    const worktrees = await opened(root, host)
    const { path } = await worktrees.create("x")
    writeFileSync(join(path, "src/index.js"), "edited\n")
    await host.run("umount", [path])
    expect(readdirSync(path)).toEqual(["NOT-MOUNTED.txt"])
    expect((await worktrees.list())[0]!.state).toBe("unmounted")
    writeFileSync(join(path, "stray"), "written meanwhile")
    expect((await worktrees.status())[0]).toMatchObject({
      state: "unmounted",
      removable: false,
      unsaved: [expect.stringContaining("stray")]
    })
    await expect(worktrees.clean("x", { force: true })).rejects.toThrow(/stray/)
    rmSync(join(path, "stray"))
    expect((await worktrees.diff("x")).patch).toContain("+edited")
    // Even a deleted folder gives its edits back.
    await host.run("umount", [path])
    rmSync(path, { recursive: true })
    expect((await worktrees.status("x"))[0]).toMatchObject({ state: "ready", changedFiles: 1 })
    expect(readFileSync(join(path, "src/index.js"), "utf8")).toBe("edited\n")
  })

  it("come back when the repository was restored from a backup, but never twice", async () => {
    const { root } = repository()
    const host = strategies.overlay()
    let answer: string | undefined
    const worktrees = await opened(root, {
      ...host,
      run: async (file, args, options) => {
        if (file === "mount" && answer !== undefined && args.at(-2)!.includes("index=on")) throw new Error(answer)
        return host.run(file, args, options)
      }
    })
    const { path } = await worktrees.create("x")
    await host.run("umount", [path])
    answer = "mount: already mounted or mount point busy."
    expect((await worktrees.status("x"))[0]).toMatchObject({ state: "unmounted", unsaved: [answer] })
    answer = "mount: mount(2) system call failed: Stale file handle."
    expect((await worktrees.status("x"))[0]).toMatchObject({ state: "ready", removable: true })
  })

  it("stay while a program has a file open", async () => {
    const { root } = repository()
    const host = strategies.overlay()
    let busy = false
    const worktrees = await opened(root, {
      ...host,
      run: async (file, args, options) => {
        if (file === "umount" && busy) throw new Error("target is busy")
        return host.run(file, args, options)
      }
    })
    const { path } = await worktrees.create("x")
    busy = true
    await expect(worktrees.clean("x")).rejects.toThrow(/has a file open/)
    expect((await worktrees.status("x"))[0]).toMatchObject({ state: "ready", removable: true })
    busy = false
    await worktrees.clean("x")
    expect(existsSync(path)).toBe(false)
  })
})

describe("several agents", () => {
  it("see every worktree while one has no commit or cannot be read", async () => {
    const { root } = repository()
    const worktrees = await opened(root)
    const orphan = await worktrees.create("orphan")
    git(orphan.path, "checkout", "--quiet", "--orphan", "pages")
    const broken = await worktrees.create("broken")
    writeFileSync(git(broken.path, "rev-parse", "--path-format=absolute", "--git-path", "index"), "not an index")
    await worktrees.create("fine")
    expect(await worktrees.status()).toMatchObject([
      { name: "broken", removable: false, unsaved: [expect.stringContaining("index")] },
      { name: "fine", removable: true },
      { name: "orphan", removable: false, unsaved: [expect.stringContaining("uncommitted files")] }
    ])
    const { kept, removed } = await worktrees.cleanAll()
    expect(removed).toEqual(["fine"])
    expect(kept.map((one) => one.name)).toEqual(["broken", "orphan"])
    await expect(worktrees.clean("../records/fine")).rejects.toThrow(/No worktree is named/)
  })

  it("may run it from a Git hook, with settings for Git in the environment", async () => {
    const { outer, root } = repository()
    const other = join(outer, "other")
    git(outer, "init", "--quiet", other)
    const worktrees = await opened(
      root,
      machine({
        environment: {
          ...environment,
          GIT_DIR: join(other, ".git"),
          GIT_INDEX_FILE: join(other, ".git/index"),
          GIT_CONFIG_COUNT: "1",
          GIT_CONFIG_KEY_0: "core.autocrlf",
          GIT_CONFIG_VALUE_0: "true"
        }
      })
    )
    const { path } = await worktrees.create("work")
    expect(readFileSync(join(path, "src/index.js"), "utf8")).toBe("export const one = 1\r\n")
  })

  it("create worktrees at the same time from one shared checkout", async () => {
    const { root } = repository()
    const names = Array.from({ length: 8 }, (_, at) => `agent-${at}`)
    const made = await Promise.all(names.map(async (name) => (await opened(root, strategies.reflink())).create(name)))
    expect(new Set(made.map((one) => one.path)).size).toBe(8)
    for (const one of made) expect(git(one.path, "status", "--porcelain")).toBe("")
    const worktrees = await opened(root, strategies.reflink())
    expect(readdirSync(join(worktrees.state, "bases"))).toHaveLength(1)
    expect(await Promise.all(names.map((name) => worktrees.clean(name)))).toHaveLength(8)
    expect(await worktrees.list()).toEqual([])
  }, 30_000)

  it("that want the same name get one worktree and one clear refusal", async () => {
    const { root } = repository()
    const both = await Promise.allSettled([1, 2].map(async () => (await opened(root)).create("same")))
    expect(both.map((one) => one.status).sort()).toEqual(["fulfilled", "rejected"])
    expect(String((both.find((one) => one.status === "rejected") as PromiseRejectedResult).reason)).toMatch(/exists at/)
    expect((await (await opened(root)).status("same"))[0]).toMatchObject({ state: "ready" })
  })

  it("do not remove a worktree another one works in", async () => {
    const { root } = repository()
    const worktrees = await opened(root)
    const { path } = await worktrees.create("x")
    const agent = execFile(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { cwd: path })
    onTestFinished(() => void agent.kill())
    await new Promise((resolve) => agent.once("spawn", resolve))
    await worktrees.create("free")
    expect((await worktrees.status("x"))[0]).toMatchObject({ inUseBy: [agent.pid], removable: false })
    expect(await worktrees.cleanAll()).toEqual({
      removed: ["free"],
      kept: [{ name: "x", reason: expect.stringContaining(`Process ${agent.pid} works in`) }]
    })
    expect(existsSync(join(path, "src/index.js"))).toBe(true)
    await worktrees.clean("x", { force: true })
  })

  it("report edits Git was told not to see", async () => {
    const { root } = repository()
    const worktrees = await opened(root)
    const { path } = await worktrees.create("x")
    git(path, "update-index", "--assume-unchanged", "src/index.js")
    await expect(worktrees.clean("x")).rejects.toThrow(/assume-unchanged/)
  })
})

describe("after an interruption", () => {
  const script = fileURLToPath(new URL("./fixtures/worktree-crash.mjs", import.meta.url))
  const attempt = (root: string, operation: string, die: number) =>
    new Promise<number | undefined>((resolve, reject) =>
      execFile(process.execPath, ["--no-warnings", script, root, operation, "work", String(die)], {
        env: environment
      }, (error, stdout, stderr) => {
        if (error === null) resolve(Number(stdout))
        else if (error.signal === "SIGKILL") resolve(undefined)
        else reject(new Error(stderr))
      })
    )

  it("at any step, creating again succeeds and nothing is left over", async () => {
    const calls = await attempt(repository().root, "create", -1)
    expect(calls).toBeGreaterThan(10)
    const steps = Array.from({ length: calls! }, (_, at) => at)
    for (let from = 0; from < steps.length; from += 6) {
      await Promise.all(
        steps.slice(from, from + 6).map(async (die) => {
          const { location, root } = repository()
          const before = git(root, "for-each-ref")
          expect(await attempt(root, "create", die), `step ${die}`).toBeUndefined()
          // One repository recovers by collecting, the next by trying again.
          const worktrees = await opened(root)
          if (die % 2 === 0) {
            await worktrees.gc()
            const complete = await worktrees.list()
            if (complete.length > 0) {
              expect(complete, `step ${die}`).toMatchObject([{ name: "work", state: "ready" }])
              expect(git(complete[0]!.path, "status", "--porcelain"), `step ${die}`).toBe("")
              return
            }
            expect(git(root, "worktree", "list").split("\n"), `step ${die}`).toHaveLength(1)
            expect(git(root, "for-each-ref"), `step ${die}`).toBe(before)
            expect(existsSync(location) ? readdirSync(location) : [], `step ${die}`).toEqual([])
          }
          const made = await worktrees.create("work")
          expect(git(made.path, "status", "--porcelain"), `step ${die}`).toBe("")
        })
      )
    }
  }, 120_000)

  const rewrite = (state: string, change: object): void => {
    const file = join(state, "records/work.json")
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), ...change }))
  }

  it("keeps a complete worktree, since somebody may already work in it", async () => {
    const { root } = repository()
    const worktrees = await opened(root)
    const { path } = await worktrees.create("work")
    put(join(path, "edit.txt"), "mine\n")
    for (const change of [{ state: "creating" }, { state: "removing", trash: join(path, "../.removing-work") }]) {
      rewrite(worktrees.state, change)
      const kept = { removed: [], kept: ["work: it is complete"] }
      expect(await worktrees.gc({ dryRun: true })).toMatchObject(kept)
      expect(await worktrees.gc()).toMatchObject(kept)
      expect(await worktrees.list()).toMatchObject([{ name: "work", state: "ready" }])
      rewrite(worktrees.state, change)
      await expect(worktrees.clean("work")).rejects.toThrow(/1 uncommitted file: edit.txt/)
    }
    // Asking again for the same worktree gets it. Asking for another does not.
    rewrite(worktrees.state, { state: "creating" })
    expect(await worktrees.create("work")).toMatchObject({ path, storage: expect.stringContaining("interrupted") })
    rewrite(worktrees.state, { state: "creating" })
    await expect(worktrees.create("work", { detach: true })).rejects.toThrow(/work exists at .*, made for work/)
    expect(readFileSync(join(path, "edit.txt"), "utf8")).toBe("mine\n")
  })

  it("leaves a worktree that somebody made at the path of a half removed one", async () => {
    const { outer, root } = repository()
    const worktrees = await opened(root, strategies.copy())
    const { path } = await worktrees.create("work")
    const trash = join(outer, "app.worktrees/.removing-work")
    renameSync(path, trash)
    git(root, "worktree", "prune")
    rewrite(worktrees.state, { state: "removing", trash })
    git(root, "worktree", "add", "--quiet", "-b", "theirs", path)
    put(join(path, "edit.txt"), "theirs\n")
    expect((await worktrees.gc()).removed).toContain("interrupted worktree work")
    expect(existsSync(trash)).toBe(false)
    expect(git(path, "status", "--porcelain", "--branch")).toBe("## theirs\n?? edit.txt")
  })

  it("waits for a command that outlived its Smithers process", async () => {
    const { root } = repository()
    const worktrees = await opened(root)
    const { path } = await worktrees.create("work")
    rewrite(worktrees.state, { state: "creating" })
    rmSync(git(path, "rev-parse", "--path-format=absolute", "--git-path", "index"))
    // It writes one more file before it ends.
    spawn("sh", ["-c", "sleep 1; echo late > late.txt"], { cwd: path, stdio: "ignore" })
    expect((await worktrees.gc()).removed).toContain("interrupted worktree work")
    expect(existsSync(path)).toBe(false)
  })

  it("at any step of a removal, the worktree is whole or gone", async () => {
    const first = repository().root
    await (await opened(first)).create("work")
    const calls = await attempt(first, "clean", -1)
    const steps = Array.from({ length: calls! }, (_, at) => at)
    for (let from = 0; from < steps.length; from += 6) {
      await Promise.all(
        steps.slice(from, from + 6).map(async (die) => {
          const { location, root } = repository()
          const worktrees = await opened(root)
          const { path } = await worktrees.create("work")
          expect(await attempt(root, "clean", die), `step ${die}`).toBeUndefined()
          if (existsSync(path)) {
            expect(git(path, "status", "--porcelain"), `step ${die}`).toBe("")
          }
          await worktrees.gc()
          await worktrees.cleanAll()
          expect(await worktrees.list(), `step ${die}`).toEqual([])
          expect(existsSync(location) ? readdirSync(location) : [], `step ${die}`).toEqual([])
          expect(git(root, "worktree", "list").split("\n"), `step ${die}`).toHaveLength(1)
        })
      )
    }
  }, 120_000)
})

describe("work that Git keeps for one worktree alone", () => {
  it("includes commits in submodules", async () => {
    const { outer, root } = repository()
    const library = join(outer, "library")
    git(outer, "init", "--quiet", "--initial-branch=main", library)
    git(library, "commit", "--quiet", "--allow-empty", "-m", "published")
    const file = ["-c", "protocol.file.allow=always"]
    git(root, ...file, "submodule", "--quiet", "add", library, "libs/library")
    git(root, "commit", "--quiet", "-m", "submodule")
    const worktrees = await opened(root, strategies.copy())
    const { path } = await worktrees.create("work")
    git(path, ...file, "submodule", "--quiet", "update", "--init")
    expect(await worktrees.status("work")).toMatchObject([{ unsaved: [], removable: true }])

    const inner = join(path, "libs/library")
    git(inner, "commit", "--quiet", "--allow-empty", "-m", "only here")
    git(path, "commit", "--quiet", "-am", "use it")
    expect(git(path, "status", "--porcelain")).toBe("")
    await expect(worktrees.clean("work", { force: true })).rejects.toThrow(/1 submodule commit on no remote.*modules/)
    renameSync(path, path + ".away")
    expect((await worktrees.gc()).kept).toEqual([expect.stringContaining("1 submodule commit on no remote")])
    renameSync(path + ".away", path)
    git(inner, "push", "--quiet", "origin", "HEAD:refs/heads/kept")
    await worktrees.clean("work")
    expect(existsSync(path)).toBe(false)
  })

  it("includes commits that only a bisect or an unfinished merge names", async () => {
    const { root } = repository()
    const worktrees = await opened(root, strategies.copy())
    const { path } = await worktrees.create("work", { detach: true })
    git(path, "commit", "--quiet", "--allow-empty", "-m", "only here")
    git(path, "bisect", "start")
    git(path, "bisect", "bad")
    expect((await worktrees.status("work"))[0]!.unsaved).toEqual([
      "an unfinished bisect",
      expect.stringContaining("1 commit on no branch")
    ])
    await expect(worktrees.clean("work", { force: true })).rejects.toThrow(/1 commit on no branch/)
  })

  it("respects a lock, and a branch that moved elsewhere", async () => {
    const { outer, root } = repository()
    const worktrees = await opened(root, strategies.copy())
    const { path } = await worktrees.create("work")
    git(root, "worktree", "lock", path)
    await expect(worktrees.clean("work")).rejects.toThrow(/a lock from `git worktree lock`/)
    renameSync(path, path + ".away")
    expect((await worktrees.gc()).kept).toEqual([expect.stringContaining("a lock from `git worktree lock`")])
    renameSync(path + ".away", path)
    git(root, "worktree", "unlock", path)

    const elsewhere = join(outer, "elsewhere")
    git(root, "worktree", "move", path, elsewhere)
    expect((await worktrees.gc()).removed).toContain("record of deleted worktree work")
    expect(git(elsewhere, "status", "--porcelain", "--branch")).toBe("## work")
  })
})

describe("collecting leftovers", () => {
  it("keeps the record of a volume that left its folder behind", async () => {
    const { outer, root } = repository()
    const volume = join(outer, "volume")
    let attached = true
    // The place it is attached at is on a third volume.
    const device = (path: string) => path.startsWith(volume) && attached ? 2 : path.startsWith(root) ? 1 : 3
    const worktrees = await opened(root, {
      ...strategies.copy(),
      volume: async (path) => ({ type: 1, device: device(path) })
    })
    const { path } = await worktrees.create("work", { directory: join(volume, "agents") })
    renameSync(join(volume, "agents"), join(outer, "detached"))
    attached = false
    expect((await worktrees.gc()).kept).toEqual([`work: its volume is not attached at ${volume}`])
    await expect(worktrees.diff("work")).rejects.toThrow(/Attach it/)
    attached = true
    renameSync(join(outer, "detached"), join(volume, "agents"))
    expect(await worktrees.status("work")).toMatchObject([{ state: "ready", removable: true }])
  })

  it("never leaves half of a shared checkout under its name", async () => {
    const { root } = repository()
    const worktrees = await opened(root)
    await worktrees.create("work")
    const stuck = join(worktrees.state, "bases/orphan/tree/stuck")
    put(join(stuck, "file"), "x")
    chmodSync(stuck, 0o500)
    // Root deletes it. Anyone else fails half way.
    await worktrees.gc().catch(() => {})
    expect(existsSync(join(worktrees.state, "bases/orphan"))).toBe(false)
    for (const name of readdirSync(join(worktrees.state, "tmp"))) {
      const moved = join(worktrees.state, "tmp", name, "old/tree/stuck")
      if (existsSync(moved)) chmodSync(moved, 0o700)
    }
  })

  it("does nothing where there are no worktrees", async () => {
    const { root } = repository()
    const worktrees = await opened(root)
    expect(await worktrees.gc()).toEqual({ dryRun: false, removed: [], kept: [] })
    expect(existsSync(worktrees.state)).toBe(false)
  })

  it("forgets deleted folders, keeps commits, and shows both first", async () => {
    const { location, outer, root } = repository()
    const worktrees = await opened(root, strategies.reflink())
    const gone = await worktrees.create("gone")
    const loose = await worktrees.create("loose", { detach: true })
    git(loose.path, "commit", "--quiet", "--allow-empty", "-m", "only here")
    const commit = git(loose.path, "rev-parse", "HEAD")
    const replaced = await worktrees.create("replaced")
    const away = await worktrees.create("away", { directory: join(outer, "elsewhere") })
    const live = await worktrees.create("live")
    for (const one of [gone, loose, replaced]) rmSync(one.path, { recursive: true })
    put(join(replaced.path, "mine"), "someone else's file")
    rmSync(join(outer, "elsewhere"), { recursive: true })
    put(join(worktrees.state, "bases/orphan/tree/file"), "x")
    put(join(worktrees.state, "tmp/work-old/file"), "x")
    put(join(worktrees.state, "tmp/work-new/file"), "x")
    utimesSync(join(worktrees.state, "tmp/work-old"), 0, 0)

    const states = Object.fromEntries((await worktrees.list()).map((entry) => [entry.name, entry.state]))
    expect(states).toEqual({
      gone: "missing",
      loose: "missing",
      replaced: "missing",
      away: "missing",
      live: "ready"
    })
    await expect(worktrees.create("gone")).rejects.toThrow(/worktrees gc/)
    await expect(worktrees.clean("gone")).rejects.toThrow(/worktrees gc/)
    await expect(worktrees.diff("away")).rejects.toThrow(/folder of away is gone/)

    const plan = await worktrees.gc({ dryRun: true })
    expect(plan.removed).toEqual([
      "record of deleted worktree away",
      "record of deleted worktree gone",
      "shared checkout orphan",
      "unfinished copy work-old"
    ])
    expect(plan.kept).toEqual([
      expect.stringContaining(`git branch NAME ${commit.slice(0, 12)}`),
      expect.stringMatching(/^replaced: .*no longer its worktree/)
    ])
    expect(existsSync(join(worktrees.state, "bases/orphan"))).toBe(true)
    expect((await worktrees.gc()).removed).toEqual(plan.removed)
    expect((await worktrees.gc()).removed).toEqual([])
    expect(readFileSync(join(replaced.path, "mine"), "utf8")).toBe("someone else's file")
    expect(git(live.path, "status", "--porcelain")).toBe("")

    // Once its commit has a branch, the record can go.
    git(root, "branch", "rescued", commit)
    expect((await worktrees.gc()).removed).toEqual(["record of deleted worktree loose"])
    expect(existsSync(away.path)).toBe(false)
    expect((await worktrees.create("gone")).path).toBe(join(location, "gone"))
  })

  it("names a record it cannot read", async () => {
    const { root } = repository()
    const worktrees = await opened(root)
    await worktrees.create("x")
    writeFileSync(join(worktrees.state, "records/x.json"), "{\"version\":2}")
    await expect(worktrees.list()).rejects.toThrow(/cannot read .*x\.json/)
    writeFileSync(join(worktrees.state, "records/x.json"), "{")
    await expect(worktrees.list()).rejects.toThrow(/cannot read .*x\.json/)
  })
})
