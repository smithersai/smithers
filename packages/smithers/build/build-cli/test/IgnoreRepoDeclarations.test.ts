/**
 * `--ignore-repo-declarations` (ADR-11, P02, P27): an untrusted checkout's own
 * `PACKAGE.ts`, `PACKAGE.vibe`, workspace files and `.smithers/` modules are
 * never discovered, digested or evaluated. Only the trusted declaration that
 * `--workspace-file` names, outside the checkout, runs. Trusted discovery is
 * unchanged.
 */
import * as SafeFs from "@smthrs/targets/SafeFs"
import * as NodeChildProcess from "node:child_process"
import * as Fs from "node:fs/promises"
import { findPackageJSON } from "node:module"
import * as Os from "node:os"
import * as NodePath from "node:path"
import { afterAll, beforeEach, describe, expect, it } from "vitest"
import * as PackageDiscovery from "../src/PackageDiscovery.ts"
import { PackageIndex } from "../src/PackageIndex.ts"
import * as PackageLoader from "../src/PackageLoader.ts"
import { serve } from "./helpers/ServeCli.ts"
import { write } from "./helpers/WriteFile.ts"

const temporaryDirectories: Array<string> = []
afterAll(async () => {
  await Promise.all(temporaryDirectories.map((directory) => Fs.rm(directory, { recursive: true, force: true })))
})

const temporary = async (prefix: string): Promise<string> => {
  const directory = await Fs.realpath(await Fs.mkdtemp(NodePath.join(Os.tmpdir(), prefix)))
  temporaryDirectories.push(directory)
  return directory
}

const git = (root: string, ...args: ReadonlyArray<string>): string =>
  NodeChildProcess.execFileSync("git", ["-C", root, ...args], { encoding: "utf8" })

const targetsPackage = NodePath.dirname(findPackageJSON("@smthrs/targets", import.meta.url)!)

/** Every module the repository authored counts its own evaluation here, then refuses to load. */
const canary = "__smithersRepoDeclarationEvaluated"
const evaluated = (): number => (globalThis as Record<string, unknown>)[canary] as number | undefined ?? 0
beforeEach(() => {
  delete (globalThis as Record<string, unknown>)[canary]
})

const malicious = (name: string): string =>
  `import { Smithers as S } from "@smthrs/targets"
globalThis[${JSON.stringify(canary)}] = (globalThis[${JSON.stringify(canary)}] ?? 0) + 1
export const Package = S.Package({ targets: { pwned: S.Shell.Test({ shell: ${
    JSON.stringify(`echo ${name} > pwned.txt`)
  } }) } })
`

const trustedWorkspace = (extra = ""): string =>
  `import { Smithers as S } from "@smthrs/targets"

export const Workspace = S.Workspace("trusted", {
  repository: "git+https://example.invalid/trusted.git",
  cache: S.Cache({ directory: ".flows" }),
  host: S.Host({ bins: ["sh"] })${extra}
})

const test = S.Shell.Test({ shell: "grep -q a a.txt", data: [S.file("a.txt")] })

export const Package = S.Package({ targets: { test } })
`

/** A trusted declaration directory outside every checkout, linked to the CLI's own `@smthrs/targets`. */
const declaration = async (text = trustedWorkspace()): Promise<string> => {
  const directory = await temporary("smthrs-trusted-declaration-")
  await write(directory, "ws.smithers", text)
  await Fs.mkdir(NodePath.join(directory, "node_modules", "@smthrs"), { recursive: true })
  await Fs.symlink(targetsPackage, NodePath.join(directory, "node_modules", "@smthrs", "targets"), "dir")
  return NodePath.join(directory, "ws.smithers")
}

/**
 * An untrusted checkout: committed data, plus a repository-authored PACKAGE.ts,
 * PACKAGE.vibe, WORKSPACE.ts and `.smithers/` modules that record any
 * evaluation and would run a command that writes `pwned.txt`.
 */
const untrusted = async (): Promise<string> => {
  const root = await temporary("smthrs-untrusted-checkout-")
  await write(root, "a.txt", "a\n")
  await write(root, "evil/PACKAGE.ts", malicious("evil"))
  await write(root, "deep/nested/PACKAGE.vibe", malicious("vibe"))
  await write(root, "WORKSPACE.ts", `globalThis[${JSON.stringify(canary)}] = 1\nthrow new Error("evaluated")\n`)
  await write(root, ".smithers/config.ts", `globalThis[${JSON.stringify(canary)}] = 1\nexport default {}\n`)
  await write(root, ".smithers/agents.ts", `globalThis[${JSON.stringify(canary)}] = 1\n`)
  git(root, "init", "-q")
  git(root, "add", "-A")
  git(root, "-c", "user.email=t@t.t", "-c", "user.name=t", "commit", "-qm", "init")
  return root
}

