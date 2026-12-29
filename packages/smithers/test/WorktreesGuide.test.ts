/** `docs/guides/worktrees.md` with real Git repositories and the real executable. */
import { existsSync, readFileSync, realpathSync } from "node:fs"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { makeProject, readPage, stop } from "./support/guide.ts"

const guide = readPage("guides/worktrees.md")
const undo: Array<() => unknown> = []
afterEach(async () => {
  for (const step of undo.splice(0).reverse()) await step()
})
const git = "git -c user.name=t -c user.email=t@example.com"
const all = (ran: { readonly stdout: string; readonly stderr: string }) => `${ran.stdout}${ran.stderr}`

/** A repository named `app`, as in the guide, with one commit. */
const repository = async () => {
  const project = makeProject()
  undo.push(async () => {
    // An overlay worktree is a mount, and a folder that holds a mount cannot be deleted.
    if (existsSync("/proc/mounts")) {
      const mounts = readFileSync("/proc/mounts", "utf8").split("\n").map((line) => line.split(" ")[1] ?? "")
      for (const mount of mounts.filter((path) => path.startsWith(`${project.home}/`)).reverse()) {
        await project.bash(`umount "${mount}"`)
      }
    }
    project.remove()
  })
  project.write("index.js", "export default 1\n")
  project.write(".gitignore", ".env\nnode_modules\n")
  await project.bash(`git init -q -b main . && ${git} add -A && ${git} commit -qm start`)
  const ok = async (script: string, cwd?: string) => {
    const ran = await project.bash(script, {}, cwd)
    expect(ran.status, `${script}\n${all(ran)}`).toBe(0)
    return ran.stdout
  }
  const folder = join(realpathSync(project.home), "app.worktrees", "fix-login")
  return { ...project, ok, folder }
}

