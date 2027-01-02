import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
/**
 * Tests for measured-duration critical-path scheduling in `Render.ts`,
 * isolated-checkout concurrency in `Schedule.ts`, parallel post-install
 * fan-out in `Steps.vibe`, and the configurable short-step overhead guard
 * (`minWrapMs`).
 */

import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import { describe, expect, it } from "vitest"
import { parse } from "yaml"
import { type Ci, ci, type Inventory, type Job, Step } from "../../src/contract/Inventory.vibe"
import { labelsOf, path as targetMapPath, TargetMap } from "../../src/contract/TargetMap.vibe"
import { mixParts, nodeParts, writesSources } from "../../src/decompose/Native.vibe"
import { files } from "../../src/generate/index.vibe"
import { legsPath, packagePath, renderFiles, workflowPath } from "../../src/generate/Render.ts"
import { defaultMinWrapMs, planSteps, readDuration } from "../../src/generate/Steps.vibe"
import { assemble } from "../../src/inventory/Draft.vibe"
import { readWorkflow } from "../../src/inventory/GithubActions.vibe"
import { smthrsRun } from "./workflow.ts"

const step = (id: string, command: string, extra: Partial<Step> = {}): Step => ({
  id,
  command,
  cwd: "",
  env: {},
  secrets: [],
  ...extra
})

const job = (id: string, steps: ReadonlyArray<Step>, extra: Partial<Job> = {}): Job => ({
  id,
  source: "github-actions",
  file: ".github/workflows/ci.yml",
  name: id,
  needs: [],
  triggers: ["push"],
  matrix: [],
  steps,
  unsupported: [],
  ...extra
})

const inventory = (jobs: ReadonlyArray<Job>, extra: Partial<Inventory> = {}): Ci =>
  ({
    version: 1,
    repository: "example/monorepo",
    commit: "0".repeat(40),
    toolchains: [],
    jobs,
    ...extra
  }) satisfies Inventory as unknown as Ci

const declaration = (source: string, label: string): string => {
  const match = new RegExp(`"${label}": (step\\d+)`).exec(source)
  expect(match, `missing ${label}`).not.toBeNull()
  const variable = match![1]!
  const block = new RegExp(`const ${variable} = S\\.Shell\\.(?:Build|Test)\\(\\{[\\s\\S]*?\\n\\}\\)`).exec(source)
  expect(block, `missing declaration for ${variable}`).not.toBeNull()
  return block![0]!
}

const packageTargetOrder = (source: string): ReadonlyArray<string> =>
  [...source.matchAll(/^ {4}"([^"]+)": step\d+/gm)].map((match) => match[1]!)

describe("critical-path duration wiring in Render.ts", () => {
  it("passes measured durations to analyzeSchedule and orders Package.targets, legs.txt, and TargetMap by rankedLabels", () => {
    const doc = inventory([
      job("fast", [step("fast:1", "pnpm test:fast")], { runsOn: "ubuntu-latest" }),
      job("medium", [step("medium:1", "pnpm test:medium")], { runsOn: "ubuntu-latest" }),
      job("slow", [step("slow:1", "pnpm test:slow")], { runsOn: "ubuntu-latest" })
    ], {
      toolchains: [
        { name: "node", source: ".github/workflows/ci.yml", version: "20", job: "fast" },
        { name: "node", source: ".github/workflows/ci.yml", version: "20", job: "medium" },
        { name: "node", source: ".github/workflows/ci.yml", version: "20", job: "slow" },
        { name: "node", source: ".github/workflows/ci.yml", version: "22", job: "slow" }
      ]
    })

    const generated = Effect.runSync(files(doc, {
      durations: new Map([
        ["fast:1", 5_000],
        ["medium:1", 25_000],
        ["slow:1", 120_000]
      ])
    }))
    const source = generated.find((file) => file.path === packagePath)!.content
    const map = Schema.decodeUnknownSync(Schema.fromJsonString(TargetMap))(
      generated.find((file) => file.path === targetMapPath)!.content
    )
    const workflow = generated.find((file) => file.path === workflowPath)!.content

    // Longest critical-path target (`slow-1`) is emitted first in Package.targets and TargetMap.
    expect(packageTargetOrder(source)).toEqual(["slow-1", "medium-1", "fast-1"])
    expect(map.targets.map((entry) => entry.label)).toEqual(["//:slow-1", "//:medium-1", "//:fast-1"])
    // Isolated-checkout GitHub Actions jobs run in parallel without `--jobs 1`.
    expect(map.maxJobs).toBeUndefined()
    expect(smthrsRun(workflow)).not.toContain("--jobs 1")
  })

  it("orders multi-leg labels in legs.txt by descending critical path", () => {
    const doc = inventory([
      job("a", [step("a:1", "node a.js")], { runsOn: "ubuntu-latest" }),
      job("b", [step("b:1", "node b.js")], { runsOn: "ubuntu-latest" }),
      job("other", [step("other:1", "node other.js")], { runsOn: "ubuntu-latest" })
    ], {
      toolchains: [
        { name: "node", source: ".github/workflows/ci.yml", version: "20", job: "a" },
        { name: "node", source: ".github/workflows/ci.yml", version: "20", job: "b" },
        { name: "node", source: ".github/workflows/ci.yml", version: "22", job: "other" }
      ]
    })

    const generated = Effect.runSync(files(doc, {
      durations: {
        "a:1": 4_000,
        "b:1": 90_000,
        "other:1": 10_000
      }
    }))
    const legs = generated.find((file) => file.path === legsPath)!.content
    const leg1Lines = legs.trim().split("\n").filter((line) => line.startsWith("1 "))
    expect(leg1Lines).toEqual(["1 //:b-1", "1 //:a-1"])
  })
})

