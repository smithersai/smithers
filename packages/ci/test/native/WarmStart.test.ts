/**
 * A replay of a repository's own targets starts warm: before the first counted commit every way runs once at the
 * commit before it, in real repositories, with the real `smthrs`.
 */
import * as Effect from "effect/Effect"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import type { ReplayParts } from "../../src/contract/Parts.vibe"
import { read } from "../../src/inventory/index.vibe"
import type { Host } from "../../src/native/index.vibe"
import { noCiBefore, noCommitBefore } from "../../src/replay/Summary.vibe"
import { text } from "../../src/report/index.vibe"
import { commit, git, repository } from "./repo.ts"
import { warmFixture } from "./warmFixture.ts"

const { keep, ownFiles, parts, said, replay, short } = warmFixture()

/** Three commits: the first; a change to `c.sh`, which no other target reads; a change to the docs alone. */
const threeCommits = (first: Readonly<Record<string, string>> = {}): string => {
  const root = keep(repository({ ...ownFiles(), ...first }))
  commit(root, "change c", { "c.sh": "# changed\nexit 0\n" })
  commit(root, "docs", { "README.md": "# docs\n" })
  return root
}

describe("a replay of own targets that starts warm", { timeout: 900_000 }, () => {
  it("counts no commit from an empty cache: each reruns what changed and reuses the rest", async () => {
    const root = threeCommits()
    const report = await replay(root, 2, { trial: true })
    expect(report.commits.map((entry) => entry.normal.counts)).toEqual([
      { hit: 2, ran: 1, failed: 0, skipped: 0 },
      { hit: 3, ran: 0, failed: 0, skipped: 0 }
    ])
    for (const entry of report.commits) {
      expect(entry.baseline.counts).toEqual({ hit: 0, ran: 3, failed: 0, skipped: 0 })
      expect(entry.mismatches).toEqual([])
    }
    expect(report.firstRun?.commit).toBe(git(root, "rev-parse", "HEAD~2").trim())
    expect(report.firstRun?.baselineMs).toBeGreaterThan(0)
    expect(report.firstRun?.normalMs).toBeGreaterThan(0)
    expect(report.firstRun?.fastMs).toBeUndefined()
    expect(report.cold).toBeUndefined()
    // The baseline's first run is the one that finds what passes here: there is no other.
    expect(report.trialMs).toBeUndefined()
    expect(report.jobs).toEqual({ replayed: 3, total: 3 })
    // The install and the run of each way were read while they ran.
    expect(report.baselineCpuMs).toBeGreaterThan(0)
    expect(report.normalCpuMs).toBeGreaterThan(0)
    expect(text(report)).toMatch(
      /^the first run, with an empty cache, took .+ as the baseline and .+ in normal mode; it happens once and is in none of these times$/m
    )
    expect(said).toContain(`first run ${short(root, "HEAD~2")} baseline`)
    expect(said).toContain(`first run ${short(root, "HEAD~2")} normal`)
  })

  it("runs fast mode once first too", async () => {
    const report = await replay(threeCommits(), 2, { modes: ["normal", "fast"] })
    expect(report.firstRun?.fastMs).toBeGreaterThan(0)
    // Fast mode's copy holds what its first run stored: the docs commit runs nothing there.
    expect(report.commits[1]?.fast?.counts.ran).toBe(0)
  })
})

describe("a replay of own targets asked to count from an empty cache", { timeout: 900_000 }, () => {
  it("runs nothing first, and its first commit runs everything", async () => {
    const report = await replay(threeCommits(), 2, { warm: false })
    expect(report.commits.map((entry) => entry.normal.counts)).toEqual([
      { hit: 0, ran: 3, failed: 0, skipped: 0 },
      { hit: 3, ran: 0, failed: 0, skipped: 0 }
    ])
    expect(report.firstRun).toBeUndefined()
    expect(report.cold).toBeUndefined()
  })
})

describe("a replay of own targets with no commit to run first", { timeout: 900_000 }, () => {
  it("starts with an empty cache when its oldest commit is the repository's first, and says so", async () => {
    const root = keep(repository(ownFiles()))
    const oldest = git(root, "rev-parse", "HEAD").trim()
    commit(root, "docs", { "README.md": "# docs\n" })
    const report = await replay(root, 2)
    expect(report.firstRun).toBeUndefined()
    expect(report.cold).toBe(noCommitBefore(oldest))
    expect(report.commits[0]?.normal.counts.ran).toBe(3)
  })

  it("starts with an empty cache when the CI of the commit before cannot be read, and says so", async () => {
    const root = keep(repository({ ...ownFiles(), "old.sh": "exit 0\n" }))
    git(root, "rm", "--quiet", "old.sh")
    const oldest = commit(root, "remove old.sh", { "README.md": "# docs\n" })
    const refusing: ReplayParts<Host> = {
      ...parts,
      read: (at) =>
        existsSync(join(at, "old.sh"))
          ? Effect.fail({ code: "invalid-document", message: "the workflow does not parse", part: "inventory" })
          : read(at)
    }
    const report = await replay(root, 1, { trial: true }, refusing)
    expect(report.firstRun).toBeUndefined()
    expect(report.cold).toBe(noCiBefore(oldest))
    // The run that finds what passes is then at the oldest counted commit, in a copy of its own.
    expect(report.trialMs).toBeGreaterThan(0)
    expect(report.commits[0]?.normal.counts.ran).toBe(3)
  })
})
