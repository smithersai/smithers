import { assert, describe, expect, it } from "vitest"
import { parse } from "yaml"
import { ci } from "../../src/contract/Inventory.vibe"
import { variantsOf } from "../../src/generate/Expressions.vibe"
import { renderFiles, workflowPath } from "../../src/generate/Render.ts"
import { planSteps } from "../../src/generate/Steps.vibe"
import { assemble } from "../../src/inventory/Draft.vibe"
import { readWorkflow } from "../../src/inventory/GithubActions.vibe"

interface SetupStep {
  readonly uses: string
  readonly env?: Record<string, string>
  readonly with?: Record<string, unknown>
}

interface Workflow {
  readonly jobs: Record<string, { readonly steps: Array<Record<string, unknown>> }>
}

const php: SetupStep = { uses: "shivammathur/setup-php@v2", with: { "php-version": "8.3" } }
const beam: SetupStep = {
  uses: "erlef/setup-beam@v1",
  with: { "otp-version": "27", "elixir-version": "1.17" }
}
const nix: SetupStep = { uses: "cachix/install-nix-action@v31" }
const setups = [php, beam, nix]
const actionName = (uses: string) => uses.slice(0, uses.lastIndexOf("@"))

const imported = (steps: ReadonlyArray<SetupStep>) => {
  const parsed = readWorkflow(
    ".github/workflows/ci.yml",
    JSON.stringify({
      on: ["push", "pull_request"],
      jobs: {
        check: {
          "runs-on": "ubuntu-latest",
          steps: [{ uses: "actions/checkout@v4" }, ...steps, { run: "echo checked" }]
        }
      }
    }),
    { applied: true }
  )
  expect(parsed.jobs).toHaveLength(1)
  return ci(assemble("org/project", "a".repeat(40), [parsed]))
}

const generate = (steps: ReadonlyArray<SetupStep>) => {
  const inventory = imported(steps)
  expect(inventory.jobs.map((job) => job.name)).toEqual(["check"])
  const plan = planSteps(inventory)
  assert(plan._tag === "Success")
  const output = renderFiles(inventory, plan.success, {}, () => planSteps(inventory, false))
  assert(output._tag === "Success")
  const workflow = output.success.find((file) => file.path === workflowPath)
  assert(workflow)
  return Object.values((parse(workflow.content) as Workflow).jobs).flatMap((job) => job.steps)
}

const emittedSetup = (steps: Array<Record<string, unknown>>, source: SetupStep) =>
  steps.filter((step) => typeof step.uses === "string" && actionName(step.uses) === actionName(source.uses))

describe("named setup actions in generated workflows", () => {
  it.each(setups)("emits exactly one $uses step with only the requested inputs", (setup) => {
    const expected = setup === beam
      ? { uses: beam.uses, with: { "otp-version": 27, "elixir-version": "1.17" } }
      : setup
    expect(emittedSetup(generate([setup]), setup)).toEqual([expected])
  })

  it("keeps OTP and Elixir together while emitting PHP and input-free Nix once each", () => {
    const steps = generate(setups)
    expect(emittedSetup(steps, php)).toEqual([php])
    expect(emittedSetup(steps, beam)).toEqual([
      { uses: beam.uses, with: { "otp-version": 27, "elixir-version": "1.17" } }
    ])
    expect(emittedSetup(steps, nix)).toEqual([nix])
    expect(steps.some((step) => typeof step.uses === "string" && /\/setup-(?:otp|elixir)@/.test(step.uses)))
      .toBe(false)
  })

  it.each(setups)("preserves the repository's exact SHA pin for $uses", (setup) => {
    const uses = `${actionName(setup.uses)}@0123456789abcdef0123456789abcdef01234567`
    const pinned = { ...setup, uses }
    const expected = setup === beam
      ? { uses, with: { "otp-version": 27, "elixir-version": "1.17" } }
      : pinned
    expect(emittedSetup(generate([pinned]), pinned)).toEqual([expected])
  })

  const unsafe: Array<{ readonly reason: string; readonly setup: SetupStep }> = [
    { reason: "PHP without an explicit version", setup: { uses: php.uses } },
    { reason: "PHP runtime version expression", setup: { ...php, with: { "php-version": "${{ github.ref }}" } } },
    { reason: "PHP extensions", setup: { ...php, with: { ...php.with, extensions: "${{ github.ref }}" } } },
    { reason: "additional PHP tools", setup: { ...php, with: { ...php.with, tools: "composer, $(id)" } } },
    { reason: "PHP coverage", setup: { ...php, with: { ...php.with, coverage: "phpdbg" } } },
    { reason: "BEAM without OTP", setup: { ...beam, with: { "elixir-version": "1.17" } } },

    {
      reason: "BEAM runtime OTP expression",
      setup: { ...beam, with: { ...beam.with, "otp-version": "${{ github.ref }}" } }
    },
    {
      reason: "BEAM runtime Elixir expression",
      setup: { ...beam, with: { ...beam.with, "elixir-version": "${{ github.ref }}" } }
    },
    { reason: "BEAM version file", setup: { ...beam, with: { ...beam.with, "version-file": ".tool-versions" } } },
    { reason: "BEAM extra tool", setup: { ...beam, with: { ...beam.with, "rebar3-version": "nightly" } } },
    { reason: "Nix configuration", setup: { ...nix, with: { extra_nix_config: "experimental-features = flakes" } } },
    { reason: "Nix custom installer", setup: { ...nix, with: { install_url: "https://example.invalid/install" } } },
    { reason: "Nix installer options", setup: { ...nix, with: { install_options: "--daemon" } } }
  ]

  it.each(unsafe)("refuses $reason before generation", ({ setup }) => {
    expect(imported([setup]).jobs).toEqual([])
  })
})

