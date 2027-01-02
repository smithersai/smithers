import * as NodeServices from "@effect/platform-node/NodeServices"
import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { ChildProcessSpawner, make as makeSpawner } from "effect/process/ChildProcessSpawner"
import * as Fs from "node:fs"
import * as Path from "node:path"
import { isolate, readBlobs, writeBlob } from "../../src/adapters/Git.ts"
import {
  blockersOn,
  type Check,
  checksOf,
  inspectionOf,
  inventoryOf,
  layer,
  makeBlobCache,
  makeLocalObservation,
  MAX_READ_BYTES,
  proposeFromBrief,
  readsText,
  readTree,
  removalsOf,
  unitId
} from "../../src/adapters/Observation.ts"
import { canonicalDigest, freeze, HOST_FEATURE_COUNT, UNEXPLAINED_DISAPPEARANCE } from "../../src/chain/index.ts"
import { briefOf, type ToolsetDecision } from "../../src/execution/PluginFlow.ts"
import { Observation } from "../../src/ports/index.ts"
import { gitIn, temp } from "../execution/host.ts"

const workflow = `on: push
jobs:
  build:
    runs-on: [self-hosted, linux]
    defaults:
      run:
        working-directory: web
    steps:
      - uses: actions/checkout@v4
      - name: Unit
        run: pnpm vitest run
      - run: ""
  lint:
    runs-on: ubuntu-latest
    steps:
      - run: cargo test
        working-directory: core/
  odd: 7
`

const tree = new Map<string, string>([
  ["package.json", JSON.stringify({ scripts: { test: "node --test" } })],
  ["web/package.json", JSON.stringify({ scripts: { test: "echo \"Error: no test specified\" && exit 1" } })],
  ["bad/package.json", "{"],
  ["none/package.json", JSON.stringify({ scripts: [] })],
  ["web/tsconfig.json", "{}"],
  ["core/Cargo.toml", "[package]\nname = \"core\"\n"],
  [".github/workflows/ci.yml", workflow],
  [".github/workflows/broken.yaml", "jobs: [unclosed"],
  [".github/workflows/empty.yml", "name: nothing"],
  ["README.md", "blob:abc"]
])

