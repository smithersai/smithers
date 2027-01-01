import { describe, expect, it } from "@effect/vitest"
import * as Result from "effect/Result"
import { inspectionOf } from "../../src/adapters/Observation.ts"
import { checksOf, isPosixShell, isRunnable, machineBlocker, MAX_MATRIX_CELLS } from "../../src/adapters/Workflows.ts"
import { canonicalDigest, freeze, makeGraph, needsOf, requiredOf } from "../../src/chain/index.ts"
import { lowerGraph } from "../../src/generate/Render.ts"

const at = (yaml: string, path = ".github/workflows/ci.yml") => new Map([[path, yaml]])
const only = (yaml: string) => {
  const checks = checksOf(at(yaml))
  expect(checks).toHaveLength(1)
  return checks[0]!
}

const release = `on:
  release:
    types: [published]
  push:
    tags: ["v*"]
jobs:
  publish:
    runs-on: ubuntu-latest
    permissions:
      contents: write
    steps:
      - uses: actions/checkout@v4
      - run: npm publish --access public
        env:
          NODE_AUTH_TOKEN: \${{ secrets.NPM_TOKEN }}
`

describe("workflow applicability (P03)", () => {
  it("proves a release or tag-only workflow inapplicable with a witness of its triggers, never running it", () => {
    const check = only(release)
    expect(check).toMatchObject({ job: "publish", condition: "no", blocker: null, run: "" })
    expect(check.conditionProof).toBe(canonicalDigest(["trigger", ".github/workflows/ci.yml", ["push", "release"]]))
    expect(isRunnable(check)).toBe(false)
    const inspection = inspectionOf(at(release), "linux-x64")
    expect(inspection.units).toEqual([])
    expect(inspection.declarations).toEqual([])
    // Proven inapplicable work is not required, and is not a disappearance.
    expect(requiredOf(freeze(inspection, []))).toEqual([])
    for (const on of ["schedule", "[workflow_dispatch]", "{ schedule: [{ cron: '0 0 * * *' }] }"]) {
      expect(only(`on: ${on}\njobs:\n  x:\n    runs-on: ubuntu-latest\n    steps:\n      - run: make\n`).condition)
        .toBe("no")
    }
  })

  it("runs a workflow that fires on a branch push or a pull request", () => {
    const branches =
      `on:\n  push:\n    branches: [main]\n    tags: ["v*"]\njobs:\n  x:\n    runs-on: ubuntu-latest\n    steps:\n      - run: make\n`
    expect(only(branches)).toMatchObject({ condition: "yes", event: "push", blocker: null })
    expect(only(`on: pull_request\njobs:\n  x:\n    runs-on: ubuntu-latest\n    steps:\n      - run: make\n`))
      .toMatchObject({ condition: "yes", event: "pull_request" })
  })

  it("resolves an if: only when it means the same for a push and a pull request", () => {
    const iffy = (condition: string) =>
      only(
        `on: [push, pull_request]\njobs:\n  x:\n    runs-on: ubuntu-latest\n    steps:\n      - run: make\n        if: ${condition}\n`
      )
    expect(iffy("always()").condition).toBe("yes")
    expect(iffy("success()").condition).toBe("yes")
    expect(iffy("github.event_name == 'release'")).toMatchObject({ condition: "no" })
    expect(iffy("github.event_name == 'release'").conditionProof).not.toBeNull()
    expect(iffy("false").condition).toBe("no")
    expect(iffy("github.event_name == 'push'").condition).toBe("unknown")
    expect(iffy("github.ref == 'refs/heads/main'").condition).toBe("unknown")
    expect(iffy("vars.ENABLED")).toMatchObject({ condition: "unknown" })
    expect(iffy("secrets.TOKEN != ''")).toMatchObject({ condition: "unknown", blocker: "secret:TOKEN" })
    // A number is neither text nor a boolean: nothing proves it either way.
    expect(iffy("7").condition).toBe("unknown")
    expect(
      only("on: push\njobs:\n  x:\n    runs-on: ubuntu-latest\n    steps:\n      - run: make\n        if: [1]\n")
        .condition
    )
      .toBe("unknown")
    // A matrix axis the cell lacks reads as empty, as a missing property does.
    expect(
      only("on: push\njobs:\n  x:\n    runs-on: ubuntu-latest\n    steps:\n      - run: make ${{ matrix.nope }}x\n").run
    )
      .toBe("make x")
    expect(machineBlocker("macos-latest", "macos-arm64")).toBeNull()
    expect(
      only(
        "on: push\njobs:\n  x:\n    runs-on: ubuntu-latest\n    strategy:\n      matrix: [1]\n    steps:\n      - run: make\n"
      ).blocker
    )
      .toBe("matrix")
    expect(only("on: push\njobs:\n  x:\n    runs-on: ${{ vars.R }}\n    steps:\n      - run: make\n")).toMatchObject({
      machine: "unknown",
      blocker: "expression"
    })
    // A job-level if applies to each of its steps.
    const job = only(
      `on: push\njobs:\n  x:\n    if: github.repository_owner == 'acme'\n    runs-on: ubuntu-latest\n    steps:\n      - run: make\n`
    )
    expect(job.condition).toBe("unknown")
    const inspection = inspectionOf(
      at(
        `on: push\njobs:\n  x:\n    if: github.actor == 'me'\n    runs-on: ubuntu-latest\n    steps:\n      - run: make\n`
      ),
      "linux-x64"
    )
    expect(needsOf(freeze(inspection, []))).toEqual(["unknown_condition:x"])
  })
})

