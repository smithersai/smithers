/**
 * P08 `split`: Tree A's coarse CI is split by the real decompose part, folded through the real Layer 1 reducer
 * for 10 green commits, then edited. Each unit's input digest hashes the tracked files its contract globs match,
 * so Layer 1 recomputes exactly the units an edit reaches. Truth is a cold, full recompute in a fresh clone.
 */

import * as NodeServices from "@effect/platform-node/NodeServices"
import { WebCrypto } from "@smthrs/crypto"
import { Effect, Layer } from "effect"
import * as Schema from "effect/Schema"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { canonicalDigest, matchesGlob, type State, type Unit } from "../../src/chain/index.ts"
import { type Ci, ci as ciOf, Inventory, type Job, type Step } from "../../src/contract/Inventory.vibe"
import { combine, type Verdict } from "../../src/contract/RunRecord.vibe"
import { split, splitWith, type TypedReport } from "../../src/decompose/index.ts"
import { commitAt, fold, line, measureReply, proofFor, reduce, schedule, unit, type World } from "../chain/harness.ts"

const roots: Array<string> = []
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

const run = (cwd: string, command: string, args: ReadonlyArray<string>) => {
  const env = { ...process.env, npm_config_update_notifier: "false", npm_config_fund: "false" }
  const result = spawnSync(command, args, { cwd, encoding: "utf8", env })
  return { code: result.status ?? -1, out: `${result.stdout}${result.stderr}` }
}
const git = (cwd: string, ...args: ReadonlyArray<string>): string => {
  const identity = ["-c", "user.name=t", "-c", "user.email=t@example.test", "-c", "commit.gpgsign=false"]
  const result = run(cwd, "git", [...identity, ...args])
  if (result.code !== 0) throw new Error(result.out)
  return result.out.trim()
}
const temp = (): string => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "p08-split-")))
  roots.push(root)
  return root
}
/** Writes (or, for `null`, deletes) files and commits them; returns the commit. */
const commit = (root: string, files: Readonly<Record<string, string | null>>): string => {
  for (const [name, text] of Object.entries(files)) {
    if (text === null) rmSync(join(root, name))
    else {
      mkdirSync(dirname(join(root, name)), { recursive: true })
      writeFileSync(join(root, name), text)
    }
  }
  git(root, "add", "--all")
  git(root, "commit", "--quiet", "--allow-empty", "-m", "c")
  return git(root, "rev-parse", "HEAD")
}
const repository = (files: Readonly<Record<string, string>>): string => {
  const root = temp()
  git(root, "init", "--quiet")
  commit(root, files)
  return root
}
/** A fresh clone checked out at `sha`: the cold checkout a Truth run, or one split unit, starts from. */
const cleanCheckout = (origin: string, sha: string): string => {
  const root = temp()
  git(root, "clone", "--quiet", origin, ".")
  git(root, "checkout", "--quiet", "--detach", sha)
  return root
}

const step = (id: string, command: string, extra: Partial<Step> = {}): Step => ({
  id,
  command,
  cwd: "",
  env: {},
  secrets: [],
  ...extra
})
const job = (id: string, steps: ReadonlyArray<Step>): Job => ({
  id,
  source: "github-actions",
  file: ".github/workflows/ci.yml",
  name: id,
  needs: [],
  triggers: ["push"],
  matrix: [],
  steps,
  unsupported: []
})
const inventory = (jobs: ReadonlyArray<Job>): Ci =>
  ciOf({ version: 1, repository: "example/tree-a", commit: "0".repeat(40), toolchains: [], jobs })
const stepsOf = (ci: Pick<Inventory, "jobs">): ReadonlyArray<Step> => ci.jobs.flatMap((each) => each.steps)

const layer = Layer.mergeAll(NodeServices.layer, WebCrypto.layer)
const splitAt = (root: string, ci: Ci): Promise<Ci> => Effect.runPromise(split(root, ci).pipe(Effect.provide(layer)))
const splitReporting = async (root: string, ci: Ci) => {
  const reports: Array<TypedReport> = []
  const after = await Effect.runPromise(
    splitWith({ onTyped: (report) => reports.push(report) })(root, ci).pipe(Effect.provide(layer))
  )
  return { steps: stepsOf(after), codes: reports.flatMap((report) => report.diagnostics.map((item) => item.code)) }
}

