import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { execFileSync } from "node:child_process"
import { rmSync } from "node:fs"
import { beforeAll, describe, expect, it } from "vitest"
import type { RunReplay } from "../../src/contract/Parts.vibe"
import { type ReplayCommit, ReplayReport } from "../../src/contract/ReplayReport.vibe"
import {
  committedWorkspace,
  generatedMark,
  type Host,
  installLabel,
  notTargets,
  run
} from "../../src/native/index.vibe"
import { Options, Progress } from "../../src/replay/index.vibe"
import { linkedPlannerEnv, makeOwn, makeOwnWith, type Own, ownFiles } from "./own.ts"
import { failureOf, partsFor, replayFixture, request } from "./replayFixture.ts"
import { repository, temporary } from "./repo.ts"
import { cannotStart } from "./support.vibe"

// Use the normal host rules for real history and workspace detection.
const { keep, said, onNode } = replayFixture()

const neverGeneric: RunReplay<Host> = () =>
  Effect.fail({ code: "invalid-document", message: "the generic replay was called", part: "replay" })

describe("replaying six real commits of a repository's own targets", () => {
  let repo: Own
  let report: ReplayReport
  const completed: Array<ReplayCommit> = []

  // This setup runs all three modes at six commits with real installs and child-process coverage.
  beforeAll(async () => {
    repo = makeOwn()
    keep(repo.root)
    report = await onNode(
      run(neverGeneric)(
        request(repo.root, { commits: 6, modes: ["normal", "fast"], settings: { scoreCutoff: 0.5, countCutoff: 0 } }),
        partsFor(repo.commits[0]!)
      ).pipe(
        Effect.updateService(Options, (options) => ({ ...options, environment: linkedPlannerEnv(process.env) })),
        Effect.provideService(Progress, {
          say: (line) => Effect.sync(() => void said.push(line)),
          completed: (pair) => Effect.sync(() => void completed.push(pair))
        })
      )
    )
  }, 2_700_000)

  const commit = (index: number) => report.commits[index]!
  const normalMismatches = (index: number) => commit(index).mismatches.filter((entry) => entry.mode === "normal")

  it("writes a report the contract decodes, oldest commit first", () => {
    expect(Schema.decodeUnknownSync(ReplayReport)(report)).toEqual(report)
    expect(report.commits.map((entry) => entry.commit)).toEqual(repo.commits)
    expect(report.commits.map((entry) => entry.changedFiles)).toEqual([1, 1, 1, 1, 1, 1])
    expect(report.speedup).toBe(report.baselineWallMs / report.normalWallMs)
  })

  it("publishes each completed pair once in report order, including failures and fast-mode results", () => {
    expect(completed.map((pair) => pair.commit)).toEqual(repo.commits)
    expect(completed).toEqual(report.commits)
  })

  it("names the repository, not the copy it ran in", () => {
    expect(report.repository).toBe(repo.root.slice(repo.root.lastIndexOf("/") + 1))
  })

  it("runs every target cold in the baseline and only what changed in normal mode", () => {
    expect(commit(0).baseline.counts).toEqual({ hit: 0, ran: 3, failed: 0, skipped: 0 })
    expect(commit(0).normal.counts).toEqual({ hit: 0, ran: 3, failed: 0, skipped: 0 })
    expect(commit(1).baseline.counts).toEqual({ hit: 0, ran: 3, failed: 0, skipped: 0 })
    expect(commit(1).normal.counts).toEqual({ hit: 2, ran: 1, failed: 0, skipped: 0 })
    // The fix restores a script the cache has seen, so nothing runs.
    expect(commit(3).baseline.counts).toEqual({ hit: 0, ran: 3, failed: 0, skipped: 0 })
    expect(commit(3).normal.counts).toEqual({ hit: 3, ran: 0, failed: 0, skipped: 0 })
  })

  it("gives a broken commit the same verdicts in both, the target behind the broken one included", () => {
    expect(commit(2).baseline).toMatchObject({ ok: false, counts: { hit: 0, ran: 1, failed: 1, skipped: 1 } })
    expect(commit(2).normal).toMatchObject({ ok: false, counts: { hit: 1, ran: 0, failed: 1, skipped: 1 } })
    expect(normalMismatches(2)).toEqual([])
  })

  it("reports a commit whose install fails as failed in every mode, and goes on", () => {
    for (const totals of [commit(4).baseline, commit(4).normal, commit(4).fast]) {
      expect(totals).toMatchObject({ ok: false, counts: { hit: 0, ran: 0, failed: 1, skipped: 0 } })
    }
    expect(commit(4).mismatches).toEqual([])
    expect(said).toContain(
      `5/6 ${
        repo.commits[4]!.slice(0, 7)
      } baseline: (install) failed: npm ci --no-audit --no-fund exited 1 in the repository root`
    )
    // The install script is no target's input, so the next commit comes back from the cache.
    expect(commit(5).baseline.counts).toEqual({ hit: 0, ran: 3, failed: 0, skipped: 0 })
    expect(commit(5).normal.counts).toEqual({ hit: 3, ran: 0, failed: 0, skipped: 0 })
  })

  it("has no mismatch between the baseline and normal mode on any commit", () => {
    expect(report.commits.flatMap((_, index) => normalMismatches(index))).toEqual([])
  })

  it("runs fast mode on what the scorer keeps", () => {
    // Every score of the first commit is low, so fast mode runs nothing there; nothing failed, so nothing differs.
    expect(commit(0).fast?.counts).toEqual({ hit: 0, ran: 0, failed: 0, skipped: 3 })
    expect(commit(0).mismatches).toEqual([])
    // Only b ran in normal mode and its score is low; a and c have no score, so they run.
    expect(commit(1).fast?.counts).toEqual({ hit: 0, ran: 2, failed: 0, skipped: 1 })
    const passed = report.commits.filter((entry) => entry.baseline.ok)
    expect(report.speedupCommits).toBe(passed.length)
    expect(report.fastWallMs).toBe(passed.reduce((total, entry) => total + (entry.fast?.wallMs ?? 0), 0))
    expect(report.selection).toBeDefined()
  })

  it("says what each run did as it goes, and why a target failed", () => {
    const short = (index: number) => repo.commits[index]!.slice(0, 7)
    expect(said).toContain(`1/6 ${short(0)} baseline`)
    expect(
      said.some((line) => /^1\/6 \w{7} baseline: 3 ran, 0 from the cache, 0 failed, 0 skipped in \d+ s$/.test(line))
    )
      .toBe(true)
    expect(said.some((line) => /^2\/6 \w{7} normal: 1 ran, 2 from the cache, 0 failed, 0 skipped in \d+ s$/.test(line)))
      .toBe(true)
    expect(said.some((line) => line.startsWith(`3/6 ${short(2)} baseline: //:a failed with exit code `))).toBe(true)
    expect(said.some((line) => line.startsWith(`3/6 ${short(2)} normal: //:a failed with exit code `))).toBe(true)
  })

  it("says which targets it replays and which CI job it leaves out", () => {
    expect(said).toContain("replaying the repository's own targets (WORKSPACE.ts): //:a //:b //:c")
    expect(report.targets).toEqual(["//:a", "//:b", "//:c"])
    expect(report.notReplayed).toEqual([{
      job: "ci.yml:docs",
      reasons: [{ feature: notTargets, detail: ".github/workflows/ci.yml: no step runs Smithers build targets" }]
    }])
  })

  it("leaves the repository as it found it", () => {
    expect(execFileSync("git", ["status", "--porcelain"], { cwd: repo.root, encoding: "utf8" })).toBe("")
    expect(execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo.root, encoding: "utf8" }).trim()).toBe(
      repo.commits[5]
    )
  })
})

