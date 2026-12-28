import * as Audience from "@smthrs/build-cli/Audience"
import { execFileSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it, onTestFinished } from "vitest"
import { makeCli } from "../src/Cli.ts"

const environment = {
  PATH: process.env.PATH ?? "",
  HOME: "/nonexistent",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1"
}

const git = (cwd: string, ...args: Array<string>): string =>
  execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=tests@example.invalid", ...args], {
    cwd,
    env: environment,
    encoding: "utf8"
  }).trim()

const repository = () => {
  const outer = realpathSync(mkdtempSync(join(tmpdir(), "smithers-worktree-commands-")))
  onTestFinished(() => rmSync(outer, { recursive: true, force: true }))
  const root = join(outer, "app")
  git(outer, "init", "--quiet", "--initial-branch=main", root)
  writeFileSync(join(root, "a.txt"), "one\n")
  writeFileSync(join(root, ".gitignore"), ".env\n")
  git(root, "add", ".")
  git(root, "commit", "--quiet", "-m", "base")
  return { outer, root }
}

/** Runs the public command tree the way an agent or a person at a terminal does. */
const invoke = async (root: string, args: ReadonlyArray<string>, audience: "human" | "agent" = "agent") => {
  const result = { text: "", code: 0 }
  const argv = ["--audience", audience, "worktrees", ...args, "--root", root]
  const streams = { isTTY: audience === "human", columns: 80, write: (text: string) => void (result.text += text) }
  const presentation = Audience.fromArguments(argv, {
    env: {},
    stdin: false,
    stdout: audience === "human",
    stderr: false
  })
  const exit = (code: number) => {
    if (code !== 0) result.code = code
  }
  await makeCli({ environment, presentation, stdout: streams, stderr: { ...streams, isTTY: false }, exit }).serve(
    Audience.incurArguments(argv, presentation),
    { env: environment, exit, stdout: streams.write }
  )
  return result
}
const json = async (root: string, ...args: Array<string>) => {
  const { code, text } = await invoke(root, [...args, "--json"])
  expect(code, text).toBe(0)
  return JSON.parse(text)
}

describe("smthrs worktrees", { timeout: 60_000 }, () => {
  it("takes an agent from a new folder to a patch and back to nothing", async () => {
    const { outer, root } = repository()
    const made = await json(root, "create", "fix", "--strategy", "copy")
    expect(made).toMatchObject({ name: "fix", branch: "fix", strategy: "copy", path: join(outer, "app.worktrees/fix") })
    writeFileSync(join(made.path, "a.txt"), "two\n")
    writeFileSync(join(made.path, "b.txt"), "new\n")

    expect(await json(root, "list")).toMatchObject([{ name: "fix", state: "ready" }])
    expect((await json(root, "status", "fix")).worktrees).toMatchObject([{ name: "fix", changedFiles: 2 }])
    expect(await json(root, "diff", "fix", "--stat")).toMatchObject({
      files: [{ path: "a.txt", added: 1, removed: 1 }, { path: "b.txt", added: 1, removed: 0 }]
    })
    const patch = join(outer, "fix.patch")
    expect(await json(root, "diff", "fix", "--out", patch)).toMatchObject({ output: patch })
    git(root, "apply", patch)
    expect(readFileSync(join(root, "b.txt"), "utf8")).toBe("new\n")

    const again = await invoke(root, ["diff", "fix", "--out", patch])
    expect(again.code).toBe(2)
    expect(again.text).toContain(`${patch} exists. Choose another file for --out`)

    const refused = await invoke(root, ["clean", "fix"])
    expect(refused.code).toBe(1)
    expect(refused.text).toContain("unsaved_work")
    expect(existsSync(made.path)).toBe(true)
    expect(await json(root, "clean", "fix", "--force")).toEqual({ removed: ["fix"], kept: [] })
    expect(existsSync(made.path)).toBe(false)
    expect(await json(root, "gc")).toEqual({ dryRun: false, removed: [], kept: [] })
  })

  it("tells a person where the folder is, what is only there, and what stays", async () => {
    const { outer, root } = repository()
    const say = async (...args: Array<string>) => (await invoke(root, args, "human")).text
    expect(await say("list")).toContain("No worktrees. Create one with: smthrs worktrees create NAME")
    const path = join(outer, "app.worktrees/one")
    expect(await say("create", "one", "--strategy", "copy")).toMatch(
      new RegExp(`${path}\nbranch: one\nstorage: copy\\.`)
    )
    await say("create", "two", "--detach", "--strategy", "copy")
    expect(await say("list")).toMatch(/one {2}one {2}copy\n.*\ntwo {2}detached at [0-9a-f]{12} {2}copy/)
    expect(await say("diff", "one")).toContain("No changes.")
    writeFileSync(join(path, "a.txt"), "x".repeat(2048) + "\n")

    expect(await say("status", "one")).toMatch(/0 commits ahead, 1 changed file \(2\.0 KB\)\n {2}only here: /)
    expect(await say("status", "two")).toContain("nothing would be lost by removing it")
    expect(await say("diff", "one", "--stat")).toContain("a.txt  +1 -1")
    expect(await say("diff", "one")).toContain("diff --git a/a.txt b/a.txt")
    expect(await say("clean", "--all")).toMatch(/removed two\nkept one: /)
    rmSync(path, { recursive: true })
    expect(await say("gc", "--dry-run")).toContain("would remove ")
    expect(await say("gc")).toContain("removed ")
    expect(await say("gc")).toContain("Nothing to collect.")
    expect(await say("clean", "--all")).toContain("No worktrees.")
  })

  it("asks for one name or --all, and never forces all", async () => {
    const { outer, root } = repository()
    for (const args of [["clean"], ["clean", "one", "--all"], ["clean", "--all", "--force"]]) {
      expect((await invoke(root, args)).code, args.join(" ")).toBe(2)
    }
    const outside = await invoke(outer, ["list"])
    expect(outside.code).toBe(1)
    expect(outside.text).toContain("not_a_repository")
  })
})
