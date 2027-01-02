/**
 * The most common CI, end to end: an npm workspace whose two jobs are
 * `npm ci` then `npm run lint`, and `npm ci` then `npm test`. Nobody says what
 * those commands read.
 *
 * The real program replays five commits of a real repository with the real
 * `npm`, `node` and `smthrs`. A step runs again only when a file its last run
 * read has changed, and its verdict always equals the verdict of the
 * repository's own CI. The reads are recorded by `strace`, so the case runs on
 * a Linux host that has it.
 */
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import type { ReplayReport } from "../../src/contract/ReplayReport.vibe"
import { observedFixture } from "./observedFixture.ts"
import { replayPath } from "./replayPath.ts"
import { bin, commit, git, observes, spawn } from "./repo.ts"

const { repository, scratch } = observedFixture()

describe("a repository whose CI is npm ci, then npm run lint and npm test", () => {
  it.skipIf(!observes)(
    "reruns a step only when a file it read changed, with the verdicts of the repository's own CI",
    async () => {
      const root = repository()
      commit(root, "docs only", { "docs/readme.md": "# Fixture\n\nMore words.\n" })
      commit(root, "break what a test imports", { "packages/a/value.js": "module.exports = \"broken\"\n" })
      commit(root, "repair it", { "packages/a/value.js": "module.exports = \"ok\"\n", "docs/readme.md": "# Fixture\n" })
      commit(root, "a new test file that fails", {
        "packages/b/extra.test.js": "require(\"node:assert\").strictEqual(1, 2)\n"
      })

      // The newest commit fails on purpose, and its verdict is what is compared: nothing is left out.
      const outcome = await spawn(bin, ["--commits", "5", "--no-apply-check", "--json", "--no-trial"], root, {
        ...process.env,
        PATH: replayPath(process.env.PATH ?? "", scratch("replay-tools"))
      })
      expect(outcome.stderr).not.toContain("reads are not observed")
      expect(outcome.stdout.trim(), outcome.stderr).not.toBe("")
      const report = JSON.parse(outcome.stdout) as ReplayReport
      const subjects = git(root, "log", "--reverse", "--format=%H %s", "-5").trim().split("\n")
      const replay = (subject: string) => {
        const hash = subjects.find((line) => line.endsWith(` ${subject}`))?.split(" ")[0]
        return report.commits.find((entry) => entry.commit === hash)
      }
      const hits = (subject: string) => {
        const run = replay(subject)?.normal
        const reasons = run?.notReused?.map(({ step, reason, kept }) => ({ step, reason, kept }))
        return expect(run?.counts.hit, `${subject}: ${JSON.stringify(reasons ?? [])}`)
      }
      const normal = (subject: string) => {
        const replayed = replay(subject)
        const counts = replayed?.normal?.counts
        return {
          baseline: replayed?.baseline.ok,
          failed: counts?.failed,
          // Every step ran, was answered from the cache or failed.
          steps: counts === undefined ? undefined : counts.hit + counts.ran + counts.failed + counts.skipped,
          mismatches: replayed?.mismatches
        }
      }
      // Two installs, lint and one target for each workspace in `npm test`.
      const steps = normal("lockfile").steps
      expect(steps).toBe(5)
      // The verdict, the failures and the mismatches of every commit, with the steps that ran or failed.
      const told = (subject: string) => ({ subject, ...normal(subject) })
      const subjectsOf = [
        "lockfile",
        "docs only",
        "break what a test imports",
        "repair it",
        "a new test file that fails"
      ]
      expect(subjectsOf.map(told)).toEqual([
        { subject: "lockfile", baseline: true, failed: 0, steps, mismatches: [] },
        { subject: "docs only", baseline: true, failed: 0, steps, mismatches: [] },
        // The test step read the file, so it runs again and fails as the repository's CI does.
        { subject: "break what a test imports", baseline: false, failed: 1, steps, mismatches: [] },
        { subject: "repair it", baseline: true, failed: 0, steps, mismatches: [] },
        // A new file in a directory the test runner listed: the test step runs again and finds the failing test.
        { subject: "a new test file that fails", baseline: false, failed: 1, steps, mismatches: [] }
      ])
      // The first commit has nothing to reuse.
      hits("lockfile").toBe(0)
      // No step read the docs: the lint and the tests are answered from the cache at every commit that leaves
      // their files alone, and the lint when a test file changes. An install is answered too, unless the state
      // its job's runner keeps under `/tmp` was left by an earlier commit's run or by another job: its first
      // step reads that state, and it then runs again (`.../steps gained or lost an entry`).
      hits("docs only").toBeGreaterThanOrEqual(2)
      hits("break what a test imports").toBeGreaterThanOrEqual(1)
      hits("repair it").toBeGreaterThanOrEqual(2)
      hits("a new test file that fails").toBeGreaterThanOrEqual(1)
      expect(report.mismatches).toBe(0)
      expect(outcome.code).toBe(0)
    },
    540_000
  )
})

