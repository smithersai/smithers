/**
 * P03 `coverage` (final PRD, group 1): every kind of CI surface a repository has is discovered, runnable work is
 * kept runnable, and everything else stays an obligation with its source and reason, never dropped and never
 * replaced by a passing local script. Driven through the real parsers, the real observation port, the real
 * contract 4 importer and the real local host over real Git repositories; nothing is mocked.
 */

import * as NodeServices from "@effect/platform-node/NodeServices"
import * as Effect from "effect/Effect"
import { execFileSync } from "node:child_process"
import * as Fs from "node:fs"
import * as Os from "node:os"
import * as Path from "node:path"
import { afterAll, describe, expect, it } from "vitest"
import { blockersOn, checksOf, inspectionOf, inventoryOf } from "../../src/adapters/Observation.ts"
import { open } from "../../src/api/LocalHost.ts"
import { canonicalDigest, compareText, isRequired, obligationId } from "../../src/chain/index.ts"
import {
  blockers,
  ci,
  missingTool,
  notReplayed,
  otherSystem,
  secret,
  smithersBuild
} from "../../src/contract/Inventory.vibe"
import { read } from "../../src/inventory/index.vibe"
import { expandMatrix } from "../../src/inventory/Matrix.vibe"
import { onMachine } from "../../src/inventory/Tools.ts"

const made: Array<string> = []
afterAll(() => {
  for (const directory of made) Fs.rmSync(directory, { recursive: true, force: true })
})

const temp = (prefix: string): string => {
  const directory = Fs.realpathSync(Fs.mkdtempSync(Path.join(Os.tmpdir(), `p03-${prefix}-`)))
  made.push(directory)
  return directory
}

const git = (cwd: string, ...args: Array<string>): string =>
  execFileSync("git", [
    "-c",
    "user.name=Ada",
    "-c",
    "user.email=ada@example.invalid",
    "-c",
    "commit.gpgsign=false",
    ...args
  ], {
    cwd,
    encoding: "utf8",
    env: { PATH: String(process.env["PATH"]), HOME: cwd, GIT_CONFIG_NOSYSTEM: "1" }
  }).trim()

const write = (root: string, files: Readonly<Record<string, string>>): void => {
  for (const [name, text] of Object.entries(files)) {
    Fs.mkdirSync(Path.dirname(Path.join(root, name)), { recursive: true })
    Fs.writeFileSync(Path.join(root, name), text)
  }
}

/** A real repository on `main`, with `files` committed unless `commit` is false (an empty repository). */
const repository = (files: Readonly<Record<string, string>>, commit = true): string => {
  const root = temp("repo")
  git(root, "init", "-q", "-b", "main")
  write(root, files)
  if (commit) {
    git(root, "add", "-A")
    git(root, "commit", "-q", "-m", "c")
  }
  return root
}

const readInventory = (root: string) => Effect.runPromise(read(root).pipe(Effect.provide(NodeServices.layer)))

const tree = (files: Readonly<Record<string, string>>): ReadonlyMap<string, string> => new Map(Object.entries(files))

const blockerOf = (inspection: ReturnType<typeof inspectionOf>, job: string) =>
  inspection.workflows.find((w) => w.origin.job === job)

const LINUX = "linux-x64"
const HEX = /^[0-9a-f]{64}$/