describe("parallel fan-out for read-only post-install split packages", () => {
  it("gives every parallel split package the install step as its sole dependency and avoids --jobs 1", () => {
    const doc = inventory([
      job("ci", [
        step("ci:1", "pnpm install --frozen-lockfile"),
        step("ci:2:core", "pnpm --filter=core run test", { from: "ci:2", atOnce: true }),
        step("ci:2:ui", "pnpm --filter=ui run test", { from: "ci:2", atOnce: true }),
        step("ci:2:web", "pnpm --filter=web run test", { from: "ci:2", atOnce: true })
      ])
    ])

    const plan = Result.getOrThrow(planSteps(doc))
    const byLabel = new Map(plan.targets.map((target) => [target.label, target]))
    expect(byLabel.get("ci-1")?.rule).toBe("setup")
    for (const pkg of ["core", "ui", "web"]) {
      const target = byLabel.get(`ci-2-${pkg}`)
      expect(target?.rule).toBe("check")
      expect(target?.dependencies).toEqual(["ci-1"])
      expect(target?.atOnce).toBe(true)
    }

    const generated = Effect.runSync(files(doc))
    const workflow = generated.find((file) => file.path === workflowPath)!.content
    const map = Schema.decodeUnknownSync(Schema.fromJsonString(TargetMap))(
      generated.find((file) => file.path === targetMapPath)!.content
    )
    expect(map.maxJobs).toBeUndefined()
    expect(smthrsRun(workflow)).not.toContain("--jobs 1")
  })
})