describe("work a local run cannot stand for is blocked, never dropped (P02, P03, P27)", () => {
  it("blocks a publish step, a secret and write permissions", () => {
    const push = release.replace(/on:[\s\S]*?jobs:/, "on: push\njobs:")
    const check = only(push)
    expect(check.blocker).toBe("write_permissions,secret:NPM_TOKEN,publish_step")
    const inspection = inspectionOf(at(push), "linux-x64")
    expect(inspection.units).toEqual([])
    expect(inspection.workflows[0]).toMatchObject({ units: [], blocker: check.blocker })
    expect(needsOf(freeze(inspection, []))).toEqual([`blocker:publish:${check.blocker}`])
    for (const command of ["cargo publish", "docker push x", "terraform apply", "git push origin", "./deploy.sh"]) {
      expect(only(`on: push\njobs:\n  x:\n    runs-on: ubuntu-latest\n    steps:\n      - run: ${command}\n`).blocker)
        .toBe("publish_step")
    }
  })

  it("keeps a job of only actions, or of an unsupported action, as a blocker", () => {
    const e2e = `on: push
jobs:
  e2e:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: cypress-io/github-action@v6
  setup:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
  test:
    runs-on: ubuntu-latest
    steps:
      - run: npm test
`
    const checks = checksOf(at(e2e))
    expect(checks.map((check) => [check.job, check.blocker])).toEqual([
      ["e2e", "unsupported_action:cypress-io/github-action"],
      ["setup", "no_runnable_steps"],
      ["test", null]
    ])
    const obligations = freeze(inspectionOf(at(e2e), "linux-x64"), [])
    // A passing test job beside the blocked e2e job cannot make Q(C) provable.
    expect([...needsOf(obligations)].sort()).toEqual([
      "blocker:e2e:unsupported_action:cypress-io/github-action",
      "blocker:setup:no_runnable_steps"
    ])
    expect(only(`on: push\njobs:\n  x:\n    uses: ./.github/workflows/reusable.yml\n`).blocker)
      .toBe("reusable_workflow:./.github/workflows/reusable.yml")
  })

  it("blocks deployment environments, containers, other shells and expressions left for the runner", () => {
    const job = (extra: string, step = "      - run: make\n") =>
      only(`on: push\njobs:\n  x:\n    runs-on: ubuntu-latest\n${extra}    steps:\n${step}`).blocker
    expect(job("    environment: production\n")).toBe("deployment_environment")
    expect(job("    services:\n      db:\n        image: postgres\n")).toBe("container")
    expect(job("    container: node:20\n")).toBe("container")
    expect(job("    permissions: write-all\n")).toBe("write_permissions")
    expect(job("    permissions:\n      contents: read\n")).toBeNull()
    expect(job("", "      - run: Get-ChildItem\n        shell: pwsh\n")).toBe("shell:pwsh")
    expect(job("", "      - run: echo ${{ github.sha }}\n")).toBe("expression")
    expect(job("", "      - run: make\n        working-directory: ${{ env.DIR }}\n")).toBe("expression")
    expect(job("    env:\n      TOKEN: ${{ secrets.GH }}\n")).toBe("secret:GH")
    expect(
      only(
        `on: push\nenv:\n  T: \${{ secrets['A B'] }}\njobs:\n  x:\n    runs-on: ubuntu-latest\n    steps:\n      - run: make\n`
      )
        .blocker
    ).toBe("secret:A B")
  })

  it("expands a typed matrix, one obligation per cell, and blocks a matrix it cannot type", () => {
    const matrix = `on: push
jobs:
  x:
    runs-on: \${{ matrix.os }}
    strategy:
      matrix:
        os: [ubuntu-latest, macos-latest]
        node: [1, "1"]
    steps:
      - run: node\${{ matrix.node }} test
`
    const checks = checksOf(at(matrix))
    expect(checks.map((check) => [check.id, check.machine, check.run])).toEqual([
      [".github/workflows/ci.yml#x#0#0", "ubuntu-latest", "node1 test"],
      [".github/workflows/ci.yml#x#0#1", "macos-latest", "node1 test"],
      [".github/workflows/ci.yml#x#0#2", "ubuntu-latest", "node1 test"],
      [".github/workflows/ci.yml#x#0#3", "macos-latest", "node1 test"]
    ])
    // A number and a string cell are distinct typed cells.
    expect(new Set(checks.map((check) => check.matrix)).size).toBe(4)
    const linux = inspectionOf(at(matrix), "linux-x64")
    expect(linux.workflows.map((w) => w.blocker)).toEqual([null, "runs_on:macos-latest", null, "runs_on:macos-latest"])
    const unsupported = (body: string) =>
      only(
        `on: push\njobs:\n  x:\n    runs-on: ubuntu-latest\n    strategy:\n      matrix:\n${body}    steps:\n      - run: make\n`
      )
        .blocker
    expect(unsupported("        include:\n          - os: ${{ inputs.os }}\n")).toBe("matrix")
    expect(unsupported("        os: ${{ fromJSON(inputs.os) }}\n")).toBe("matrix")
    expect(unsupported("        os: [\"${{ inputs.os }}\"]\n")).toBe("matrix")
    const wide = Array.from({ length: 7 }, (_, axis) => `        a${axis}: [1, 2]\n`).join("")
    expect(2 ** 7).toBeGreaterThan(MAX_MATRIX_CELLS)
    expect(unsupported(wide)).toBe("matrix")
  })

  it("blocks a job whose runner is not this host's system", () => {
    expect(machineBlocker("ubuntu-latest", "linux-x64")).toBeNull()
    expect(machineBlocker("self-hosted,linux", "linux-arm64")).toBeNull()
    expect(machineBlocker("macos-14", "darwin-arm64")).toBeNull()
    expect(machineBlocker("local", "anything")).toBeNull()
    expect(machineBlocker("macos-latest", "linux-x64")).toBe("runs_on:macos-latest")
    expect(machineBlocker("windows-latest", "linux-x64")).toBe("runs_on:windows-latest")
    expect(machineBlocker("self-hosted", "linux-x64")).toBe("runs_on:self-hosted")
    expect(machineBlocker("ubuntu-latest,macos-latest", "linux-x64")).toBe("runs_on:ubuntu-latest,macos-latest")
    expect(machineBlocker("unknown", "linux")).toBe("runs_on:unknown")
  })

  it("surfaces malformed workflows and manifests as blockers", () => {
    expect(only("jobs: [unclosed").blocker).toBe("malformed_workflow")
    expect(only("name: no triggers\njobs:\n  x:\n    steps: []\n").blocker).toBe("malformed_workflow")
    expect(only("on: push\njobs: 3\n").blocker).toBe("malformed_workflow")
    expect(only("on: {}\njobs:\n  x: {}\n").blocker).toBe("malformed_workflow")
    expect(only("on: push\njobs:\n  x: 7\n").blocker).toBe("malformed_job")
    expect(checksOf(at("{", "pkg/package.json"))).toMatchObject([{ cwd: "pkg", blocker: "malformed_manifest" }])
  })

  it("names repeated steps apart so no obligation shadows another", () => {
    const twice =
      `on: push\njobs:\n  x:\n    runs-on: ubuntu-latest\n    steps:\n      - name: Test\n        run: a\n      - name: Test\n        run: b\n`
    const checks = checksOf(at(twice))
    expect(checks.map((check) => check.step)).toEqual(["Test (1)", "Test (2)"])
    expect(freeze(inspectionOf(at(twice), "linux-x64"), [])).toHaveLength(2)
  })
})