const job = (steps: ReadonlyArray<unknown>, matrix?: unknown) => ({
  "runs-on": "ubuntu-latest",
  ...(matrix ? { strategy: { matrix } } : {}),
  steps: [{ uses: "actions/checkout@v4" }, ...steps, { run: "echo done" }]
})

const select = (jobs: Record<string, unknown>) =>
  ci(assemble("org/project", "a".repeat(40), [
    readWorkflow(".github/workflows/ci.yml", JSON.stringify({ on: "push", jobs }), { applied: true })
  ]))

describe("setup selections across jobs", () => {
  it("changes the target key when a lone job changes its Composer or coverage request", () => {
    const script = (setup: SetupStep) => {
      const plan = planSteps(imported([setup]))
      assert(plan._tag === "Success")
      return plan.success.targets[0]?.script
    }
    const threadSafe = script({ ...php, env: { phpts: "zts" } })
    expect(threadSafe).toContain("env.phpts=zts")
    const composer = script({ ...php, with: { ...php.with, tools: "composer" } })
    const coverage = script({ ...php, with: { ...php.with, coverage: "none" } })
    expect(composer).toContain("tools=composer")
    expect(coverage).toContain("coverage=none")
    expect(new Set([script(php), composer, coverage, threadSafe]).size).toBe(4)
  })

  it("keeps PHP setup options on their own legs even at the same PHP version", () => {
    const matrixPhp = { "php-version": "${{ matrix.php }}", tools: "composer", coverage: "none" }
    const inventory = select({
      unit: job([{ uses: php.uses, with: matrixPhp }], { php: ["8.2", "8.3"] }),
      other: job([php])
    })
    const plan = planSteps(inventory)
    assert(plan._tag === "Success")
    expect(plan.success.legs).toHaveLength(3)
    const output = renderFiles(inventory, plan.success, {}, () => planSteps(inventory, false))
    assert(output._tag === "Success")
    const file = output.success.find((item) => item.path === workflowPath)
    assert(file)
    const actions = emittedSetup((parse(file.content) as Workflow).jobs.ci!.steps, php)
    expect(actions).toHaveLength(3)
    for (const leg of plan.success.legs) {
      const tool = leg.toolchains.find((entry) => entry.name === "php")
      assert(tool)
      expect(actions).toContainEqual({
        if: `matrix.leg == ${leg.id}`,
        uses: php.uses,
        with: {
          "php-version": tool.version,
          ...(tool.job?.endsWith(":unit") ? { tools: "composer", coverage: "none" } : {})
        }
      })
    }
    for (const extra of [{ tools: "composer" }, { coverage: "none" }]) {
      const setup = { ...php, with: { ...php.with, ...extra } }
      expect(emittedSetup(generate([setup]), setup)).toEqual([setup])
    }
  })

  it("keeps each OTP and Elixir pair on its own leg, away from an unrelated job", () => {
    const inventory = select({
      unit: job([{
        uses: beam.uses,
        with: { "otp-version": "${{ matrix.otp }}", "elixir-version": "${{ matrix.ex }}" }
      }], { include: [{ otp: "26", ex: "1.16" }, { otp: "27", ex: "1.17" }] }),
      plain: job([])
    })
    const plan = planSteps(inventory)
    assert(plan._tag === "Success")
    const output = renderFiles(inventory, plan.success, {}, () => planSteps(inventory, false))
    assert(output._tag === "Success")
    const file = output.success.find((item) => item.path === workflowPath)
    assert(file)
    const workflow = parse(file.content) as Workflow
    const actions = emittedSetup(workflow.jobs.ci!.steps, beam)
    expect(plan.success.legs).toHaveLength(3)
    expect(actions).toHaveLength(2)
    for (const [otp, elixir] of [[26, "1.16"], [27, "1.17"]] as const) {
      const leg = plan.success.legs.find((row) => row.toolchains.some((t) => t.version === elixir))
      assert(leg)
      expect(actions).toContainEqual({
        if: `matrix.leg == ${leg.id}`,
        uses: beam.uses,
        with: { "otp-version": otp, "elixir-version": elixir }
      })
    }
  })

  it("keeps a matrix axis named after an input that only reads like a secret", () => {
    const steps = { "runs-on": "ubuntu-latest", steps: [{ run: "make test" }] }
    const inventory = select({ test: { ...steps, strategy: { matrix: { "persist-credentials": [true, false] } } } })
    expect(inventory.jobs.map((entry) => variantsOf(entry).length)).toEqual([2])
  })

  it("accepts OTP alone without adding Elixir", () => {
    const otp = { uses: beam.uses, with: { "otp-version": "26" } }
    expect(emittedSetup(generate([otp]), otp)).toEqual([{ uses: beam.uses, with: { "otp-version": 26 } }])
  })

  it("runs each job's own Julia, Dart, Haskell, Crystal, Clojure or Vim setup on its own leg", () => {
    const steps = {
      julia: { uses: "julia-actions/setup-julia@v3", with: { version: "${{ matrix.v }}", arch: "${{ matrix.arch }}" } },
      dart: { uses: "dart-lang/setup-dart@v1", with: { sdk: "stable" } },
      ghc: { uses: "haskell-actions/setup@v2", with: { "ghc-version": "9.12.2", "enable-stack": true } },
      crystal: { uses: "crystal-lang/install-crystal@v1" },
      clojure: { uses: "DeLaGuardo/setup-clojure@13.8", with: { lein: "2.12.0", cli: "latest" } },
      vim: { uses: "rhysd/action-setup-vim@v1", with: { neovim: true, version: "v0.10.3" }, env: { CC: "clang" } }
    }
    const matrix = { include: [{ v: "1.10", arch: "x64" }, { v: "1", arch: "x86" }] }
    const inventory = select({
      ...Object.fromEntries(
        Object.entries(steps).map(([name, step]) => [name, job([step], name === "julia" ? matrix : undefined)])
      ),
      older: job([{ uses: steps.dart.uses, with: { sdk: "3.1" } }])
    })
    expect(inventory.jobs).toHaveLength(7)
    const plan = planSteps(inventory)
    assert(plan._tag === "Success")
    expect(plan.success.legs).toHaveLength(8)
    const output = renderFiles(inventory, plan.success, {}, () => planSteps(inventory, false))
    assert(output._tag === "Success")
    const written = (parse(output.success.find((file) => file.path === workflowPath)!.content) as Workflow).jobs.ci!
      .steps
      .filter((step) => typeof step.if === "string" && step.if.startsWith("matrix.leg == "))
    // Each step runs on the leg of the job that asked for it, and on no other.
    const byJob = written.map(({ if: guard, ...step }) => {
      const leg = plan.success.legs.find((entry) => guard === `matrix.leg == ${entry.id}`)
      return [leg?.toolchains.find((tool) => tool.action === step.uses)?.job, step] as const
    })
    expect(byJob).toHaveLength(8)
    for (
      const [name, step] of [
        ["julia", { uses: steps.julia.uses, with: { version: "1.10", arch: "x64" } }],
        ["julia", { uses: steps.julia.uses, with: { version: 1, arch: "x86" } }],
        ["dart", steps.dart],
        ["older", { uses: steps.dart.uses, with: { sdk: "3.1" } }],
        ["ghc", { uses: steps.ghc.uses, with: { "ghc-version": "9.12.2", "enable-stack": "true" } }],
        ["crystal", steps.crystal],
        ["clojure", steps.clojure],
        ["vim", { ...steps.vim, with: { neovim: "true", version: "v0.10.3" } }]
      ] as const
    ) expect(byJob).toContainEqual([`ci.yml:${name}`, step])
  })

  it("says why it leaves out a setup that is late, repeated, or given what only its workflow knows", () => {
    const julia = { uses: "julia-actions/setup-julia@v3", with: { version: "1" } }
    const arch = { ...julia, with: { version: "1", arch: "${{ matrix.arch }}" } }
    const jobs = {
      late: job([{ run: "echo first" }, julia]),
      twice: job([julia, julia]),
      computed: job([{ ...julia, with: { version: "${{ github.run_id }}" } }]),
      missing: job([arch], { v: ["1"] }),
      empty: job([arch], { arch: [""] }),
      shell: job([{ ...julia, with: { version: "1", project: "a; echo" } }])
    }
    const read = readWorkflow(".github/workflows/ci.yml", JSON.stringify({ on: "push", jobs }), { applied: true })
    const once = "requires a single unconditional setup before commands"
    const matrix = "has an unsupported runtime selection in the matrix"
    const plain = "requires a release and plain text or one matrix value in each input"
    const reasons = assemble("org/project", "a".repeat(40), [read]).jobs.map((entry) => [
      entry.id,
      [once, matrix, plain].filter((rule) => entry.unsupported.some((reason) => reason.detail.includes(rule)))
    ])
    expect(Object.fromEntries(reasons)).toEqual({
      "ci.yml:late": [once],
      "ci.yml:twice": [once],
      "ci.yml:computed": [plain],
      "ci.yml:missing": [plain],
      "ci.yml:empty": [matrix],
      "ci.yml:shell": [plain]
    })
  })

  it("gives a step what its own job's setup action exports, and no other step", () => {
    const steps = {
      infra: { uses: "hashicorp/setup-terraform@v3" },
      lein: { uses: "DeLaGuardo/setup-clojure@13.4", with: { lein: "2.12.0" } },
      dart: { uses: "dart-lang/setup-dart@v1" },
      php
    }
    const inventory = select({
      ...Object.fromEntries(Object.entries(steps).map(([name, step]) => [name, job([step])])),
      plain: job([])
    })
    const plan = planSteps(inventory)
    assert(plan._tag === "Success")
    const names = ["COMPOSER_PROCESS_TIMEOUT", "JAVA_HOME", "LEIN_HOME", "PUB_CACHE", "PUB_TOKEN", "TERRAFORM_CLI_PATH"]
    expect(Object.fromEntries(plan.success.targets.map((target) => [
      target.job,
      names.filter((name) => target.runEnv.includes(name))
    ]))).toEqual({
      "ci.yml:dart": ["JAVA_HOME", "PUB_CACHE"],
      "ci.yml:infra": ["JAVA_HOME", "TERRAFORM_CLI_PATH"],
      "ci.yml:lein": ["JAVA_HOME", "LEIN_HOME"],
      "ci.yml:php": ["COMPOSER_PROCESS_TIMEOUT", "JAVA_HOME"],
      "ci.yml:plain": ["JAVA_HOME"]
    })
    const output = renderFiles(inventory, plan.success, {}, () => planSteps(inventory, false))
    assert(output._tag === "Success")
    const written = output.success.map((file) => file.content).join("\n").split("\n")
    expect(written.filter((line) => /^\s*observe: .*"TERRAFORM_CLI_PATH"/.test(line))).toHaveLength(1)
  })

  it("reads a variable a setup action exports only where that job's own action runs", () => {
    const python = { uses: "actions/setup-python@v5", with: { "python-version": "3.12" } }
    const jobs = {
      command: job([{ uses: "hashicorp/setup-terraform@v3" }, { run: "ls \"$TERRAFORM_CLI_PATH\"" }]),
      expression: job([{ uses: "hashicorp/setup-terraform@v3" }, { run: "ls ${{ env.TERRAFORM_CLI_PATH }}" }]),
      // Crystal's action exports this name too, but this job runs Python's, whose value its steps are not given.
      other: job([python, { run: "make PKG_CONFIG_PATH=\"$PKG_CONFIG_PATH\"" }]),
      // The generated workflow installs this Python itself, and gives `setup-uv` no `python-version` to export.
      uv: job([{ uses: "astral-sh/setup-uv@v6", with: { "python-version": "3.13" } }, { run: "echo \"$UV_PYTHON\"" }])
    }
    const jobsOf = (applied: boolean) =>
      readWorkflow(".github/workflows/ci.yml", JSON.stringify({ on: "push", jobs }), { applied }).jobs
    const read = (applied: boolean) => {
      const found = jobsOf(applied)
      return Object.fromEntries(found.map((entry) => [
        entry.id,
        entry.unsupported.map((reason) => reason.detail).filter((detail) => /_PATH\b|UV_PYTHON/.test(detail))
      ]))
    }
    const other = [expect.stringContaining("reads PKG_CONFIG_PATH, which a setup action sets on GitHub")]
    const uv = [expect.stringContaining("reads UV_PYTHON, which a setup action sets on GitHub")]
    expect(read(true)).toEqual({
      "ci.yml:command": [],
      "ci.yml:expression": [],
      "ci.yml:other": other,
      "ci.yml:uv": uv
    })
    // The expression is filled in from the variable when the step runs, not with nothing when it is read.
    expect(jobsOf(true).find((entry) => entry.id === "ci.yml:expression")!.steps[0]!.runner)
      .toContain("${TERRAFORM_CLI_PATH-}")
    expect(read(false)).toEqual({
      "ci.yml:command": [expect.stringContaining("reads TERRAFORM_CLI_PATH, which a setup action sets on GitHub")],
      "ci.yml:expression": [expect.stringContaining("env.TERRAFORM_CLI_PATH is set by a setup action")],
      "ci.yml:other": other,
      "ci.yml:uv": uv
    })
  })

  it("preserves the Nix path per leg and exposes it only to the job requesting it", () => {
    const setup = { ...nix, with: { nix_path: "nixpkgs=channel:nixos-unstable" } }
    const inventory = select({ channel: job([setup]), defaults: job([nix]), other: job([]) })
    expect(inventory.jobs).toHaveLength(3)
    const plan = planSteps(inventory)
    assert(plan._tag === "Success")
    expect(plan.success.legs).toHaveLength(3)
    const target = plan.success.targets.find((t) => t.job === "ci.yml:channel")
    assert(target)
    expect(target.script).toContain("nix_path=nixpkgs=channel:nixos-unstable")
    expect(plan.success.targets.filter((t) => t.runEnv.includes("NIX_PATH")).map((t) => t.job))
      .toEqual(["ci.yml:channel"])
    const output = renderFiles(inventory, plan.success, {}, () => planSteps(inventory, false))
    assert(output._tag === "Success")
    const file = output.success.find((item) => item.path === workflowPath)
    assert(file)
    const steps = emittedSetup((parse(file.content) as Workflow).jobs.ci!.steps, nix)
    const leg = plan.success.legs.find((l) => l.labels.includes(target.label))
    assert(leg)
    expect(steps).toHaveLength(2)
    expect(steps).toContainEqual({ ...setup, if: `matrix.leg == ${leg.id}` })
    const jobs = { check: job([setup, { run: "echo ${{ env.NIX_PATH }}" }]) }
    const read = (applied: boolean) =>
      readWorkflow(".github/workflows/ci.yml", JSON.stringify({ on: "push", jobs }), { applied })
    expect(read(true).jobs[0]!.steps[0]!.runner).toContain("${NIX_PATH-}")
    expect(ci(assemble("org/project", "a".repeat(40), [read(false)])).jobs).toHaveLength(0)
  })

  it("keeps distinct Nix action pins separate even without a runtime version", () => {
    const pin = "cachix/install-nix-action@" + "a".repeat(40)
    const plan = planSteps(select({ a: job([nix]), b: job([{ uses: pin }]), c: job([]) }))
    assert(plan._tag === "Success")
    expect(plan.success.legs.map((leg) => leg.toolchains[0]?.action ?? "").sort()).toEqual(["", pin, nix.uses])
  })

  it("rejects repeated or reordered setup, invalid matrix cells and mismatched OTP", () => {
    const matrix = { ...php, with: { "php-version": "${{ matrix.php }}" } }
    expect(
      select({
        repeated: job([php, php]),
        late: job([{ run: "echo first" }, php]),
        bad: job([matrix], { php: ["8.3", "invalid"] }),
        absent: job([matrix]),
        missingCell: job([matrix], { include: [{ php: "8.3" }, { other: "8.4" }] }),
        emptyCell: job([matrix], { php: ["8.3", ""] }),
        objectCell: job([matrix], { php: [{ version: "8.3" }] }),
        nestedCell: job([{ uses: beam.uses, with: { "otp-version": "${{ matrix.pair.otp }}" } }], {
          pair: [{ otp: "27" }, { elixir: "1.17" }]
        }),
        mismatched: job([{ uses: beam.uses, with: { "otp-version": "26", "elixir-version": "1.17-otp-27" } }])
      }).jobs
    ).toEqual([])
  })
})