describe("the local observation port", () => {
  it("reads only the files plugins and the inventory read", () => {
    expect(["Cargo.toml", "a/go.mod", "x/build.rs", "m.go", "package.json", ".github/workflows/a.yaml"].map(readsText))
      .toEqual([true, true, true, true, true, true])
    expect(["README.md", "src/a.ts", ".github/workflows/nested/a.yml", "docs/ci.yml"].map(readsText))
      .toEqual([false, false, false, false])
  })

  it("finds every workflow step and package test script as a check, keeping what cannot run as blocked", () => {
    const shape = (
      check: Check
    ) => [check.id, check.cwd, check.run, check.job, check.step, check.machine, check.blocker]
    expect(checksOf(tree).map(shape)).toEqual([
      [".github/workflows/broken.yaml#parse", ".", "", "workflow", "parse", "unknown", "malformed_workflow"],
      [".github/workflows/ci.yml#build#1", "web", "pnpm vitest run", "build", "Unit", "self-hosted,linux", null],
      [".github/workflows/ci.yml#lint#0", "core", "cargo test", "lint", "step 1", "ubuntu-latest", null],
      [".github/workflows/ci.yml#odd", ".", "", "odd", "job", "unknown", "malformed_job"],
      [".github/workflows/empty.yml#parse", ".", "", "workflow", "parse", "unknown", "malformed_workflow"],
      ["bad/package.json#test", "bad", "", "test", "test", "local", "malformed_manifest"],
      ["package.json#test", ".", "node --test", "test", "test", "local", null]
    ])
    expect(checksOf(tree).every((check) => check.condition === "yes" && check.event === "push")).toBe(true)
    expect(
      checksOf(
        new Map([[
          ".github/workflows/a.yml",
          "on: push\njobs:\n  x:\n    steps:\n      - run: make\n        working-directory: ./\n      - run: make check\n"
        ]])
      )[0]
    )
      .toMatchObject({ machine: "unknown", cwd: "." })
    expect(
      checksOf(
        new Map([[".github/workflows/a.yml", "on: [push]\njobs:\n  x:\n    steps:\n      - run: make check\n"]])
      )[0]
    )
      .toMatchObject({ run: "make check", cwd: "." })
    expect(inventoryOf(tree).commands.map((command) => command.id)).toEqual([
      ".github/workflows/ci.yml#build#1",
      ".github/workflows/ci.yml#lint#0",
      "package.json#test"
    ])
    expect(inventoryOf(tree).files[0]).toBe(".github/workflows/broken.yaml")
  })

  it("makes one obligation per check over the language units that run it, blocking what cannot run", () => {
    const inspection = inspectionOf(tree, "linux-x64")
    expect(inspection.units.map((unit) => unit.id)).toEqual([
      "ts-loose-lsp_web",
      "rust-cargo_core",
      "coarse_package_json_test"
    ])
    expect(inspection.workflows.map((w) => [w.origin.job, w.units, w.blocker])).toEqual([
      ["workflow", [], "malformed_workflow"],
      ["build", ["ts-loose-lsp_web"], null],
      ["lint", ["rust-cargo_core"], null],
      ["odd", [], "malformed_job"],
      ["workflow", [], "malformed_workflow"],
      ["test", [], "malformed_manifest"],
      ["test", ["coarse_package_json_test"], null]
    ])
    // Each unit runs the checks it covers, from the checkout's root, so a build bundle can run it.
    expect(inspection.declarations).toEqual([
      ["ts-loose-lsp_web", "(cd 'web' && pnpm vitest run)"],
      ["rust-cargo_core", "(cd 'core' && cargo test)"],
      ["coarse_package_json_test", "(cd '.' && node --test)"]
    ])
    expect(unitId("coarse:a b/it's#1")).toBe("coarse_a_b_it_s_1")
    expect(inspection.workflows.every((w) => w.condition === "yes")).toBe(true)
    expect(inspection.platform).toBe(canonicalDigest(["platform", "linux-x64"]))
    expect(inspectionOf(new Map(), "linux-x64")).toMatchObject({ units: [], workflows: [], removals: [] })
    // A Linux job on a macOS host is blocked, not run; the local test script still runs there.
    const mac = inspectionOf(tree, "darwin-arm64")
    expect(mac.workflows.filter((w) => w.blocker === null).map((w) => w.origin.job)).toEqual(["test"])
    expect(mac.workflows.find((w) => w.origin.job === "lint")).toMatchObject({
      units: [],
      blocker: "runs_on:ubuntu-latest"
    })
    // Blocked Linux work is never lowered: no unit and no declaration carries its command on macOS.
    expect(mac.units.map((unit) => unit.id)).toEqual(["coarse_package_json_test"])
    expect(mac.declarations).toEqual([["coarse_package_json_test", "(cd '.' && node --test)"]])
  })

  it("proposes each allowlisted plugin whose manifest the brief lists", () => {
    const brief = briefOf(inventoryOf(tree), "0".repeat(64))
    const proposal = JSON.parse(proposeFromBrief(brief))
    expect(proposal.inventory).toBe(brief.inventory)
    expect(proposal.candidates.map((c: { pluginId: string; scope: string }) => `${c.pluginId}@${c.scope}`)).toEqual([
      "rust-cargo@core",
      "ts-loose-lsp@web"
    ])
  })

  it.effect("defers host discovery until a revision has a workflow or an implied tool check", () =>
    Effect.gen(function*() {
      const checkout = temp("observe-lazy")
      try {
        gitIn(checkout, "init", "-q", "-b", "main")
        const gitDir = Path.join(checkout, ".git")
        const tools = { node: "24.0.0" }
        let probes = 0
        const discoverHostTools = yield* Effect.cached(Effect.sync(() => {
          probes++
          return tools
        }))
        const options = { gitDir, issuer: "host", platform: "linux-x64", discoverHostTools }
        const observation = makeLocalObservation(options)
        const compare = (tree: string) =>
          Effect.gen(function*() {
            const files = yield* readTree(gitDir, tree)
            const answer = yield* observation.inspect("inspect", { kind: "inspect", tree, rules: "r" })
            const expected = inspectionOf(files, options.platform, tools)
            expect(answer.payload).toEqual({ ...expected, removals: [] })
            return expected
          })
        Fs.writeFileSync(Path.join(checkout, "package.json"), JSON.stringify({ scripts: { test: "node --test" } }))
        gitIn(checkout, "add", ".")
        const plain = gitIn(checkout, "write-tree")
        yield* compare(plain)
        expect(probes).toBe(0)
        Fs.writeFileSync(Path.join(checkout, "Cargo.toml"), "[package]\n")
        gitIn(checkout, "add", ".")
        const mixed = yield* compare(gitIn(checkout, "write-tree"))
        expect(mixed.workflows.map((check) => check.origin.source)).toEqual(["package.json"])
        expect(probes).toBe(0)
        Fs.writeFileSync(
          Path.join(checkout, "package.json"),
          JSON.stringify({ scripts: { test: "no test specified" } })
        )
        gitIn(checkout, "add", ".")
        const placeholder = yield* compare(gitIn(checkout, "write-tree"))
        expect(placeholder.workflows.map((check) => check.blocker)).toEqual(["missing_tool:cargo"])
        expect(probes).toBe(1)
        Fs.rmSync(Path.join(checkout, "package.json"))
        gitIn(checkout, "add", "-A")
        const cargo = yield* compare(gitIn(checkout, "write-tree"))
        expect(cargo.workflows.map((check) => check.blocker)).toEqual(["missing_tool:cargo"])
        expect(probes).toBe(1)
        Fs.rmSync(Path.join(checkout, "Cargo.toml"))
        Fs.mkdirSync(Path.join(checkout, ".github", "workflows"), { recursive: true })
        Fs.writeFileSync(
          Path.join(checkout, ".github", "workflows", "ci.yml"),
          "on: push\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/setup-node@v4\n        with:\n          node-version: 24\n      - run: node --test\n"
        )
        gitIn(checkout, "add", "-A")
        const workflowTree = gitIn(checkout, "write-tree")
        const configured = yield* compare(workflowTree)
        expect(configured.workflows.map((check) => check.blocker)).toEqual([null])
        const fixed = makeLocalObservation({
          ...options,
          hostTools: {},
          discoverHostTools: Effect.die("Explicit host tools must take precedence")
        })
        const fixedAnswer = yield* fixed.inspect("fixed", { kind: "inspect", tree: workflowTree, rules: "r" })
        expect(fixedAnswer.payload).toMatchObject({
          workflows: [{ blocker: "setup_toolchain_required:actions/setup-node:node-version=24" }]
        })
        yield* compare(plain)
        expect(probes).toBe(1)
      } finally {
        Fs.rmSync(checkout, { recursive: true, force: true })
      }
    }))

  it.effect("inspects, analyzes and composes tools from the private repository alone", () =>
    Effect.gen(function*() {
      const checkout = temp("observe-checkout")
      gitIn(checkout, "init", "-q", "-b", "main")
      Fs.writeFileSync(Path.join(checkout, "package.json"), JSON.stringify({ scripts: { test: "node --test" } }))
      Fs.mkdirSync(Path.join(checkout, "core"))
      Fs.writeFileSync(Path.join(checkout, "core", "Cargo.toml"), "[package]\nname = \"core\"\n")
      Fs.writeFileSync(Path.join(checkout, "big.go"), "x".repeat(MAX_READ_BYTES + 1))
      Fs.symlinkSync("package.json", Path.join(checkout, "link.json"))
      gitIn(checkout, "add", ".")
      gitIn(checkout, "commit", "-q", "-m", "one")
      const gitDir = Path.join(temp("observe-state"), "git")
      const tip = yield* isolate(gitDir, checkout, "origin")
      const treeOid = gitIn(checkout, "rev-parse", "HEAD^{tree}")
      const files = yield* readTree(gitDir, treeOid)
      expect(files.get("core/Cargo.toml")).toContain("name = \"core\"")
      expect(files.get("big.go")).toMatch(/^blob:[0-9a-f]{40}$/)
      expect(files.has("link.json")).toBe(false)

      const observation = makeLocalObservation({ gitDir, issuer: "host", platform: "test" })
      const commitOf = (oid: string, tree: string) => ({ oid, tree, parents: [], order: 0, diff: null })

      const inspected = yield* observation.inspect("k1", { kind: "inspect", tree: treeOid, rules: "r" })
      expect(inspected).toMatchObject({ key: "k1", subject: treeOid, issuer: "host" })
      expect(inspected.value).toBe(canonicalDigest(inspected.payload))
      const missing = yield* Effect.flip(
        observation.inspect("k2", { kind: "inspect", tree: "f".repeat(40), rules: "r" })
      )
      expect(missing.reason).toBe("missing_object")

      const analyzed = yield* observation.analyze(
        "k3",
        { kind: "analyze", graph: "g", tools: "t" },
        commitOf(tip, treeOid)
      )
      const analysis = analyzed.payload as { changedFiles: Array<string>; units: Array<{ values: Array<null> }> }
      expect(analysis.changedFiles).toEqual(["big.go", "core/Cargo.toml", "link.json", "package.json"])
      expect(analysis.units.every((unit) => unit.values.length === HOST_FEATURE_COUNT)).toBe(true)

      const composed = yield* observation.proposeTools(
        "k4",
        { kind: "proposeTools", inventory: "i", allowed: "0".repeat(64) },
        commitOf(tip, treeOid)
      )
      const decision = composed.payload as ToolsetDecision
      expect(decision.admitted.map((plugin) => plugin.pluginId)).toEqual(["coarse"])
      expect(decision.fallback).toBe("shadow_mismatch")

      // A rebased survivor exists only in the host's private repository, never in the checkout: it is observed
      // from its own commit, with no prior derivation of it.
      // Use the same fixture identity in the bare repository as in the checkout.
      const survivor = gitIn(gitDir, "commit-tree", treeOid, "-p", tip, "-m", "survivor")
      expect(() => gitIn(checkout, "cat-file", "-e", survivor)).toThrow()
      const rebased = yield* observation.analyze(
        "k6",
        { kind: "analyze", graph: "g", tools: "t" },
        commitOf(survivor, treeOid)
      )
      expect((rebased.payload as { changedFiles: Array<string> }).changedFiles).toEqual([])

      const lost = yield* Effect.flip(
        observation.analyze("k5", { kind: "analyze", graph: "g", tools: "t" }, commitOf("f".repeat(40), treeOid))
      )
      expect(lost.reason).toBe("missing_object")

      const provided = yield* Effect.provide(Observation, layer(observation))
      expect(provided).toBe(observation)
    }))
})