describe("short-step overhead guard (minWrapMs)", () => {
  it("accepts only finite nonnegative own durations, including an explicit zero", () => {
    const record = { zero: 0, negative: -1, invalid: NaN, unbounded: Infinity }
    expect(readDuration(record, "zero")).toBe(0)
    for (const key of ["missing", "negative", "invalid", "unbounded", "constructor"]) {
      expect(readDuration(record, key), key).toBeUndefined()
    }
  })

  it("keeps combined time unknown and compares environment values independently of key order", () => {
    const doc = inventory([job("ci", [
      step("start", "echo start", { env: { CI: "1", MODE: "test" } }),
      step("verify", "pnpm test", { env: { MODE: "test", CI: "1" } }),
      step("finish", "echo finish", { env: { CI: "1", MODE: "test" } }),
      step("other", "echo other", { env: { CI: "1", MODE: "production" } })
    ])])
    const plan = Result.getOrThrow(planSteps(doc, true, { durations: { start: 10, finish: 15, other: 10 } }))
    expect(plan.targets).toHaveLength(2)
    const [combined, other] = plan.targets
    expect(combined?.durationMs).toBeUndefined()
    expect(combined?.script).toMatch(/echo start[\s\S]*pnpm test[\s\S]*echo finish/)
    expect(combined?.script).not.toContain("echo other")
    expect(other?.durationMs).toBe(10)
    expect(other?.script).toContain("echo other")
  })

  it("coalesces adjacent sub-3s steps into neighboring targets while preserving every step in TargetMap", () => {
    expect(defaultMinWrapMs).toBe(3000)
    const doc = inventory([
      job("ci", [
        step("ci:1", "echo starting"),
        step("ci:2", "grep -q version package.json"),
        step("ci:3", "pnpm test"),
        step("ci:4", "echo finished")
      ])
    ])
    const durations = {
      "ci:1": 120,
      "ci:2": 80,
      "ci:3": 45_000,
      "ci:4": 50
    }

    const plan = Result.getOrThrow(planSteps(doc, true, { durations }))
    expect(plan.targets).toHaveLength(1)
    const only = plan.targets[0]!
    expect(only.label).toBe("ci-3")
    expect(only.durationMs).toBe(45_250)
    expect(only.script).toContain(
      [
        "(",
        ":",
        "echo starting",
        ")",
        "(",
        ":",
        "grep -q version package.json",
        ")",
        "(",
        ":",
        "pnpm test",
        ")",
        "(",
        ":",
        "echo finished",
        ")"
      ].join("\n")
    )
    expect(only.also.map((entry) => entry.step)).toEqual(["ci:1", "ci:2", "ci:4"])

    const generated = Effect.runSync(files(doc, { durations }))
    const map = Schema.decodeUnknownSync(Schema.fromJsonString(TargetMap))(
      generated.find((file) => file.path === targetMapPath)!.content
    )
    for (const id of ["ci:1", "ci:2", "ci:3", "ci:4"]) {
      expect(labelsOf(map, "ci", id, {})).toEqual(["//:ci-3"])
    }
    const source = generated.find((file) => file.path === packagePath)!.content
    // Combined duration is 45.25s (>= 3000ms), so the merged target stays cached/observed.
    expect(declaration(source, "ci-3")).toContain("S.Shell.Test(")
    expect(declaration(source, "ci-3")).toContain("observe:")
  })

  it("runs standalone sub-minWrapMs steps uncached without observe overhead, and supports custom thresholds and opt-out", () => {
    const doc = inventory([
      job("tiny", [step("tiny:1", "grep -q foo README.md")]),
      job("heavy", [step("heavy:1", "pnpm test")])
    ])
    const durations = {
      "tiny:1": 200,
      "heavy:1": 15_000
    }

    // Default threshold (3000ms): tiny step skips cache/observe wrapper; heavy step keeps observation.
    const guarded = Effect.runSync(files(doc, { durations }))
    const guardedSource = guarded.find((file) => file.path === packagePath)!.content
    expect(declaration(guardedSource, "tiny-1")).toContain("S.Shell.Build(")
    expect(declaration(guardedSource, "tiny-1")).toContain("cache: false")
    expect(declaration(guardedSource, "tiny-1")).not.toContain("observe:")
    expect(declaration(guardedSource, "heavy-1")).toContain("S.Shell.Test(")
    expect(declaration(guardedSource, "heavy-1")).toContain("observe:")

    // Custom threshold below 200ms wraps both normally.
    const lowered = Effect.runSync(files(doc, { durations, minWrapMs: 100 }))
    const loweredSource = lowered.find((file) => file.path === packagePath)!.content
    expect(declaration(loweredSource, "tiny-1")).toContain("S.Shell.Test(")
    expect(declaration(loweredSource, "tiny-1")).toContain("observe:")

    // Opt-out (`minWrapMs: false` or `0`) disables both coalescing and uncached bypass while keeping duration ranking.
    const multiDoc = inventory([
      job("ci", [step("ci:1", "echo a"), step("ci:2", "pnpm test")])
    ])
    const optOut = Effect.runSync(files(multiDoc, { durations: { "ci:1": 50, "ci:2": 10_000 }, minWrapMs: false }))
    const optOutSource = optOut.find((file) => file.path === packagePath)!.content
    expect(packageTargetOrder(optOutSource)).toEqual(["ci-1", "ci-2"])
    expect(declaration(optOutSource, "ci-1")).toContain("S.Shell.Test(")
    expect(declaration(optOutSource, "ci-1")).toContain("observe:")

    const optOutZero = Effect.runSync(files(multiDoc, { durations: { "ci:1": 50, "ci:2": 10_000 }, minWrapMs: 0 }))
    expect(packageTargetOrder(optOutZero.find((file) => file.path === packagePath)!.content)).toEqual(["ci-1", "ci-2"])

    // Multiple short steps whose sum stays below `minWrapMs` coalesce into one uncached build target.
    const allShort = inventory([
      job("tiny", [step("tiny:1", "echo a"), step("tiny:2", "echo b"), step("tiny:3", "echo c")])
    ])
    const allShortOut = Effect.runSync(files(allShort, {
      durations: { "tiny:1": 100, "tiny:2": 150, "tiny:3": 200 }
    }))
    const allShortSource = allShortOut.find((file) => file.path === packagePath)!.content
    expect(packageTargetOrder(allShortSource)).toEqual(["tiny-1"])
    expect(declaration(allShortSource, "tiny-1")).toContain("cache: false")
  })

  it("isolates exit, set +e, set +o pipefail, cd, and comment-only steps in coalesced scripts and refuses trailing continuations", () => {
    const runBash = (script: string, extraEnv: Readonly<Record<string, string>> = {}) =>
      spawnSync("/bin/bash", ["-e", "-o", "pipefail", "-c", script], {
        encoding: "utf8",
        env: { ...process.env, ...extraEnv }
      })

    const isolatedDoc = inventory([
      job("ci", [
        step("ci:exit", "exit 0"),
        step("ci:comment", "# just a comment"),
        step("ci:errexit", "set +e\nfalse"),
        step("ci:pipefail", "set +o pipefail\nfalse | true"),
        step("ci:cd", "cd /tmp"),
        step("ci:fail-after", "false\necho REACHED_AFTER_FALSE")
      ])
    ])
    const isolatedDurations = {
      "ci:exit": 10,
      "ci:comment": 10,
      "ci:errexit": 10,
      "ci:pipefail": 10,
      "ci:cd": 10,
      "ci:fail-after": 10_000
    }
    const failPlan = Result.getOrThrow(planSteps(isolatedDoc, true, { durations: isolatedDurations }))
    expect(failPlan.targets).toHaveLength(1)
    const failResult = runBash(failPlan.targets[0]!.script)
    expect(failResult.status).toBe(1)
    expect(failResult.stdout).not.toContain("REACHED_AFTER_FALSE")

    const pipefailDoc = inventory([
      job("ci", [
        step("ci:pipeoff", "set +o pipefail\nfalse | true"),
        step("ci:pipefail-test", "false | true\necho REACHED_PIPEFAIL")
      ])
    ])
    const pipefailPlan = Result.getOrThrow(
      planSteps(pipefailDoc, true, { durations: { "ci:pipeoff": 10, "ci:pipefail-test": 10_000 } })
    )
    const pipefailResult = runBash(pipefailPlan.targets[0]!.script, { SHELLOPTS: "pipefail" })
    expect(pipefailResult.status).toBe(1)
    expect(pipefailResult.stdout).not.toContain("REACHED_PIPEFAIL")

    const cwdAndExitZeroDoc = inventory([
      job("ci", [
        step("ci:exit0", "exit 0"),
        step("ci:cd", "cd /tmp"),
        step("ci:check", "pwd")
      ])
    ])
    const cwdPlan = Result.getOrThrow(
      planSteps(cwdAndExitZeroDoc, true, {
        durations: { "ci:exit0": 10, "ci:cd": 10, "ci:check": 10_000 }
      })
    )
    const pwdBefore = process.cwd()
    const cwdResult = runBash(`cd "${pwdBefore}"\n${cwdPlan.targets[0]!.script}`)
    expect(cwdResult.status).toBe(0)
    expect(cwdResult.stdout.trim()).not.toBe("/tmp")

    const earlyFailDoc = inventory([
      job("ci", [
        step("ci:early", "false"),
        step("ci:later", "echo SHOULD_NOT_RUN")
      ])
    ])
    const earlyFailPlan = Result.getOrThrow(
      planSteps(earlyFailDoc, true, { durations: { "ci:early": 10, "ci:later": 10_000 } })
    )
    const earlyFailResult = runBash(earlyFailPlan.targets[0]!.script)
    expect(earlyFailResult.status).toBe(1)
    expect(earlyFailResult.stdout).not.toContain("SHOULD_NOT_RUN")

    const continuationDoc = inventory([
      job("ci", [
        step("ci:cont", "echo line1\\"),
        step("ci:after", "pnpm test")
      ])
    ])
    const contPlan = Result.getOrThrow(
      planSteps(continuationDoc, true, { durations: { "ci:cont": 10, "ci:after": 10_000 } })
    )
    expect(contPlan.targets.map((target) => target.label)).toEqual(["ci-cont", "ci-after"])
  })
})