describe("the replay part for any repository", { timeout: 120_000 }, () => {
  const generic: RunReplay<Host> = (given) =>
    Effect.succeed({
      version: 1,
      repository: `generic ${given.commits}`,
      commits: [],
      baselineWallMs: 0,
      normalWallMs: 0,
      speedup: 0,
      mismatches: 0
    })

  it("finds the workspace file an owner committed", async () => {
    expect(await onNode(committedWorkspace(keep(makeOwnWith("true"))))).toBe("WORKSPACE.ts")
    const { "WORKSPACE.ts": text, ...rest } = ownFiles()
    expect(await onNode(committedWorkspace(keep(repository({ ...rest, ".smithers/WORKSPACE.ts": text ?? "" })))))
      .toBe(".smithers/WORKSPACE.ts")
  })

  it("sends a repository without one, or with a generated one, to the generic replay", async () => {
    const plain = keep(repository({ "README.md": "plain\n" }))
    const converted = keep(repository({ ".smithers/WORKSPACE.ts": `${generatedMark} Do not edit.\n` }))
    const uncommitted = keep(repository({ "README.md": "plain\n" }))
    execFileSync("cp", [`${keep(makeOwnWith("true"))}/WORKSPACE.ts`, `${uncommitted}/WORKSPACE.ts`])
    // A workspace file no commit holds does not count: a replay runs commits.
    for (const root of [plain, converted, uncommitted, keep(temporary("empty"))]) {
      expect(await onNode(committedWorkspace(root))).toBeUndefined()
      expect((await onNode(run(generic)(request(root, { commits: 4 }), partsFor("none")))).repository).toBe("generic 4")
    }
  })

  it("refuses job selection even after an uncommitted workspace deletion", async () => {
    const root = keep(makeOwnWith("true"))
    rmSync(`${root}/WORKSPACE.ts`)
    const selection = request(root, { only: ["ci.yml:test"] })
    expect(await failureOf(onNode(run(neverGeneric)(selection, partsFor("none"))))).toMatchObject({
      code: "unsupported",
      message: "--job requires imported CI jobs. This commit has its own workspace."
    })
  })

  it("refuses an imported matrix variant when the commit has its own workspace", async () => {
    const root = keep(makeOwnWith("true"))
    const selection = request(root, { only: ["ci.yml:test"], variant: { node: "22" } })
    expect(await failureOf(onNode(run(neverGeneric)(selection, partsFor("none"))))).toEqual({
      code: "unsupported",
      part: "replay",
      message: "--variant requires imported CI jobs. This commit has its own workspace."
    })
  })

  it("refuses patterns for a repository that has no workspace of its own", async () => {
    const plain = keep(repository({ "README.md": "plain\n" }))
    const failure = await failureOf(onNode(run(generic)(request(plain, { targets: ["//:a"] }), partsFor("none"))))
    expect(failure).toEqual({
      code: "unsupported",
      part: "replay",
      message:
        "--targets names Smithers build patterns, and this repository has no Smithers workspace of its own (.smithers/WORKSPACE.ts or WORKSPACE.ts)"
    })
  })

  it("sends every repository to the generic replay when git cannot be started", async () => {
    const root = keep(makeOwnWith("true"))
    expect(await onNode(Effect.provide(committedWorkspace(root), cannotStart("git")))).toBeUndefined()
  })

  it("marks the result of a failed install with a label no target has", () => {
    expect(installLabel.startsWith("//")).toBe(false)
  })
})