describe("the inspection reads what expansion and version matching need (UR-03, UR-04)", () => {
  it("reads local action manifests and setup version files", () => {
    expect(
      [
        ".github/actions/setup/action.yml",
        "tools/act/action.yaml",
        ".nvmrc",
        "web/.node-version",
        ".python-version",
        ".tool-versions",
        ".go-version",
        "rust-toolchain",
        "rust-toolchain.toml"
      ].map(readsText)
    ).toEqual(Array.from({ length: 9 }, () => true))
    expect(["src/reaction.yml", ".nvmrc.bak"].map(readsText)).toEqual([false, false])
  })
})

describe("proven inapplicable checks block nothing on any platform (UR-02)", () => {
  const base = checksOf(
    new Map([[
      ".github/workflows/ci.yml",
      "on: push\njobs:\n  a:\n    runs-on: macos-latest\n    steps:\n      - run: make\n"
    ]])
  )[0]!
  const check = (job: string, patch: Partial<Check>): Check => ({ ...base, id: `${base.id}${job}`, job, ...patch })

  it("never blocks a check proven no, whatever its own blocker or runner", () => {
    const skipped = check("a", { condition: "no", conditionProof: "p", blocker: "publish_step,secret:NPM_TOKEN" })
    expect(blockersOn([skipped], "linux-x64")).toEqual([null])
    expect(blockersOn([check("a", { condition: "no", conditionProof: "p", blocker: null })], "linux-x64")).toEqual([
      null
    ])
    expect(blockersOn([check("a", {})], "linux-x64")).toEqual(["runs_on:macos-latest"])
  })

  it("lets a job that runs after a skipped job be decided by its own condition", () => {
    const skipped = check("a", { condition: "no", conditionProof: "p", blocker: "publish_step" })
    const always = check("b", { machine: "ubuntu-latest", needs: ["a"] })
    expect(blockersOn([skipped, always], "linux-x64")).toEqual([null, null])
    // A needed job with any step that may run still has to run first.
    const partly = check("a", { machine: "ubuntu-latest", blocker: "publish_step" })
    expect(blockersOn([skipped, partly, always], "linux-x64")).toEqual([null, "publish_step", "needs_blocked:a"])
    // A cycle stays a cycle, even through a skipped job.
    const loop = check("a", { condition: "no", conditionProof: "p", needs: ["b"] })
    expect(blockersOn([loop, always], "linux-x64")).toEqual([null, "needs_cycle"])
  })
})