describe("P03 coverage: Layer 1 obligations read from a tree", () => {
  it("P03 surfaces each GitHub Actions step and package.json test script with its source, job, step and machine", () => {
    const files = tree({
      ".github/workflows/ci.yml": [
        "on: [push, pull_request]",
        "jobs:",
        "  unit:",
        "    runs-on: ubuntu-latest",
        "    steps:",
        "      - uses: actions/checkout@v4",
        "      - name: Unit",
        "        run: pnpm test",
        ""
      ].join("\n"),
      "package.json": JSON.stringify({ scripts: { test: "node --test" } }),
      "docs/package.json": JSON.stringify({ scripts: { test: "echo \"Error: no test specified\" && exit 1" } })
    })
    expect(checksOf(files).map((c) => [c.id, c.source, c.job, c.step, c.machine, c.run, c.blocker])).toEqual([
      [
        ".github/workflows/ci.yml#unit#1",
        ".github/workflows/ci.yml",
        "unit",
        "Unit",
        "ubuntu-latest",
        "pnpm test",
        null
      ],
      ["package.json#test", "package.json", "test", "test", "local", "node --test", null]
    ])
    // Both are runnable: the inventory the tool belt reads lists them as commands; the `no test specified`
    // placeholder is not a check at all.
    expect(inventoryOf(files).commands.map((c) => c.id)).toEqual([
      ".github/workflows/ci.yml#unit#1",
      "package.json#test"
    ])
    const inspection = inspectionOf(files, LINUX)
    expect(inspection.workflows.map((w) => [w.origin.source, w.condition, w.blocker, w.units.length > 0])).toEqual([
      [".github/workflows/ci.yml", "yes", null, true],
      ["package.json", "yes", null, true]
    ])
  })

  it("P03 plans Cargo, Go, Python and Maven/Gradle units, and a coarse unit for an unknown build generator", () => {
    const step = (dir: string, run: string) => [`      - run: ${run}`, `        working-directory: ${dir}`]
    const files = tree({
      ".github/workflows/ci.yml": [
        "on: push",
        "jobs:",
        "  build:",
        "    runs-on: ubuntu-latest",
        "    steps:",
        ...step("rust", "cargo test"),
        ...step("go", "go test ./..."),
        ...step("py", "pytest"),
        ...step("jvm", "mvn -B test"),
        ...step("gradle", "gradle test"),
        ...step("meson", "meson test"),
        ""
      ].join("\n"),
      // Native targets: a `cdylib` crate produces `libcore`; a cgo main links `-lcore`, so it depends on the crate.
      "rust/Cargo.toml": "[package]\nname = \"core\"\n[lib]\ncrate-type = [\"cdylib\"]\n",
      "go/go.mod": "module example.com/app\n",
      "go/main.go": "package main\n\n// #cgo LDFLAGS: -lcore\nimport \"C\"\n",
      "py/pyproject.toml": "[project]\nname = \"p\"\n",
      "jvm/pom.xml": "<project/>",
      "gradle/build.gradle": "plugins {}\n",
      // No plugin knows Meson: its work still runs, as one coarse unit.
      "meson/meson.build": "project('m')\n"
    })
    const inspection = inspectionOf(files, LINUX)
    expect(inspection.units.map((unit) => [unit.id, unit.rule])).toEqual([
      ["rust-cargo_rust", "rust-cargo"],
      ["go-workspace_go", "go-workspace"],
      ["python-pytest_py", "python-pytest"],
      ["jvm-gradle-maven_gradle", "jvm-gradle-maven"],
      ["jvm-gradle-maven_jvm", "jvm-gradle-maven"],
      [expect.stringMatching(/^coarse_/), "coarse"]
    ])
    expect(inspection.units.find((unit) => unit.id === "go-workspace_go")!.deps).toEqual(["rust-cargo_rust"])
    expect(inspection.units.find((unit) => unit.id === "rust-cargo_rust")!.deps).toEqual([])
    expect(new Map(inspection.declarations).get("python-pytest_py")).toBe("(cd 'py' && pytest)")
    expect(inspection.workflows.every((w) => w.blocker === null && w.units.length === 1)).toBe(true)
  })

  it("P03 keeps a malformed workflow, job or manifest as a blocked obligation instead of dropping it", () => {
    const files = tree({
      ".github/workflows/broken.yml": "jobs: [unclosed",
      ".github/workflows/nameless.yml": "name: no triggers or jobs",
      ".github/workflows/odd.yml": "on: push\njobs:\n  odd: 7\n",
      "bad/package.json": "{"
    })
    const inspection = inspectionOf(files, LINUX)
    expect(inspection.workflows.map((w) => [w.origin.source, w.origin.job, w.blocker, w.units])).toEqual([
      [".github/workflows/broken.yml", "workflow", "malformed_workflow", []],
      [".github/workflows/nameless.yml", "workflow", "malformed_workflow", []],
      [".github/workflows/odd.yml", "odd", "malformed_job", []],
      ["bad/package.json", "test", "malformed_manifest", []]
    ])
    expect(inspection.units).toEqual([])
    expect(inspection.workflows.every((w) => w.condition === "yes")).toBe(true)
  })

  it("P03 proves a false `if:` and a tag-only trigger inapplicable with a witness; an event-dependent `if:` stays required", () => {
    const release = ".github/workflows/release.yml"
    const files = tree({
      ".github/workflows/ci.yml": [
        "on: [push, pull_request]",
        "jobs:",
        "  never:",
        "    if: false",
        "    runs-on: ubuntu-latest",
        "    steps:",
        "      - run: echo never",
        "  pushonly:",
        "    if: github.event_name == 'push'",
        "    runs-on: ubuntu-latest",
        "    steps:",
        "      - run: echo push",
        ""
      ].join("\n"),
      [release]:
        "on:\n  push:\n    tags: ['v*']\njobs:\n  publish:\n    runs-on: ubuntu-latest\n    steps:\n      - run: make dist\n"
    })
    const inspection = inspectionOf(files, LINUX)
    const never = blockerOf(inspection, "never")!
    expect(never).toMatchObject({ condition: "no", blocker: null, units: [] })
    expect(never.conditionProof).toMatch(HEX)
    // The release workflow's witness is the digest of its path and the triggers it names.
    expect(blockerOf(inspection, "publish")).toMatchObject({
      condition: "no",
      conditionProof: canonicalDigest(["trigger", release, ["push"]]),
      origin: { step: "trigger", event: "push" },
      units: [],
      blocker: null
    })
    // `pushonly` runs on a push but not a pull request: unknown, so it stays required and runs.
    const pushonly = blockerOf(inspection, "pushonly")!
    expect(pushonly).toMatchObject({ condition: "unknown", conditionProof: null, blocker: null })
    expect(pushonly.units).toHaveLength(1)
    const required = inspection.workflows.map((w) => isRequired({ ...w, id: obligationId(w.origin) }))
    expect(inspection.workflows.map((w) => w.origin.job)).toEqual(["never", "pushonly", "publish"])
    expect(required).toEqual([false, true, false])
  })

  it("P03 keeps typed matrix values 1 and \"1\" as distinct cells and distinct obligations", () => {
    const files = tree({
      ".github/workflows/m.yml":
        "on: push\njobs:\n  t:\n    runs-on: ubuntu-latest\n    strategy:\n      matrix:\n        v: [1, \"1\"]\n    steps:\n      - run: echo ${{ matrix.v }}\n"
    })
    const [number, text] = checksOf(files)
    expect([number!.run, text!.run]).toEqual(["echo 1", "echo 1"])
    expect([number!.id, text!.id]).toEqual([".github/workflows/m.yml#t#0#0", ".github/workflows/m.yml#t#0#1"])
    expect(number!.matrix).toBe(canonicalDigest(["matrix", { v: 1 }]))
    expect(text!.matrix).toBe(canonicalDigest(["matrix", { v: "1" }]))
    expect(number!.matrix).not.toBe(text!.matrix)
    const origins = inspectionOf(files, LINUX).workflows.map((w) => w.origin)
    expect(new Set(origins.map(obligationId)).size).toBe(2)
    // The contract 4 matrix reader agrees: its text variants coincide, its typed rows do not.
    const matrix = expandMatrix({ v: [1, "1"] })
    expect(matrix.variants).toEqual([{ v: "1" }, { v: "1" }])
    expect(matrix.typedVariants).toEqual([{ v: 1 }, { v: "1" }])
  })

  it("P03 blocks a reusable workflow, a missing secret, an unsupported action, a missing tool and a wrong OS with their reasons", () => {
    const files = tree({
      ".github/workflows/ci.yml": [
        "on: [push, pull_request]",
        "jobs:",
        "  reuse:",
        "    uses: acme/shared/.github/workflows/test.yml@v1",
        "  smoke:",
        "    runs-on: ubuntu-latest",
        "    steps:",
        "      - run: ./smoke.sh",
        "        env:",
        "          TOKEN: ${{ secrets.SMOKE_TOKEN }}",
        "  action:",
        "    runs-on: ubuntu-latest",
        "    steps:",
        "      - uses: acme/custom-action@v2",
        "  python:",
        "    runs-on: ubuntu-latest",
        "    steps:",
        "      - uses: actions/setup-python@v5",
        "        with:",
        "          python-version: '3.12'",
        "      - run: pytest",
        "  mac:",
        "    runs-on: macos-latest",
        "    steps:",
        "      - run: swift test",
        "  windows:",
        "    runs-on: windows-latest",
        "    steps:",
        "      - run: cargo test",
        "  after:",
        "    needs: mac",
        "    runs-on: ubuntu-latest",
        "    steps:",
        "      - run: make check",
        ""
      ].join("\n")
    })
    const onLinux = inspectionOf(files, LINUX)
    const reasons = Object.fromEntries(onLinux.workflows.map((w) => [w.origin.job, w.blocker]))
    expect(reasons).toEqual({
      action: "unsupported_action:acme/custom-action",
      after: "needs_blocked:mac",
      mac: "runs_on:macos-latest",
      python: "setup_toolchain_required:actions/setup-python:python-version=3.12",
      reuse: "reusable_workflow:acme/shared/.github/workflows/test.yml@v1",
      smoke: "secret:SMOKE_TOKEN",
      windows: "runs_on:windows-latest"
    })
    // Blocked work is never lowered into a unit: nothing here runs on Linux.
    expect(onLinux.units).toEqual([])
    expect(onLinux.workflows.every((w) => w.units.length === 0 && w.condition === "yes")).toBe(true)
    // The job `after` needs is marked as required by it.
    expect(blockerOf(onLinux, "mac")!.origin.requiredBy).toEqual([".github/workflows/ci.yml#after"])
    // On macOS the macOS job runs, and `after` is blocked only for its own Linux runner, no longer for its need.
    const checks = checksOf(files)
    const onMac = Object.fromEntries(blockersOn(checks, "darwin-arm64").map((b, i) => [checks[i]!.job, b]))
    expect(onMac).toMatchObject({
      mac: null,
      after: "runs_on:ubuntu-latest",
      smoke: "secret:SMOKE_TOKEN",
      windows: "runs_on:windows-latest"
    })
  })
})