describe("rendering script and matrix boundaries", () => {
  it("renders an empty target selection without scheduling cache publication", () => {
    const doc = inventory([job("only", [step("only", "echo ok")])])
    const plan = Result.getOrThrow(planSteps(doc))
    const generated = Result.getOrThrow(
      renderFiles(doc, { ...plan, targets: [] }, undefined, () => planSteps(doc, false))
    )
    expect(packageTargetOrder(generated.find((file) => file.path === packagePath)!.content)).toEqual([])
    expect(generated.find((file) => file.path === workflowPath)!.content).not.toContain("cache-publish:")
  })

  it("preserves an empty command and every copy of an overlapping line beside a shared script", () => {
    const doc = inventory(["empty", "repeat", "shared"].map((name) => job(name, [step(name, `echo ${name}`)])))
    const plan = Result.getOrThrow(planSteps(doc))
    const line = "echo " + "x".repeat(60) + "\n"
    const shared = "echo " + "y".repeat(220) + "\n"
    const scripts = ["", line.repeat(4) + shared, shared]
    const targets = plan.targets.map((target, index) => ({ ...target, script: scripts[index]! }))
    const generated = Result.getOrThrow(renderFiles(doc, { ...plan, targets }, undefined, () => planSteps(doc, false)))
    const source = generated.find((file) => file.path === packagePath)!.content
    expect(source).toContain(`const _s0 = ${JSON.stringify(shared)}`)
    expect(source.match(/^  shell: .+$/gm)).toEqual([
      "  shell: \"\",",
      `  shell: [${JSON.stringify(line.repeat(4))}, _s0].join(""),`,
      "  shell: _s0,"
    ])
  })

  it("keeps unranked leg entries in order after scheduled work and publishes only ranked checks", () => {
    const doc = inventory(
      ["one", "two"].map((id) =>
        job(id, [step(id, `echo ${id}`, { inputs: ["src/**"], from: id })], { runsOn: "ubuntu-latest" })
      )
    )
    const plan = Result.getOrThrow(planSteps(doc))
    const [first, second] = plan.targets.map((target) => target.label)
    const labels = ["orphan-a", second!, "orphan-b", first!]
    const legs = [{ id: "1", runner: "ubuntu-latest", name: "", toolchains: [], labels }]
    const generated = Result.getOrThrow(renderFiles(doc, { ...plan, legs }, undefined, () => planSteps(doc, false)))
    const entries = generated.find((file) => file.path === legsPath)!.content
    expect(entries.trim().split("\n").slice(-4)).toEqual(
      [first, second, "orphan-a", "orphan-b"].map((name) => `1 //:${name}`)
    )
    const publish = generated.find((file) => file.path === workflowPath)!.content.split("  cache-publish:")[1]
    expect(publish).toContain(`'//:${first}' '//:${second}'`)
    expect(publish).not.toContain("orphan")
  })
})