/** Runs a unit's command as CI would, and reads the test IDs it printed. */
const shadow = (root: string, command: string): { readonly verdict: Verdict; readonly ids: ReadonlyArray<string> } => {
  const result = run(root, "bash", ["-e", "-c", command])
  const ids = [...result.out.matchAll(/^TEST-ID (\S+)$/gm)].map((match) => match[1] as string)
  return { verdict: result.code === 0 ? "pass" : "fail", ids: ids.sort() }
}

// Tree A: an npm workspace of 14 packages. core <- util; app01..06 import core, app07..12 import util.
const manifest = (name: string, scripts: Record<string, string>) => JSON.stringify({ name, version: "1.0.0", scripts })
const apps = Array.from({ length: 12 }, (_, index) => `app${String(index + 1).padStart(2, "0")}`)
const packages = [...apps, "core", "util"]
const testOf = (name: string, check: string) =>
  `import * as own from './src/index.mjs'\nconsole.log('TEST-ID ${name}')\nif (!(${check})) process.exit(1)\n`
const appSource = (dependency: "core" | "util", ok = "true") =>
  `import * as dependency from '../../${dependency}/src/index.mjs'\nexport const ok = ${ok} && Object.keys(dependency).length === 1\n`
const treeA = (): Record<string, string> => {
  const files: Record<string, string> = {
    "package.json": JSON.stringify({
      name: "tree-a",
      private: true,
      workspaces: ["packages/*"],
      scripts: {
        check: "npm run lint && npm run unit",
        verify: "npm run lint && npm run unit",
        preverify: "node -e 0",
        postverify: "node -e 0",
        lint: "node -e 0",
        unit: "node -e 0"
      }
    }),
    "package-lock.json": JSON.stringify({ name: "tree-a", lockfileVersion: 3 }),
    ".nvmrc": "24\n",
    "packages/core/package.json": manifest("core", { test: "node test.mjs" }),
    "packages/core/src/index.mjs": "export const value = 1\n",
    "packages/core/test.mjs": testOf("core", "own.value === 1"),
    "packages/util/package.json": manifest("util", { test: "node test.mjs" }),
    "packages/util/src/index.mjs": "import { value } from '../../core/src/index.mjs'\nexport const twice = value * 2\n",
    "packages/util/test.mjs": testOf("util", "own.twice === 2")
  }
  for (const [index, app] of apps.entries()) {
    files[`packages/${app}/package.json`] = manifest(app, { test: "node test.mjs" })
    files[`packages/${app}/src/index.mjs`] = appSource(index < 6 ? "core" : "util")
    files[`packages/${app}/test.mjs`] = testOf(app, "own.ok")
  }
  return files
}

const coarseTest = "npm run test --workspaces --if-present"
const coarse = inventory([
  job("setup", [step("setup:1", "npm ci --ignore-scripts")]),
  job("test", [step("test:1", coarseTest, { name: "Test", env: { CI: "true" } })])
])
const part = (name: string) => `test:1:${name}`
const everyUnit = ["setup:1", ...packages.map(part)].sort()

interface Snapshot {
  readonly sha: string
  readonly steps: ReadonlyArray<Step>
  /** Each unit's input digest: its command and the tracked files its inputs match (every file when it names none). */
  readonly digests: ReadonlyMap<string, string>
}

/** Splits the checkout at `root` and digests every unit from scratch. */
const snapshot = async (root: string): Promise<Snapshot> => {
  const steps = stepsOf(await splitAt(root, coarse))
  const tracked = git(root, "ls-files").split("\n").filter((file) => file !== "").sort()
  const digests = new Map(steps.map((each) => {
    const read = tracked.filter((file) => each.inputs?.some((glob) => matchesGlob(glob, file)) ?? true)
    const contents = read.map((file) => [file, readFileSync(join(root, file), "utf8")])
    return [each.id, canonicalDigest([each.command, each.cwd, each.env, contents])] as const
  }))
  return { sha: git(root, "rev-parse", "HEAD"), steps, digests }
}