describe("every emitted unit lowers (P02)", () => {
  it("lowers a multi-package repository whose root workflow runs from the checkout's root", () => {
    const tree = new Map([
      [
        ".github/workflows/ci.yml",
        "on: push\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: cargo test --workspace\n"
      ],
      ["Cargo.toml", "[workspace]\nmembers = [\"crates/a\", \"crates/b\"]\n"],
      ["crates/a/Cargo.toml", "[package]\nname = \"a\"\n"],
      ["crates/b/Cargo.toml", "[package]\nname = \"b\"\n"],
      ["tools/go.mod", "module tools\n"]
    ])
    const inspection = inspectionOf(tree, "linux-x64")
    const declared = new Set(inspection.declarations.map(([unit]) => unit))
    expect(inspection.units.length).toBeGreaterThan(0)
    expect(inspection.units.every((unit) => declared.has(unit.id))).toBe(true)
    expect(inspection.units.every((unit) => unit.deps.every((dep) => declared.has(dep)))).toBe(true)
    const obligations = freeze(inspection, [])
    expect(needsOf(obligations)).toEqual([])
    const graph = makeGraph(inspection, obligations, "rules")
    const lowered = lowerGraph(graph, { hostStateDir: "/state", tenant: "acme", repo: "mono" })
    expect(Result.isSuccess(lowered)).toBe(true)
  })
})

describe("setup actions keep the toolchain they establish (Astra 1)", () => {
  const nodeMatrix = `on: push
jobs:
  test:
    runs-on: ubuntu-latest
    strategy:
      matrix:
        node-version: [22, 24]
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: \${{ matrix.node-version }}
      - run: node selftest.js
`

  it("blocks each leg of a two-Node-version matrix with its own version, never lowering both to the host node", () => {
    const checks = checksOf(at(nodeMatrix))
    expect(checks.map((check) => [check.run, check.toolchains, check.blocker])).toEqual([
      [
        "node selftest.js",
        ["actions/setup-node:node-version=22"],
        "setup_toolchain_required:actions/setup-node:node-version=22"
      ],
      [
        "node selftest.js",
        ["actions/setup-node:node-version=24"],
        "setup_toolchain_required:actions/setup-node:node-version=24"
      ]
    ])
    expect(checks.some(isRunnable)).toBe(false)
    const inspection = inspectionOf(at(nodeMatrix), "linux-x64")
    expect(inspection.units).toEqual([])
    expect(inspection.declarations).toEqual([])
    expect(inspection.workflows.map((w) => [w.units, w.blocker])).toEqual([
      [[], "setup_toolchain_required:actions/setup-node:node-version=22"],
      [[], "setup_toolchain_required:actions/setup-node:node-version=24"]
    ])
    expect([...needsOf(freeze(inspection, []))].sort()).toEqual([
      "blocker:test:setup_toolchain_required:actions/setup-node:node-version=22",
      "blocker:test:setup_toolchain_required:actions/setup-node:node-version=24"
    ])
  })

  it("is the trap it closes: without setup-node the same legs lower to the host node", () => {
    const bare = nodeMatrix.replace(/      - uses: actions\/setup-node[\s\S]*?version \}\}\n/, "")
    const checks = checksOf(at(bare))
    expect(checks.map((check) => [check.toolchains, check.blocker])).toEqual([[[], null], [[], null]])
    // Both legs lower to the identical host command: the parity the setup blocker refuses to claim.
    expect(inspectionOf(at(bare), "linux-x64").declarations.map(([, command]) => command)).toEqual([
      "(cd '.' && node selftest.js)",
      "(cd '.' && node selftest.js)"
    ])
  })

  const setup = (step: string): ReturnType<typeof only> =>
    only(`on: push\njobs:\n  x:\n    runs-on: ubuntu-latest\n    steps:\n${step}      - run: make\n`)

  it("records a setup action that asks for no version as the runner's default tool", () => {
    expect(setup("      - uses: actions/setup-node@v4\n        with:\n          cache: npm\n")).toMatchObject({
      toolchains: ["actions/setup-node"],
      blocker: null
    })
    expect(setup("      - uses: dtolnay/rust-toolchain@v1\n")).toMatchObject({
      toolchains: ["dtolnay/rust-toolchain"],
      blocker: null
    })
    expect(setup("      - uses: actions/checkout@v4\n        with:\n          submodules: false\n")).toMatchObject({
      toolchains: [],
      blocker: null
    })
    expect(setup("      - uses: actions/cache\n        with:\n          path: ~/.npm\n")).toMatchObject({
      toolchains: [],
      blocker: null
    })
    // A setup step proven skipped establishes nothing.
    expect(setup("      - uses: actions/setup-go@v5\n        if: false\n        with:\n          go-version: '1.22'\n"))
      .toMatchObject({ toolchains: [], blocker: null })
  })

  it("blocks every requested runtime, version file, toolchain ref and checkout of other content", () => {
    const blocker = (step: string) => setup(step).blocker
    expect(blocker("      - uses: actions/setup-node@v4\n        with:\n          node-version: 20\n")).toBe(
      "setup_toolchain_required:actions/setup-node:node-version=20"
    )
    expect(blocker("      - uses: actions/setup-node@v4\n        with:\n          node-version-file: .nvmrc\n")).toBe(
      "setup_toolchain_required:actions/setup-node:node-version-file=.nvmrc"
    )
    expect(blocker("      - uses: actions/setup-python@v5\n        with:\n          python-version: '3.12'\n")).toBe(
      "setup_toolchain_required:actions/setup-python:python-version=3.12"
    )
    expect(
      blocker(
        "      - uses: actions/setup-java@v4\n        with:\n          distribution: temurin\n          java-version: 21\n"
      )
    ).toBe(
      "setup_toolchain_required:actions/setup-java:distribution=temurin,setup_toolchain_required:actions/setup-java:java-version=21"
    )
    expect(blocker("      - uses: dtolnay/rust-toolchain@stable\n")).toBe(
      "setup_toolchain_required:dtolnay/rust-toolchain:toolchain=stable"
    )
    expect(blocker("      - uses: dtolnay/rust-toolchain@master\n        with:\n          toolchain: 1.79\n")).toBe(
      "setup_toolchain_required:dtolnay/rust-toolchain:toolchain=1.79"
    )
    expect(blocker("      - uses: oven-sh/setup-bun@v2\n        with:\n          bun-version: 1.1.0\n")).toBe(
      "setup_toolchain_required:oven-sh/setup-bun:bun-version=1.1.0"
    )
    expect(blocker("      - uses: pnpm/action-setup@v4\n        with:\n          version: 9\n")).toBe(
      "setup_toolchain_required:pnpm/action-setup:version=9"
    )
    expect(blocker("      - uses: actions/setup-python@v5\n        with:\n          python-version: [3.11]\n")).toBe(
      "unsupported_setup:actions/setup-python:python-version"
    )
    expect(blocker("      - uses: actions/setup-node@v4\n        with:\n          node-version: \${{ secrets.V }}\n"))
      .toBe("secret:V")
    expect(blocker("      - uses: actions/setup-node@v4\n        with:\n          node-version: \${{ env.V }}\n"))
      .toBe("expression")
    expect(blocker("      - uses: actions/checkout@v4\n        with:\n          repository: acme/other\n")).toBe(
      "unsupported_setup:actions/checkout:repository"
    )
    // A job whose only steps are setup keeps its requested toolchain beside `no_runnable_steps`.
    expect(
      only(
        "on: push\njobs:\n  x:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/setup-go@v5\n        with:\n          go-version: '1.22'\n"
      ).blocker
    ).toBe("no_runnable_steps,setup_toolchain_required:actions/setup-go:go-version=1.22")
  })
})