describe("local download caches", () => {
  const plan = (command: string, env = {}, downloadCache?: boolean) =>
    Result.getOrThrow(planSteps(
      inventory([
        job("ci", [step("ci:1", command, { env })], { matrix: [{ runtime: "a" }, { runtime: "b" }] })
      ]),
      true,
      { downloadCache }
    )).targets

  it.each([
    ["mix deps.get", "HEX_HOME"],
    ["mix deps.get --only test", "HEX_HOME"],
    ["bun i", "BUN_INSTALL_CACHE_DIR"],
    ["bun install --frozen-lockfile", "BUN_INSTALL_CACHE_DIR"],
    ["composer install", "COMPOSER_CACHE_DIR"],
    ["mvn --batch-mode --update-snapshots clean package", "MAVEN_OPTS"],
    ["./mvnw --batch-mode -show-version --update-snapshots --errors package -DskipTests", "MAVEN_OPTS"]
  ])("keeps %s running and separates variants", (command, variable) => {
    const targets = plan(command)
    expect(targets).toHaveLength(2)
    const paths = targets.map((target) => target.env["SMITHERS_CI_DOWNLOAD_DIR"])
    expect(new Set(paths).size).toBe(2)
    for (const target of targets) {
      expect(target.keeps).toBe(true)
      expect(target.script).toContain(command)
      expect(target.script).toContain(variable === "HEX_HOME" ? "$HOME/.hex/packages" : `export ${variable}=`)
      expect(target.env["SMITHERS_CI_DOWNLOAD_DIR"]).toMatch(
        /^\{smthrs:cache-directory\}\/downloads\/v1\/[a-f0-9]{64}$/
      )
    }
    expect(plan(command, {}, false).some((target) => target.keeps)).toBe(false)
    expect(plan(command, { [variable]: "own" }).some((target) => target.keeps)).toBe(false)
  })

  it("shares only Hex packages across fresh homes and preserves a failure", () => {
    const dir = mkdtempSync(join(tmpdir(), "ci hex "))
    try {
      const script = plan("mix deps.get")[0]!.script
      const store = join(dir, "store")
      const run = (home: string) => {
        const command = "mkdir \"$HOME\" && " + script
        return spawnSync("/bin/sh", ["-c", command], {
          encoding: "utf8",
          env: { PATH: dir + ":/usr/bin:/bin", HOME: join(dir, home), SMITHERS_CI_DOWNLOAD_DIR: store }
        })
      }
      writeFileSync(
        join(dir, "mix"),
        [
          "#!/bin/sh",
          "test ! -e \"$HOME/.hex/hex.config\" || exit 2",
          "echo private > \"$HOME/.hex/hex.config\" || exit 3",
          "test ! -f \"$HOME/.hex/packages/release.tar\" || exit 4",
          "echo data > \"$HOME/.hex/packages/release.tar\""
        ].join("\n"),
        { mode: 0o755 }
      )
      expect(run("one").status).toBe(0)
      expect(readFileSync(join(store, "release.tar"), "utf8")).toBe("data\n")
      expect(run("two").status).toBe(4)
      expect(plan("mix deps.get", { MIX_XDG: "1" })[0]!.keeps).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("leaves compound scripts, explicit settings and publishing alone", () => {
    const compound = ["bun i foo", "bun install && bun test", "mix deps.get && mix test"]
    for (const command of [...compound, "mvn install", "mvn deploy", "composer update"]) {
      expect(plan(command).some((target) => target.keeps)).toBe(false)
    }
    expect(plan("bun install", { BUN_INSTALL: "/tools" })[0]!.keeps).toBe(false)
    expect(plan("mix deps.get", { SMITHERS_CI_DOWNLOAD_CACHE: "0" })[0]!.keeps).toBe(false)
    expect(plan("mix deps.get", { SMITHERS_CI_DOWNLOAD_CACHE: "1" }, false)[0]!.keeps).toBe(true)
    expect(plan("mix deps.get", { SMITHERS_CI_CACHE: "false" })[0]!.keeps).toBe(false)
  })

  it("generates an uncached build for a step that uses the local download store", () => {
    const doc = inventory([job("ci", [step("ci:1", "composer install")])])
    const generated = Effect.runSync(files(doc, {}))
    const source = generated.find((file) => file.path === packagePath)!.content
    expect(declaration(source, "ci-1")).toContain("cache: false")
    expect(source).toContain("COMPOSER_CACHE_DIR")
  })
})

describe("native build and test parts", () => {
  it("preserves older steps and accepts only Boolean scheduling flags", () => {
    const original = step("unit", "npm test")
    const decode = Schema.decodeUnknownSync(Step)
    expect(decode(original)).toStrictEqual(original)
    for (const key of ["isolated", "alwaysRun"] as const) {
      for (const value of [false, true]) {
        const flagged = { ...original, [key]: value }
        expect(decode(flagged)).toStrictEqual(flagged)
      }
      for (const invalid of ["false", 0, null]) expect(() => decode({ ...original, [key]: invalid })).toThrow()
    }
  })

  const install = step("ci:1", "mix deps.get")
  const compile = step("ci:2", "mix compile --warnings-as-errors")
  const test = step("ci:1", "npm test")
  const tools = [{ name: "node", job: "ci", source: "workflow", version: "24" }]
  const suite = { test: "node --test tests/*.test.js" }
  const paths = new Set(Array.from({ length: 29 }, (_, n) => `tests/${n}.test.js`))
  const split = (scripts = suite, run = test, files = paths) =>
    nodeParts(job("ci", [run], { runsOn: "ubuntu-latest" }), run, tools, files, { scripts })

  it("recognizes short formatter aliases without assuming a test always rewrites inputs", () => {
    const run = step("ci:1", "bun run test")
    const scripts = { test: "bun lint", lint: "biome check --write" }
    expect(writesSources(run, { scripts })).toBe(true)
    expect(writesSources(run, { scripts: { ...scripts, lint: "biome check" } })).toBe(false)
    expect(writesSources(run, { scripts: { ...scripts, lint: "bun test" } })).toBe(false)
    expect(writesSources(run, { scripts: { ...scripts, prelint: "build" } })).toBe(false)
    expect(writesSources({ ...run, env: { SMITHERS_CI_CACHE: "true" } }, { scripts })).toBe(false)
  })

  it("keeps the original compiler after observed dependencies and declines aliases", () => {
    const ci = job("ci", [install, compile])
    const parts = mixParts(ci, compile, "defmodule Example do")
    expect(parts?.map((part) => part.command)).toEqual(["mix deps.compile", compile.command])
    expect(parts?.every((part) => part.inOrder && part.from === compile.id && !part.inputs)).toBe(true)
    expect(mixParts(ci, compile, "aliases: aliases()")).toBeUndefined()
    expect(mixParts(ci, compile, undefined)).toBeUndefined()
    expect(mixParts(job("ci", [compile]), compile, "example")).toBeUndefined()
  })

  it("records locked ExDoc separately from dependencies reading Git status", () => {
    const project = "  {:ex_doc, \"~> 0.40\", only: :dev, runtime: false},"
    const lock = "  \"ex_doc\": {:hex, :ex_doc, \"0.40.3\"}"
    const ci = job("ci", [install, compile])
    const parts = mixParts(ci, compile, project, lock)
    const command = parts?.[0]?.command
    expect(command).toContain("mix deps.compile ex_doc --include-children")
    expect(command).toContain("-f deps/ex_doc/mix.exs")
    expect(parts?.[1]?.command).toBe(compile.command)
    expect(mixParts(ci, compile, project, lock + " ")?.[0]?.command).not.toBe(command)
    expect(mixParts(ci, compile, project, "")?.[0]?.command).toBe("mix deps.compile")
    expect(mixParts(ci, compile, "# " + project, lock)?.[0]?.command).toBe("mix deps.compile")
    const prod = { ...compile, env: { MIX_ENV: "prod" } }
    expect(mixParts(job("ci", [install, prod]), prod, project, lock)?.[0]?.command).toBe("mix deps.compile")
  })

  it("leaves hooks, options, small suites, configured shells and other versions intact", () => {
    expect(split({ ...suite, ...{ posttest: "cleanup" } })).toBeUndefined()
    expect(split({ test: "node --test tests/*.test.js && echo ok" })).toBeUndefined()
    expect(split(suite, { ...test, env: { NODE_OPTIONS: "--require x" } })).toBeUndefined()
    expect(split(suite, test, new Set([...paths].slice(0, 15)))).toBeUndefined()
    expect(split(suite, test, new Set([...paths, ".npmrc"]))).toBeUndefined()
    const ubuntu = job("ci", [test], { runsOn: "ubuntu-latest" })
    expect(nodeParts(ubuntu, test, [], paths, { scripts: suite })).toBeUndefined()
  })

  it("declines globs within test names and keeps ordinary names out of the generated script", () => {
    expect(split(suite, test, new Set([...paths, "tests/[3].test.js"]))).toBeUndefined()
    expect(split(suite, test, new Set([...paths, "tests/a@2.test.js"]))).toEqual(split())
    expect(split(suite, test, new Set([...paths, "tests/$(echo a).test.js"]))).toEqual(split())
  })

  it.each([false, true])("runs all files once and reports the failed shard (weighted %s)", (balance) => {
    const dir = mkdtempSync(join(tmpdir(), "node parts "))
    try {
      const parts = split()!
      expect(parts).toHaveLength(4)
      const doc = inventory([job("ci", parts, { runsOn: "ubuntu-latest" })])
      const targets = Result.getOrThrow(planSteps(doc)).targets
      expect(new Set(targets.map((target) => target.machine)).size).toBe(4)
      const tests = join(dir, "tests")
      mkdirSync(tests)
      writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "example", scripts: suite }))
      // A file added after generation must still be run, exactly once.
      const files = [...paths, "tests/new file.test.js"]
      for (const file of files) {
        const check = [
          "const assert = require(\"node:assert\")",
          "assert.equal(process.env.npm_lifecycle_event, \"test\")",
          "assert.ok(!process.env.NODE_OPTIONS?.includes(\"--test-shard\"))",
          "require(\"node:fs\").appendFileSync(\"seen\", __filename + \"\\n\")",
          file === "tests/3.test.js" ? "process.exitCode = 1" : ""
        ]
        if (balance && file === "tests/3.test.js") check.push("//" + "a".repeat(9000))
        if (balance && file === "tests/15.test.js") check.push("//" + "b".repeat(4000))
        writeFileSync(join(dir, file), check.join("\n"))
      }
      const statuses = parts.map((part) =>
        spawnSync("bash", ["-e", "-c", part.command], {
          cwd: dir,
          env: { PATH: process.env.PATH, HOME: dir, TMPDIR: dir }
        }).status
      )
      if (balance) expect(statuses).toEqual([1, 0, 0, 0])
      expect(statuses.sort()).toEqual([0, 0, 0, 1])
      expect(readFileSync(join(dir, "seen"), "utf8").trim().split("\n").sort())
        .toEqual(files.map((file) => join(dir, file)).sort())
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 30000)
})

describe("native Bun jobs", () => {
  const verified = { plainBun: true, alwaysRun: true } satisfies Partial<Step>
  const render = (check: Partial<Step> = verified, other: Partial<Job> = {}, downloads = true) => {
    const doc = inventory([
      job("ci", [
        step("ci:1", "bun i", { plainBun: true }),
        step("ci:2", "bun run lint", check)
      ], { runsOn: "ubuntu-latest", ...other })
    ], { toolchains: [{ name: "bun", version: "latest", source: "workflow" }] })
    const generated = Effect.runSync(files(doc, { downloadCache: downloads }))
    const map = Schema.decodeUnknownSync(Schema.fromJsonString(TargetMap))(
      generated.find((file) => file.path === targetMapPath)!.content
    )
    return { map, workflow: generated.find((file) => file.path === workflowPath)!.content }
  }

  it.each(["ubuntu-latest", "ubuntu-22.04", "ubuntu-24.04"])("runs the direct Bun job on %s", (runsOn) => {
    const { map, workflow } = render(verified, { runsOn })
    expect(map.bun?.check).toBe("bun run lint")
    expect(parse(workflow)).toMatchObject({ jobs: { ci: { "runs-on": runsOn } } })
  })

  it("keeps the install, check, verification and two labels in order without a build token", () => {
    const { map, workflow: yaml } = render()
    const workflow = yaml.replace(/\s+/g, " ")
    expect(map.targets.map((entry) => entry.label)).toEqual(["//:ci-1", "//:ci-2"])
    expect(map.bun).toEqual({
      install: "bun i",
      check: "bun run lint",
      downloadKey: expect.stringMatching(/^[a-f0-9]{64}$/)
    })
    expect(workflow).toContain("/downloads/v1/" + map.bun!.downloadKey)
    expect(workflow).toContain("persist-credentials: false")
    expect(workflow).toContain("apply --check")
    expect(workflow).not.toContain("SMITHERS_CACHE_TOKEN")
    expect(workflow).not.toContain("continue-on-error")
    expect(workflow.indexOf("apply --check")).toBeLessThan(workflow.indexOf("run: bun i"))
    expect(workflow.indexOf("run: bun i")).toBeLessThan(workflow.indexOf("run: bun run lint"))
    expect(workflow.match(/timeout-minutes: 360/g)).toHaveLength(2)
    expect(workflow.match(/BUN_INSTALL_CACHE_DIR/g)).toHaveLength(1)
    expect(() => Schema.decodeUnknownSync(TargetMap)({ ...map, bun: { ...map.bun, downloadKey: "../escape" } }))
      .toThrow()
  })

  it("only emits a native sequence for plain steps parsed from a supported workflow", () => {
    const parsed = (jobLine = "", stepLine = "", more = "") => {
      const workflow = readWorkflow(
        ".github/workflows/test.yml",
        `on: push
jobs:
  lint:
    runs-on: ubuntu-latest
    ${jobLine}
    steps:
      - uses: actions/checkout@v4
      - uses: oven-sh/setup-bun@v2
        with:
          bun-version: latest
      - run: bun i
      - run: bun run lint
        ${stepLine}
${more}`
      )
      const doc = ci(assemble("r", "0".repeat(40), [workflow]))
      if (more) expect(doc.jobs).toHaveLength(2)
      if (!doc.jobs.length) return undefined
      const split = ci({
        ...doc,
        jobs: doc.jobs.map((job) => ({
          ...job,
          steps: job.steps.map((step, i) => i === 1 ? { ...step, alwaysRun: true } : step)
        }))
      })
      const read = (inheritEnv?: Array<string>) => {
        const generated = Effect.runSync(files(split, { downloadCache: true, inheritEnv }))
        return Schema.decodeUnknownSync(Schema.fromJsonString(TargetMap))(
          generated.find((file) => file.path === targetMapPath)!.content
        ).bun
      }
      const published = read()
      expect(read(["GIT_CONFIG_VALUE_0"])).toEqual(published)
      return published
    }
    expect(parsed()?.check).toBe("bun run lint")
    const another = `  more:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: echo hello
`
    expect(parsed("", "", another)).toBeUndefined()
    for (
      const field of [
        "env: { COLOR: red }",
        "timeout-minutes: 2",
        "if: failure()",
        "continue-on-error: true"
      ]
    ) {
      expect(parsed(field), field).toBeUndefined()
      expect(parsed("", field), field).toBeUndefined()
    }
    for (
      const field of [
        "defaults: { run: { shell: sh } }",
        "container: node:24",
        "services: { redis: { image: redis } }"
      ]
    ) expect(parsed(field), field).toBeUndefined()
    expect(parsed("", "working-directory: client")).toBeUndefined()
    expect(parsed("", "shell: sh")).toBeUndefined()
  })

  it("uses the full planner for other jobs and custom settings", () => {
    // The parser omits plainBun when it cannot verify runner defaults.
    expect(render({ alwaysRun: true }).map.bun).toBeUndefined()
    expect(render({ ...verified, alwaysRun: false }).map.bun).toBeUndefined()
    expect(render({ ...verified, env: { CI: "true" } }).map.bun).toBeUndefined()
    expect(render({ ...verified, command: "bun run lint && echo done" }).map.bun).toBeUndefined()
    expect(render(verified, { matrix: [{ version: "1" }] }).map.bun).toBeUndefined()
    expect(render(verified, { runsOn: "macos-latest" }).map.bun).toBeUndefined()
    expect(render(verified, {}, false).map.bun).toBeUndefined()
  })
})
