import * as Effect from "effect/Effect"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { failsHere } from "../../src/contract/Inventory.vibe"
import type { ReplayParts } from "../../src/contract/Parts.vibe"
import { read } from "../../src/inventory/index.vibe"
import type { Host } from "../../src/native/index.vibe"
import { brokenInstall, installScript } from "./own.ts"
import { commit, git, repository } from "./repo.ts"
import { warmFixture } from "./warmFixture.ts"

const { keep, smthrs, ownFiles, parts, said, replay, short } = warmFixture()

const broken = "echo broken >&2\nexit 1\n"

describe("the first run of the baseline of own targets", { timeout: 900_000 }, () => {
  it("leaves out a target that fails it and fails again at the newest commit, and names both commits", async () => {
    const root = keep(repository({ ...ownFiles(), "c.sh": broken }))
    commit(root, "change a", { "a.sh": "# changed\nexit 0\n" })
    commit(root, "docs", { "README.md": "# docs\n" })
    const report = await replay(root, 2, { trial: true })
    // Its exit code, the first line of its error, and the commits it failed at.
    const why = `exit 1: broken (at ${short(root, "HEAD~2")} and ${short(root, "HEAD")})`
    expect(report.notReplayed).toEqual(expect.arrayContaining([
      { job: "//:c", reasons: [{ feature: failsHere, detail: why }] }
    ]))
    expect(report.jobs).toEqual({ replayed: 2, total: 3 })
    // The modes' first runs left it out too, so the first counted commit reruns only what changed.
    expect(report.commits.map((entry) => entry.normal.counts)).toEqual([
      { hit: 0, ran: 2, failed: 0, skipped: 0 },
      { hit: 2, ran: 0, failed: 0, skipped: 0 }
    ])
    expect(said).toContain(`fails here: //:c: ${why}`)
  })

  it("keeps a target that was broken at the commit before and is fixed since", async () => {
    const root = keep(repository({ ...ownFiles(), "c.sh": broken }))
    commit(root, "fix c", { "c.sh": "exit 0\n" })
    const report = await replay(root, 1, { trial: true })
    expect(report.notReplayed?.filter((entry) => entry.reasons.some((reason) => reason.feature === failsHere)))
      .toEqual([])
    expect(report.jobs).toEqual({ replayed: 3, total: 3 })
    expect(report.commits[0]?.baseline.ok).toBe(true)
  })

  it("judges at the newest commit when the commit before cannot be installed", async () => {
    const root = keep(repository({ ...ownFiles(), "tools/install.mjs": brokenInstall, "c.sh": broken }))
    commit(root, "fix the install", { "tools/install.mjs": installScript(smthrs) })
    const report = await replay(root, 1, { trial: true })
    expect(report.notReplayed).toEqual(expect.arrayContaining([
      { job: "//:c", reasons: [{ feature: failsHere, detail: `exit 1: broken (at ${short(root, "HEAD")})` }] }
    ]))
    expect(report.jobs).toEqual({ replayed: 2, total: 3 })
    expect(report.firstRun?.baselineMs).toBeGreaterThanOrEqual(0)
    expect(report.commits[0]?.baseline.counts).toEqual({ hit: 0, ran: 2, failed: 0, skipped: 0 })
  })
})

describe("the run that only finds which own targets pass here", { timeout: 900_000 }, () => {
  it("is at the oldest commit whose CI can be read", async () => {
    const root = keep(repository({ ...ownFiles(), "old.sh": "exit 0\n" }))
    git(root, "rm", "--quiet", "old.sh")
    const second = commit(root, "remove old.sh", { "README.md": "# docs\n" })
    commit(root, "docs", { "README.md": "# more docs\n" })
    const refusing: ReplayParts<Host> = {
      ...parts,
      read: (at) =>
        existsSync(join(at, "old.sh"))
          ? Effect.fail({ code: "invalid-document", message: "the workflow does not parse", part: "inventory" })
          : read(at)
    }
    const report = await replay(root, 3, { warm: false, trial: true }, refusing)
    expect(said).toContain(`checking which targets pass on this machine at ${second.slice(0, 7)}`)
    expect(report.notReplayedCommits).toHaveLength(1)
    expect(report.commits).toHaveLength(2)
  })
})