describe("a two-OS matrix lowers only this host's leg (Gemini note 1)", () => {
  const osMatrix = `on: push
jobs:
  test:
    runs-on: \${{ matrix.os }}
    strategy:
      matrix:
        os: [ubuntu-latest, windows-latest]
    steps:
      - run: ./test-\${{ matrix.os }}.sh
`

  it("never concatenates a blocked leg's command into a declaration", () => {
    const linux = inspectionOf(at(osMatrix), "linux-x64")
    expect(linux.workflows.map((w) => w.blocker)).toEqual([null, "runs_on:windows-latest"])
    expect(linux.declarations.map(([, command]) => command)).toEqual(["(cd '.' && ./test-ubuntu-latest.sh)"])
    const mac = inspectionOf(at(osMatrix), "darwin-arm64")
    expect(mac.workflows.map((w) => w.blocker)).toEqual(["runs_on:ubuntu-latest", "runs_on:windows-latest"])
    expect(mac.units).toEqual([])
    expect(mac.declarations).toEqual([])
  })
})

describe("job needs: are kept as edges and block what they cannot satisfy", () => {
  const needing = (upstream: string, needs = "build") =>
    at(`on: push
jobs:
  build:
${upstream}  test:
    runs-on: ubuntu-latest
    needs: ${needs}
    steps:
      - run: make test
`)
  const blockerOfJob = (tree: ReadonlyMap<string, string>, job: string, platform = "linux-x64") =>
    inspectionOf(tree, platform).workflows.find((w) => w.origin.job === job)!

  it("records who requires each job and runs a dependent whose needs are satisfied", () => {
    const tree = needing("    runs-on: ubuntu-latest\n    steps:\n      - run: make\n", "[build]")
    expect(checksOf(tree).map((check) => [check.job, check.needs])).toEqual([["build", []], ["test", ["build"]]])
    const inspection = inspectionOf(tree, "linux-x64")
    expect(inspection.workflows.map((w) => [w.origin.job, w.origin.requiredBy, w.blocker])).toEqual([
      ["build", [".github/workflows/ci.yml#test"], null],
      ["test", [], null]
    ])
  })

  it("blocks a dependent whose needed job is blocked, on another system, conditional, missing or cyclic", () => {
    const unsupported = needing("    runs-on: ubuntu-latest\n    steps:\n      - uses: cypress-io/github-action@v6\n")
    expect(blockerOfJob(unsupported, "test")).toMatchObject({ units: [], blocker: "needs_blocked:build" })
    expect(inspectionOf(unsupported, "linux-x64").declarations).toEqual([])
    const windows = needing("    runs-on: windows-latest\n    steps:\n      - run: make\n")
    expect(blockerOfJob(windows, "test").blocker).toBe("needs_blocked:build")
    expect(blockerOfJob(windows, "test", "darwin-arm64").blocker).toBe("runs_on:ubuntu-latest,needs_blocked:build")
    expect(blockerOfJob(windows, "test", "win32-x64").blocker).toBe("runs_on:ubuntu-latest")
    const conditional = needing(
      "    if: github.actor == 'me'\n    runs-on: ubuntu-latest\n    steps:\n      - run: make\n"
    )
    expect(blockerOfJob(conditional, "test").blocker).toBe("needs_blocked:build")
    const missing = needing("    runs-on: ubuntu-latest\n    steps:\n      - run: make\n", "[build, nope]")
    expect(blockerOfJob(missing, "test").blocker).toBe("needs_missing:nope")
    const malformed = needing("    runs-on: ubuntu-latest\n    steps:\n      - run: make\n", "{ a: 1 }")
    expect(blockerOfJob(malformed, "test")).toMatchObject({ blocker: "malformed_needs", origin: { requiredBy: [] } })
    // A reusable or untyped-matrix job keeps its edges, so the job it needs still names it.
    const reusable = at(
      "on: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: make\n  call:\n    needs: build\n    uses: ./.github/workflows/r.yml\n  wide:\n    needs: [build]\n    runs-on: ubuntu-latest\n    strategy:\n      matrix:\n        include: ${{ fromJSON(needs.build.outputs.m) }}\n    steps:\n      - run: make\n"
    )
    expect(checksOf(reusable).map((check) => [check.job, check.needs, check.blocker])).toEqual([
      ["build", [], null],
      ["call", ["build"], "reusable_workflow:./.github/workflows/r.yml"],
      ["wide", ["build"], "matrix"]
    ])
    expect(blockerOfJob(reusable, "build").origin.requiredBy).toEqual([
      ".github/workflows/ci.yml#call",
      ".github/workflows/ci.yml#wide"
    ])
    const cycle = needing("    needs: test\n    runs-on: ubuntu-latest\n    steps:\n      - run: make\n")
    expect(inspectionOf(cycle, "linux-x64").workflows.map((w) => w.blocker)).toEqual(["needs_cycle", "needs_cycle"])
  })

  it("blocks transitively through a chain of needs", () => {
    const chain = at(`on: push
jobs:
  a:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: make
  b:
    runs-on: ubuntu-latest
    needs: a
    steps:
      - run: make b
  c:
    runs-on: ubuntu-latest
    needs: [b]
    steps:
      - run: make c
`)
    expect(inspectionOf(chain, "linux-x64").workflows.map((w) => [w.origin.job, w.blocker])).toEqual([
      ["a", "setup_toolchain_required:actions/setup-node:node-version=22"],
      ["b", "needs_blocked:a"],
      ["c", "needs_blocked:b"]
    ])
    expect(inspectionOf(chain, "linux-x64").declarations).toEqual([])
  })
})