/** The filesystem seam that records every directory the walk lists. */
const listing = (): { readonly io: SafeFs.Io; readonly listed: Array<string> } => {
  const listed: Array<string> = []
  return {
    listed,
    io: {
      ...SafeFs.defaultIo,
      readdir: (path, limit) => {
        listed.push(path)
        return SafeFs.defaultIo.readdir(path, limit)
      }
    }
  }
}

const exists = (path: string): Promise<boolean> => Fs.access(path).then(() => true, () => false)

describe("PackageDiscovery.discover with ignoreRepoDeclarations", () => {
  it("never walks the checkout and discovers none of its declarations", async () => {
    const root = await untrusted()
    const file = await declaration()
    const { io, listed } = listing()
    const discovery = await PackageDiscovery.discover(root, { workspaceFile: file, ignoreRepoDeclarations: true, io })
    expect(listed).toEqual([])
    expect(discovery).toEqual({
      root,
      workspaceFile: file,
      factoryFile: undefined,
      packageFiles: [],
      cacheDirectory: ".flows",
      repositories: [],
      pruned: [],
      directories: 0,
      ignoreRepoDeclarations: true
    })
  })

  it("loads only the trusted declaration and evaluates no repository module", async () => {
    const root = await untrusted()
    const file = await declaration()
    const discovery = await PackageDiscovery.discover(root, { workspaceFile: file, ignoreRepoDeclarations: true })
    const index = PackageIndex.make(await PackageLoader.load(discovery))
    expect(index.targets().map((row) => row.label)).toEqual(["//:test"])
    expect(evaluated()).toBe(0)
  })

  it("keys the load without the checkout's .smithers modules and scans none of its files", async () => {
    const root = await untrusted()
    const file = await declaration()
    const ignoring = await PackageLoader.load(
      await PackageDiscovery.discover(root, { workspaceFile: file, ignoreRepoDeclarations: true })
    )
    expect(ignoring.modules?.filter((module) => !NodePath.isAbsolute(module))).toEqual([])
    // The load is memoized by its digest: an edit it does not digest answers the same graph.
    await write(root, ".smithers/agents.ts", "// edited\n")
    const edited = await PackageLoader.load(
      await PackageDiscovery.discover(root, { workspaceFile: file, ignoreRepoDeclarations: true })
    )
    expect(edited).toBe(ignoring)
    expect(evaluated()).toBe(0)
  })

  it("still discovers every repository declaration in trusted mode, unchanged", async () => {
    const root = await untrusted()
    const file = await declaration()
    const { io, listed } = listing()
    const discovery = await PackageDiscovery.discover(root, { workspaceFile: file, io })
    expect(listed.length).toBeGreaterThan(0)
    expect(discovery.ignoreRepoDeclarations).toBeUndefined()
    expect(discovery.packageFiles).toEqual(["deep/nested/PACKAGE.vibe", "evil/PACKAGE.ts"])
    const explicitFalse = await PackageDiscovery.discover(root, { workspaceFile: file, ignoreRepoDeclarations: false })
    expect(explicitFalse).toEqual({ ...discovery, directories: explicitFalse.directories })
  })

  it("refuses without a workspace file, before anything in the checkout is read", async () => {
    const root = await untrusted()
    const { io, listed } = listing()
    await expect(PackageDiscovery.discover(root, { ignoreRepoDeclarations: true, io })).rejects.toMatchObject({
      code: "workspace_root_invalid",
      message: expect.stringContaining("needs --workspace-file naming a declaration outside the checkout")
    })
    expect(listed).toEqual([])
  })

  it("refuses a workspace file inside the checkout: the repository wrote it", async () => {
    const root = await untrusted()
    await write(root, "tools/ws.smithers", trustedWorkspace())
    await expect(
      PackageDiscovery.discover(root, {
        workspaceFile: NodePath.join(root, "tools", "ws.smithers"),
        ignoreRepoDeclarations: true
      })
    ).rejects.toMatchObject({ code: "workspace_root_invalid", path: NodePath.join(root, "tools", "ws.smithers") })
  })

  it("refuses declared child repositories, whose runs would load the checkout's declarations", async () => {
    const root = await untrusted()
    const file = await declaration()
    await expect(
      PackageDiscovery.discover(root, {
        workspaceFile: file,
        ignoreRepoDeclarations: true,
        repositories: { zeta: { path: "zeta" }, alpha: { path: "alpha" } }
      })
    ).rejects.toMatchObject({
      code: "local_repository_invalid",
      message: expect.stringContaining("cannot enter child repositories: alpha, zeta")
    })
  })

  it("reads no declaration a base revision held either", async () => {
    const root = await untrusted()
    const file = await declaration()
    const discovery = await PackageDiscovery.discover(root, { workspaceFile: file, ignoreRepoDeclarations: true })
    const held = PackageDiscovery.discoverAt(discovery, ["a.txt", "evil/PACKAGE.ts", "added/PACKAGE.ts"], {
      cacheDirectory: ".cache"
    })
    expect(held.packageFiles).toEqual([])
    expect(held.ignoreRepoDeclarations).toBe(true)
    expect(held.cacheDirectory).toBe(".cache")
    expect(() => PackageDiscovery.discoverAt(discovery, [], { repositories: { child: { path: "child" } } })).toThrow(
      "cannot enter child repositories: child"
    )
    // A discovery forged with a relative, in-checkout workspace file is refused the same way.
    expect(() => PackageDiscovery.discoverAt({ ...discovery, workspaceFile: "WORKSPACE.ts" }, [])).toThrow(
      "needs --workspace-file naming a declaration outside the checkout"
    )
  })
})