describe("P03 coverage: the contract 4 inventory of a real repository", () => {
  it("P03 reads GitHub Actions, Justfile, Makefile, package.json scripts and Turbo tasks, listing what cannot run", async () => {
    const root = repository({
      "Justfile": "test:\n  cargo test\n",
      "Makefile": "check:\n\tgo test ./...\n",
      "package.json": JSON.stringify({ scripts: { test: "vitest run" } }),
      "turbo.json": JSON.stringify({ tasks: { build: {} } }),
      // A workspace some other generator wrote: Smithers CI lists it and never treats it as its own.
      ".smithers/WORKSPACE.ts": "// Generated by another-tool.\nexport default {}\n",
      ".github/workflows/bad.yml": "jobs: [unclosed",
      ".github/workflows/ci.yml": [
        "on: [push]",
        "jobs:",
        "  mac:",
        "    runs-on: macos-latest",
        "    steps:",
        "      - run: swift test",
        "  deploy:",
        "    runs-on: ubuntu-latest",
        "    steps:",
        "      - run: ./deploy.sh",
        "        env: { TOKEN: \"${{ secrets.DEPLOY_TOKEN }}\" }",
        "  ruby:",
        "    runs-on: ubuntu-latest",
        "    steps:",
        "      - uses: ruby/setup-ruby@v1",
        "        with: { ruby-version: 3.4.6 }",
        "      - run: bundle exec rspec",
        "  reuse:",
        "    uses: acme/shared/.github/workflows/ci.yml@v1",
        "  act:",
        "    runs-on: ubuntu-latest",
        "    steps:",
        "      - uses: acme/custom-action@v2",
        "  gated:",
        "    if: false",
        "    runs-on: ubuntu-latest",
        "    steps:",
        "      - run: echo hi",
        ""
      ].join("\n")
    })
    const inventory = await readInventory(root)
    expect(inventory.commit).toBe(git(root, "rev-parse", "HEAD"))
    expect(inventory.jobs.map((job) => [job.id, job.source, job.file])).toEqual([
      ["ci.yml:mac", "github-actions", ".github/workflows/ci.yml"],
      ["ci.yml:deploy", "github-actions", ".github/workflows/ci.yml"],
      ["ci.yml:ruby", "github-actions", ".github/workflows/ci.yml"],
      ["ci.yml:reuse", "github-actions", ".github/workflows/ci.yml"],
      ["ci.yml:act", "github-actions", ".github/workflows/ci.yml"],
      ["ci.yml:gated", "github-actions", ".github/workflows/ci.yml"],
      ["justfile:test", "justfile", "Justfile"],
      ["makefile:check", "makefile", "Makefile"],
      ["package.json:test", "package-json", "package.json"],
      ["turbo.json:build", "turbo", "turbo.json"]
    ])
    const commands = Object.fromEntries(inventory.jobs.map((job) => [job.id, job.steps.map((s) => s.command)]))
    expect(commands).toMatchObject({
      "justfile:test": ["cargo test"],
      "makefile:check": ["go test ./..."],
      "package.json:test": ["npm run test"],
      "turbo.json:build": ["npx turbo run build"]
    })
    const why = Object.fromEntries(inventory.jobs.map((job) => [job.id, blockers(job)]))
    expect(why["ci.yml:deploy"]).toEqual([{ feature: secret, detail: "ci.yml:deploy:1 receives DEPLOY_TOKEN" }])
    expect(why["ci.yml:reuse"]).toEqual([{
      feature: "uses",
      detail:
        ".github/workflows/ci.yml: acme/shared/.github/workflows/ci.yml@v1 is a reusable workflow; its jobs were not read"
    }])
    expect(why["ci.yml:act"]).toEqual([{
      feature: "uses",
      detail: ".github/workflows/ci.yml: acme/custom-action@v2 has no command to run"
    }])
    expect(why["ci.yml:gated"]).toEqual([{
      feature: "condition",
      detail: ".github/workflows/ci.yml: gated is left out: false is false for a push to main"
    }])
    expect(why["justfile:test"]).toEqual([])
    expect(inventory.unsupported).toEqual(expect.arrayContaining([
      { feature: smithersBuild, detail: ".smithers/WORKSPACE.ts" },
      { feature: "malformed-file", detail: expect.stringMatching(/^\.github\/workflows\/bad\.yml: /) }
    ]))
    expect(inventory.toolchains).toContainEqual(
      expect.objectContaining({ name: "ruby", version: "3.4.6", job: "ci.yml:ruby" })
    )

    // On a Linux machine without Ruby: the macOS job is another system, and Ruby is what to install.
    const linux = Object.fromEntries(
      onMachine(inventory, "linux", new Map()).jobs.map((job) => [job.id, job.unsupported])
    )
    expect(linux["ci.yml:mac"]).toEqual([{
      feature: otherSystem,
      detail: ".github/workflows/ci.yml: mac runs on macOS; this machine is Linux"
    }])
    expect(linux["ci.yml:ruby"]).toContainEqual({ feature: missingTool, detail: "ruby 3.4.6" })
    const withRuby = onMachine(inventory, "linux", new Map([["ruby", { program: "ruby", version: "3.4.6" }]]))
    expect(withRuby.jobs.find((job) => job.id === "ci.yml:ruby")!.unsupported.map((u) => u.feature)).not.toContain(
      missingTool
    )
    // A workflow exists, so the CI is its jobs: the Justfile, Makefile and scripts do not stand in for it.
    expect(ci(onMachine(inventory, "linux", new Map([["ruby", { program: "ruby" }]]))).jobs.map((job) => job.id))
      .toEqual([
        "ci.yml:ruby"
      ])
  })

  it("P03 refuses an empty repository until its first commit", async () => {
    const root = repository({ "package.json": "{}" }, false)
    const failure = await Effect.runPromise(Effect.flip(read(root).pipe(Effect.provide(NodeServices.layer))))
    expect(failure).toMatchObject({ code: "not-a-repository", part: "inventory" })
    git(root, "add", "-A")
    git(root, "commit", "-q", "-m", "first")
    expect((await readInventory(root)).commit).toBe(git(root, "rev-parse", "HEAD"))
  })

  it("P03 contract 4 substitutes a root test script for a secret-blocked workflow, but never for a machine-blocked one", async () => {
    // PRD mismatch, recorded as the code behaves: `ci()` falls back to the root `package.json` `test` script when
    // every triggered workflow job is blocked by a CI-platform feature (here a secret). The workflow job is still
    // listed by `notReplayed`, so the report never counts it covered. The Layer 1 attach path below never does this.
    const workflow = (runsOn: string, env: string) =>
      `on: [push]\njobs:\n  gate:\n    runs-on: ${runsOn}\n    steps:\n      - run: ./gate.sh\n${env}`
    const secretBlocked = await readInventory(repository({
      "package.json": JSON.stringify({ scripts: { test: "node -e 0" } }),
      ".github/workflows/ci.yml": workflow("ubuntu-latest", "        env: { T: \"${{ secrets.GATE_TOKEN }}\" }\n")
    }))
    expect(ci(secretBlocked).jobs.map((job) => job.id)).toEqual(["package.json:test"])
    expect(notReplayed(secretBlocked)).toEqual([{
      job: "ci.yml:gate",
      reasons: [{ feature: secret, detail: "ci.yml:gate:1 receives GATE_TOKEN" }]
    }])
    const macOnly = onMachine(
      await readInventory(repository({
        "package.json": JSON.stringify({ scripts: { test: "node -e 0" } }),
        ".github/workflows/ci.yml": workflow("macos-latest", "")
      })),
      "linux",
      new Map()
    )
    expect(ci(macOnly).jobs).toEqual([])
    expect(notReplayed(macOnly).map((entry) => [entry.job, entry.reasons.map((r) => r.feature)])).toEqual([
      ["ci.yml:gate", [otherSystem]]
    ])
  })
})