/** Folds one commit through Layer 1 and, when the line asks to measure it, answers with a green proof. */
const foldGreen = (state: State, order: number, oid: string, units: ReadonlyArray<Unit>): State => {
  const world: World = { units: () => units }
  const done = fold(state, commitAt(order, { oid, tree: `tree-${oid}` }), world)
  if (done.tag !== "done") throw new Error(`refused ${oid}: ${done.reason}`)
  const measuring = schedule(done.state)
  const verifying = measuring.state.verifying
  if (verifying === null) return measuring.state
  return reduce(measuring.state, measureReply(measuring.state, proofFor(measuring.state, verifying.oid))).state
}
const unitsOf = (taken: Snapshot): ReadonlyArray<Unit> =>
  taken.steps.map((each) => ({ ...unit(each.id), inputs: taken.digests.get(each.id) as string }))

/** The units Layer 1 recomputes at `oid`: those whose planned input digest differs from the entry before it. */
const recomputed = (state: State, oid: string): ReadonlyArray<string> => {
  const index = state.spine.findIndex((entry) => entry.oid === oid)
  const before = new Map(state.spine[index - 1]?.units.map((each) => [each.id, each.inputs] as const))
  const changed = (state.spine[index]?.units ?? []).filter((each) => before.get(each.id) !== each.inputs)
  return changed.map((each) => each.id).sort()
}

