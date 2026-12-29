/** `docs/packs.md`, followed by the two people it describes. No model is called. */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { makeProject, readPage } from "./support/guide.ts"

const doc = readPage("packs.md")
const share = doc.section("## Share a flow")
const keep = doc.section("## Try and keep a teammate's pack")
const made: Array<ReturnType<typeof makeProject>> = []
afterEach(() => made.splice(0).forEach((project) => project.remove()))
const project = () => {
  const next = makeProject()
  made.push(next)
  return next
}
const all = (ran: { readonly stdout: string; readonly stderr: string }) => `${ran.stdout}${ran.stderr}`

/** The author's project, with the flow and fixture the page prints. */
const author = () => {
  const mine = project()
  mine.write(".smithers/flows/triage/flow.mdx", share.blocks("md")[0]!)
  mine.write(".smithers/flows/triage/fixtures/example.json", share.blocks("json")[0]!)
  return mine
}
/** A teammate's Git project that received the author's file. */
const teammate = async () => {
  const mine = author()
  const shared = await mine.bash(share.blocks("bash")[0]!)
  expect(shared.status, all(shared)).toBe(0)
  const theirs = project()
  await theirs.bash("git init -q . && git -c user.name=t -c user.email=t@example.com commit -q --allow-empty -m start")
  theirs.write("triage.pack.json", readFileSync(join(mine.root, "triage.pack.json"), "utf8"))
  return { mine, theirs, digest: /[0-9a-f]{64}/.exec(all(shared))![0] }
}

describe("share a flow as a pack", () => {
  it("lists and tries the built-in packs without a model or a change to the project", async () => {
    const { bash, root } = project()
    const [list, example, given] = doc.section("## Try a built-in pack").blocks("bash")[0]!.trimEnd().split("\n")
    const listed = await bash(list!)
    expect(listed.status, all(listed)).toBe(0)
    for (const name of ["explain-failure", "release-notes"]) expect(listed.stdout).toContain(name)
    expect((await bash(example!)).status).toBe(0)
    const tried = await bash(given!)
    expect(tried.status, all(tried)).toBe(0)
    expect(tried.stdout).toContain("FAIL test/login.test.js: expected 200, received 500")
    expect(existsSync(join(root, ".smithers"))).toBe(false)
  }, 180_000)

  it("goes from one project to another, pinned to the reviewed digest, and back out", async () => {
    const { digest, mine, theirs } = await teammate()
    const looked = await theirs.bash(`set -e\n${keep.blocks("bash")[0]!}`)
    expect(looked.status, all(looked)).toBe(0)
    expect(looked.stdout).toContain("Login fails on Safari")
    // Every line `git status --short` can print, so a second new file fails too.
    expect(looked.stdout.split("\n").filter((line) => /^[ MADRCU?!]{2} \S/.test(line))).toEqual(["?? triage.pack.json"])
    expect(existsSync(join(theirs.root, ".smithers/packs"))).toBe(false)

    const pinned = keep.blocks("bash")[2]!
    const other = await theirs.bash(pinned.replace("<digest>", "0".repeat(64)))
    expect(other.status).not.toBe(0)
    expect(existsSync(join(theirs.root, ".smithers/packs/triage"))).toBe(false)
    const kept = await theirs.bash(pinned.replace("<digest>", digest))
    expect(kept.status, all(kept)).toBe(0)
    // The same bytes again change nothing, and other bytes never replace a kept pack.
    const flow = readdirSync(join(theirs.root, ".smithers/packs/triage"), { recursive: true, encoding: "utf8" })
      .find((path) => path.endsWith("flow.mdx"))!
    const path = join(theirs.root, ".smithers/packs/triage", flow)
    const original = readFileSync(path, "utf8")
    expect((await theirs.bash(pinned.replace("<digest>", digest))).status).toBe(0)
    mine.write(".smithers/flows/triage/flow.mdx", `${share.blocks("md")[0]!}Another rule.\n`)
    const newer = await mine.bash(share.blocks("bash")[0]!.replace("triage.pack.json", "newer.pack.json"))
    expect(newer.status, all(newer)).toBe(0)
    theirs.write("newer.pack.json", readFileSync(join(mine.root, "newer.pack.json"), "utf8"))
    const replacing = await theirs.bash(
      `smthrs pack keep newer.pack.json --digest ${/[0-9a-f]{64}/.exec(all(newer))![0]}`
    )
    expect(replacing.status, all(replacing)).not.toBe(0)
    expect(readFileSync(path, "utf8")).toBe(original)

    const [show, plan] = keep.blocks("bash")[3]!.trimEnd().split("\n")
    const shown = await theirs.bash(show!)
    expect(shown.status, all(shown)).toBe(0)
    expect(all(shown)).toContain("Triage one bug report")
    const planned = await theirs.bash(plan!)
    expect(planned.status, all(planned)).toBe(0)

    writeFileSync(path, `${original}edited\n`)
    const modified = await theirs.bash("smthrs pack list")
    expect(all(modified)).toMatch(/triage[\s\S]*modified|modified[\s\S]*triage/)
    const remove = doc.section("## Undo it").blocks("bash")[0]!
    expect((await theirs.bash(remove)).status).not.toBe(0)
    expect(readFileSync(path, "utf8")).toBe(`${original}edited\n`)
    writeFileSync(path, original)
    const removed = await theirs.bash(remove)
    expect(removed.status, all(removed)).toBe(0)
    expect(existsSync(join(theirs.root, ".smithers/packs"))).toBe(false)
  }, 240_000)

  it.each<[string, (mine: ReturnType<typeof makeProject>) => void]>([
    [
      "no capabilities line",
      (mine) => mine.write(".smithers/flows/triage/flow.mdx", share.blocks("md")[0]!.replace(/capabilities.*\n/, ""))
    ],
    [
      "every capability",
      (mine) => mine.write(".smithers/flows/triage/flow.mdx", share.blocks("md")[0]!.replace("[]", "[\"*\"]"))
    ],
    [
      "a credential",
      (mine) => mine.write(".smithers/flows/triage/flow.mdx", `${share.blocks("md")[0]!}ghp_${"a1B2".repeat(9)}\n`)
    ],
    [
      "the home directory",
      (mine) => mine.write(".smithers/flows/triage/flow.mdx", `${share.blocks("md")[0]!}Read ${mine.home}/notes.\n`)
    ],
    ["an existing output file", (mine) => mine.write("triage.pack.json", "mine")]
  ])("refuses to share %s and writes nothing", async (_, change) => {
    const mine = author()
    change(mine)
    const refused = await mine.bash(share.blocks("bash")[0]!)
    expect(refused.status, all(refused)).not.toBe(0)
    const path = join(mine.root, "triage.pack.json")
    expect(existsSync(path) ? readFileSync(path, "utf8") : "mine").toBe("mine")
  }, 60_000)

  it("names the files it leaves out", async () => {
    const mine = author()
    mine.write(".smithers/flows/triage/notes.txt", "private")
    const shared = await mine.bash(share.blocks("bash")[0]!)
    expect(shared.status, all(shared)).toBe(0)
    expect(all(shared)).toContain("notes.txt")
    expect(readFileSync(join(mine.root, "triage.pack.json"), "utf8")).not.toContain("private")
  }, 60_000)
})