describe("proven inapplicable work never blocks a push or a pull request (UR-02)", () => {
  const ci = `on: push
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: npm test
      - name: Publish
        if: false
        run: npm publish
        env:
          NODE_AUTH_TOKEN: \${{ secrets.NPM_TOKEN }}
`
  const releasing = `on:
  release:
    types: [published]
permissions: write-all
jobs:
  publish:
    runs-on: ubuntu-latest
    steps:
      - run: npm publish
        env:
          NODE_AUTH_TOKEN: \${{ secrets.NPM_TOKEN }}
`
  const repo = new Map([[".github/workflows/ci.yml", ci], [".github/workflows/release.yml", releasing]])

  it("keeps a release workflow and an if: false publish step proven inapplicable, with no blocker", () => {
    const checks = checksOf(repo)
    expect(checks.map((check) => [check.id, check.condition, check.blocker])).toEqual([
      [".github/workflows/ci.yml#test#1", "yes", null],
      [".github/workflows/ci.yml#test#2", "no", null],
      [".github/workflows/release.yml#publish#trigger", "no", null]
    ])
    const inspection = inspectionOf(repo, "linux-x64")
    expect(inspection.workflows.map((w) => w.blocker)).toEqual([null, null, null])
    expect(inspection.declarations.map(([, command]) => command)).toEqual(["(cd '.' && npm test)"])
    const obligations = freeze(inspection, [])
    expect(needsOf(obligations)).toEqual([])
    expect(requiredOf(obligations)).toHaveLength(1)
  })

  const gated = (dependent: string) =>
    at(`on: [push, pull_request]
jobs:
  release:
    if: github.event_name == 'release'
    runs-on: ubuntu-latest
    permissions: write-all
    environment: production
    steps:
      - run: npm publish
  notify:
    needs: release
    runs-on: ubuntu-latest
${dependent}    steps:
      - run: ./notify.sh \${{ secrets.HOOK }}
  test:
    runs-on: ubuntu-latest
    steps:
      - run: npm test
`)

  it("proves a job inapplicable when its if: is no, and skips a job that needs it unless a status function runs it", () => {
    const skipped = checksOf(gated(""))
    expect(skipped.map((check) => [check.job, check.condition, check.blocker])).toEqual([
      ["notify", "no", null],
      ["release", "no", null],
      ["test", "yes", null]
    ])
    expect(skipped.find((check) => check.job === "notify")!.conditionProof).not.toBeNull()
    const inspection = inspectionOf(gated(""), "linux-x64")
    expect(inspection.workflows.map((w) => w.blocker)).toEqual([null, null, null])
    expect(needsOf(freeze(inspection, []))).toEqual([])
    // `always()` runs the dependent after the skipped release: its own blockers decide, not the skipped job.
    const always = inspectionOf(gated("    if: always()\n"), "linux-x64")
    expect(always.workflows.map((w) => [w.origin.job, w.condition, w.blocker])).toEqual([
      ["notify", "yes", "secret:HOOK"],
      ["release", "no", null],
      ["test", "yes", null]
    ])
    // `success()` still needs the skipped job to have succeeded.
    expect(checksOf(gated("    if: success()\n"))[0]).toMatchObject({ job: "notify", condition: "no" })
  })

  it("skips transitively and keeps a dependent of a job with only skipped publish steps runnable", () => {
    const chain = at(`on: push
jobs:
  a:
    if: false
    runs-on: ubuntu-latest
    steps:
      - run: make
  b:
    needs: a
    runs-on: ubuntu-latest
    steps:
      - run: make b
  c:
    needs: [b]
    runs-on: ubuntu-latest
    steps:
      - run: make c
  d:
    needs: [c]
    if: \${{ !cancelled() }}
    runs-on: ubuntu-latest
    steps:
      - run: make d
`)
    expect(checksOf(chain).map((check) => [check.job, check.condition])).toEqual([
      ["a", "no"],
      ["b", "no"],
      ["c", "no"],
      ["d", "yes"]
    ])
    expect(inspectionOf(chain, "linux-x64").workflows.map((w) => w.blocker)).toEqual([null, null, null, null])
    const partly = at(`on: push
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - run: make
      - if: false
        run: npm publish
  test:
    needs: build
    runs-on: ubuntu-latest
    steps:
      - run: make test
`)
    expect(inspectionOf(partly, "linux-x64").workflows.map((w) => [w.origin.job, w.condition, w.blocker])).toEqual([
      ["build", "yes", null],
      ["build", "no", null],
      ["test", "yes", null]
    ])
  })

  it("proves a reusable, untyped-matrix or empty job inapplicable when its if: is no", () => {
    const jobs = checksOf(at(`on: push
jobs:
  call:
    if: false
    uses: acme/shared/.github/workflows/release.yml@v1
    secrets: inherit
  wide:
    if: false
    runs-on: ubuntu-latest
    strategy:
      matrix:
        include: \${{ fromJSON(inputs.m) }}
    steps:
      - run: make
  setup:
    if: false
    runs-on: ubuntu-latest
    steps:
      - uses: actions/setup-node@v4
        with:
          node-version: 22
`))
    expect(jobs.map((check) => [check.job, check.condition, check.blocker])).toEqual([
      ["call", "no", null],
      ["setup", "no", null],
      ["wide", "no", null]
    ])
    // The same jobs with an if: the run decides stay blocked.
    expect(only("on: push\njobs:\n  call:\n    if: github.actor == 'me'\n    uses: a/b/.github/workflows/c.yml@v1\n"))
      .toMatchObject({ condition: "unknown", blocker: "reusable_workflow:a/b/.github/workflows/c.yml@v1" })
  })
})