describe("P08 split: Tree A, 10 green commits, then edits", () => {
  let root = ""
  let line9: State = line()
  let tip: Snapshot
  let first: Snapshot
  const greenRecomputes: Array<ReadonlyArray<string>> = []

  beforeAll(async () => {
    root = repository(treeA())
    first = await snapshot(root)
    line9 = foldGreen(line9, 0, "c0", unitsOf(first))
    for (let order = 1; order < 10; order++) {
      // A green commit: one app's notes change.
      commit(root, { [`packages/${apps[order - 1]}/NOTES.md`]: `note ${order}\n` })
      const taken = await snapshot(root)
      line9 = foldGreen(line9, order, `c${order}`, unitsOf(taken))
      greenRecomputes.push(recomputed(line9, `c${order}`))
      tip = taken
    }
  }, 120_000)

  /** Commits an edit on top of c9, folds it through Layer 1 from the c9 state, and recomputes Truth cold. */
  const edit = async (oid: string, files: Readonly<Record<string, string | null>>) => {
    git(root, "checkout", "--quiet", "--detach", tip.sha)
    const sha = commit(root, files)
    const incremental = await snapshot(root)
    const state = foldGreen(line9, 10, oid, unitsOf(incremental))
    const [cold, coldBase] = [
      await snapshot(cleanCheckout(root, sha)),
      await snapshot(cleanCheckout(root, tip.sha))
    ]
    const truth = [...cold.digests.keys()].filter((id) => coldBase.digests.get(id) !== cold.digests.get(id)).sort()
    const entry = state.spine.at(-1)
    return {
      sha,
      state,
      incremental,
      cold,
      truth,
      planned: new Map(entry?.units.map((each) => [each.id, each.inputs] as const))
    }
  }

  it("P08 folds 10 green commits through the Layer 1 reducer and proves each one", () => {
    expect(line9.seq).toBe(10)
    expect(line9.spine.map((entry) => entry.oid)).toEqual(Array.from({ length: 10 }, (_, index) => `c${index}`))
    expect(line9.safeHead?.oid).toBe("c9")
    expect(line9.proofs).toHaveLength(10)
    // Each green commit touched one app's notes: Layer 1 recomputed that app's unit and the setup, which reads
    // every file, and nothing else.
    expect(greenRecomputes).toEqual(apps.slice(0, 9).map((app) => ["setup:1", part(app)]))
  })

  it("P08 splits the coarse CI into >= 12 distinct units, each verified against the coarse command", () => {
    const decoded = Schema.decodeUnknownSync(Inventory)(inventory([job("all", first.steps)]))
    const parts = stepsOf(decoded).filter((each) => each.from === "test:1")
    expect(parts.length).toBeGreaterThanOrEqual(12)
    expect(parts.map((each) => each.id)).toEqual(packages.map(part))
    expect(new Set(parts.map((each) => each.command)).size).toBe(parts.length)
    expect(new Set(parts.map((each) => canonicalDigest(each.inputs))).size).toBe(parts.length)
    // Each part keeps the step's environment and names what it reads; the setup is returned as it was.
    for (const name of packages) {
      const found = parts.find((each) => each.id === part(name))
      expect(found).toMatchObject({ command: `npm run test --workspace=${name} --if-present`, env: { CI: "true" } })
      expect(found?.inputs).toEqual(expect.arrayContaining(["*", "packages/*", `packages/${name}/**`]))
    }
    expect(first.steps[0]).toEqual(stepsOf(coarse)[0])
    // Shadow equivalence on a clean checkout: every unit passes, the verdicts combine to the coarse verdict, and
    // the parts run exactly the coarse run's test IDs, each once.
    const checkout = cleanCheckout(root, first.sha)
    const whole = shadow(checkout, coarseTest)
    const runs = parts.map((each) => shadow(checkout, each.command))
    expect(runs.map((each) => each.verdict)).toEqual(parts.map(() => "pass"))
    expect(combine(runs.map((each) => each.verdict))).toBe(whole.verdict)
    expect(whole).toEqual({ verdict: "pass", ids: [...packages].sort() })
    expect(runs.flatMap((each) => each.ids).sort()).toEqual(whole.ids)
  }, 60_000)

  it("P08 a leaf edit recomputes < 12 units with 100% Truth parity", async () => {
    const leaf = await edit("leaf", { "packages/app12/src/index.mjs": appSource("util", "1 + 1 === 2") })
    const units = recomputed(leaf.state, "leaf")
    expect(units).toEqual(["setup:1", part("app12")])
    expect(units.length).toBeLessThan(12)
    expect(units).toEqual(leaf.truth)
    // Parity: the same units, commands and IDs as the cold split, and Layer 1 planned every unit's cold digest.
    expect(leaf.incremental.steps).toEqual(leaf.cold.steps)
    expect(leaf.cold.steps.map((each) => each.command)).toEqual(tip.steps.map((each) => each.command))
    for (const [id, digest] of leaf.cold.digests) expect(leaf.planned.get(id), id).toBe(digest)
    expect(leaf.state.spine.at(-1)?.units.map((each) => each.id).sort()).toEqual(everyUnit)
    // Running only the recomputed part and reusing c9's other results matches a cold coarse run.
    const checkout = cleanCheckout(root, leaf.sha)
    const rerun = shadow(checkout, `npm run test --workspace=app12 --if-present`)
    const reused = packages.filter((name) => name !== "app12")
    expect(rerun).toEqual({ verdict: "pass", ids: ["app12"] })
    expect({ verdict: combine(["pass", rerun.verdict]), ids: [...reused, ...rerun.ids].sort() }).toEqual(
      shadow(checkout, coarseTest)
    )
  }, 60_000)

  it("P08 a red leaf edit is caught by the recomputed unit exactly as by the coarse run", async () => {
    const red = await edit("red-leaf", { "packages/app12/src/index.mjs": appSource("util", "false") })
    expect(recomputed(red.state, "red-leaf")).toEqual(red.truth)
    expect(red.truth).toEqual(["setup:1", part("app12")])
    const checkout = cleanCheckout(root, red.sha)
    const rerun = shadow(checkout, `npm run test --workspace=app12 --if-present`)
    const whole = shadow(checkout, coarseTest)
    expect(rerun).toEqual({ verdict: "fail", ids: ["app12"] })
    expect(combine(["pass", rerun.verdict])).toBe(whole.verdict)
    expect(whole.ids).toEqual([...packages].sort())
  }, 60_000)

  it("P08 a new file matching a package glob recomputes only that package's unit", async () => {
    const added = await edit("glob", { "packages/util/src/extra.mjs": "export const extra = 3\n" })
    // app07..12 read util's index file, which does not import the new file, so only util's own glob matches it.
    expect(recomputed(added.state, "glob")).toEqual(["setup:1", part("util")])
    expect(recomputed(added.state, "glob")).toEqual(added.truth)
    for (const [id, digest] of added.cold.digests) expect(added.planned.get(id), id).toBe(digest)
  }, 60_000)

  it("P08 moving an import recomputes the importer and moves its closure to the new dependency", async () => {
    const before = tip.steps.find((each) => each.id === part("app01"))?.inputs
    const moved = await edit("import", { "packages/app01/src/index.mjs": appSource("util") })
    expect(recomputed(moved.state, "import")).toEqual(["setup:1", part("app01")])
    expect(recomputed(moved.state, "import")).toEqual(moved.truth)
    const after = moved.cold.steps.find((each) => each.id === part("app01"))?.inputs
    expect(before).not.toContain("packages/util/src/index.mjs")
    expect(after).toContain("packages/util/src/index.mjs")
    // util imports core, so core's file stays in the closure.
    expect(after).toContain("packages/core/src/index.mjs")
    for (const [id, digest] of moved.cold.digests) expect(moved.planned.get(id), id).toBe(digest)
  }, 60_000)

  it("P08 a root toolchain edit and a lockfile deletion each recompute every unit", async () => {
    for (
      const [oid, files] of [
        ["toolchain", { ".nvmrc": "26\n" }],
        ["lockfile", { "package-lock.json": null }]
      ] as const
    ) {
      const changed = await edit(oid, files)
      expect(recomputed(changed.state, oid), oid).toEqual(everyUnit)
      expect(changed.truth, oid).toEqual(everyUnit)
      // The split itself is unchanged: the same 14 parts with the same commands.
      expect(changed.cold.steps.map((each) => [each.id, each.command])).toEqual(
        tip.steps.map((each) => [each.id, each.command])
      )
    }
  }, 60_000)

  it(
    "P08 injected shell pipes, a shared writable dir, pre/post hooks and unknown flags keep the coarse command",
    async () => {
      git(root, "checkout", "--quiet", "--detach", tip.sha)
      const alone = async (command: string) =>
        stepsOf(await splitAt(root, inventory([job("x", [step("x:1", command)])])))
      // A pipe: the run cannot be replaced per package. It stays one step with its command and gains inputs.
      const piped = await alone(`${coarseTest} | tee test.log`)
      expect(piped.map((each) => [each.id, each.command])).toEqual([["x:1", `${coarseTest} | tee test.log`]])
      expect(piped[0]?.inputs).toEqual(expect.arrayContaining(["*", ...packages.map((name) => `packages/${name}/**`)]))
      // An unknown flag: not understood, returned exactly as written.
      const flagged = `${coarseTest} --bogus-flag`
      expect(await alone(flagged)).toEqual([step("x:1", flagged)])
      // A shared writable dir: an earlier step in the same working tree writes where the tests may read.
      const shared = inventory([job("x", [step("x:0", "mkdir -p .shared && node -e 0"), step("x:1", coarseTest)])])
      expect(stepsOf(await splitAt(root, shared))).toEqual(stepsOf(shared))
      // Pre/post hooks: the same chain splits without hooks (control) and stays whole with them.
      expect((await alone("npm run check")).map((each) => each.id)).toEqual(["x:1:lint", "x:1:unit"])
      expect(await alone("npm run verify")).toEqual([
        { ...step("x:1", "npm run verify"), whole: { feature: "script-hook", detail: "preverify" } }
      ])
    },
    60_000
  )
})

