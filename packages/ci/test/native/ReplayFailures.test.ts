import * as Effect from "effect/Effect"
import { execFileSync } from "node:child_process"
import { describe, expect, it } from "vitest"
import type { ReplayCommit } from "../../src/contract/ReplayReport.vibe"
import { own } from "../../src/native/index.vibe"
import { DiskSpace } from "../../src/replay/Disk.vibe"
import { Options, Progress } from "../../src/replay/index.vibe"
import { unconfined } from "../replay/place.ts"
import { fakeSmthrs, makeOwnWith, ownFiles, packageWithOpenTarget, smthrs } from "./own.ts"
import { failureOf, partsFor, replayFixture, request } from "./replayFixture.ts"
import { commit, git, refusedAt, repository, temporary } from "./repo.ts"
import { cannotStart, noTemporaryDirectories } from "./support.vibe"

const head = (root: string): string => git(root, "rev-parse", "HEAD").trim()
const validPlan = `case " $* " in *" --plan "*) echo '{"targets":[]}'; exit 0;; esac`

// The temporary repository uses a test CLI outside the disposable checkout.
// Its calls must remain visible to the test in the host temporary directory.
const { keep, said, onNode } = replayFixture({ confine: unconfined })

describe("replaying a repository's own targets", { timeout: 300_000 }, () => {
  it("is unsupported, with the reason, when no commit can be installed", async () => {
    const root = keep(repository({ ...ownFiles(), "tools/install.mjs": "process.exit(1)\n" }))
    const failure = await failureOf(onNode(own(request(root), partsFor("none"), "WORKSPACE.ts")))
    expect(failure).toEqual({
      code: "unsupported",
      part: "replay",
      message: refusedAt(
        head(root).slice(0, 7),
        "(install)",
        "npm ci --no-audit --no-fund exited 1 in the repository root"
      )
    })
  })

  it("is unsupported, with the reason smthrs printed, when no target passes on this machine", async () => {
    const missing = `host binary "go" is declared in S.Host({ bins }) but is not present on PATH`
    const old = fakeSmthrs(
      [
        validPlan,
        `echo '//:a  failed  1ms  ${missing}'`,
        `echo '{"ok":false,"counts":{"hit":0,"ran":0,"failed":1,"skipped":1},"results":[{"label":"//:a","status":"failed","key":"k","durationMs":1},{"label":"//:b","status":"skipped","key":"k","durationMs":0}]}' > "$results"`,
        "exit 1"
      ].join("\n")
    )
    const root = keep(makeOwnWith(old))
    const failure = await failureOf(onNode(own(request(root), partsFor("none"), "WORKSPACE.ts")))
    expect(failure).toEqual({
      code: "unsupported",
      part: "replay",
      message: refusedAt(head(root).slice(0, 7), "//:a", missing)
    })
  })

  it("replays just the test roots of a native test command across a mixed package", async () => {
    const workflow = ownFiles()[".github/workflows/ci.yml"]!.replace(
      "ci '//:a' '//:b' '//:c'",
      "test '//...' --include-exclusive"
    )
    const root = keep(
      makeOwnWith(smthrs, { ".github/workflows/ci.yml": workflow, "PACKAGE.ts": packageWithOpenTarget })
    )
    const result = await onNode(own(request(root), partsFor("none"), "WORKSPACE.ts"))
    expect(result.commits[0]?.baseline.counts.ran).toBe(1)
    expect(result.commits[0]?.normal.counts.ran).toBe(1)
    expect(result.mismatches).toBe(0)
  })

  it.each([
    { flag: "--shard 0/2", program: "true", reason: "incomplete shard set" },
    { flag: "--known-red .github/red.json", program: "true", reason: "--known-red" },
    { flag: "--unknown-option", program: "true", reason: "cannot reproduce" },
    { flag: "--include-exclusive", program: "true", reason: "no target selection plan" },
    { flag: "--include-exclusive", program: "empty", reason: "selected no targets" },
    { flag: "--include-exclusive", program: "uninstalled", reason: "exited" }
  ])("reports a native selector that cannot be resolved ($reason)", async ({ flag, program, reason }) => {
    const workflow = ownFiles()[".github/workflows/ci.yml"]!.replace("ci '//:a' '//:b' '//:c'", `test '//...' ${flag}`)
    const empty = fakeSmthrs(`echo '{"verb":"test","pattern":"//...","roots":[],"targets":[]}'`)
    const root = keep(makeOwnWith(program === "empty" ? empty : "true", {
      ".github/workflows/ci.yml": workflow,
      ...(program === "uninstalled" ? { "tools/install.mjs": "process.exit(1)" } : {})
    }))
    const failure = await failureOf(onNode(own(request(root), partsFor("none"), "WORKSPACE.ts")))
    expect(failure.message).toContain(reason)
  })

  it("plans repeated selectors once per checkout and still verifies the combined actions", async () => {
    const calls = keep(temporary("selectors"))
    const planner = fakeSmthrs([
      "case \" $* \" in *\" --plan \"*)",
      `  echo "$(git rev-parse HEAD) $SMITHERS_CI_RECEIPT $*" >> ${calls}/plans`,
      `  echo '{"roots":["//:a"],"targets":[{"label":"//:a","key":"k"}]}'`,
      "  exit 0;; esac",
      `echo '{"ok":true,"counts":{"hit":0,"ran":1,"failed":0,"skipped":0},"results":[{"label":"//:a","status":"ran","key":"k","durationMs":1}]}' > "$results"`
    ].join("\n"))
    const workflow = `on: [push]
jobs:
  checks:
    runs-on: ubuntu-latest
    strategy:
      matrix:
        node: [22, 24, 26]
    steps:
      - run: smthrs test //:a
      - run: smthrs test //:a --include-exclusive
      - run: smthrs build //:a
      - run: smthrs ci //:a
`
    const root = keep(makeOwnWith(planner, { ".github/workflows/ci.yml": workflow }))
    commit(root, "change a", { "a.sh": "# changed\nexit 0\n" })
    const result = await onNode(own(request(root, { commits: 2 }), partsFor("none"), "WORKSPACE.ts"))
    expect(result.commits).toHaveLength(2)
    expect(result.mismatches).toBe(0)
    const plans = execFileSync("cat", [`${calls}/plans`], { encoding: "utf8" }).trim().split("\n")
      .map((line) => line.split(" --plan")[0])
    // Per commit, four distinct requests, the combined replay and install discovery.
    const expected = ["test //:a", "test //:a --include-exclusive", "build //:a", "ci //:a", "ci //:a", "ci //:a"]
    expect(plans).toHaveLength(2 * expected.length)
    for (const { commit } of result.commits) {
      const named = expected.map((args, i) =>
        `${commit} ${i === expected.length - 1 ? "replay-inputs" : "replay-actions"} ${args}`
      )
      expect(plans.filter((line) => line?.startsWith(commit))).toEqual(named)
    }
  })

  it.each(["other action", "extra action"])("refuses a combined plan with an %s", async (difference) => {
    const workflow = ownFiles()[".github/workflows/ci.yml"]!.replace("ci '//:a' '//:b' '//:c'", "build '//...'")
    const requested = { roots: ["//:a"], targets: [{ label: "//:a", key: "build" }] }
    const combined = {
      roots: requested.roots,
      targets: difference === "other action"
        ? [{ label: "//:a", keyPreview: "lint" }]
        : [{ label: "//:a", keyPreview: "build" }, { label: "//:extra", keyPreview: "extra" }]
    }
    const planner = fakeSmthrs(
      `case "$1" in build) echo '${JSON.stringify(requested)}';; ci) echo '${JSON.stringify(combined)}';; esac`
    )
    const root = keep(makeOwnWith(planner, { ".github/workflows/ci.yml": workflow }))
    const failure = await failureOf(onNode(own(request(root), partsFor("none"), "WORKSPACE.ts")))
    expect(failure.message).toContain("CI verbs select different actions")
  })

  it("is unsupported when the patterns select no target", async () => {
    const none = fakeSmthrs(
      `${validPlan}\necho '{"ok":true,"counts":{"hit":0,"ran":0,"failed":0,"skipped":0},"results":[]}' > "$results"`
    )
    const root = keep(makeOwnWith(none))
    const failure = await failureOf(onNode(own(request(root), partsFor("none"), "WORKSPACE.ts")))
    expect(failure.code).toBe("unsupported")
    expect(failure.message).toContain("the patterns selected nothing that ran")
  })

  it("is unsupported, with what smthrs printed, when it writes no run record at any commit", async () => {
    const root = keep(
      makeOwnWith(fakeSmthrs(`${validPlan}\necho "code: no_package"; echo "message: no package at //:c"; exit 1`))
    )
    const failure = await failureOf(onNode(own(request(root), partsFor("none"), "WORKSPACE.ts")))
    expect(failure).toEqual({
      code: "unsupported",
      part: "replay",
      message: refusedAt(head(root).slice(0, 7), "(smthrs)", "no package at //:c")
    })
  })

  it("counts a nonzero native command with a passing record as a failure", async () => {
    const record = {
      ok: true,
      counts: { hit: 0, ran: 1, failed: 0, skipped: 0 },
      results: [{ label: "//:a", status: "ran", key: "a", durationMs: 1 }]
    }
    const command = fakeSmthrs(`${validPlan}\necho '${JSON.stringify(record)}' > "$results"\nexit 19`)
    const root = keep(makeOwnWith(command))
    const failure = await failureOf(onNode(own(request(root), partsFor("none"), "WORKSPACE.ts")))
    expect(failure.message).toContain("smthrs ci exited 19")
  })

  it("counts a run record that is not one as no run record", async () => {
    const root = keep(makeOwnWith(fakeSmthrs(`${validPlan}\necho '{"ok":' > "$results"`)))
    const failure = await failureOf(onNode(own(request(root), partsFor("none"), "WORKSPACE.ts")))
    expect(failure.code).toBe("unsupported")
    expect(failure.message).toContain("  step     (smthrs)\n  error    smthrs ci wrote no run record")
  })

  it("reports a commit smthrs cannot plan as failed in both modes, and goes on", async () => {
    // The first commit has the install and no workspace yet; the second adds the workspace and its targets.
    const { "WORKSPACE.ts": workspaceText, "PACKAGE.ts": packageText, ...before } = ownFiles()
    const root = keep(repository(before))
    commit(root, "add the workspace", { "WORKSPACE.ts": workspaceText ?? "", "PACKAGE.ts": packageText ?? "" })
    const report = await onNode(own(request(root, { commits: 2 }), partsFor("none"), "WORKSPACE.ts"))
    for (const totals of [report.commits[0]?.baseline, report.commits[0]?.normal]) {
      expect(totals).toMatchObject({ ok: false, counts: { hit: 0, ran: 0, failed: 1, skipped: 0 } })
    }
    expect(report.commits[1]?.baseline.counts).toEqual({ hit: 0, ran: 3, failed: 0, skipped: 0 })
    expect(report.commits[1]?.normal.counts).toEqual({ hit: 0, ran: 3, failed: 0, skipped: 0 })
    expect(report.mismatches).toBe(0)
    expect(said.some((line) => /^1\/2 \w{7} baseline: \(install\) failed: smthrs ci --plan exited/.test(line))).toBe(
      true
    )
  })

  it.each([
    ["exit 37", "exited 37"],
    ["exec sleep 60", "past the limit"]
  ])("fails native preparation if the planner runs %s", async (body, diagnostic) => {
    const root = keep(makeOwnWith(fakeSmthrs(body)))
    const work = own(request(root), partsFor("none"), "WORKSPACE.ts").pipe(Effect.provideService(Options, {
      smthrs: [smthrs],
      reruns: 0,
      prepare: () => Effect.void,
      confine: unconfined,
      stepTimeout: "20 seconds"
    }))
    const failure = await failureOf(onNode(work))
    expect(failure.message).toContain("smthrs ci --plan")
    expect(failure.message).toContain(diagnostic)
  })

  it("fails preparation when smthrs prints an undecodable install plan", async () => {
    const noPlan = fakeSmthrs(`case "$*" in *--plan*) echo "no plan here"; exit 0;; esac\nexec $real "$@"`)
    const root = keep(makeOwnWith(noPlan))
    const failure = await failureOf(onNode(own(request(root, { modes: ["fast"] }), partsFor("none"), "WORKSPACE.ts")))
    expect(failure.code).toBe("unsupported")
    expect(failure.message).toContain("smthrs ci --plan printed no plan: no plan here")
  })

  it("uses the historical patterns when a post-trial selection plan cannot be read", async () => {
    const results = ["//:a", "//:b", "//:c"].map((label) => ({ label, status: "ran", key: label, durationMs: 1 }))
    const counted = { ok: true, counts: { ran: 3, hit: 0, failed: 0, skipped: 0 }, results }
    const trial = {
      ok: false,
      counts: { ...counted.counts, ran: 2, failed: 1 },
      results: [...results.slice(0, 2), { ...results[2], status: "failed", error: "unavailable" }]
    }
    const launcher = fakeSmthrs([
      "case \"$PWD\" in */trial/*) trial=1;; *) trial=0;; esac",
      "case \" $* \" in *\" --plan \"*)",
      `if [ "$trial" = 1 ]; then echo '{"targets":[]}'; else echo 'invalid selection plan'; fi`,
      "exit 0;; esac",
      `if [ "$trial" = 1 ]; then echo '${JSON.stringify(trial)}'; else`,
      "  case \" $* \" in *\" //:a //:b //:c \"*) ;; *) exit 43;; esac",
      `  echo '${JSON.stringify(counted)}'; fi > "$results"`
    ].join("\n"))
    const root = keep(makeOwnWith(launcher))
    const result = await onNode(own(request(root, { trial: true, reruns: 0 }), partsFor("none"), "WORKSPACE.ts"))
    expect(result.notReplayed?.some((entry) => entry.job === "//:c")).toBe(true)
    expect(result.commits[0]?.baseline.counts.ran).toBe(3)
    expect(result.commits[0]?.normal.counts.ran).toBe(3)
  })

  it("reports a malformed fast-mode plan after successful install planning", async () => {
    const seen = keep(temporary("plan-count"))
    const noFastPlan = fakeSmthrs([
      "case \" $* \" in *\" --plan \"*)",
      `if [ -f "${seen}/planned" ]; then`,
      "  [ \"$SMITHERS_CI_RECEIPT\" = replay-plan ] || exit 42",
      "  echo \"invalid second plan\"",
      "else",
      "  [ \"$SMITHERS_CI_RECEIPT\" = replay-inputs ] || exit 43",
      `  touch "${seen}/planned"`,
      `  echo '{"targets":[]}'`,
      "fi",
      "exit 0;; esac",
      `echo '{"ok":true,"counts":{"ran":1,"hit":0,"failed":0,"skipped":0},"results":[{"label":"//:a","status":"ran","key":"a","durationMs":1}]}' > "$results"`
    ].join("\n"))
    const root = keep(makeOwnWith(noFastPlan))
    const failure = await failureOf(onNode(own(request(root, { modes: ["fast"] }), partsFor("none"), "WORKSPACE.ts")))
    expect(failure).toMatchObject({
      code: "command-failed",
      message: "smthrs ci --plan printed no plan: invalid second plan"
    })
  })

  it.each([1, 2])("preserves completed measurements when the disk fills during commit %i", async (stopAt) => {
    const root = keep(
      makeOwnWith(
        fakeSmthrs(
          `${validPlan}\necho '{"ok":true,"counts":{"ran":1,"hit":0,"failed":0,"skipped":0},"results":[{"label":"//:a","status":"ran","key":"a","durationMs":1}]}' > "$results"`
        )
      )
    )
    const first = head(root)
    commit(root, "next", { "notes.txt": "next" })
    let full = false
    const completed: Array<ReplayCommit> = []
    const progress = {
      completed: (pair: ReplayCommit) => Effect.sync(() => void completed.push(pair)),
      say: (line: string) => {
        if (!line.startsWith(`${stopAt}/2 `) || !line.endsWith(" baseline")) return Effect.void
        return Effect.flatMap(
          Effect.sync(() => {
            full = true
          }),
          () => Effect.never
        )
      }
    }
    const run = onNode(
      own(request(root, { commits: 2 }), partsFor("none"), "WORKSPACE.ts").pipe(
        Effect.provideService(Options, {
          smthrs: [smthrs],
          reruns: 0,
          prepare: () => Effect.void,
          confine: unconfined,
          diskTick: "10 millis"
        }),
        Effect.provideService(Progress, progress),
        Effect.provideService(DiskSpace, {
          space: () => Effect.sync(() => ({ total: 100_000_000_000, free: full ? 0 : 90_000_000_000 })),
          held: () => Effect.succeed(42)
        })
      )
    )
    if (stopAt === 1) {
      expect((await failureOf(run)).message).toContain("the replay stopped before the disk filled")
      expect(completed).toEqual([])
      return
    }
    const report = await run
    expect(report.stopped).toContain("the replay stopped before the disk filled")
    expect(report.commits.map((row) => row.commit)).toEqual([first])
    expect(completed).toEqual(report.commits)
    expect(report.speedupCommits).toBe(1)
    expect(report.diskHeldBytes).toBe(42)
  })

  it("starts cold when the warm parent's target selection is unsupported", async () => {
    const files = ownFiles()
    const ci = ".github/workflows/ci.yml"
    const root = keep(
      repository({ ...files, [ci]: files[ci]!.replace("smthrs ci", "smthrs --workspace elsewhere ci") })
    )
    commit(root, "restore CI selection", { [ci]: files[ci]! })
    const report = await onNode(own(request(root, { warm: true }), partsFor("none"), "WORKSPACE.ts"))
    expect(report.cold).toBeDefined()
    expect(report.firstRun).toBeUndefined()
    expect(report.commits[0]?.normal.ok).toBe(true)
  })

  it("checks free space before cloning or installing", async () => {
    const work = own(request(keep(temporary("empty"))), partsFor("none"), "WORKSPACE.ts")
    const failed = await failureOf(onNode(Effect.provideService(work, DiskSpace, {
      space: () => Effect.succeed({ total: 100_000_000_000, free: 0 }),
      held: () => Effect.succeed(0)
    })))
    expect(failed.message).toContain("the replay stopped before the disk filled")
  })

  it("fails when it cannot make a directory to work in", async () => {
    const root = keep(makeOwnWith("true"))
    const failure = await failureOf(
      onNode(Effect.provide(own(request(root), partsFor("none"), "WORKSPACE.ts"), noTemporaryDirectories))
    )
    expect(failure.code).toBe("command-failed")
    expect(failure.message).toContain("could not make a directory")
  })

  it("fails with git's words on a directory that is not a repository", async () => {
    const failure = await failureOf(onNode(own(request(keep(temporary("empty"))), partsFor("none"), "WORKSPACE.ts")))
    expect(failure.code).toBe("command-failed")
    expect(failure.message).toContain("git clone failed")
  })

  it("fails when git cannot be started", async () => {
    const root = keep(makeOwnWith("true"))
    const failure = await failureOf(
      onNode(Effect.provide(own(request(root), partsFor("none"), "WORKSPACE.ts"), cannotStart("git")))
    )
    expect(failure.code).toBe("command-failed")
    expect(failure.message).toContain("could not run git")
  })
})
