import { describe, expect, it } from "@effect/vitest"
import { calleeAt, compositeAt, isActionManifest, MAX_EXPANSION_DEPTH } from "../../src/adapters/LocalActions.ts"
import { inspectionOf } from "../../src/adapters/Observation.ts"
import { checksOf } from "../../src/adapters/Workflows.ts"
import { freeze, needsOf } from "../../src/chain/index.ts"

const CI = ".github/workflows/ci.yml"

const composite = (steps: string, inputs = "") => `name: local\n${inputs}runs:\n  using: composite\n  steps:\n${steps}`

describe("local composite actions expand into their steps (UR-04)", () => {
  const setup = composite(
    `    - uses: actions/setup-node@v4
      with:
        node-version: \${{ inputs.node }}
    - name: Install
      run: pnpm install --filter \${{ inputs.filter }}
      shell: bash
    - name: Skipped
      if: inputs.publish == 'yes'
      run: npm publish
      shell: bash
`,
    "inputs:\n  node:\n    default: '24'\n  filter:\n    required: true\n  publish:\n    default: 'no'\n"
  )
  const workflow = `on: push
jobs:
  test:
    runs-on: ubuntu-latest
    defaults:
      run:
        working-directory: web
        shell: pwsh
    steps:
      - uses: actions/checkout@v4
      - name: Prepare
        uses: ./.github/actions/setup
        with:
          filter: app
      - run: pnpm test
        shell: bash
`
  const tree = new Map([[CI, workflow], [".github/actions/setup/action.yml", setup]])

  it("expands with the inputs the step gives and their defaults, reading no job defaults", () => {
    const checks = checksOf(tree, { node: "24.1.0" })
    expect(checks.map((check) => [check.id, check.step, check.cwd, check.run, check.condition, check.blocker]))
      .toEqual([
        [`${CI}#test#1.1`, "Prepare / Install", ".", "pnpm install --filter app", "yes", null],
        [`${CI}#test#1.2`, "Prepare / Skipped", ".", "npm publish", "no", null],
        [`${CI}#test#2`, "step 3", "web", "pnpm test", "yes", null]
      ])
    expect(checks[0]!.toolchains).toEqual(["actions/setup-node:node-version=24"])
    // Without host tools the composite's setup step blocks the job, as a setup step of the job itself would.
    expect(checksOf(tree)[0]!.blocker).toBe("setup_toolchain_required:actions/setup-node:node-version=24")
    const inspection = inspectionOf(tree, "linux-x64", { node: "24.1.0" })
    expect(needsOf(freeze(inspection, []))).toEqual([])
    expect(inspection.declarations.map(([, command]) => command)).toEqual([
      "(cd '.' && pnpm install --filter app)",
      "(cd 'web' && pnpm test)"
    ])
  })

  it("keeps the secrets and publish steps an expanded step carries, and the caller's condition", () => {
    const action = composite(
      "    - run: echo \"//registry/:_authToken=${{ inputs.token }}\" > .npmrc && npm publish\n      shell: bash\n    - run: make\n      shell: sh\n",
      "inputs:\n  token:\n    required: true\n"
    )
    const caller = (step: string) =>
      checksOf(
        new Map([
          [CI, `on: push\njobs:\n  x:\n    runs-on: ubuntu-latest\n    steps:\n${step}`],
          [".github/actions/release/action.yaml", action]
        ])
      ).map((check) => [check.step, check.condition, check.blocker])
    expect(
      caller("      - uses: ./.github/actions/release\n        with:\n          token: ${{ secrets.NPM_TOKEN }}\n")
    )
      .toEqual([
        ["step 1 / step 1", "yes", "secret:NPM_TOKEN"],
        ["step 1 / step 2", "yes", "secret:NPM_TOKEN"]
      ])
    expect(caller("      - uses: ./.github/actions/release/\n        with:\n          token: plain\n")).toEqual([
      ["step 1 / step 1", "yes", "publish_step"],
      ["step 1 / step 2", "yes", null]
    ])
    expect(caller("      - uses: ./.github/actions/release\n        if: false\n        with:\n          token: x\n"))
      .toEqual([
        ["step 1 / step 1", "no", null],
        ["step 1 / step 2", "no", null]
      ])
    expect(
      caller(
        "      - uses: ./.github/actions/release\n        if: secrets.GO != ''\n        with:\n          token: x\n"
      )
    ).toEqual([
      ["step 1 / step 1", "unknown", "secret:GO,publish_step"],
      ["step 1 / step 2", "unknown", "secret:GO"]
    ])
    expect(caller("      - uses: ./.github/actions/release\n        with:\n          token: ${{ github.token }}\n"))
      .toEqual([
        ["step 1 / step 1", "yes", "expression"],
        ["step 1 / step 2", "yes", null]
      ])
  })

  it("keeps a missing, non-composite, cyclic or too deep action blocked as unsupported", () => {
    const blockers = (files: ReadonlyArray<readonly [string, string]>, uses = "./.github/actions/a") =>
      checksOf(
        new Map([
          [CI, `on: push\njobs:\n  x:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: ${uses}\n`],
          ...files
        ])
      ).map((check) => check.blocker)
    expect(blockers([])).toEqual([`unsupported_action:./.github/actions/a`])
    expect(blockers([[".github/actions/a/action.yml", "runs:\n  using: node20\n  main: index.js\n"]])).toEqual([
      "unsupported_action:./.github/actions/a"
    ])
    expect(blockers([[".github/actions/a/action.yml", "runs: [unclosed"]])).toEqual([
      "unsupported_action:./.github/actions/a"
    ])
    expect(blockers([[".github/actions/a/action.yml", "blob:0123"]])).toEqual([
      "unsupported_action:./.github/actions/a"
    ])
    expect(blockers([[".github/actions/a/action.yml", composite("    - uses: ./.github/actions/a\n")]])).toEqual([
      "unsupported_action:./.github/actions/a"
    ])
    // Each action uses the next, one deeper than is expanded.
    const chain = Array.from(
      { length: MAX_EXPANSION_DEPTH + 1 },
      (_, depth) =>
        [`.github/actions/a${depth}/action.yml`, composite(`    - uses: ./.github/actions/a${depth + 1}\n`)] as const
    )
    expect(blockers(chain, "./.github/actions/a0")).toEqual([
      `unsupported_action:./.github/actions/a${MAX_EXPANSION_DEPTH}`
    ])
    // An action at the repository's root expands; a path that leaves the repository never does.
    expect(blockers([["action.yml", composite("    - run: make\n      shell: bash\n")]], "./")).toEqual([null])
    expect(compositeAt("./../outside", new Map())).toBeNull()
    expect(compositeAt("acme/action@v1", new Map())).toBeNull()
    expect(
      compositeAt("./.github/actions/a", new Map([[".github/actions/a/action.yml", "runs:\n  using: composite\n"]]))
    )
      .toBeNull()
    expect(isActionManifest(".github/actions/a/action.yaml")).toBe(true)
    expect(isActionManifest("action.yml")).toBe(true)
    expect(isActionManifest("src/reaction.yml")).toBe(false)
  })
})