describe("a commit that edits its workflows witnesses the jobs it removes (UR-06)", () => {
  const CI = ".github/workflows/ci.yml"
  const jobs = (...names: ReadonlyArray<string>) =>
    `on: push\njobs:\n${
      names.map((job) => `  ${job}:\n    runs-on: ubuntu-latest\n    steps:\n      - run: make ${job}\n`).join("")
    }`
  const commits = { parent: "a".repeat(40), oid: "b".repeat(40) }

  it("witnesses a renamed job, a deleted workflow and a removed test script, and nothing else", () => {
    const parent = new Map([
      [CI, jobs("build", "lint")],
      [".github/workflows/old.yml", jobs("x")],
      ["pkg/package.json", JSON.stringify({ scripts: { test: "vitest" } })],
      ["README.md", "blob:1"]
    ])
    const tree = new Map([
      [CI, jobs("build", "check")],
      ["pkg/package.json", JSON.stringify({ scripts: {} })],
      ["README.md", "blob:2"]
    ])
    const removals = removalsOf(parent, tree, commits)
    expect(removals.map(({ job, source }) => [source, job])).toEqual([
      [CI, "lint"],
      [".github/workflows/old.yml", "x"],
      ["pkg/package.json", "test"]
    ])
    expect(removals[0]!.witness).toBe(canonicalDigest(["removal", commits.parent, commits.oid, CI, "lint"]))
    expect(removalsOf(parent, parent, commits)).toEqual([])
  })

  it("witnesses a job expanded from a reusable workflow the commit edits", () => {
    const caller = "on: push\njobs:\n  call:\n    uses: ./.github/workflows/shared.yml\n"
    const shared = (job: string) =>
      `on: workflow_call\njobs:\n  ${job}:\n    runs-on: ubuntu-latest\n    steps:\n      - run: make\n`
    const parent = new Map([[CI, caller], [".github/workflows/shared.yml", shared("test")]])
    const tree = new Map([[CI, caller], [".github/workflows/shared.yml", shared("unit")]])
    expect(removalsOf(parent, tree, commits).map(({ job, source }) => [source, job])).toEqual([
      [CI, "call/test"],
      [".github/workflows/shared.yml", "test"]
    ])
  })

  it("keeps a disappearance unexplained when the file that declared the job did not change", () => {
    const tree = new Map([[CI, jobs("build")], ["README.md", "blob:2"]])
    const parent = new Map([[CI, jobs("build")], ["README.md", "blob:1"]])
    expect(removalsOf(parent, tree, commits)).toEqual([])
    // The trusted parent's obligations had a job this tree's unchanged workflow does not declare.
    const trusted = freeze(inspectionOf(new Map([[CI, jobs("build", "ghost")]]), "linux-x64"), [])
    const frozen = freeze({ ...inspectionOf(tree, "linux-x64"), removals: removalsOf(parent, tree, commits) }, trusted)
    expect(frozen.filter((obligation) => obligation.blocker === UNEXPLAINED_DISAPPEARANCE).map((o) => o.origin.job))
      .toEqual(["ghost"])
  })

  it.effect("inspects a commit against its first parent from the private repository", () =>
    Effect.gen(function*() {
      const checkout = temp("removal-checkout")
      gitIn(checkout, "init", "-q", "-b", "main")
      Fs.mkdirSync(Path.join(checkout, ".github", "workflows"), { recursive: true })
      Fs.writeFileSync(Path.join(checkout, CI), jobs("build", "lint"))
      gitIn(checkout, "add", ".")
      gitIn(checkout, "commit", "-q", "-m", "one")
      const first = gitIn(checkout, "rev-parse", "HEAD")
      Fs.writeFileSync(Path.join(checkout, CI), jobs("build", "check"))
      gitIn(checkout, "commit", "-q", "-am", "rename lint")
      const gitDir = Path.join(temp("removal-state"), "git")
      const second = yield* isolate(gitDir, checkout, "origin")
      const trees = [first, second].map((oid) => gitIn(checkout, "rev-parse", `${oid}^{tree}`))
      const observation = makeLocalObservation({ gitDir, issuer: "host", platform: "linux-x64", hostTools: {} })
      const commitOf = (oid: string, tree: string, parents: ReadonlyArray<string>) => ({
        oid,
        tree,
        parents: [...parents],
        order: 0,
        diff: null
      })
      const inspect = (tree: string, commit?: ReturnType<typeof commitOf>) =>
        Effect.map(
          observation.inspect("k", { kind: "inspect", tree, rules: "r" }, commit),
          (answer) => answer.payload as ReturnType<typeof inspectionOf>
        )
      const parent = yield* inspect(trees[0]!, commitOf(first, trees[0]!, []))
      expect(parent.removals).toEqual([])
      const child = yield* inspect(trees[1]!, commitOf(second, trees[1]!, [first]))
      expect(child.removals).toEqual([
        { source: CI, job: "lint", witness: canonicalDigest(["removal", first, second, CI, "lint"]) }
      ])
      // Folding the rename against the parent's obligations holds nothing as an unexplained disappearance.
      const frozen = freeze(child, freeze(parent, []))
      expect(frozen.some((obligation) => obligation.blocker === UNEXPLAINED_DISAPPEARANCE)).toBe(false)
      // Without its commit, or with another tree's, nothing is witnessed; a parent the repository lacks witnesses none.
      expect((yield* inspect(trees[1]!)).removals).toEqual([])
      expect((yield* inspect(trees[1]!, commitOf(second, trees[0]!, [first]))).removals).toEqual([])
      expect((yield* inspect(trees[1]!, commitOf(second, trees[1]!, ["f".repeat(40)]))).removals).toEqual([])
      const unexplained = freeze({ ...child, removals: [] }, freeze(parent, []))
      expect(unexplained.filter((o) => o.blocker === UNEXPLAINED_DISAPPEARANCE).map((o) => o.origin.job)).toEqual([
        "lint"
      ])
    }))
})