describe("the host's own tools stand for a setup action's version request they satisfy (UR-03)", () => {
  const host = { node: "24.22.2", pnpm: "11.25.0", go: "1.26.0", python: "3.11.2", rust: "1.83.0" }
  const setupNode = (version: string, tree: ReadonlyArray<readonly [string, string]> = [], tools = host) =>
    checksOf(
      new Map([
        [
          ".github/workflows/ci.yml",
          `on: push\njobs:\n  x:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/setup-node@v4\n        with:\n          ${version}\n      - run: node test.js\n`
        ],
        ...tree
      ]),
      tools
    )[0]!

  it("lifts a request a Node 24 host satisfies and keeps the toolchain it establishes", () => {
    for (const version of ["node-version: 24", "node-version: 24.x", "node-version: '>=20'", "node-version: lts/*"]) {
      expect(setupNode(version)).toMatchObject({ blocker: null })
    }
    expect(setupNode("node-version-file: .nvmrc", [[".nvmrc", "24\n"]])).toMatchObject({
      blocker: null,
      toolchains: ["actions/setup-node:node-version-file=.nvmrc"]
    })
    expect(
      setupNode("node-version-file: package.json", [["package.json", JSON.stringify({ engines: { node: "^24" } })]])
    )
      .toMatchObject({ blocker: null })
  })

  it("still blocks a version the host does not satisfy, a tool it lacks, and every request without host tools", () => {
    expect(setupNode("node-version: 22").blocker).toBe("setup_toolchain_required:actions/setup-node:node-version=22")
    expect(setupNode("node-version-file: .nvmrc", [[".nvmrc", "22\n"]]).blocker).toBe(
      "setup_toolchain_required:actions/setup-node:node-version-file=.nvmrc"
    )
    expect(setupNode("node-version-file: .nvmrc").blocker).toBe(
      "setup_toolchain_required:actions/setup-node:node-version-file=.nvmrc"
    )
    expect(setupNode("node-version: 24", [], {} as typeof host).blocker).toBe(
      "setup_toolchain_required:actions/setup-node:node-version=24"
    )
    const java = checksOf(
      at(
        "on: push\njobs:\n  x:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/setup-java@v4\n        with:\n          distribution: temurin\n          java-version: 21\n      - run: mvn test\n"
      ),
      host
    )[0]!
    expect(java.blocker).toBe(
      "setup_toolchain_required:actions/setup-java:distribution=temurin,setup_toolchain_required:actions/setup-java:java-version=21"
    )
  })

  const nodeMatrix = `on: push
jobs:
  test:
    runs-on: ubuntu-latest
    strategy:
      matrix:
        node-version: [22, 24]
    steps:
      - uses: actions/setup-node@v4
        with:
          node-version: \${{ matrix.node-version }}
      - run: node selftest.js
`

  it("runs only the leg of a [22, 24] matrix a Node 24 host satisfies, and binds the host version it stands on", () => {
    const checks = checksOf(at(nodeMatrix), host)
    expect(checks.map((check) => check.blocker)).toEqual([
      "setup_toolchain_required:actions/setup-node:node-version=22",
      null
    ])
    const inspection = inspectionOf(at(nodeMatrix), "linux-x64", host)
    expect(inspection.declarations.map(([, command]) => command)).toEqual(["(cd '.' && node selftest.js)"])
    expect(needsOf(freeze(inspection, []))).toEqual([
      "blocker:test:setup_toolchain_required:actions/setup-node:node-version=22"
    ])
    expect(inspection.env).toBe(canonicalDigest(["env", "isolated", ["node=24.22.2"]]))
    // Without host tools both legs block, and the environment binds nothing.
    expect(inspectionOf(at(nodeMatrix), "linux-x64").env).toBe(canonicalDigest(["env", "isolated"]))
    expect(inspectionOf(at(nodeMatrix), "linux-x64", {}).env).toBe(canonicalDigest(["env", "isolated"]))
  })

  it("lifts a Go version file, a Rust stable ref and a pnpm version the host satisfies", () => {
    const tree = (steps: string) =>
      new Map([
        [
          ".github/workflows/ci.yml",
          `on: push\njobs:\n  x:\n    runs-on: ubuntu-latest\n    steps:\n${steps}      - run: make\n`
        ],
        ["go.mod", "module m\n\ngo 1.26\n"]
      ])
    const blocker = (steps: string) => checksOf(tree(steps), host)[0]!.blocker
    expect(blocker("      - uses: actions/setup-go@v5\n        with:\n          go-version-file: go.mod\n")).toBeNull()
    expect(blocker("      - uses: dtolnay/rust-toolchain@stable\n")).toBeNull()
    // An empty version asks for the runner's default tool.
    expect(checksOf(tree("      - uses: actions/setup-go@v5\n        with:\n          go-version: ''\n"), host)[0])
      .toMatchObject({ toolchains: ["actions/setup-go"], blocker: null })
    expect(blocker("      - uses: dtolnay/rust-toolchain@nightly\n")).toBe(
      "setup_toolchain_required:dtolnay/rust-toolchain:toolchain=nightly"
    )
    expect(blocker("      - uses: pnpm/action-setup@v4\n        with:\n          version: 11\n")).toBeNull()
    expect(blocker("      - uses: actions/setup-python@v5\n        with:\n          python-version: '3.12'\n")).toBe(
      "setup_toolchain_required:actions/setup-python:python-version=3.12"
    )
    expect(
      blocker(
        "      - uses: actions/setup-node@v4\n        with:\n          node-version: 24\n          architecture: x64\n"
      )
    ).toBe("setup_toolchain_required:actions/setup-node:architecture=x64")
  })
})