describe("setup steps repeated from the repository", () => {
  it("names a tool one job sets up twice with different inputs", () => {
    const plan = planSteps(select({
      test: job([java("21"), { ...java("21"), with: { ...java("21").with, cache: "maven" } }])
    }))
    assert(plan._tag === "Success")
    expect(plan.success.toolchains.find((tool) => tool.name === "java")?.setup).toBeUndefined()
    expect(plan.success.notes.join("\n")).toContain("java is not installed by the generated workflow")
  })

  const java = (version: unknown, distribution = "temurin", ref = "v5") => ({
    uses: `actions/setup-java@${ref}`,
    with: { "java-version": version, distribution }
  })
  const workflowOf = (inventory: ReturnType<typeof select>) => {
    const plan = planSteps(inventory)
    assert(plan._tag === "Success")
    const output = renderFiles(inventory, plan.success, {}, () => planSteps(inventory, false))
    assert(output._tag === "Success")
    const file = output.success.find((item) => item.path === workflowPath)
    assert(file)
    return { text: file.content, notes: plan.success.notes, workflow: parse(file.content) as Workflow }
  }

  it("installs the Java, Ruby, uv, sbt and Flutter releases the jobs ask for, with their own inputs", () => {
    const { text, workflow } = workflowOf(select({
      jvm: job([java("21"), { uses: "sbt/setup-sbt@v1" }]),
      ruby: job([{ uses: "ruby/setup-ruby@v1", with: { "ruby-version": "3.4", "bundler-cache": true } }]),
      python: job([
        { uses: "astral-sh/setup-uv@v6", with: { version: "0.9.1", "python-version": "3.13", "enable-cache": true } }
      ]),
      mobile: job([{ uses: "subosito/flutter-action@v2", with: { "flutter-version": "3.35.0", channel: "beta" } }])
    }))
    const steps = workflow.jobs.ci!.steps.filter((step) => /setup-(?!node)|flutter/.test(String(step.uses)))
    expect(steps).toEqual([
      { uses: "actions/setup-python@v5", with: { "python-version": "3.13" } },
      { uses: "subosito/flutter-action@v2", with: { "flutter-version": "3.35.0", channel: "beta" } },
      { uses: "actions/setup-java@v5", with: { "java-version": 21, distribution: "temurin" } },
      { uses: "ruby/setup-ruby@v1", with: { "ruby-version": "3.4" } },
      { uses: "sbt/setup-sbt@v1" },
      { uses: "astral-sh/setup-uv@v6", with: { version: "0.9.1", "enable-cache": "true" } }
    ])
    expect(text).not.toContain("has no known setup action")
  })

  it("keeps uv cache inputs off the leg that only asks for the same version", () => {
    const uses = "astral-sh/setup-uv@v6"
    const version = "0.9.1"
    const plain = { uses, with: { version } }
    const cached = { uses, with: { version, "enable-cache": "true" } }
    for (const [a, b] of [[plain, cached], [cached, plain]] as const) {
      const inventory = select({ a: job([a]), b: job([b]) })
      const plan = planSteps(inventory)
      assert(plan._tag === "Success")
      expect(plan.success.legs).toHaveLength(2)
      const { workflow } = workflowOf(inventory)
      const steps = workflow.jobs.ci!.steps.filter((step) => step.uses === uses)
      expect(steps).toHaveLength(2)
      for (const target of plan.success.targets) {
        const leg = plan.success.legs.find((entry) => entry.labels.includes(target.label))
        assert(leg)
        expect(steps).toContainEqual({ ...(target.job === "ci.yml:a" ? a : b), if: `matrix.leg == ${leg.id}` })
      }
    }
  })

  it("keeps a channel default when another job pins a release of the same action", () => {
    const uses = "subosito/flutter-action@v2"
    const latest = { uses, with: { channel: "stable" } }
    const pinned = { uses, with: { channel: "stable", "flutter-version": "3.32.5" } }
    for (const [a, b] of [[latest, pinned], [pinned, latest]] as const) {
      const inventory = select({ a: job([a]), b: job([b]) })
      const plan = planSteps(inventory)
      assert(plan._tag === "Success")
      expect(plan.success.legs).toHaveLength(2)
      const { workflow, text, notes } = workflowOf(inventory)
      const steps = workflow.jobs.ci!.steps.filter((step) => step.uses === uses)
      expect(steps).toHaveLength(2)
      expect(text).not.toContain("version-flutter")
      expect(notes.join("\n")).not.toContain("sets it up with no version")
      for (const t of plan.success.targets) {
        const leg = plan.success.legs.find((l) => l.labels.includes(t.label))
        assert(leg)
        expect(steps).toContainEqual({ ...(t.job === "ci.yml:a" ? a : b), if: `matrix.leg == ${leg.id}` })
      }
    }
  })

  it("gives each matrix leg its own release through one step", () => {
    const { workflow } = workflowOf(select({ test: job([java("${{ matrix.java }}")], { java: ["17", "21"] }) }))
    expect(emittedSetup(workflow.jobs.ci!.steps, java(""))).toEqual([
      { uses: "actions/setup-java@v5", with: { "java-version": "${{ matrix.version-java }}", distribution: "temurin" } }
    ])
  })

  it("keeps distinct pins and distributions on their own legs, including in target keys", () => {
    const pin = "b".repeat(40)
    const inventory = select({
      a: job([java("21")]),
      b: job([java("21", "temurin", pin)]),
      c: job([java("21", "zulu", pin)])
    })
    const plan = planSteps(inventory)
    assert(plan._tag === "Success")
    expect(plan.success.legs).toHaveLength(3)
    const { workflow } = workflowOf(inventory)
    const steps = emittedSetup(workflow.jobs.ci!.steps, java(""))
    expect(steps).toHaveLength(3)
    for (const t of plan.success.targets) {
      const leg = plan.success.legs.find((l) => l.labels.includes(t.label))
      assert(leg)
      const ref = t.job === "ci.yml:a" ? "v5" : pin
      const distribution = t.job === "ci.yml:c" ? "zulu" : "temurin"
      expect(steps).toContainEqual({ ...java(21, distribution, ref), if: `matrix.leg == ${leg.id}` })
      expect(t.script).toContain(`actions/setup-java@${ref}`)
      expect(t.script).toContain(distribution)
    }
  })

  it("keeps distinct pins on their own legs without giving either to an unrelated job", () => {
    const inventory = select({ a: job([java("17", "temurin", "v4")]), b: job([java("21")]), other: job([]) })
    const plan = planSteps(inventory)
    assert(plan._tag === "Success")
    const { workflow } = workflowOf(inventory)
    const steps = emittedSetup(workflow.jobs.ci!.steps, java(""))
    expect(steps).toHaveLength(2)
    for (const leg of plan.success.legs) {
      const own = steps.filter((s) => s.if === `matrix.leg == ${leg.id}`)
      const t = plan.success.targets.find((t) => leg.labels.includes(t.label))
      assert(t)
      if (t.job === "ci.yml:other") expect(own).toEqual([])
      else expect(own[0]?.uses).toBe(t.job === "ci.yml:a" ? "actions/setup-java@v4" : "actions/setup-java@v5")
    }
    const [first, ...rest] = plan.success.legs
    assert(first)
    expect(
      renderFiles(inventory, { ...plan.success, legs: [{ ...first, id: "not-a-leg" }, ...rest] }, {}, () => plan)._tag
    )
      .toBe("Failure")
  })

  it("keeps a lone job's setup pin in the target key and ignores unrelated votes", () => {
    const inventory = select({ test: job([java("21", "temurin", "v5")]) })
    const tool = inventory.toolchains.find((t) => t.name === "java")!
    const unrelated = { ...tool, source: "other.yml", job: "other.yml:excluded", action: "actions/setup-java@v4" }
    const { workflow } = workflowOf({ ...inventory, toolchains: [...inventory.toolchains, unrelated, unrelated] })
    expect(emittedSetup(workflow.jobs.ci!.steps, java(""))[0]?.uses).toBe("actions/setup-java@v5")
    const plan = planSteps(inventory)
    assert(plan._tag === "Success")
    expect(plan.success.targets[0]!.script).toContain("actions/setup-java@v5")
  })

  it("says so, and installs nothing, when only the original workflow can supply the input", () => {
    const inventory = select({ a: job([java("21", "${{ matrix.dist }}")], { dist: ["zulu", "temurin"] }) })
    const { notes, text, workflow } = workflowOf(inventory)
    expect(emittedSetup(workflow.jobs.ci!.steps, java(""))).toEqual([])
    expect(text).toContain("has no known setup action")
    expect(notes.some((note) => note.startsWith("java is not installed by the generated workflow"))).toBe(true)
  })
})