describe("P03 coverage: attaching real Git repositories", () => {
  const attachHere = async (root: string) => {
    const client = await open({ kind: "local", cwd: root, stateDir: temp("state"), clock: () => Date.UTC(2027, 0, 1) })
    const settle = async (started: Promise<{ readonly id: string }>) => {
      const operation = await started
      await client.drain()
      return client.operation({ id: operation.id })
    }
    return { client, settle }
  }

  // A check's own blocker is reported before its runner's system, so the secret is the only reason on every host and
  // each host runs all three runners, its own among them.
  it.each(["ubuntu-latest", "macos-latest", "windows-latest"])(
    "P03 blocks verification on a required workflow that needs a secret, never falling back to the passing local script (%s)",
    async (runner) => {
      const root = repository({
        "package.json": JSON.stringify({ scripts: { test: "node -e 0" } }),
        ".github/workflows/ci.yml": [
          "on: [push, pull_request]",
          "jobs:",
          "  gate:",
          `    runs-on: ${runner}`,
          "    steps:",
          "      - run: ./gate.sh",
          "        env: { GATE_TOKEN: \"${{ secrets.GATE_TOKEN }}\" }",
          ""
        ].join("\n")
      })
      const head = git(root, "rev-parse", "HEAD")
      const { client, settle } = await attachHere(root)
      try {
        expect(await settle(client.attach({ key: "a1", rev: 0 }))).toMatchObject({
          state: "done",
          oid: head,
          issue: null
        })
        const revision = await client.inspect({ oid: head })
        expect(revision.counts).toMatchObject({ required: 2, passedFresh: 0, failed: 0, incomplete: 2 })
        // Obligations are ordered by id, the digest of their origin. The origin names the machine, so the order
        // belongs to the runner: it is derived from the origins written out here, never read from the revision.
        const shared = { event: "push", matrixTyped: canonicalDigest(["matrix", {}]), requiredBy: [] }
        const gate = { ...shared, source: ".github/workflows/ci.yml", job: "gate", step: "step 1", machine: runner }
        const script = { ...shared, source: "package.json", job: "test", step: "test", machine: "local" }
        const expected = [
          { id: obligationId(gate), origin: gate, status: "blocked", reason: "secret:GATE_TOKEN" },
          { id: obligationId(script), origin: script, status: "pending", reason: "Not run yet" }
        ].sort((a, b) => compareText(a.id, b.id))
        expect(revision.checks.items.map((c) => [c.id, c.source, c.job, c.status, c.reason])).toEqual(
          expected.map((c) => [c.id, c.origin.source, c.origin.job, c.status, c.reason])
        )
        const secretBlocker = {
          code: "blocked_check",
          message: "secret:GATE_TOKEN",
          remedy: "Run it on Smithers Cloud; local runs get no secrets (GATE_TOKEN)."
        }
        expect(revision.blockers).toEqual([secretBlocker])
        expect(revision.originalDecision).toMatchObject({ kind: "abstained", reason: "blocked" })
        const verified = await settle(client.verify({ key: "v1", rev: 0, oid: head }))
        expect(verified).toMatchObject({
          state: "blocked",
          oid: head,
          proof: null,
          issue: { code: "blocked_check", remedy: "Inspect the revision." }
        })
        const status = await client.status({})
        expect(status.safeHead).toBeNull()
        expect(status.unsafeHead).toBe(head)
        expect(status.blockers).toEqual([secretBlocker])
      } finally {
        await client.close()
      }
    }
  )

  it.each(["ubuntu-latest", "macos-latest"])(
    "P03 attaches a repository of every unusual shape and lists each blocked obligation with its source and reason (%s)",
    async (runner) => {
      const root = repository({
        ".github/workflows/broken.yml": "jobs: [unclosed",
        ".github/workflows/ci.yml": [
          "on: push",
          "jobs:",
          "  reuse:",
          "    uses: acme/shared/.github/workflows/test.yml@v1",
          "  action:",
          `    runs-on: ${runner}`,
          "    steps:",
          "      - uses: acme/custom-action@v2",
          "  never:",
          "    if: false",
          `    runs-on: ${runner}`,
          "    steps:",
          "      - run: echo never",
          ""
        ].join("\n"),
        "rust/Cargo.toml": "[package]\nname = \"core\"\n",
        "meson/meson.build": "project('m')\n"
      })
      const head = git(root, "rev-parse", "HEAD")
      const { client, settle } = await attachHere(root)
      try {
        expect(await settle(client.attach({ key: "a1", rev: 0 }))).toMatchObject({ state: "done", oid: head })
        const revision = await client.inspect({ oid: head })
        // Obligations are ordered by id. The machine is part of the origin
        // hashed into that id, so both orders must hold on every host.
        const workflow = {
          source: ".github/workflows/broken.yml",
          job: "workflow",
          message: "malformed_workflow",
          remedy: "Fix the workflow's YAML."
        }
        const action = {
          source: ".github/workflows/ci.yml",
          job: "action",
          message: "unsupported_action:acme/custom-action",
          remedy: "Replace acme/custom-action with a run step."
        }
        const reuse = {
          source: ".github/workflows/ci.yml",
          job: "reuse",
          message: "reusable_workflow:acme/shared/.github/workflows/test.yml@v1",
          remedy: "Inline the reusable workflow's steps."
        }
        // The proven-inapplicable `never` job is absent. Check the exact order
        // in the paged checks, the revision's remedies and the line's status.
        const expected = runner === "ubuntu-latest" ? [action, workflow, reuse] : [workflow, action, reuse]
        expect(revision.checks.items.map((c) => [c.source, c.job, c.status, c.reason])).toEqual(
          expected.map(({ source, job, message }) => [source, job, "blocked", message])
        )
        const blockers = expected.map(({ message, remedy }) => ({ code: "blocked_check", message, remedy }))
        expect(revision.blockers).toEqual(blockers)
        expect((await client.status({})).blockers).toEqual(blockers)
      } finally {
        await client.close()
      }
    }
  )

  it("P03 attaches an empty repository that waits for its first commit, then reports a repository with no tests", async () => {
    const root = repository({}, false)
    const { client, settle } = await attachHere(root)
    try {
      // The attach succeeds and says the line waits for the first commit; the line stays `empty` with no head.
      const waiting = {
        code: "no_commits",
        message: "The repository has no commits yet.",
        remedy: "Commit, then run smithers-ci sync."
      }
      expect(await settle(client.attach({ key: "a1", rev: 0 }))).toMatchObject({
        state: "done",
        oid: null,
        issue: waiting
      })
      expect(await client.status({})).toMatchObject({
        phase: "empty",
        unsafeHead: null,
        safeHead: null,
        blockers: [waiting]
      })
      expect(await settle(client.verify({ key: "v0", rev: 0, oid: "a".repeat(40) }))).toMatchObject({
        state: "blocked",
        issue: waiting
      })
      write(root, {
        "package.json": JSON.stringify({ scripts: { test: "echo \"Error: no test specified\" && exit 1" } })
      })
      git(root, "add", "-A")
      git(root, "commit", "-q", "-m", "first")
      const first = git(root, "rev-parse", "HEAD")
      expect(await settle(client.sync({ key: "s1", rev: 0 }))).toMatchObject({ state: "done", oid: first })
      const status = await client.status({})
      expect(status).toMatchObject({ phase: "blocked", unsafeHead: first, sync: { done: 1, total: 1 } })
      expect(status.blockers).toEqual([{
        code: "no_checks",
        message: "No checks found on the unsafe head.",
        remedy: "Add a test script or a GitHub workflow."
      }])
      expect((await client.inspect({ oid: first })).checks.items).toEqual([])
    } finally {
      await client.close()
    }
  })
})