describe("cache saves and artifact downloads only prepare the runner (UR-05)", () => {
  it("records no toolchain and no blocker for them, and still blocks an unknown uploader", () => {
    const prepared = (uses: string) =>
      checksOf(
        at(
          `on: push\njobs:\n  x:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: ${uses}\n        with:\n          path: dist\n      - run: make\n`
        )
      )[0]
    expect(prepared("actions/cache/save@v4")).toMatchObject({ toolchains: [], blocker: null })
    expect(prepared("actions/download-artifact@v4")).toMatchObject({ toolchains: [], blocker: null })
    expect(prepared("codecov/codecov-action@v4")).toMatchObject({
      blocker: "unsupported_action:codecov/codecov-action"
    })
  })
})

describe("a literal matrix expands its include and exclude entries as GitHub does (UR-10)", () => {
  const expand = (body: string, run = "echo ${{ matrix.os }}-${{ matrix.node }}") =>
    checksOf(
      at(
        `on: push\njobs:\n  x:\n    runs-on: ubuntu-latest\n    strategy:\n      matrix:\n${body}    steps:\n      - run: ${run}\n`
      )
    )

  it("makes each include entry a cell of its own when the matrix has no axes", () => {
    const checks = expand(
      "        include:\n          - { os: linux, node: 20 }\n          - { os: linux, node: 22 }\n"
    )
    expect(checks.map((check) => [check.id, check.run, check.blocker])).toEqual([
      [".github/workflows/ci.yml#x#0#0", "echo linux-20", null],
      [".github/workflows/ci.yml#x#0#1", "echo linux-22", null]
    ])
    expect(checks.map((check) => check.matrix)).toEqual([
      canonicalDigest(["matrix", { os: "linux", node: 20 }]),
      canonicalDigest(["matrix", { os: "linux", node: 22 }])
    ])
  })

  it("removes every cell an exclude entry matches on all of its keys", () => {
    const checks = expand(
      "        os: [a, b]\n        node: [1, 2]\n        exclude:\n          - { os: b, node: 2 }\n          - { node: \"1\" }\n"
    )
    // `"1"` is a string and matches no numeric cell: only `b-2` leaves.
    expect(checks.map((check) => check.run)).toEqual(["echo a-1", "echo b-1", "echo a-2"])
    expect(expand("        os: [a, b]\n        exclude:\n          - { os: a }\n").map((check) => check.run))
      .toEqual(["echo b-"])
  })

  it("merges an include entry into every cell it agrees with and adds one that agrees with none", () => {
    // The example GitHub documents: https://docs.github.com/en/actions/using-jobs/using-a-matrix-for-your-jobs
    const checks = expand(
      [
        "        fruit: [apple, pear]",
        "        animal: [cat, dog]",
        "        include:",
        "          - color: green",
        "          - color: pink",
        "            animal: cat",
        "          - fruit: apple",
        "            shape: circle",
        "          - fruit: banana",
        "          - fruit: banana",
        "            animal: cat",
        ""
      ].join("\n"),
      "echo ${{ matrix.fruit }}/${{ matrix.animal }}/${{ matrix.color }}/${{ matrix.shape }}"
    )
    expect(checks.map((check) => check.run)).toEqual([
      "echo apple/cat/pink/circle",
      "echo pear/cat/pink/",
      "echo apple/dog/green/circle",
      "echo pear/dog/green/",
      "echo banana///",
      "echo banana/cat//"
    ])
    expect(checks.every((check) => check.blocker === null)).toBe(true)
  })

  it("blocks a matrix whose include or exclude is not literal, names no axis, or expands too wide", () => {
    const blocker = (body: string) => [...new Set(expand(body).map((check) => check.blocker))]
    expect(blocker("        os: [a]\n        include:\n          - { os: a, node: \"${{ inputs.node }}\" }\n"))
      .toEqual(["matrix"])
    expect(blocker("        os: [a]\n        include: ${{ fromJSON(inputs.more) }}\n")).toEqual(["matrix"])
    expect(blocker("        os: [a]\n        include:\n          - { os: a, node: { major: 20 } }\n")).toEqual([
      "matrix"
    ])
    expect(blocker("        os: [a]\n        include:\n          - a\n")).toEqual(["matrix"])
    expect(blocker("        os: [a]\n        exclude:\n          - { node: 20 }\n")).toEqual(["matrix"])
    expect(blocker("        os: [a]\n        exclude:\n          - { os: a }\n")).toEqual(["matrix"])
    const many = Array.from({ length: MAX_MATRIX_CELLS + 1 }, (_, n) => `          - { n: ${n} }\n`).join("")
    expect(blocker(`        include:\n${many}`)).toEqual(["matrix"])
    // A product wider than the limit that its exclude entries narrow to within it is kept.
    const axes = "        a: [1, 2, 3, 4, 5, 6, 7, 8, 9]\n        b: [1, 2, 3, 4, 5, 6, 7, 8]\n"
    expect(blocker(`${axes}        exclude:\n          - { a: 9 }\n`)).toEqual([null])
    expect(expand(`${axes}        exclude:\n          - { a: 9 }\n`)).toHaveLength(64)
    expect(blocker("        include: []\n")).toEqual([null])
  })
})