describe("setup requests a local replay cannot check", () => {
  const read = (applied: boolean, step: unknown) =>
    ci(assemble("org/project", "a".repeat(40), [
      readWorkflow(".github/workflows/ci.yml", JSON.stringify({ on: "push", jobs: { test: job([step]) } }), { applied })
    ])).jobs.length

  it("generates PHP extensions but leaves the job out of a replay", () => {
    const setup = { ...php, with: { ...php.with, tools: "composer:v2", coverage: "none", extensions: "intl, redis" } }
    expect(emittedSetup(generate([setup]), setup)).toEqual([setup])
    expect(read(true, setup)).toBe(1)
    expect(read(false, setup)).toBe(0)
    expect(read(false, { ...php, with: { ...php.with, tools: "composer:v2", coverage: "none" } })).toBe(1)
  })

  it("runs a job past harden-runner only when it audits and blocks nothing", () => {
    const harden = (inputs?: unknown) => ({
      uses: "step-security/harden-runner@v2",
      ...(inputs === undefined ? {} : { with: inputs })
    })
    for (const applied of [true, false]) {
      expect(read(applied, harden({ "egress-policy": "audit" }))).toBe(1)
      expect(read(applied, harden({ "egress-policy": "audit", "disable-sudo": false, "disable-telemetry": true })))
        .toBe(1)
      for (
        const inputs of [
          undefined,
          {},
          { "egress-policy": "block", "allowed-endpoints": "github.com:443" },
          { "egress-policy": "${{ vars.POLICY }}" },
          { "egress-policy": "audit", "disable-sudo": true },
          { "egress-policy": "audit", "disable-sudo-and-containers": "true" },
          { "egress-policy": "audit", "secure-registry": true },
          { "egress-policy": "audit", "EGRESS-POLICY": "block" }
        ]
      ) expect(read(applied, harden(inputs))).toBe(0)
    }
  })
})