describe("local reusable workflows expand into their jobs (UR-04)", () => {
  const callee = `on:
  workflow_call:
    inputs:
      target:
        type: string
        default: all
      strict:
        type: boolean
        default: false
      retries:
        type: number
    secrets:
      token:
        required: false
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - run: make \${{ inputs.target }} retries=\${{ inputs.retries }}
  test:
    needs: build
    if: inputs.strict
    runs-on: ubuntu-latest
    steps:
      - run: make test
`
  const caller = (call: string) =>
    new Map([
      [
        CI,
        `on: push
jobs:
  lint:
    runs-on: ubuntu-latest
    steps:
      - run: make lint
  call:
    needs: lint
${call}
  after:
    needs: call
    runs-on: ubuntu-latest
    steps:
      - run: make after
`
      ],
      [".github/workflows/shared.yml", callee]
    ])
  const rows = (tree: ReadonlyMap<string, string>) =>
    checksOf(tree).filter((check) => check.source === CI).map((check) => [
      check.job,
      check.run,
      check.condition,
      check.blocker,
      check.needs
    ])

  it("prefixes the callee's jobs with the caller's, filling inputs and carrying the caller's needs", () => {
    expect(rows(caller("    uses: ./.github/workflows/shared.yml\n    with:\n      target: web\n      strict: true\n")))
      .toEqual([
        ["after", "make after", "yes", null, ["call/build", "call/test"]],
        ["call/build", "make web retries=0", "yes", null, ["lint"]],
        ["call/test", "make test", "yes", null, ["call/build", "lint"]],
        ["lint", "make lint", "yes", null, []]
      ])
    // A boolean input left false proves the strict job not to run; the caller still succeeds, so `after` runs.
    const defaults = rows(caller("    uses: ./.github/workflows/shared.yml\n    with:\n      strict: ${{ false }}\n"))
    expect(defaults.map(([job, run, condition]) => [job, run, condition])).toEqual([
      ["after", "make after", "yes"],
      ["call/build", "make all retries=0", "yes"],
      ["call/test", "make test", "no"],
      ["lint", "make lint", "yes"]
    ])
    const inspection = inspectionOf(caller("    uses: ./.github/workflows/shared.yml\n"), "linux-x64")
    expect(inspection.workflows.find((w) => w.origin.job === "call/build")!.origin.requiredBy).toEqual([
      `${CI}#after`,
      `${CI}#call/test`
    ])
    expect(needsOf(freeze(inspection, []))).toEqual([])
  })

  it("keeps the caller's secrets, write permissions and condition on every expanded job", () => {
    const blockers = (call: string) =>
      rows(caller(`    uses: ./.github/workflows/shared.yml\n${call}`)).filter(([job]) =>
        String(job).startsWith("call/")
      )
        .map(([, , condition, blocker]) => [condition, blocker])
    // `strict` defaults to false, so the callee's test job is proven not to run and blocks nothing.
    expect(blockers("    secrets: inherit\n")).toEqual([["yes", "secret:inherit"], ["no", null]])
    expect(blockers("    secrets:\n      token: ${{ secrets.NPM_TOKEN }}\n    with:\n      strict: true\n")).toEqual([
      ["yes", "secret:NPM_TOKEN"],
      ["yes", "secret:NPM_TOKEN"]
    ])
    expect(blockers("    permissions:\n      contents: write\n    with:\n      strict: ${{ vars.STRICT }}\n")).toEqual([
      ["yes", "write_permissions"],
      ["unknown", "write_permissions"]
    ])
    expect(blockers("    with:\n      target: ${{ secrets.T }}\n    if: github.actor == 'me'\n")).toEqual([
      ["unknown", "secret:T"],
      ["no", null]
    ])
    expect(blockers("    if: false\n")).toEqual([["no", null], ["no", null]])
    const published = new Map([
      [CI, "on: push\njobs:\n  call:\n    uses: ./.github/workflows/release.yml\n"],
      [
        ".github/workflows/release.yml",
        "on: workflow_call\njobs:\n  publish:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm publish\n        env:\n          T: ${{ secrets.NPM_TOKEN }}\n"
      ]
    ])
    expect(rows(published)).toEqual([["call/publish", "npm publish", "yes", "secret:NPM_TOKEN,publish_step", []]])
  })

  it("keeps a remote, missing, uncallable, cyclic, matrix or empty reusable workflow blocked", () => {
    const blocked = (uses: string, files: ReadonlyArray<readonly [string, string]> = [], extra = "") =>
      checksOf(new Map([[CI, `on: push\njobs:\n  call:\n    uses: ${uses}\n${extra}`], ...files]))
        .filter((check) => check.source === CI).map((check) => [check.job, check.blocker])
    expect(blocked("acme/shared/.github/workflows/ci.yml@v1")).toEqual([
      ["call", "reusable_workflow:acme/shared/.github/workflows/ci.yml@v1"]
    ])
    expect(blocked("./.github/workflows/none.yml")).toEqual([[
      "call",
      "reusable_workflow:./.github/workflows/none.yml"
    ]])
    expect(blocked("./.github/workflows/push.yml", [[".github/workflows/push.yml", "on: push\njobs:\n  x: {}\n"]]))
      .toEqual([["call", "reusable_workflow:./.github/workflows/push.yml"]])
    expect(blocked("./.github/workflows/ci.yml", [], "    needs: []\n")).toEqual([
      ["call", "reusable_workflow:./.github/workflows/ci.yml"]
    ])
    const loop = "on: [push, workflow_call]\njobs:\n  call:\n    uses: ./.github/workflows/ci.yml\n"
    expect(checksOf(new Map([[CI, loop]])).map((check) => [check.job, check.blocker])).toEqual([
      ["call/call", "reusable_workflow:./.github/workflows/ci.yml"]
    ])
    const shared: ReadonlyArray<readonly [string, string]> = [[
      ".github/workflows/shared.yml",
      "on:\n  workflow_call:\njobs:\n  x:\n    runs-on: ubuntu-latest\n    steps:\n      - run: make\n"
    ]]
    expect(blocked("./.github/workflows/shared.yml", shared, "    strategy:\n      matrix:\n        a: [1, 2]\n"))
      .toEqual([["call", "reusable_workflow:./.github/workflows/shared.yml"]])
    expect(blocked("./.github/workflows/empty.yml", [[".github/workflows/empty.yml", "on: workflow_call\njobs: {}\n"]]))
      .toEqual([["call", "reusable_workflow:./.github/workflows/empty.yml"]])
    expect(blocked("./.github/workflows/shared.yml", shared, "    needs: nope\n")).toEqual([
      ["call/x", "needs_missing:nope"]
    ])
    // A callee job that is malformed, or needs a job its workflow lacks, is blocked under its prefixed name.
    expect(
      blocked("./.github/workflows/odd.yml", [[
        ".github/workflows/odd.yml",
        "on: [workflow_call]\njobs:\n  bad: 7\n  y:\n    needs: gone\n    runs-on: ubuntu-latest\n    steps:\n      - run: make\n"
      ]])
    ).toEqual([["call/bad", "malformed_job"], ["call/y", "needs_missing:gone"]])
    expect(calleeAt("./.github/workflows/sub/x.yml", new Map())).toBeNull()
  })

  it("types the inputs a caller gives, leaves out nothing it declares, and keeps what the run decides unknown", () => {
    const typed = `on:
  workflow_call:
    inputs:
      flag:
        type: boolean
      count:
        type: number
      name:
        type: string
      list:
        type: string
jobs:
  x:
    runs-on: ubuntu-latest
    steps:
      - run: echo "\${{ inputs.flag }} \${{ inputs.count }} \${{ inputs.name }} \${{ inputs.list }} \${{ inputs.extra }}"
`
    const run = (given: string) =>
      checksOf(
        new Map([
          [CI, `on: push\njobs:\n  call:\n    uses: ./.github/workflows/typed.yml\n    with:\n${given}`],
          [".github/workflows/typed.yml", typed]
        ])
      ).find((check) => check.source === CI)!
    expect(run("      extra: 1\n").run).toBe("echo \"false 0   1\"")
    expect(run("      count: '3'\n      flag: 'true'\n      list: [a]\n").run).toBe("echo \"true 3   \"")
    expect(run("      count: 'abc'\n      name: ${{ 'n' }}\n").run).toBe("echo \"false abc n  \"")
    expect(run("      count: ''\n      flag: 'maybe'\n").run).toBe("echo \"maybe    \"")
    expect(run("      name: ${{ github.sha }}\n").blocker).toBe("expression")
  })

  it("expands nested local reusable workflows to the depth limit", () => {
    const files = Array.from({ length: MAX_EXPANSION_DEPTH + 1 }, (_, depth) =>
      [
        `.github/workflows/w${depth}.yml`,
        `on: workflow_call\njobs:\n  j:\n    uses: ./.github/workflows/w${depth + 1}.yml\n`
      ] as const)
    const checks = checksOf(new Map([[CI, "on: push\njobs:\n  c:\n    uses: ./.github/workflows/w0.yml\n"], ...files]))
      .filter((check) => check.source === CI)
    expect(checks.map((check) => [check.job, check.blocker])).toEqual([
      ["c/j/j/j/j", `reusable_workflow:./.github/workflows/w${MAX_EXPANSION_DEPTH}.yml`]
    ])
  })
})