it.skipIf(!observes)(
  "invalidates a warm Node shard when a failing test grows into the largest pair",
  async () => {
    const root = scratch("node-shards")
    git(root, "init", "--quiet", "--initial-branch=main")
    const padded = (size: number) => "//" + "a".repeat(size) + "\n"
    const tests = Object.fromEntries(
      Array.from({ length: 26 }, (_, i) => [
        `tests/${i}.test.js`,
        padded(i === 3 ? 10000 : i === 6 ? 8000 : 200)
      ])
    )
    commit(root, "original", {
      ...tests,
      "package.json": JSON.stringify({ name: "example", scripts: { test: "node --test tests/*.test.js" } }),
      ".github/workflows/test.yml": `on: push
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      - run: npm test
`
    })
    commit(root, "docs", { "README.md": "new" })
    commit(root, "grow and fail", { "tests/17.test.js": padded(9000) + "throw Error('moved test failed')\n" })
    commit(root, "repair", { "tests/17.test.js": padded(9000) })
    git(root, "rm", "tests/3.test.js")
    commit(root, "remove largest")
    const result = await spawn(bin, ["replay", "--commits", "4", "--no-trial", "--no-apply-check", "--json"], root, {
      ...process.env,
      PATH: replayPath(process.env.PATH ?? "", scratch("shard-tools"))
    })
    expect(result.code, result.stderr).toBe(0)
    const report = JSON.parse(result.stdout) as ReplayReport
    expect(report.mismatches).toBe(0)
    expect(report.commits.map((c) => c.baseline.ok)).toEqual([true, false, true, true])
    expect(report.commits.map((c) => c.normal.ok)).toEqual([true, false, true, true])
    expect(report.commits[0]?.normal.counts.hit).toBe(4)
    expect(report.commits[1]?.normal.counts.failed).toBe(1)
  },
  540_000
)

it.skipIf(process.platform !== "linux")(
  "keeps installed files separate from reusable Bun downloads across commits",
  async () => {
    const root = scratch("bun-links")
    const tools = scratch("bun-tools")
    writeFileSync(
      join(tools, "bun"),
      `#!/bin/sh
set -eu
case "$*" in
  --version) echo 1.3.1 ;;
  i)
    store="\${BUN_INSTALL_CACHE_DIR:-$HOME/downloads}"
    mkdir -p "$store"
    if ! test -f "$store/a"; then echo initial > "$store/a"; fi
    ln "$store/a" installed 2>/dev/null || cp "$store/a" installed ;;
  "run lint")
    grep -qx initial installed
    echo changed > installed ;;
  *) exit 8 ;;
esac
`,
      { mode: 0o755 }
    )
    git(root, "init", "--quiet", "--initial-branch=main")
    commit(root, "initial", {
      "package.json": JSON.stringify({ scripts: { lint: "biome check --write" } }),
      ".github/workflows/check.yml": `on: push
jobs:
  lint:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: oven-sh/setup-bun@v2
        with:
          bun-version: latest
      - run: bun i
      - run: bun run lint
`
    })
    commit(root, "first", { "README.md": "one" })
    commit(root, "next", { "README.md": "two" })
    const result = await spawn(bin, ["replay", "--commits", "2", "--no-trial", "--no-apply-check", "--json"], root, {
      ...process.env,
      PATH: tools + ":" + replayPath(process.env.PATH ?? "", scratch("bun-path"))
    })
    expect(result.code, result.stderr).toBe(0)
    const report = JSON.parse(result.stdout) as ReplayReport
    expect(report.mismatches).toBe(0)
    expect(report.commits.map((c) => c.baseline.ok)).toEqual([true, true])
    expect(report.commits.map((c) => c.normal.ok)).toEqual([true, true])
    expect(report.commits.map((c) => c.normal.counts.ran)).toEqual([2, 2])
  },
  120_000
)