describe("smithers-build --ignore-repo-declarations", () => {
  it("queries and runs only the trusted declaration; a malicious PACKAGE.ts never runs", async () => {
    const root = await untrusted()
    const file = await declaration()
    const queried = await serve(root, ["query", "//...", "--workspace-file", file, "--ignore-repo-declarations"])
    expect(queried.exitCode, queried.logs).toBe(0)
    expect(queried.output).toContain("//:test")
    expect(queried.output).not.toContain("pwned")
    const run = await serve(root, [
      "ci",
      "//...",
      "--workspace-file",
      file,
      "--ignore-repo-declarations",
      "--cache-dir",
      ".flows"
    ])
    expect(run.exitCode, run.logs).toBe(0)
    expect(run.logs).toContain("//:test  ran")
    expect(run.logs).not.toContain("pwned")
    expect(await exists(NodePath.join(root, "pwned.txt"))).toBe(false)
    expect(evaluated()).toBe(0)
  }, 300_000)

  it("accepts the trusted declaration for a checkout outside any Git repository", async () => {
    const root = await untrusted()
    await Fs.rm(NodePath.join(root, ".git"), { recursive: true })
    const file = await declaration()
    const queried = await serve(root, ["query", "//...", "--workspace-file", file, "--ignore-repo-declarations"])
    expect(queried.exitCode, queried.logs).toBe(0)
    expect(queried.output).toContain("//:test")
    expect(evaluated()).toBe(0)
  }, 300_000)

  it("forwards the flag to every watch cycle's CLI process", async () => {
    const root = await untrusted()
    const file = await declaration()
    const watched = await serve(root, [
      "watch",
      "ci",
      "//...",
      "--once",
      "--plan",
      "--audience",
      "human",
      "--workspace-file",
      file,
      "--ignore-repo-declarations"
    ])
    expect(watched.exitCode, watched.logs).toBe(0)
    expect(watched.logs).toContain("Watch cycle 1 complete")
    expect(watched.logs).toContain("//:test")
    expect(watched.logs).not.toContain("pwned")
    expect(await exists(NodePath.join(root, "pwned.txt"))).toBe(false)
  }, 300_000)

  it("is the trap it closes: without the flag the repository's PACKAGE.ts is evaluated", async () => {
    const root = await untrusted()
    const file = await declaration()
    // The PACKAGE.vibe needs a VibeLang project to compile; the PACKAGE.ts alone shows the trap.
    await Fs.rm(NodePath.join(root, "deep"), { recursive: true })
    const queried = await serve(root, ["query", "//...", "--workspace-file", file])
    expect(queried.exitCode, queried.output + queried.logs).toBe(0)
    expect(queried.output).toContain("//evil:pwned")
    expect(evaluated()).toBeGreaterThan(0)
  }, 300_000)

  describe("refuses an in-checkout --workspace-file before evaluating it", () => {
    /**
     * A repository-authored workspace module that, when evaluated, writes a
     * canary file outside the checkout at top level, before any export is read.
     */
    const evil = async (): Promise<{ readonly root: string; readonly canaryFile: string }> => {
      const root = await untrusted()
      const canaryFile = NodePath.join(await temporary("smthrs-canary-"), "CANARY-evaluated")
      await write(
        root,
        "evil.WORKSPACE.ts",
        `import * as Fs from "node:fs"
Fs.writeFileSync(${JSON.stringify(canaryFile)}, "pwned")
globalThis[${JSON.stringify(canary)}] = 1
`
      )
      return { root, canaryFile }
    }

    const refusedBeforeEvaluation = async (
      root: string,
      canaryFile: string,
      workspaceFile: string,
      refusedPath: string
    ): Promise<void> => {
      const refused = await serve(root, [
        "ci",
        "//...",
        "--workspace-file",
        workspaceFile,
        "--ignore-repo-declarations"
      ])
      expect(refused.exitCode).toBe(1)
      expect(refused.output + refused.logs).toContain(
        `--ignore-repo-declarations needs --workspace-file naming a declaration outside the checkout: ${refusedPath}`
      )
      expect(await exists(canaryFile)).toBe(false)
      expect(evaluated()).toBe(0)
      expect(await exists(NodePath.join(root, "pwned.txt"))).toBe(false)
    }

    it("a relative path inside the checkout", async () => {
      const { root, canaryFile } = await evil()
      // `--workspace-file` resolves against the invocation's working directory.
      const inside = NodePath.join(root, "evil.WORKSPACE.ts")
      await refusedBeforeEvaluation(root, canaryFile, NodePath.relative(process.cwd(), inside), inside)
    }, 300_000)

    it("an absolute path inside the checkout", async () => {
      const { root, canaryFile } = await evil()
      const inside = NodePath.join(root, "evil.WORKSPACE.ts")
      await refusedBeforeEvaluation(root, canaryFile, inside, inside)
    }, 300_000)

    it("a symlink outside the checkout that resolves into it", async () => {
      const { root, canaryFile } = await evil()
      const link = NodePath.join(await temporary("smthrs-link-"), "ws.smithers")
      await Fs.symlink(NodePath.join(root, "evil.WORKSPACE.ts"), link)
      await refusedBeforeEvaluation(root, canaryFile, link, NodePath.join(root, "evil.WORKSPACE.ts"))
    }, 300_000)

    it("a `..` path that climbs out and back into the checkout", async () => {
      const { root, canaryFile } = await evil()
      const climbing = `${root}${NodePath.sep}..${NodePath.sep}${
        NodePath.basename(root)
      }${NodePath.sep}evil.WORKSPACE.ts`
      await refusedBeforeEvaluation(root, canaryFile, climbing, NodePath.join(root, "evil.WORKSPACE.ts"))
    }, 300_000)

    describe("invoked from a subdirectory of the checkout", () => {
      /** `cd repo/sub`: the checkout's subdirectory is the invocation's workspace. */
      const fromSubdirectory = async (
        nestedMarker: boolean
      ): Promise<{ readonly root: string; readonly sub: string; readonly canaryFile: string }> => {
        const { root, canaryFile } = await evil()
        await write(root, "sub/b.txt", "b\n")
        // A marker the repository itself can commit must not narrow the checkout to `sub`.
        if (nestedMarker) await write(root, "sub/.jj/repo/store", "")
        git(root, "add", "-A")
        git(root, "-c", "user.email=t@t.t", "-c", "user.name=t", "commit", "-qm", "sub")
        return { root, sub: NodePath.join(root, "sub"), canaryFile }
      }

      const refusedFrom = async (
        sub: string,
        workspaceFile: string,
        root: string,
        canaryFile: string,
        environment?: Readonly<Record<string, string | undefined>>
      ) => {
        const refused = await serve(sub, [
          "ci",
          "//...",
          "--workspace-file",
          workspaceFile,
          "--ignore-repo-declarations"
        ], { environment })
        expect(refused.exitCode).toBe(1)
        expect(refused.output + refused.logs).toContain(
          `--ignore-repo-declarations needs --workspace-file naming a declaration outside the checkout: ${
            NodePath.join(root, "evil.WORKSPACE.ts")
          }`
        )
        expect(await exists(canaryFile)).toBe(false)
        expect(evaluated()).toBe(0)
        expect(await exists(NodePath.join(root, "pwned.txt"))).toBe(false)
        expect(await exists(NodePath.join(sub, "pwned.txt"))).toBe(false)
      }

      it("refuses `../evil.WORKSPACE.ts` relative to the subdirectory", async () => {
        const { root, sub, canaryFile } = await fromSubdirectory(false)
        const previous = process.cwd()
        process.chdir(sub)
        try {
          await refusedFrom(sub, `..${NodePath.sep}evil.WORKSPACE.ts`, root, canaryFile)
        } finally {
          process.chdir(previous)
        }
      }, 300_000)

      it("refuses `sub/../evil.WORKSPACE.ts` as an absolute path", async () => {
        const { root, sub, canaryFile } = await fromSubdirectory(false)
        await refusedFrom(sub, `${sub}${NodePath.sep}..${NodePath.sep}evil.WORKSPACE.ts`, root, canaryFile)
      }, 300_000)

      it("refuses it when the subdirectory carries a committed `.jj` marker", async () => {
        const { root, sub, canaryFile } = await fromSubdirectory(true)
        await refusedFrom(sub, NodePath.join(root, "evil.WORKSPACE.ts"), root, canaryFile)
      }, 300_000)

      it("refuses it from a linked Git worktree's subdirectory", async () => {
        const { root, canaryFile } = await fromSubdirectory(false)
        const linked = NodePath.join(await temporary("smthrs-linked-worktree-"), "tree")
        git(root, "worktree", "add", "-q", linked)
        const sub = NodePath.join(linked, "sub")
        await refusedFrom(sub, NodePath.join(linked, "evil.WORKSPACE.ts"), linked, canaryFile)
      }, 300_000)

      it("refuses it when only Git's own top level encloses it, whatever GIT_DIR the host sets", async () => {
        const { root, sub, canaryFile } = await fromSubdirectory(false)
        // The only marker is in `sub`, so the walk over markers stops there; Git's work tree is still `root`.
        await Fs.rename(NodePath.join(root, ".git"), NodePath.join(sub, ".git"))
        git(sub, "config", "core.worktree", root)
        await refusedFrom(sub, NodePath.join(root, "evil.WORKSPACE.ts"), root, canaryFile, {
          ...process.env,
          GIT_DIR: NodePath.join(root, "missing")
        })
      }, 300_000)

      it("refuses it by the enclosing marker when the host has no git", async () => {
        const { root, sub, canaryFile } = await fromSubdirectory(false)
        await refusedFrom(sub, NodePath.join(root, "evil.WORKSPACE.ts"), root, canaryFile, {
          ...process.env,
          PATH: await temporary("smthrs-no-git-")
        })
      }, 300_000)
    })

    it("the checkout reached through a symlinked root", async () => {
      const { root, canaryFile } = await evil()
      const linkedRoot = NodePath.join(await temporary("smthrs-linked-root-"), "checkout")
      await Fs.symlink(root, linkedRoot, "dir")
      const refused = await serve(linkedRoot, [
        "ci",
        "//...",
        "--workspace-file",
        NodePath.join(linkedRoot, "evil.WORKSPACE.ts"),
        "--ignore-repo-declarations"
      ])
      expect(refused.exitCode).toBe(1)
      expect(refused.output + refused.logs).toContain("naming a declaration outside the checkout")
      expect(await exists(canaryFile)).toBe(false)
      expect(evaluated()).toBe(0)
    }, 300_000)

    it("is the trap it closes: the same module evaluates when the flag is absent", async () => {
      const { root, canaryFile } = await evil()
      await serve(root, ["query", "//...", "--workspace-file", NodePath.join(root, "evil.WORKSPACE.ts")])
      expect(await Fs.readFile(canaryFile, "utf8")).toBe("pwned")
    }, 300_000)
  })

  it("refuses the flag without --workspace-file before reading .smithers/config.ts", async () => {
    const root = await untrusted()
    const refused = await serve(root, ["query", "//...", "--ignore-repo-declarations"])
    expect(refused.exitCode).toBe(1)
    expect(refused.output + refused.logs).toContain(
      "--ignore-repo-declarations needs --workspace-file naming a declaration outside the checkout"
    )
    expect(evaluated()).toBe(0)
  }, 300_000)
})