describe("runner setup boundaries", () => {
  it("keeps a dependency on the same runner and refuses to drop it across legs", () => {
    const build = job([php])
    const dependent = (steps: ReadonlyArray<unknown>) => ({ ...job(steps), needs: ["build"] })
    const same = planSteps(select({ build, test: dependent([php]) }))
    assert(same._tag === "Success")
    expect(same.success.targets[1]?.dependencies).toContain(same.success.targets[0]?.label)
    for (const steps of [[], [{ ...php, uses: "shivammathur/setup-php@v2.1" }], [nix]]) {
      const split = planSteps(select({ build, test: dependent(steps) }))
      assert(split._tag === "Failure")
      expect(split.failure.code).toBe("unsupported")
      expect(split.failure.message).toContain("ci.yml:test needs every variant of ci.yml:build")
    }
  })

  it("gives each setup the variables of its workflow, job and step", () => {
    const read = (applied: boolean, jobs: Record<string, unknown>) =>
      ci(assemble("o/r", "a".repeat(40), [
        readWorkflow(
          ".github/workflows/ci.yml",
          JSON.stringify({ on: "push", env: { MIX_ENV: "test", LEVEL: "workflow" }, jobs }),
          { applied }
        )
      ]))
    const pairs = {
      include: [{ pair: { otp: "26.x", elixir: "1.16.x" } }, { pair: { otp: "27.x", elixir: "1.17.x" } }]
    }
    const nested = {
      uses: beam.uses,
      with: { "otp-version": "${{ matrix.pair.otp }}", "elixir-version": "${{ matrix.pair.elixir }}" }
    }
    const inventory = read(true, {
      elixir: {
        ...job([{ ...nested, env: { LEVEL: "step" } }], pairs),
        env: { MIX_ENV: "prod" },
        "timeout-minutes": 10
      },
      php: job([{ ...php, env: { update: "true" } }]),
      nix: job([nix])
    })
    const plan = planSteps(inventory)
    assert(plan._tag === "Success")
    const output = renderFiles(inventory, plan.success, {}, () => planSteps(inventory, false))
    assert(output._tag === "Success")
    const steps = (parse(output.success.find((file) => file.path === workflowPath)!.content) as Workflow).jobs.ci!.steps
    expect(emittedSetup(steps, beam).map(({ if: _leg, ...step }) => step)).toEqual([
      {
        uses: beam.uses,
        with: { "otp-version": "26.x", "elixir-version": "1.16.x" },
        env: { LEVEL: "step", MIX_ENV: "prod" }
      },
      {
        uses: beam.uses,
        with: { "otp-version": "27.x", "elixir-version": "1.17.x" },
        env: { LEVEL: "step", MIX_ENV: "prod" }
      }
    ])
    expect(emittedSetup(steps, php)[0]?.env).toEqual({ LEVEL: "workflow", MIX_ENV: "test", update: "true" })
    expect(emittedSetup(steps, nix)[0]?.env).toEqual({ LEVEL: "workflow", MIX_ENV: "test" })
    // A replay finds PHP by its version, which a thread-safe or debug build shares.
    const builds = { zts: job([{ ...php, env: { phpts: "zts" } }]), plain: job([php]) }
    expect(read(false, builds).jobs.map((entry) => entry.name)).toEqual(["plain"])
    expect(read(true, builds).jobs).toHaveLength(2)
  })

  it("keeps setups of one version apart when their variables differ", () => {
    const plan = planSteps(select({
      test: { ...job([beam]), env: { MIX_ENV: "test" } },
      same: { ...job([beam]), env: { MIX_ENV: "test" } },
      docs: { ...job([beam]), env: { MIX_ENV: "docs" } }
    }))
    assert(plan._tag === "Success")
    expect(
      plan.success.legs.map((leg) => leg.toolchains.find((tool) => tool.name === "beam")?.env).sort((left, right) =>
        String(left?.MIX_ENV) < String(right?.MIX_ENV) ? -1 : 1
      )
    ).toEqual([{ MIX_ENV: "docs" }, { MIX_ENV: "test" }])
  })

  it("keeps one variable that reads like two apart from the two", () => {
    const plan = planSteps(select({
      one: job([{ ...beam, env: { A: "1 env.B=2" } }]),
      two: job([{ ...beam, env: { A: "1", B: "2" } }])
    }))
    assert(plan._tag === "Success")
    expect(plan.success.legs).toHaveLength(2)
  })

  it("rejects setups with a secret or run-time variable, or a timeout of their own", () => {
    const token = "ghp_" + "a".repeat(36)
    expect(
      select({
        secret: { ...job([php]), env: { TEST: "${{ secrets.TEST }}" } },
        joined: { ...job([php]), env: { TEST: "x ${{ secrets.TEST }}" } },
        literal: { ...job([php]), env: { TEST: token } },
        ownToken: job([{ ...php, env: { TEST: token } }]),
        ownName: job([{ ...php, env: { COMPOSER_TOKEN: "abc123def456" } }]),
        runtime: job([{ ...php, env: { TEST: "${{ github.run_id }}" } }]),
        limit: job([{ ...php, "timeout-minutes": 5 }])
      }).jobs
    ).toEqual([])
    expect(select({ test: job([php, { run: "echo ok", env: { TEST: "1" } }]) }).jobs).toHaveLength(1)
  })

  it("leaves a PHP setup given a secret out of a replay for the secret alone", () => {
    // What the variables hold is unknown then, so the replay must not guess that they ask for another build of PHP.
    const parsed = readWorkflow(
      ".github/workflows/ci.yml",
      JSON.stringify({
        on: "push",
        jobs: { test: job([{ ...php, env: { GITHUB_TOKEN: "${{ secrets.GITHUB_TOKEN }}" } }]) }
      }),
      { applied: false }
    )
    const details = parsed.jobs[0]!.unsupported.map((entry) => entry.detail)
    expect(details.filter((detail) => detail.includes("setup-php"))).toEqual([
      expect.stringContaining("runs with a variable that is a secret"),
      expect.stringContaining("has no command to run")
    ])
  })

  it("rejects a setup whose limit comes from the composite step that runs it", () => {
    const action = JSON.stringify({ runs: { using: "composite", steps: [php] } })
    const read = (step: object) =>
      readWorkflow(
        ".github/workflows/ci.yml",
        JSON.stringify({ on: "push", jobs: { test: job([{ uses: "./.github/actions/php", ...step }]) } }),
        { applied: true, read: (path) => path === ".github/actions/php/action.yml" ? action : undefined }
      ).jobs[0]!.unsupported.map((entry) => entry.detail).filter((detail) => detail.includes("timeout"))
    expect(read({ "timeout-minutes": 5 })).toEqual([
      expect.stringContaining("cannot preserve a timeout during setup")
    ])
    expect(read({})).toEqual([])
  })

  it("overrides the repository default only for the job with explicit setup", () => {
    const inventory = select({ test: job([php]), plain: job([]) })
    const toolchains = [...inventory.toolchains, { name: "php", source: ".tool-versions", version: "8.2" }]
    const plan = planSteps({ ...inventory, toolchains })
    assert(plan._tag === "Success")
    const versions = plan.success.legs.map((leg) =>
      leg.toolchains.filter((t) => t.name === "php").map((t) => t.version)
    )
    expect(versions.sort()).toEqual([["8.2"], ["8.3"]])
  })

  it("rejects ambiguous or nonnumeric setup leg IDs", () => {
    const inventory = select({ build: job([php]), test: job([beam]) })
    const plan = planSteps(inventory)
    assert(plan._tag === "Success")
    const [first, second] = plan.success.legs
    assert(first && second)
    for (const id of [first.id, "0", "1a"]) {
      const legs = [first, { ...second, id }]
      expect(renderFiles(inventory, { ...plan.success, legs }, {}, () => plan)).toMatchObject({
        _tag: "Failure",
        failure: { code: "unsupported", message: "Invalid runner setup in the plan." }
      })
    }
  })

  it("rejects invalid direct plans before rendering setup", () => {
    const inventory = imported([beam])
    const plan = planSteps(inventory)
    assert(plan._tag === "Success")
    const tools = plan.success.toolchains
    const otp = tools.find((tool) => tool.name === "beam")!
    const elixir = tools.find((tool) => tool.name === "elixir")!
    const { version: _unused, ...missing } = elixir
    for (
      const toolchains of [
        [otp, { ...elixir, version: "1.17-otp-26" }],
        [otp, missing],
        [{ ...otp, with: { tools: "composer" } }],
        [{ ...otp, version: "${{ matrix.otp }}" }],
        [{ ...otp, action: php.uses }],
        [{ ...otp, name: "node" }],
        [otp, { ...otp, version: "bad" }],
        [otp, elixir, elixir],
        [{ name: "php", source: ".tool-versions", version: "8.2" }, {
          ...otp,
          name: "php",
          version: "8.3",
          action: php.uses
        }],
        [otp, { name: "beam", source: ".tool-versions", version: "26" }],
        [elixir],
        [otp, { ...elixir, with: { "version-type": "strict" } }],
        [otp, { ...elixir, env: { MIX_ENV: "test" } }],
        [{ ...otp, env: { MIX_ENV: "${{ secrets.TEST }}" } }],
        [{ ...otp, env: { "MIX ENV": "test" } }],
        [{ name: "node", source: "ci.yml", env: { CI: "1" } }],
        [{ ...otp, name: "dart", version: "3.1", action: "dart-lang/setup-dart@main" }],
        [{ ...otp, name: "julia", version: "3.1", action: "dart-lang/setup-dart@v1" }],
        [{
          ...otp,
          name: "dart",
          version: "3.1",
          action: "dart-lang/setup-dart@v1",
          with: { cache: "${{ matrix.c }}" }
        }],
        [{ ...otp, name: "java", version: "21", action: "actions/setup-java@v5" }],
        [{ name: "java", source: "ci.yml", with: { distribution: "zulu" } }],
        [{
          name: "java",
          source: "ci.yml",
          setup: "actions/setup-java@v5",
          with: { "java-version": "20" },
          version: "21"
        }],
        [{ name: "java", source: "ci.yml", setup: "actions/setup-java@${{ matrix.ref }}" }],
        [{ name: "java", source: "ci.yml", setup: "actions/setup-java@v5", version: "${{ matrix.jdk }}" }],
        [{ name: "java", source: "ci.yml", setup: "ruby/setup-ruby@v1" }],
        [{ name: "node", source: "ci.yml", setup: "actions/setup-node@v5" }],
        [{ name: "java", source: "ci.yml", setup: "actions/setup-java@v5", action: "actions/setup-java@v5" }],
        [{ name: "java", source: "ci.yml", setup: "actions/setup-java@v5", with: { distribution: "${{ matrix.d }}" } }],
        [{ name: "sbt", source: "ci.yml", setup: "sbt/setup-sbt@v1", with: { unknown: "true" } }],
        [otp, { ...elixir, action: "erlef/setup-beam@v1.2" }],
        [{ ...otp, name: "nix", action: nix.uses }]
      ]
    ) {
      const result = renderFiles(inventory, { ...plan.success, toolchains }, {}, () => plan)
      expect(result._tag).toBe("Failure")
    }
  })
})