describe("P08 order and coverage dependencies that break when sharded", () => {
  const vitestFiles = (): Record<string, string> => {
    const files: Record<string, string> = {
      "package.json": JSON.stringify({ name: "v", private: true, devDependencies: { vitest: "^3.2.0" } }),
      "package-lock.json": JSON.stringify({ name: "v", lockfileVersion: 3 })
    }
    for (let index = 1; index <= 16; index++) {
      files[`test/t${String(index).padStart(2, "0")}.test.ts`] = `import { it } from "vitest"\nit("t", () => {})\n`
    }
    return files
  }
  const config = (body: string) =>
    `import { defineConfig } from "vitest/config"\nexport default defineConfig(${body})\n`
  const vitestCi = (command: string) => inventory([job("v", [step("v:1", command)])])

  it("P08 control: a plain 16-file Vitest suite is sharded into observed units that share its cache", async () => {
    const root = repository(vitestFiles())
    const { steps } = await splitReporting(root, vitestCi("npx vitest run"))
    expect(steps.map((each) => [each.id, each.command])).toEqual([
      ["v:1:shard-1-of-2", "npx vitest run --shard=1/2"],
      ["v:1:shard-2-of-2", "npx vitest run --shard=2/2"]
    ])
    expect(steps.every((each) => each.inputs === undefined && each.from === "v:1")).toBe(true)
    expect(steps[0]?.shares).toEqual(["node_modules/.vite/vitest"])
  })

  it("P08 coverage thresholds and test-order settings keep the coarse Vitest command", async () => {
    const root = repository(vitestFiles())
    const cases: ReadonlyArray<readonly [string, Record<string, string>, string]> = [
      [
        "coverage thresholds",
        { "vitest.config.ts": config("{ test: { coverage: { thresholds: { lines: 90 } } } }") },
        "npx vitest run"
      ],
      [
        "custom sequence",
        { "vitest.config.ts": config("{ test: { sequence: { shuffle: false } } }") },
        "npx vitest run"
      ],
      ["shared isolation", { "vitest.config.ts": config("{ test: { isolate: false } }") }, "npx vitest run"],
      ["cli coverage", {}, "npx vitest run --coverage"],
      ["cli sequence", {}, "npx vitest run --sequence.shuffle"]
    ]
    const seen: Record<string, ReadonlyArray<string>> = {}
    for (const [name, files, command] of cases) {
      git(root, "rm", "--quiet", "--ignore-unmatch", "vitest.config.ts")
      commit(root, files)
      const { codes, steps } = await splitReporting(root, vitestCi(command))
      expect(steps, name).toEqual([step("v:1", command)])
      seen[name] = codes
    }
    // Each refusal names its cause. The sequence config is also read as dynamic, and a CLI `--coverage` without
    // `coverage.enabled` in config adds a typed-target note; both stay refusals.
    expect(seen).toEqual({
      "coverage thresholds": ["vitest-coverage-requires-merge"],
      "custom sequence": ["vitest-config-dynamic", "vitest-custom-sequence"],
      "shared isolation": ["vitest-non-isolated"],
      "cli coverage": ["vitest-cli-coverage-needs-flag", "vitest-coverage-requires-merge"],
      "cli sequence": ["vitest-filter-or-sequence"]
    })
  }, 60_000)

  it("P08 an order-dependent npm suite breaks shadow equivalence when split", async () => {
    const write =
      "import { mkdirSync, writeFileSync } from 'node:fs'\nmkdirSync('../../.shared', { recursive: true })\n" +
      "writeFileSync('../../.shared/token', 'a')\nconsole.log('TEST-ID a')\n"
    const read = "import { readFileSync } from 'node:fs'\nconsole.log('TEST-ID b')\n" +
      "if (readFileSync('../../.shared/token', 'utf8') !== 'a') process.exit(1)\n"
    const root = repository({
      "package.json": JSON.stringify({ name: "order", private: true, workspaces: ["packages/*"] }),
      "package-lock.json": JSON.stringify({ name: "order", lockfileVersion: 3 }),
      ".gitignore": ".shared/\n",
      "packages/a/package.json": manifest("a", { test: "node test.mjs" }),
      "packages/a/test.mjs": write,
      "packages/b/package.json": manifest("b", { test: "node test.mjs" }),
      "packages/b/test.mjs": read
    })
    const sha = git(root, "rev-parse", "HEAD")
    const parts = stepsOf(await splitAt(root, inventory([job("t", [step("t:1", coarseTest)])])))
    // The coarse run passes; each unit on its own clean checkout does not: b needs a's write.
    const whole = shadow(cleanCheckout(root, sha), coarseTest)
    const runs = parts.map((each) => shadow(cleanCheckout(root, sha), each.command))
    expect(whole).toEqual({ verdict: "pass", ids: ["a", "b"] })
    expect(runs.map((each) => each.verdict)).toEqual(["pass", "fail"])
    expect(combine(runs.map((each) => each.verdict))).not.toBe(whole.verdict)
    // PRD gap: decompose has no shadow-equivalence gate, so it cannot roll this split back. It still returns the
    // split; the coarse command survives only in the caller's copy of the inventory.
    expect(parts.map((each) => each.id)).toEqual(["t:1:a", "t:1:b"])
  }, 60_000)
})
