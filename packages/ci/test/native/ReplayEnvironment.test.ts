import * as Schema from "effect/Schema"
import { execFileSync } from "node:child_process"
import { describe, expect, it, vi } from "vitest"
import { ReplayReport } from "../../src/contract/ReplayReport.vibe"
import { own } from "../../src/native/index.vibe"
import { noPushUrl } from "../../src/replay/Environment.ts"
import { cannotRecord } from "../../src/replay/Reads.vibe"
import { unconfined } from "../replay/place.ts"
import { buildCliFixture } from "./buildCliFixture.ts"
import { fakeSmthrs as wrap, installScript, makeOwnWith, ownFiles, packageWithUncached } from "./own.ts"
import { failureOf, partsFor, replayFixture, request } from "./replayFixture.ts"
import { commit, git, temporary } from "./repo.ts"
import { scoreKeeping } from "./support.vibe"

const { smthrs } = buildCliFixture()
const fakeSmthrs = (body: string) => wrap(body, smthrs)

// The temporary repository uses a test CLI outside the disposable checkout.
// Its calls must remain visible to the test in the host temporary directory.
const { keep, said, onNode } = replayFixture({ confine: unconfined })

describe("replaying a repository's own targets", { timeout: 300_000 }, () => {
  /** A `smthrs` that records the shared-cache variables it was given and its command line, then runs the real one. */
  const recordingSmthrs = () => {
    const calls = keep(temporary("calls"))
    const command = fakeSmthrs(
      `echo "url=$SMITHERS_CACHE_URL tokens=[$SMITHERS_CACHE_TOKEN][$SMITHERS_CACHE_READ_TOKEN][$SMITHERS_CACHE_WRITE_TOKEN] $*" >> ${calls}/log\nexec $real "$@"`
    )
    const all = () => execFileSync("cat", [`${calls}/log`], { encoding: "utf8" }).trim().split("\n")
    // The plan that finds what a commit installs is printed once per commit, before its runs.
    const planned = /^url=\S* tokens=\[\S*\] ci (\S+ )+--plan --format json --workspace \S+$/
    return {
      command,
      log: () => all().filter((line) => !planned.test(line)),
      plans: () => all().filter((line) => planned.test(line))
    }
  }

  /** Runs `work` with the credentials of a shared cache in this process's environment. */
  const withSecrets = async <A>(work: () => Promise<A>): Promise<A> => {
    vi.stubEnv("SMITHERS_CACHE_TOKEN", "t0")
    vi.stubEnv("SMITHERS_CACHE_READ_TOKEN", "r0")
    vi.stubEnv("SMITHERS_CACHE_WRITE_TOKEN", "w0")
    try {
      return await work()
    } finally {
      vi.unstubAllEnvs()
    }
  }

  it("hands the recorder the person chose to every run of the copy's own smthrs", async () => {
    const calls = keep(temporary("recorder"))
    const command = fakeSmthrs(`echo "with=\${SMTHRS_OBSERVE_WITH-unset} $*" >> ${calls}/log\nexec $real "$@"`)
    const runs = () =>
      execFileSync("cat", [`${calls}/log`], { encoding: "utf8" }).trim().split("\n").filter((line) =>
        !line.includes("--plan")
      )
    const root = keep(makeOwnWith(command))
    vi.stubEnv("SMTHRS_OBSERVE_WITH", "strace")
    try {
      await onNode(own(request(root), partsFor("none"), "WORKSPACE.ts"))
    } finally {
      vi.unstubAllEnvs()
    }
    expect(runs().length).toBeGreaterThan(0)
    expect(runs().filter((line) => !line.startsWith("with=strace "))).toEqual([])
  })

  it("puts the stand-ins first on the PATH of what a commit's targets start", async () => {
    const first = "first=${PATH%%:*}\n[ \"${first##*/}\" = guard ]\n"
    const root = keep(makeOwnWith(smthrs, { "a.sh": first }))
    const report = await onNode(own(request(root, { targets: ["//:a"] }), partsFor("none"), "WORKSPACE.ts"))
    expect(report.commits[0]?.baseline.counts).toEqual({ hit: 0, ran: 1, failed: 0, skipped: 0 })
    expect(report.commits[0]?.normal.counts).toEqual({ hit: 0, ran: 1, failed: 0, skipped: 0 })
  })

  it("says once when a run reports that reads cannot be recorded", async () => {
    const reporting = fakeSmthrs(
      `echo "smthrs: reads are not observed on this host: no tracer; a target that asks for it is keyed by its declared inputs" >&2\nexec $real "$@"`
    )
    const root = keep(makeOwnWith(reporting))
    said.length = 0
    await onNode(own(request(root, { commits: 2 }), partsFor("none"), "WORKSPACE.ts"))
    expect(said.filter((line) => line.startsWith("this machine cannot record"))).toEqual([cannotRecord("no tracer")])
  })

  it("names the recorder the runs' records name, and none when they name none", async () => {
    const recorder = { name: "strace", why: "SMTHRS_OBSERVE_WITH=strace asks for strace" }
    // The real run, then the record it wrote, naming a recorder as a run with a step to observe does.
    const naming = fakeSmthrs(
      [
        "\"$real\" \"$@\"",
        "status=$?",
        `[ -f "$results" ] && ${process.execPath} -e '${
          [
            "const fs = require(\"node:fs\")",
            "const record = JSON.parse(fs.readFileSync(process.argv[1], \"utf8\"))",
            "fs.writeFileSync(process.argv[1], JSON.stringify({ ...record, recorder: JSON.parse(process.argv[2]) }))"
          ].join("; ")
        }' "$results" '${JSON.stringify(recorder)}'`,
        "exit $status"
      ].join("\n")
    )
    const named = await onNode(own(request(keep(makeOwnWith(naming))), partsFor("none"), "WORKSPACE.ts"))
    expect(named.recorder).toEqual(recorder)
    expect(Schema.decodeUnknownSync(ReplayReport)(named).recorder).toEqual(recorder)
    const unnamed = await onNode(own(request(keep(makeOwnWith(smthrs))), partsFor("none"), "WORKSPACE.ts"))
    expect(unnamed.commits[0]?.normal.ok).toBe(true)
    expect(unnamed).not.toHaveProperty("recorder")
  })

  it("replays the patterns asked for, and gives the shared cache --cache names to normal mode only", async () => {
    const recording = recordingSmthrs()
    const root = keep(makeOwnWith(recording.command))
    const replay = () =>
      onNode(own(
        request(root, { jobs: 2, cache: "https://cache.example.invalid", targets: ["//:c"] }),
        partsFor("none"),
        "WORKSPACE.ts"
      ))
    const refused = await withSecrets(() => failureOf(replay()))
    expect(refused.message).toContain("anonymous shared caches only")
    const report = await replay()
    expect(report.targets).toEqual(["//:c"])
    expect(report.commits[0]?.baseline.counts).toEqual({ hit: 0, ran: 1, failed: 0, skipped: 0 })
    expect(report.commits[0]?.normal.counts).toEqual({ hit: 0, ran: 1, failed: 0, skipped: 0 })
    expect(report.mismatches).toBe(0)
    const log = recording.log()
    expect(log).toHaveLength(2)
    // No run gets a credential, so the baseline neither reads a shared cache nor stores into one. Normal mode
    // alone is told where the cache --cache names is.
    expect(log[0]).toMatch(
      /^url= tokens=\[\]\[\]\[\] ci \/\/:c --workspace \S+ --cache-dir \.flows --no-cache --results-file \S+ --ui plain --jobs 2$/
    )
    expect(log[1]).toMatch(
      /^url=https:\/\/cache\.example\.invalid tokens=\[\]\[\]\[\] ci \/\/:c --workspace \S+ --cache-dir \.flows --results-file \S+ --ui plain --jobs 2$/
    )
    expect(said).toContain("replaying the repository's own targets (WORKSPACE.ts): //:c")
  })

  it("gives a commit's install and its own smthrs what a target gets of the environment, and no remote to push to", async () => {
    const seen = keep(temporary("seen"))
    const recording = fakeSmthrs(
      [
        `env > ${seen}/smthrs`,
        `echo "$HOME|$NODE_COMPILE_CACHE|$*" >> ${seen}/compilers`,
        `git remote get-url --push origin > ${seen}/push`,
        `git remote get-url origin > ${seen}/fetch`,
        `exec $real "$@"`
      ].join("\n")
    )
    const install = `${installScript(recording)}writeFileSync(${
      JSON.stringify(`${seen}/install`)
    }, Object.keys(process.env).join("\\n"))\n`
    const root = keep(makeOwnWith(recording, { "tools/install.mjs": install }))
    git(root, "remote", "add", "origin", "https://example.invalid/acme/own.git")
    const planted = {
      AI_GATEWAY_API_KEY: "dummy-key-123",
      SMITHERS_CACHE_TOKEN: "dummy-tok-456",
      TOOL_HOME: "/opt/tool"
    }
    Object.assign(process.env, planted)
    try {
      const report = await onNode(own(request(root), partsFor("none"), "WORKSPACE.ts"))
      expect(report.commits[0]?.normal.counts).toEqual({ hit: 0, ran: 3, failed: 0, skipped: 0 })
    } finally {
      for (const name of Object.keys(planted)) delete process.env[name]
    }
    const text = (name: string): string => execFileSync("cat", [`${seen}/${name}`], { encoding: "utf8" })
    for (const name of Object.keys(planted)) {
      expect(text("install").split("\n")).not.toContain(name)
      expect(text("smthrs")).not.toContain(`${name}=`)
    }
    expect(text("install").split("\n")).toContain("PATH")
    expect(text("install").split("\n")).not.toContain("NODE_COMPILE_CACHE")
    const calls = text("compilers").trim().split("\n").map((line) => {
      const [home, cache, argv] = line.split("|")
      if (!home || !argv) throw new Error("missing smthrs invocation")
      const phase = argv.includes("--plan") ? "plan" : "run"
      expect(cache).toBe(`${home}/.cache/smithers-ci/${phase}/node-compile-cache`)
      return { home, phase }
    })
    expect(calls.some(({ phase }) => phase === "plan")).toBe(true)
    expect(new Set(calls.filter(({ phase }) => phase === "run").map(({ home }) => home)).size).toBe(2)
    expect(text("smthrs")).not.toContain("SMITHERS_CACHE_URL=")
    expect(text("fetch").trim()).toBe("https://example.invalid/acme/own.git")
    expect(text("push").trim()).toBe(noPushUrl)
  })

  it("gives no run the credentials of a shared cache the workspace declares, so it is off in every mode", async () => {
    const recording = recordingSmthrs()
    const root = keep(makeOwnWith(recording.command))
    await withSecrets(() => onNode(own(request(root, { targets: ["//:c"] }), partsFor("none"), "WORKSPACE.ts")))
    const log = [...recording.plans(), ...recording.log()]
    expect(log).toHaveLength(3)
    for (const line of log) expect(line.startsWith("url= tokens=[][][] ci //:c ")).toBe(true)
  })

  it("reads no cache in the baseline's first pass only: its reruns reuse what that pass built", async () => {
    const recording = recordingSmthrs()
    const root = keep(makeOwnWith(recording.command, { "a.sh": "exit 1\n" }))
    const report = await onNode(own(request(root, { targets: ["//:a", "//:c"] }), partsFor("none"), "WORKSPACE.ts"))
    expect(report.commits[0]?.baseline.counts).toEqual({ hit: 0, ran: 1, failed: 1, skipped: 0 })
    expect(report.commits[0]?.mismatches).toEqual([])
    const commands = recording.log().map((line) => line.slice(line.indexOf(" ci ") + 1))
    expect(commands).toHaveLength(4)
    expect(commands[0]).toMatch(/^ci \/\/:a \/\/:c --workspace \S+ --cache-dir \.flows --no-cache --results-file/)
    expect(commands[1]).toMatch(/^ci \/\/:a --workspace \S+ --cache-dir \.flows --results-file/)
    expect(commands[2]).toMatch(/^ci \/\/:a \/\/:c --workspace \S+ --cache-dir \.flows --results-file/)
    expect(commands[3]).toMatch(/^ci \/\/:a --workspace \S+ --cache-dir \.flows --results-file/)
  })

  it("names a target that runs again though its key did not change", async () => {
    const root = keep(makeOwnWith(smthrs, { "PACKAGE.ts": packageWithUncached, "u.sh": "exit 0\n" }))
    const second = commit(root, "change the docs", { "docs.sh": "# changed\nexit 0\n" })
    const report = await onNode(
      own(request(root, { commits: 2, targets: ["//..."] }), partsFor("none"), "WORKSPACE.ts")
    )
    // Nothing a target reads changed, yet the target Smithers build does not cache runs at the second commit too.
    expect(report.commits[1]?.normal.counts).toEqual({ hit: 3, ran: 1, failed: 0, skipped: 0 })
    expect(report.mismatches).toBe(0)
    expect(said).toContain(
      `2/2 ${second.slice(0, 7)} normal: 1 ran again though its key did not change: //:u`
    )
  })

  it("names to smthrs only targets the patterns select, in fast mode: what they depend on runs with them", async () => {
    const recording = recordingSmthrs()
    const root = keep(makeOwnWith(recording.command))
    // The scorer keeps a, which b depends on and no pattern selects, and judges b safe to skip.
    const parts = { ...partsFor("none"), score: scoreKeeping("//:a", "none") }
    const asked = request(root, { modes: ["fast"], targets: ["//:b"], settings: { scoreCutoff: 0.5, countCutoff: 0 } })
    const report = await onNode(own(asked, parts, "WORKSPACE.ts"))
    expect(report.commits[0]?.normal.counts).toEqual({ hit: 0, ran: 2, failed: 0, skipped: 0 })
    expect(report.mismatches).toBe(0)
    expect(report.selection).toMatchObject({ rows: 2, selected: 0, selectionRate: 0 })
    // Only b was judged safe. Its dependency a had no selected root that needed it.
    expect(report.commits[0]?.fast?.counts).toEqual({ hit: 0, ran: 0, failed: 0, skipped: 1 })
    expect(report.commits[0]?.skipped?.map((entry) => entry.label)).toEqual(["//:b"])
    // The baseline and normal mode ran; fast mode had nothing to name. The plans are the one that finds what the
    // commit installs and the one fast mode scores.
    const commands = recording.log()
    expect(commands).toHaveLength(2)
    expect(recording.plans()).toHaveLength(2)
    expect(commands.some((line) => line.includes(" ci //:a "))).toBe(false)
  })

  it("counts a prerequisite executed for a retained root even if scored safe", async () => {
    const root = keep(makeOwnWith(smthrs))
    const asked = request(root, { modes: ["fast"], targets: ["//:b"], settings: { scoreCutoff: 0.5, countCutoff: 0 } })
    const parts = { ...partsFor("none"), score: scoreKeeping("//:b", "none") }
    const report = await onNode(own(asked, parts, "WORKSPACE.ts"))
    expect(report.selection).toMatchObject({ rows: 2, selected: 2, selectionRate: 1 })
    expect(report.mismatches).toBe(0)
  })

  it("replays a complete pair of CI shards as one selection", async () => {
    const workflow = ownFiles()[".github/workflows/ci.yml"]!.replace(
      "ci '//:a' '//:b' '//:c' --ui plain",
      "ci '//...' --shard 0/2\n      - run: node_modules/.bin/smthrs ci '//...' --shard 1/2"
    )
    expect(workflow).toContain("--shard 1/2")
    const root = keep(makeOwnWith(smthrs, { ".github/workflows/ci.yml": workflow }))
    const report = await onNode(own(request(root), partsFor("none"), "WORKSPACE.ts"))
    expect(report.commits[0]?.normal.counts.ran).toBe(3)
    expect(report.mismatches).toBe(0)
  })

  it("names the repository by its remote, and runs fast mode with the default settings", async () => {
    const root = keep(makeOwnWith(smthrs))
    git(root, "remote", "add", "origin", "https://example.invalid/acme/own.git")
    const report = await onNode(own(request(root, { modes: ["fast"] }), partsFor("none"), "WORKSPACE.ts"))
    expect(report.repository).toBe("acme/own")
    expect(report.commits[0]?.normal.counts).toEqual({ hit: 0, ran: 3, failed: 0, skipped: 0 })
    expect(report.commits[0]?.fast?.ok).toBe(true)
    expect(report.selection).toBeDefined()
    expect(report.mismatches).toBe(0)
  })
})