describe("an inspection reads a tree's text in one batch and each blob once per session (UR-09)", () => {
  const multibyte = "// héllo 世界 🚀 — ünïcode\npackage main\n"

  it.effect("reads many blobs, multi-byte text included, through one git cat-file --batch", () =>
    Effect.gen(function*() {
      const real = yield* ChildProcessSpawner
      let spawned = 0
      const counting = makeSpawner((command) => {
        spawned += 1
        return real.spawn(command)
      })
      const gitDir = Path.join(temp("observe-batch"), "git")
      gitIn(temp("observe-batch-cwd"), "init", "-q", "--bare", gitDir)
      const texts = [multibyte, "plain\n", "", "\uFEFFbom\r\nline\n", "x".repeat(70_000)]
      const oids = yield* Effect.forEach(texts, (text) => writeBlob(gitDir, text))
      const read = yield* readBlobs(gitDir, [...oids, oids[0]!, oids[1]!]).pipe(
        Effect.provideService(ChildProcessSpawner, counting)
      )
      expect(spawned).toBe(1)
      expect([...read.keys()]).toEqual(oids)
      expect(oids.map((oid) => read.get(oid))).toEqual(texts)
      // Nothing to read starts no process.
      expect(yield* readBlobs(gitDir, []).pipe(Effect.provideService(ChildProcessSpawner, counting))).toEqual(new Map())
      expect(spawned).toBe(1)
      // A missing object or a name that is not an object id fails, naming it.
      const missing = yield* Effect.flip(readBlobs(gitDir, [oids[0]!, "f".repeat(40)]))
      expect(missing.stderr).toBe(`${"f".repeat(40)}: ${"f".repeat(40)} missing`)
      const tree = gitIn(gitDir, "mktree", "--missing")
      expect((yield* Effect.flip(readBlobs(gitDir, [tree]))).stderr).toBe(`${tree}: ${tree} tree 0`)
      expect((yield* Effect.flip(readBlobs(gitDir, ["HEAD\nx"]))).stderr).toBe("not an object id: \"HEAD\\nx\"")
    }).pipe(Effect.provide(NodeServices.layer)))

  it.effect("reads each commit's unchanged blobs from the session's cache, never from Git again", () =>
    Effect.gen(function*() {
      const real = yield* ChildProcessSpawner
      const spawned: Array<string> = []
      const counting = makeSpawner((command) => {
        spawned.push(command._tag === "StandardCommand" ? command.args.join(" ") : "piped")
        return real.spawn(command)
      })
      const checkout = temp("observe-cache")
      gitIn(checkout, "init", "-q", "-b", "main")
      const write = (files: Record<string, string>) => {
        for (const [path, text] of Object.entries(files)) {
          Fs.mkdirSync(Path.dirname(Path.join(checkout, path)), { recursive: true })
          Fs.writeFileSync(Path.join(checkout, path), text)
        }
        gitIn(checkout, "add", ".")
        gitIn(checkout, "commit", "-q", "-m", "c")
        return gitIn(checkout, "rev-parse", "HEAD^{tree}").trim()
      }
      const first = write({
        "go.mod": "module example.com/app\n",
        "main.go": multibyte,
        "core/Cargo.toml": "[package]\nname = \"core\"\n",
        "package.json": JSON.stringify({ scripts: { test: "node --test" } }),
        "README.md": "# not read\n"
      })
      const second = write({ "go.mod": "module example.com/app\n\ngo 1.22\n" })
      const gitDir = Path.join(temp("observe-cache-state"), "git")
      yield* isolate(gitDir, checkout, "origin")
      const cache = makeBlobCache()
      const readWith = (tree: string) =>
        Effect.gen(function*() {
          spawned.length = 0
          const files = yield* readTree(gitDir, tree, cache).pipe(Effect.provideService(ChildProcessSpawner, counting))
          return { files, batches: spawned.filter((args) => args.includes("cat-file")).length, spawns: spawned.length }
        })
      const one = yield* readWith(first)
      // Four readable blobs, one batch: the listing and one `cat-file --batch`.
      expect(one).toMatchObject({ batches: 1, spawns: 2 })
      expect(one.files.get("main.go")).toBe(multibyte.trim())
      expect(one.files.get("core/Cargo.toml")).toBe("[package]\nname = \"core\"")
      expect(one.files.get("README.md")).toMatch(/^blob:[0-9a-f]{40}$/)
      // The next commit changed go.mod alone: only its new blob is read.
      const two = yield* readWith(second)
      expect(two).toMatchObject({ batches: 1, spawns: 2 })
      expect(two.files.get("go.mod")).toBe("module example.com/app\n\ngo 1.22")
      expect(two.files.get("main.go")).toBe(multibyte.trim())
      // Every blob of a tree read before is cached: only the listing runs.
      const again = yield* readWith(first)
      expect(again).toMatchObject({ batches: 0, spawns: 1 })
      expect(again.files).toEqual(one.files)
      // Without a session cache, a tree reads the same.
      expect(yield* readTree(gitDir, second)).toEqual(two.files)
    }).pipe(Effect.provide(NodeServices.layer)))

  it("evicts the least recently read text once the cache holds more than its limit", () => {
    const cache = makeBlobCache(10)
    cache.set("a", "aaaa")
    cache.set("b", "bbbb")
    expect(cache.get("a")).toBe("aaaa")
    cache.set("c", "cccc")
    expect([cache.get("a"), cache.get("b"), cache.get("c")]).toEqual(["aaaa", undefined, "cccc"])
    cache.set("a", "a")
    cache.set("d", "dddd")
    expect([cache.get("a"), cache.get("c"), cache.get("d")]).toEqual(["a", "cccc", "dddd"])
    cache.set("e", "e".repeat(11))
    expect([cache.get("a"), cache.get("c"), cache.get("d"), cache.get("e")]).toEqual([
      undefined,
      undefined,
      undefined,
      undefined
    ])
  })
})