describe("a step's bash or sh shell may carry the options GitHub's own templates use (UR-12)", () => {
  const shellBlocker = (shell: string, where: "step" | "defaults" = "step") =>
    only(
      where === "step"
        ? `on: push\njobs:\n  x:\n    runs-on: ubuntu-latest\n    steps:\n      - run: make\n        shell: ${shell}\n`
        : `on: push\njobs:\n  x:\n    runs-on: ubuntu-latest\n    defaults:\n      run:\n        shell: ${shell}\n    steps:\n      - run: make\n`
    ).blocker

  it("accepts bash and sh with -e, -u, -x, -o pipefail, --noprofile and --norc", () => {
    for (
      const shell of [
        "bash",
        "sh",
        "bash {0}",
        "bash -e {0}",
        "bash -eo pipefail {0}",
        "bash --noprofile --norc -eo pipefail {0}",
        "bash -o pipefail -eux {0}",
        "sh -e {0}",
        "sh -eu {0}"
      ]
    ) {
      expect(isPosixShell(shell)).toBe(true)
      expect(shellBlocker(shell)).toBeNull()
    }
    expect(shellBlocker("bash -eo pipefail {0}", "defaults")).toBeNull()
  })

  it("keeps PowerShell, cmd, Python, a shell named by path and any other option blocked", () => {
    for (
      const shell of [
        "pwsh",
        "powershell",
        "cmd",
        "python",
        "zsh {0}",
        "/bin/bash {0}",
        "bash -c {0}",
        "bash -e",
        "bash - {0}",
        "bash -o {0}",
        "bash -o errexit {0}",
        "bash -eo {0}",
        "bash {0} -e",
        "sh --norc {0}",
        "bash -e {0} {0}"
      ]
    ) {
      expect(isPosixShell(shell)).toBe(false)
    }
    expect(shellBlocker("pwsh")).toBe("shell:pwsh")
    expect(shellBlocker("D:\\cygwin\\bin\\bash.exe '{0}'")).toBe("shell:D:\\cygwin\\bin\\bash.exe '{0}'")
    expect(shellBlocker("pwsh", "defaults")).toBe("shell:pwsh")
  })
})

describe("a repository with no push or pull request workflow is tested as its root manifest says (UR-11)", () => {
  const manifests = {
    "Cargo.toml": "[package]\nname = \"core\"\n",
    "build.zig": "const std = @import(\"std\");\n",
    "go.mod": "module example.com/app\n",
    "pyproject.toml": "[project]\nname = \"p\"\n[tool.pytest.ini_options]\n"
  }
  const implied = (files: Record<string, string>, hostTools?: Record<string, string>) =>
    checksOf(new Map(Object.entries(files)), hostTools).map((check) => [check.id, check.cwd, check.run, check.blocker])

  it("implies go test, cargo test, zig build test and pytest from the root manifests, in path order", () => {
    expect(implied({ ...manifests, "docs/package.json": JSON.stringify({ scripts: { test: "vitest" } }) })).toEqual([
      ["Cargo.toml#test", ".", "cargo test", null],
      ["build.zig#test", ".", "zig build test", null],
      ["docs/package.json#test", "docs", "vitest", null],
      ["go.mod#test", ".", "go test ./...", null],
      ["pyproject.toml#test", ".", "pytest", null]
    ])
    const check = checksOf(new Map([["go.mod", manifests["go.mod"]]]))[0]!
    expect(check).toMatchObject({ source: "go.mod", job: "test", step: "test", machine: "local", condition: "yes" })
    expect(isRunnable(check)).toBe(true)
    const inspection = inspectionOf(new Map([["go.mod", manifests["go.mod"]]]), "linux-x64")
    expect(inspection.declarations).toEqual([["go-workspace_", "(cd '.' && go test ./...)"]])
  })

  it("blocks a command whose tool the host lacks, naming the command", () => {
    expect(implied(manifests, { node: "22.0.0" }).map(([id, , , blocker]) => [id, blocker])).toEqual([
      ["Cargo.toml#test", "missing_tool:cargo"],
      ["build.zig#test", "missing_tool:zig"],
      ["go.mod#test", "missing_tool:go"],
      ["pyproject.toml#test", "missing_tool:pytest"]
    ])
    const tools = { go: "1.22.0", rust: "1.80.0", zig: "0.13.0", python: "3.12.0" }
    expect(implied(manifests, tools).every(([, , , blocker]) => blocker === null)).toBe(true)
  })

  it("implies pytest only where pyproject.toml names it or a tests directory exists", () => {
    const plain = { "pyproject.toml": "[project]\nname = \"p\"\n" }
    expect(implied(plain)).toEqual([])
    expect(implied({ ...plain, "tests/test_app.py": "blob:abc" })).toEqual([[
      "pyproject.toml#test",
      ".",
      "pytest",
      null
    ]])
    expect(implied({ ...plain, "src/tests/test_app.py": "blob:abc" })).toEqual([])
  })

  it("stands in for a workflow proven not to run, never beside one that may run, even blocked", () => {
    expect(implied({ "go.mod": manifests["go.mod"], ".github/workflows/release.yml": release })).toEqual([
      [".github/workflows/release.yml#publish#trigger", ".", "", null],
      ["go.mod#test", ".", "go test ./...", null]
    ])
    const blocked =
      "on: push\njobs:\n  x:\n    runs-on: ubuntu-latest\n    env:\n      T: ${{ secrets.T }}\n    steps:\n      - run: go test ./...\n"
    expect(implied({ "go.mod": manifests["go.mod"], ".github/workflows/ci.yml": blocked })).toEqual([
      [".github/workflows/ci.yml#x#0", ".", "go test ./...", "secret:T"]
    ])
    expect(implied({ "go.mod": manifests["go.mod"], ".github/workflows/ci.yml": "jobs: [unclosed" })).toEqual([
      [".github/workflows/ci.yml#parse", ".", "", "malformed_workflow"]
    ])
  })

  it("defers to a root package.json test and ignores manifests below the root", () => {
    expect(implied({ ...manifests, "package.json": JSON.stringify({ scripts: { test: "node --test" } }) })).toEqual([
      ["package.json#test", ".", "node --test", null]
    ])
    const placeholder = JSON.stringify({ scripts: { test: "echo \"Error: no test specified\" && exit 1" } })
    expect(implied({ "go.mod": manifests["go.mod"], "package.json": placeholder })).toEqual([
      ["go.mod#test", ".", "go test ./...", null]
    ])
    expect(implied({ "rust/Cargo.toml": manifests["Cargo.toml"], "go/go.mod": manifests["go.mod"] })).toEqual([])
  })
})
