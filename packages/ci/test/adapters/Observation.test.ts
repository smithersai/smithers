import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Fs from "node:fs"
import * as Path from "node:path"
import { isolate } from "../../src/adapters/Git.ts"
import {
  type Check,
  checksOf,
  inspectionOf,
  inventoryOf,
  layer,
  makeLocalObservation,
  MAX_READ_BYTES,
  proposeFromBrief,
  readsText,
  readTree,
  unitId
} from "../../src/adapters/Observation.ts"
import { canonicalDigest, HOST_FEATURE_COUNT } from "../../src/chain/index.ts"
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
