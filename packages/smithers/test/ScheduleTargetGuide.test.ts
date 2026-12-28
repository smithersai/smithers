/** `docs/guides/schedule-a-target.md`: its PACKAGE.ts, its commands and its printed results, with a real scheduler. */
import { spawnSync } from "node:child_process"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { afterAll, afterEach, describe, expect, it } from "vitest"
import { eventually, makeProject, readPage, stop } from "./support/guide.ts"
import { removeWorkspaces, workspace } from "./support/target-workspace.ts"

const guide = readPage("guides/schedule-a-target.md")
const declaration = guide.section("## Declare the schedule").blocks("ts")[0]!
const scheduler = guide.section("## Run the scheduler")
const label = "//:coverageCensus"
const cli = makeProject()
const undo: Array<() => unknown> = []
afterEach(async () => {
  for (const step of undo.splice(0).reverse()) await step()
})
afterAll(async () => {
  cli.remove()
  await removeWorkspaces()
})

const json = async (root: string, script: string) => {
  const ran = await cli.bash(script, {}, root)
  expect(ran.status, `${script}\n${ran.stdout}${ran.stderr}`).toBe(0)
  return JSON.parse(ran.stdout)
}
const list = (root: string): Promise<Array<Record<string, any>>> => json(root, scheduler.blocks("bash")[1]!)

/** The guide's project. The script it schedules is the reader's own, so the test supplies one. */
const project = async (script: string) => {
  const root = await workspace("")
  await writeFile(join(root, "PACKAGE.ts"), declaration)
  await mkdir(join(root, "scripts"))
  await writeFile(join(root, "scripts/coverage-census.mjs"), script)
  return root
}

/** A target runs confined, and Linux needs bubblewrap for that. Without it the log holds the refusal. */
const sandboxed = process.platform !== "linux" || spawnSync("bwrap", ["--version"]).status === 0

describe("schedule a build target", () => {
  it("registers the declaration, fires it, and records the occurrence as printed", async () => {
    const root = await project("console.log(\"census-is-broken\")\nprocess.exit(1)\n")
    const host = cli.start("exec smthrs triggers serve", {}, root)
    undo.push(() => stop(host))
    const listed = await eventually("the registration", async () => {
      const found = await list(root)
      return found.length > 0 ? found : undefined
    })
    const [registered] = JSON.parse(scheduler.blocks("text")[0]!)
    expect(listed).toEqual([{ ...registered, registeredAt: listed[0]!["registeredAt"] }])
    expect(Math.abs(Date.now() - listed[0]!["registeredAt"])).toBeLessThan(120_000)

    const fired = await cli.bash(guide.section("## Fire it now").blocks("bash")[0]!, {}, root)
    expect(fired.status, fired.stderr).toBe(0)
    const past = guide.section("## See past occurrences")
    const history = await eventually("the occurrence", async () => {
      const found = await json(root, past.blocks("bash")[0]!)
      return found.items.some((item: { outcome: string }) => ["failed", "completed"].includes(item.outcome))
        ? found
        : undefined
    })
    const printed = JSON.parse(past.blocks("text")[0]!)
    const item = history.items.find((found: { outcome: string }) => found.outcome === "failed")
    expect(Object.keys(item).sort()).toEqual(Object.keys(printed.items[0]).sort())
    const at = new Date(item.occurrence).toISOString()
    const log = `.flows/logs/target-run_coverageCensus_${at.replaceAll(":", "_")}.log`
    expect(item).toEqual({
      ...printed.items[0],
      occurrence: item.occurrence,
      runId: `target-run:${label}:${at}`,
      error: printed.items[0].error.replace(printed.items[0].runId, `target-run:${label}:${at}`),
      firedAt: at,
      log
    })
    expect(await readFile(join(root, log), "utf8")).toMatch(sandboxed ? /census-is-broken/ : /bwrap/)
    // The printed example is one occurrence too.
    expect(new Date(printed.items[0].occurrence).toISOString()).toBe(printed.items[0].firedAt)
    expect((await json(root, `smthrs triggers history ${label} --outcome completed --json`)).items).toEqual([])
  }, 240_000)

  it("shows the active run while it runs", async () => {
    const root = await project("await new Promise((resolve) => setTimeout(resolve, 60_000))\n")
    const host = cli.start("exec smthrs triggers serve", {}, root)
    undo.push(() => stop(host))
    await eventually("the registration", async () => (await list(root)).length > 0 ? true : undefined)
    await cli.bash(`smthrs triggers fire ${label}`, {}, root)
    const shown = await eventually("the active run", async () => {
      const found = await json(root, `smthrs triggers show ${label} --json`)
      return found.activeTargetRun ?? undefined
    })
    expect(shown).toMatchObject({ status: "running", launch: { run: ["//:census"] } })
  }, 240_000)

  it("sync withdraws a removed declaration, keeps a manual disable, and leaves hand-made triggers alone", async () => {
    const root = await project("")
    const sync = scheduler.blocks("bash")[2]!
    const enabled = async () =>
      Object.fromEntries((await list(root)).map((trigger) => [trigger["id"], trigger["enabled"]]))
    const ok = async (script: string) => {
      const ran = await cli.bash(script, {}, root)
      expect(ran.status, `${script}\n${ran.stdout}${ran.stderr}`).toBe(0)
    }
    await ok(sync)
    await ok(guide.section("## Schedule targets without `S.Cron`").blocks("bash")[0]!)
    expect(await enabled()).toEqual({ [label]: true, census: true })

    await ok(`smthrs triggers disable ${label}`)
    await ok(sync)
    expect(await enabled()).toEqual({ [label]: false, census: true })
    await ok(`smthrs triggers enable ${label}`)

    await writeFile(join(root, "PACKAGE.ts"), declaration.replace(/ *coverageCensus: .*\n/, ""))
    await ok(sync)
    expect(await enabled()).toEqual({ [label]: false, census: true })
    await writeFile(join(root, "PACKAGE.ts"), declaration)
    await ok(sync)
    expect(await enabled()).toEqual({ [label]: true, census: true })
  }, 240_000)
})