describe("give each agent its own worktree", () => {
  it("creates the documented branch and folder, which plain Git also knows", async () => {
    const { bash, folder, ok } = await repository()
    const [create, enter] = guide.blocks("sh")[0]!.trimEnd().split("\n")
    // One shell, so the printed `cd` starts from the repository as it does for a reader.
    const branch = await ok(`{ ${create}\n} >/dev/null && ${enter}\ngit branch --show-current && pwd -P`)
    expect(branch.trim().split("\n")).toEqual(["fix-login", folder])
    expect(await ok("git worktree list")).toContain(folder)
    expect(await ok("smthrs worktrees create other")).toContain("app.worktrees/other")

    const listed = JSON.parse(await ok("smthrs worktrees list --json"))
    expect(listed.map((entry: { name: string }) => entry.name).sort()).toEqual(["fix-login", "other"])
    const report = JSON.parse(await ok("smthrs worktrees status --json"))
    const strategies = [...guide.section("## How files are stored").text.matchAll(/^\| `(\w+)`/gm)].map((row) => row[1])
    expect(strategies).toEqual(["clone", "reflink", "overlay", "copy"])
    expect(strategies).toContain(report.storage.strategy)
    expect(report.storage.reason).toMatch(/\S/)
    expect((await bash("smthrs worktrees clean")).status).not.toBe(0)
  }, 120_000)

  it("applies each documented create option, and opens an existing branch", async () => {
    const { bash, folder, home, ok } = await repository()
    await ok(`${git} tag v1 && echo 2 > index.js && ${git} commit -qam second && git branch existing`)
    await ok("smthrs worktrees create fix-login --from v1 --strategy copy")
    expect(await ok("cat index.js", folder)).toBe("export default 1\n")
    await ok(`smthrs worktrees create look --detach --dir "${home}/elsewhere"`)
    expect((await ok("git branch --show-current", join(home, "elsewhere/look"))).trim()).toBe("")
    await ok("smthrs worktrees create existing")
    expect((await ok("git branch --show-current", join(home, "app.worktrees/existing"))).trim()).toBe("existing")
    expect((await bash("smthrs worktrees create x --strategy tape")).status).not.toBe(0)
  }, 120_000)

  it("diffs commits, edits and new files, and keeps the branch of a cleaned worktree", async () => {
    const { folder, ok } = await repository()
    await ok("smthrs worktrees create fix-login")
    await ok(
      `echo committed > a.txt && ${git} add a.txt && ${git} commit -qm a && echo edited > index.js && echo new > b.txt`,
      folder
    )
    const patch = await ok("smthrs worktrees diff fix-login")
    for (const line of ["+committed", "+edited", "+new"]) expect(patch).toContain(line)
    await ok(`${git} add -A && ${git} commit -qm b`, folder)
    await ok("smthrs worktrees clean fix-login")
    expect(existsSync(folder)).toBe(false)
    expect(await ok("git log --format=%s fix-login")).toBe("b\na\nstart\n")
  }, 120_000)

  it.each<[string, string, string, RegExp]>([
    ["uncommitted files", "echo changed > index.js", "--force", /has 1 uncommitted file: index\.js\. /],
    ["new files", "echo new > new.txt", "--force", /has 1 uncommitted file: new\.txt\. /],
    ["an ignored file no tool can make again", "echo SECRET=1 > .env", "--force", /has 1 ignored path: \.env\. /],
    [
      "an unfinished merge",
      `git checkout -q -b side && echo side > index.js && ${git} commit -qam side && git checkout -q fix-login && echo main > index.js && ${git} commit -qam main && ! ${git} merge side`,
      "--force",
      /; an unfinished merge\. /
    ],
    ["a Git lock", "git worktree lock .", "--force", /has a lock from `git worktree lock`\. /],
    [
      "commits on no branch",
      `git checkout -q --detach && echo lost > lost.txt && ${git} add -A && ${git} commit -qm lost`,
      "",
      /has 1 commit on no branch: /
    ]
  ])("refuses to clean a worktree with %s and says why", async (_, prepare, force, reason) => {
    const { bash, folder, ok } = await repository()
    // Smithers holds the lock of an overlay itself, so a person can lock only the other kinds.
    const strategy = prepare.includes("worktree lock") ? "--strategy copy" : ""
    await ok(`smthrs worktrees create fix-login ${strategy}`)
    await ok(prepare, folder)
    const refused = await bash("smthrs worktrees clean fix-login")
    expect(refused.status, all(refused)).toBe(1)
    expect(all(refused)).toMatch(reason)
    expect(existsSync(folder)).toBe(true)
    const every = JSON.parse(await ok("smthrs worktrees clean --all --json"))
    expect(every).toMatchObject({ removed: [], kept: [{ name: "fix-login", reason: expect.stringMatching(/\S/) }] })

    const forced = await bash("smthrs worktrees clean fix-login --force")
    expect(forced.status === 0, all(forced)).toBe(force === "--force")
    expect(existsSync(folder)).toBe(force !== "--force")
  }, 120_000)

  it("refuses while a process works inside, and does not count folders a tool makes again", async () => {
    const { bash, folder, ok, start } = await repository()
    await ok("smthrs worktrees create fix-login")
    const worker = start("exec sleep 300", {}, folder)
    undo.push(() => stop(worker))
    const busy = await bash("smthrs worktrees clean fix-login")
    expect(busy.status, all(busy)).toBe(1)
    expect(all(busy)).toContain(String(worker.pid))
    await stop(worker)

    await ok("mkdir -p node_modules/x && echo 1 > node_modules/x/index.js && echo '{}' > package.json", folder)
    await ok(`${git} add package.json && ${git} commit -qm manifest`, folder)
    await ok("smthrs worktrees clean fix-login")
    expect(existsSync(folder)).toBe(false)
  }, 120_000)

  it("locks and cleans an overlay or refuses unsupported mounts without leaving a worktree", async () => {
    const { bash, folder, ok } = await repository()
    const made = await bash("smthrs worktrees create fix-login --strategy overlay")
    if (made.status !== 0) {
      expect(made.status, all(made)).toBe(1)
      expect(all(made)).toContain("cannot use overlay. Omit --strategy to use what works.")
      expect(existsSync(folder)).toBe(false)
      expect(await ok("git worktree list --porcelain")).not.toContain("fix-login")
      expect(await ok("git branch --list fix-login")).toBe("")
      return
    }
    expect(await ok("git worktree list --porcelain")).toMatch(/fix-login\n(?:.+\n)*locked/)
    expect((await bash(`git worktree remove --force "${folder}"`)).status).not.toBe(0)
    await ok("smthrs worktrees clean fix-login")
    expect(existsSync(folder)).toBe(false)
  }, 120_000)

  it("leaves uncommitted edits behind and lets gc clear a folder Git removed", async () => {
    const { folder, ok, write } = await repository()
    write("index.js", "uncommitted\n")
    await ok("smthrs worktrees create fix-login --strategy copy")
    expect(await ok("cat index.js", folder)).toBe("export default 1\n")
    await ok(`git worktree remove --force "${folder}"`)
    await ok("smthrs worktrees gc")
    expect(JSON.parse(await ok("smthrs worktrees list --json"))).toEqual([])
  }, 120_000)
})
