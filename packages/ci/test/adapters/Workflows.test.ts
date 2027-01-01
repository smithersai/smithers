import { describe, expect, it } from "@effect/vitest"
import * as Result from "effect/Result"
import { inspectionOf } from "../../src/adapters/Observation.ts"
import { checksOf, isRunnable, machineBlocker, MAX_MATRIX_CELLS } from "../../src/adapters/Workflows.ts"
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
    expect(unsupported("        include:\n          - os: a\n")).toBe("matrix")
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
      "on: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: make\n  call:\n    needs: build\n    uses: ./.github/workflows/r.yml\n  wide:\n    needs: [build]\n    runs-on: ubuntu-latest\n    strategy:\n      matrix:\n        include: [{ a: 1 }]\n    steps:\n      - run: make\n"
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
