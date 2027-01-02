/**
 * Check tracked test files against the suites selected by CI.
 *
 * `test-script-wiring.test.mjs` proves a package's tests are reachable. This contract goes to the file: a suite that
 * no target reads, a target that no CI step selects, and a glob that misses an extension each leave tests that can
 * break without anyone noticing. A new test file needs a target whose inputs hold it and a step that selects it.
 */
import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { join, posix } from "node:path"
import { describe, it } from "node:test"
import ts from "typescript"
import * as Yaml from "yaml"
import { releaseGates } from "../../../.smithers/flows/release/release-gates.mjs"
import { nativeTests } from "../../../.smithers/flows/test/coding-native-gate.mjs"
import { historicalTests } from "../../smithers/build/build-cli/test/historical/suites.mjs"
import { requiredCommands, selects, testLabels } from "./workflow-jobs.mjs"
import { listFiles } from "./check-tracked-hygiene.mjs"
import { repoRoot } from "../scripts/workspace-packages.mjs"

/**
 * @typedef {object} Row The fields of a target index row that say which files the target runs.
 * @property {string} label
 * @property {string} package
 * @property {string} name
 * @property {boolean} [exclusive]
 * @property {string} rule
 * @property {readonly string[]} kinds
 * @property {readonly { kind: string, path?: string, pattern?: string, exclude?: readonly string[] }[]} [inputs]
 */

/**
 * @typedef {object} Runs
 * @property {readonly string[]} labels Labels and label patterns that `smthrs ci` or `smthrs test` is given.
 * @property {readonly string[]} files Test files, or globs over them, that a step names itself.
 */

const testFile = /\.(?:test|spec)\.(?:[cm]?[jt]sx?|vibe)$/
const fixture = /(?:^|\/)(?:__)?fixtures?(?:__)?\//

const buildCli = "packages/smithers/build/build-cli"
const historical = buildCli + "/test/historical"
const verifyLean = /^(?:pnpm exec )?smthrs build '\/\/:verifyLean'(?= |$)/

const directTest = /^(?:node (?:--import[= ]\S+ )*--test|bun test|(?:pnpm (?:--dir \S+ )?exec )?vitest run) /
// Even a successful filtered run can have selected no tests in a named file.
const filteredTest = /(?:^| )(?:-t|--(?:test-only|test-name-pattern|test-skip-pattern|test-rerun-failures|testNamePattern|only))(?:[= ]|$)/

/**
 * What the steps of a workflow run, less the jobs whose failure it ignores.
 *
 * @returns {Runs}
 */
export const runsOf = (workflow) => {
  const labels = []
  const files = []
  for (const job of Object.values(workflow.jobs)) {
    let installed = false
    for (const { command, folder } of requiredCommands({ defaults: workflow.defaults, jobs: { job } })) {
      labels.push(...testLabels(command))
      // The proof target is a build. Only its historical runner executes
      // these Node files. Never count arbitrary inputs of build targets.
      if (folder === "." && verifyLean.test(command) && !filteredTest.test(command)) {
        files.push(...historicalTests.map((name) => posix.join(historical, name)))
      }
      if (folder === "." && command === 'node apps/mvp/scripts/factory/setup.mjs "$RUNNER_TEMP/factory-host"') {
        installed = true
      }
      if (!directTest.test(command) || filteredTest.test(command)) continue
      for (const word of command.split(/[\s"']+/)) {
        if (!testFile.test(word)) continue
        // setup.mjs copies these scripts verbatim. An installation is local to
        // one runner and cannot supply a test earlier in the same job.
        const host = "$RUNNER_TEMP/factory-host/"
        if (word.startsWith(host)) {
          if (installed && word.startsWith(host + "apps/mvp/scripts/factory/")) files.push(word.slice(host.length))
        } else files.push(posix.join(folder, word))
      }
    }
  }
  return { labels, files }
}

/** Type checks and linters read test files and run none. The index counts some of them as tests. */
const readsOnly = (row) => /(?:check|lint|importRules)$/i.test(row.name)

// The native launcher needs the whole tree to build a host. Count just the
// fixtures it actually invokes, keeping the installed-guest cases separate.
const nativeLauncher = "//.smithers/flows:codingNative"
const nativeFiles = nativeTests.filter((file) => file !== "moved-off-agent-dispatch.test.ts")
  .map((file) => `.smithers/flows/test/${file}`)

/** Whether the globs of `row` are the tests it runs. A Node runner that names its test files first lists the rest as data. */
const runsItsGlobs = (row) =>
  row.kinds.includes("test") && row.label !== nativeLauncher &&
  !(row.rule === "NodeTest" && testFile.test(row.inputs?.[0]?.path ?? ""))

/** The folder of the closest `PACKAGE.ts` above `file`. A target's globs reach no further than its own. */
const packageOf = (file, packages) => {
  let directory = posix.dirname(file)
  while (directory !== "." && !packages.has(directory)) directory = posix.dirname(directory)
  return directory === "." ? "" : directory
}

// One Node process runs the repository scans in order. Count only the
// runner's side-effect imports that are also declared on its target.
const conformanceRunner = "packages/repo-targets/conformance/repositoryConformance.test.ts"

function conformanceSuites(row, read) {
  if (row.rule !== "NodeTest" || row.inputs?.[0]?.path !== conformanceRunner) return []
  const tree = ts.createSourceFile(conformanceRunner, read(conformanceRunner), ts.ScriptTarget.Latest)
  const suites = []
  for (const node of tree.statements) {
    if (!ts.isImportDeclaration(node) || node.importClause || !ts.isStringLiteral(node.moduleSpecifier)) continue
    const name = node.moduleSpecifier.text
    if (!/^\.\/[^/]+\.test\.ts$/.test(name)) continue
    const file = posix.join(posix.dirname(conformanceRunner), name)
    if (row.inputs.some((input) =>
      input.pattern && posix.matchesGlob(file, input.pattern) &&
      !(input.exclude ?? []).some((pattern) => posix.matchesGlob(file, pattern))
    )) suites.push(file)
  }
  return suites
}

/**
 * The test files in `files` that no target a workflow selects reads, and no step names.
 *
 * @param {readonly string[]} files Every tracked file.
 * @param {readonly Row[]} rows The target index.
 * @param {Runs} runs
 */
export const unreachedTests = (files, rows, runs, read = (file) => readFileSync(join(repoRoot, file), "utf8")) => {
  const packages = new Set(files.filter((file) => posix.basename(file) === "PACKAGE.ts").map(posix.dirname))
  const selected = rows.filter((row) =>
    row.kinds.includes("test") && !readsOnly(row) &&
    runs.labels.some((label) => selects(label, row.package, row.name, row.exclusive))
  )
  const named = new Set([
    ...runs.files,
    ...selected.flatMap((row) => conformanceSuites(row, read)),
    ...(selected.some((row) => row.label === nativeLauncher) ? nativeFiles : []),
    ...selected.flatMap((row) => (row.inputs ?? []).flatMap((input) => input.kind === "file" ? input.path ?? [] : []))
  ])
  const globs = Map.groupBy(selected.filter(runsItsGlobs), (row) => row.package)
  return files.filter((file) => {
    if (!testFile.test(file) || fixture.test(file) || named.has(file)) return false
    if (runs.files.some((pattern) => pattern.includes("*") && posix.matchesGlob(file, pattern))) return false
    return !(globs.get(packageOf(file, packages)) ?? []).some((row) =>
      (row.inputs ?? []).some((input) =>
        input.pattern !== undefined && posix.matchesGlob(file, input.pattern) &&
        !(input.exclude ?? []).some((pattern) => posix.matchesGlob(file, pattern))
      )
    )
  })
}

// Keep a finite list. Excusing a folder would silently exempt the next suite added to it.
const checkGaps = (missing, groups) => {
  const expected = new Set()
  for (const { reason, files } of groups) {
    assert.ok(reason.trim() && files.length > 0, "each gap needs files and a reason")
    for (const file of files) {
      assert.ok(!expected.has(file), `duplicate test gap: ${file}`)
      expected.add(file)
    }
  }
  const actual = new Set(missing)
  assert.deepEqual(
    {
      unselected: missing.filter((file) => !expected.has(file)),
      stale: [...expected].filter((file) => !actual.has(file))
    },
    { unselected: [], stale: [] },
    "give unselected tests a CI target and remove stale paths from test-reach-gaps.json"
  )
}

describe("test reach", () => {
  it("checks each tracked test against workflow commands and the declared gaps", () => {
    // Use the same inventory for Git, jj and a confined target's projection without VCS metadata.
    const files = listFiles(repoRoot, { includeUntracked: true, projectedTree: true })
    assert.ok(files.includes("packages/repo-targets/contracts/test-reach.test.mjs"), "missing contract sources")
    const directory = join(repoRoot, ".github/workflows")
    const runs = readdirSync(directory).filter((name) => /\.ya?ml$/.test(name))
      .map((name) => runsOf(Yaml.parse(readFileSync(join(directory, name), "utf8"))))
    const rows = JSON.parse(readFileSync(join(repoRoot, ".smithers/target-index.json"), "utf8"))
    const unreached = unreachedTests(files, rows, {
      // The release workflow starts one flow, which runs these gates.
      labels: [
        ...runs.flatMap((run) => run.labels),
        ...releaseGates.filter((gate) => gate.releaseOnly && (gate.verb === "test" || gate.verb === "ci"))
          .flatMap((gate) => [gate.target, ...(gate.additionalTargets ?? [])])
      ],
      files: runs.flatMap((run) => run.files)
    })
    const gaps = JSON.parse(readFileSync(new URL("./test-reach-gaps.json", import.meta.url), "utf8"))
    checkGaps(unreached, gaps)
  })

  it("keeps the historical Node suites on the required Lean build path", () => {
    const read = (file) => readFileSync(join(repoRoot, file), "utf8")
    const rows = JSON.parse(read(".smithers/target-index.json"))
    const gate = rows.find((row) => row.label === "//:verifyLean")
    assert.equal(gate?.rule, "Shell.Build")
    const script = ".github/scripts/ci/verify-lean.sh"
    assert.ok(gate.inputs.some((input) => input.kind === "file" && input.path === script))
    assert.equal(read(script).trimEnd().split("\n").at(-1), "pnpm run verify:lean")
    assert.equal(JSON.parse(read("package.json")).scripts["verify:lean"], "pnpm --recursive --if-present run verify:lean")
    assert.equal(JSON.parse(read(buildCli + "/package.json")).scripts["verify:lean"], "node test/historical/run.mjs")
    const names = readdirSync(join(repoRoot, historical)).filter((name) => name.endsWith(".node.test.mjs")).sort()
    assert.deepEqual(historicalTests, names)
    const selected = runsOf(Yaml.parse(read(".github/workflows/ci.yml"))).files
    for (const name of names) assert.ok(selected.includes(posix.join(historical, name)), name)
  })

  it("credits only the registered suites of an enforced, unfiltered root Lean build", () => {
    const run = "pnpm exec smthrs build '//:verifyLean'"
    const files = (step, job = {}) => runsOf({ jobs: { proofs: { ...job, steps: [step] } } }).files
    const all = files({ run })
    assert.ok(all.includes(historical + "/operation-group.node.test.mjs"))
    assert.deepEqual(all, historicalTests.map((name) => posix.join(historical, name)))
    assert.deepEqual(files({ run }, { "continue-on-error": true }), [])
    for (const step of [
      { run, if: false },
      { run, "continue-on-error": true },
      { run, "working-directory": buildCli },
      { run: "echo " + run },
      { run: run + " || true" },
      { run: run + " --dry-run" },
      { run: run + " --test-name-pattern=some" },
      { run: "pnpm exec smthrs build '//:verifyLeanExtra'" }
    ]) assert.deepEqual(files(step), [])
  })

  it("runs reference checks both by name in CI and through their package docs", () => {
    const files = listFiles(repoRoot, { includeUntracked: true, projectedTree: true })
      .filter((file) =>
        file.startsWith("packages/") && file.endsWith("/scripts/reference-docs.test.mjs") && !fixture.test(file)
      )
    assert.ok(files.length > 0, "no package reference tests found")
    const ci = Yaml.parse(readFileSync(join(repoRoot, ".github/workflows/ci.yml"), "utf8"))
    const labels = requiredCommands(ci).flatMap(({ command }) => testLabels(command))
    const rows = JSON.parse(readFileSync(join(repoRoot, ".smithers/target-index.json"), "utf8"))
    for (const file of files) {
      const pkg = posix.dirname(posix.dirname(file))
      const runner = rows.find((row) => row.label === `//${pkg}:referenceDocs`)
      assert.equal(runner?.rule, "NodeTest", file)
      assert.deepEqual(runner.inputs[0], { kind: "file", path: file }, file)
      assert.ok(labels.some((label) => selects(label, pkg, runner.name, runner.exclusive)), file)
      const docs = rows.find((row) => row.label === `//${pkg}:docs`)
      assert.ok(docs?.dependencies.includes(runner.label), `${pkg}:docs must run ${runner.label}`)
    }
  })

  it("rejects new files in a known directory, stale entries and unexplained gaps", () => {
    const file = "legacy/old.test.ts"
    const group = { reason: "Needs a separate test stack", files: [file] }
    checkGaps([file], [group])
    assert.throws(() => checkGaps([file, "legacy/new.test.ts"], [group]), /unselected/)
    assert.throws(() => checkGaps([], [group]), /stale/)
    assert.throws(() => checkGaps([file], [group, group]), /duplicate/)
    assert.throws(() => checkGaps([file], [{ ...group, reason: " " }]), /reason/)
  })

  it("resolves the native launcher without crediting every test it needs to build the host", () => {
    const row = {
      package: ".smithers/flows",
      label: nativeLauncher,
      name: "codingNative",
      rule: "Shell.Test",
      kinds: ["test"],
      inputs: [{ kind: "glob", pattern: ".smithers/flows/**/*.ts" }]
    }
    const fixture = ".smithers/flows/test/coding-native.test.ts"
    const guest = ".smithers/flows/test/moved-off-agent-dispatch.test.ts"
    const other = ".smithers/flows/test/new.test.ts"
    const files = [".smithers/flows/PACKAGE.ts", fixture, guest, other]
    const missing = (labels) => unreachedTests(files, [row], { labels, files: [] })
    assert.deepEqual(missing([nativeLauncher]), [guest, other])
    assert.deepEqual(missing([]), [fixture, guest, other])
  })

  it("requires the conformance runner, a real import and a declared input", () => {
    const directory = posix.dirname(conformanceRunner)
    const suite = directory + "/ci.test.ts"
    const label = "//packages/repo-targets:repositoryConformance"
    const row = {
      name: "repositoryConformance", package: "packages/repo-targets", label, rule: "NodeTest", kinds: ["test"],
      inputs: [{ kind: "file", path: conformanceRunner }, { kind: "glob", pattern: directory + "/**/*.ts" }]
    }
    const missing = (source, labels = [label]) => unreachedTests(
      [conformanceRunner, suite], [row], { files: [], labels }, () => source
    )
    const run = 'import "./ci.test.ts"'
    assert.deepEqual(missing(run), [])
    assert.deepEqual(missing(run, []), [conformanceRunner, suite])
    assert.deepEqual(missing("// " + run), [suite])
    assert.deepEqual(missing(JSON.stringify(run)), [suite])
    assert.deepEqual(missing('import type { T } from "./ci.test.ts"'), [suite])
    row.inputs[1].exclude = [suite]
    assert.deepEqual(missing(run), [suite])
  })

  it("resolves test paths from the step, job or workflow before applying pnpm --dir", () => {
    const defaults = (folder) => ({ run: { "working-directory": folder } })
    const run = "node --test unit.test.mjs"
    const workflow = {
      defaults: defaults("packages"),
      jobs: {
        first: { steps: [{ run }, { run: "pnpm --dir a exec vitest run a.test.ts" }] },
        second: {
          defaults: defaults("apps"),
          steps: [{ run }, { run, "working-directory": "tools" }]
        }
      }
    }
    assert.deepEqual(runsOf(workflow).files, [
      "packages/unit.test.mjs", "packages/a/a.test.ts", "apps/unit.test.mjs", "tools/unit.test.mjs"
    ])
  })

  it("counts only the Factory scripts installed before the test on the same runner", () => {
    const file = "apps/mvp/scripts/factory/browser.test.mjs"
    const setup = { run: 'node apps/mvp/scripts/factory/setup.mjs "$RUNNER_TEMP/factory-host"' }
    const test = { run: 'node --test --test-concurrency=1 "$RUNNER_TEMP/factory-host/' + file + '"' }
    const files = (...steps) => runsOf({ jobs: { other: { steps: [setup] }, local: { steps } } }).files
    assert.deepEqual(files(setup, test), [file])
    assert.deepEqual(files(setup, { run: test.run.replace("--test ", "--test --test-only ") }), [])
    assert.deepEqual(files({ ...setup, "working-directory": "elsewhere" }, test), [])
    assert.deepEqual(files(test, setup), [])
    assert.deepEqual(files({ ...setup, if: false }, test), [])
    assert.deepEqual(files(setup, { ...test, "continue-on-error": true }), [])
    assert.deepEqual(files(setup, { run: test.run.replace(file, "other.test.mjs") }), [])
  })

  it("ignores mentions, disabled steps, swallowed failures and exclusive targets behind wildcards", () => {
    const file = "a/unit.test.ts"
    const row = {
      package: "a",
      label: "//a:unit",
      name: "unit",
      rule: "NodeTest",
      kinds: ["test"],
      inputs: [{ kind: "file", path: file }]
    }
    const run = "pnpm exec smthrs test '//a:unit'"
    const jobs = {
      disabled: { if: false, steps: [{ run }] },
      required: {
        steps: [
          { run: "echo " + run },
          { run: "# " + run },
          { run, if: "${{ false }}" },
          { run: "cp " + file + " scratch/" },
          { run: "node --test " + file + " || true" },
          { run: "node --test " + file + " | cat" },
          { run: "pnpm exec smthrs lint '//a:unit'" },
          { run: run + " || true" },
          { run: "node --test other.test.ts && echo " + file },
          { run: "node --test valid.test.ts" },
          { run: "bun test --help " + file },
          { run: "node --test --list " + file },
          { run: "node --test --test-name-pattern=missing " + file },
          { run: "node --test --test-skip-pattern .* " + file },
          { run: "bun test --only " + file },
          { run: "vitest run " + file + " -t missing" },
          { run: "pnpm exec vitest run --testNamePattern=missing " + file },
          { run: "node --test # " + file },
          { run: "pnpm exec smthrs ci '//a:*'" }
        ]
      }
    }
    const runs = runsOf({ jobs })
    assert.deepEqual(runs, { labels: ["//a:*"], files: ["valid.test.ts"] })
    const missing = (target, commands) => unreachedTests([file], [target], commands)
    assert.deepEqual(missing(row, runs), [])
    assert.deepEqual(missing({ ...row, kinds: ["build"] }, runs), [file])
    const exclusive = { ...row, exclusive: true }
    assert.deepEqual(missing(exclusive, runs), [file])
    for (const label of [row.label, "//...:unit", "//a/...:unit"]) {
      assert.deepEqual(missing(exclusive, { labels: [label], files: [] }), [])
    }
    for (const label of ["//...", "//a/...", "//a/...:integration", "//ab/...:unit"]) {
      assert.deepEqual(missing(exclusive, { labels: [label], files: [] }), [file])
    }
  })

  it("reports a test that only a canary, a type check, another package or an ignored job reads", () => {
    const glob = (label, pattern, exclude = []) => {
      const [folder, name] = label.slice(2).split(":")
      return { label, package: folder, name, rule: "Vitest", kinds: ["test"], inputs: [{ kind: "glob", pattern, exclude }] }
    }
    const files = [
      "PACKAGE.ts",
      "apps/a/PACKAGE.ts",
      "apps/a/test/Canary.test.ts",
      "apps/a/test/Login.test.ts",
      "apps/a/test/fixtures/sample.test.ts",
      "apps/b/PACKAGE.ts",
      "apps/b/test/One.test.ts",
      "apps/b/test/Slow.benchmark.test.ts",
      "loose/named.test.mjs",
      "loose/globbed.spec.ts",
      "loose/forgotten.test.vibe",
      "loose/native/test/Confinement.test.ts",
      "loose/ui/design/paper.test.mjs",
      "loose/source.ts"
    ]
    const rows = [
      glob("//apps/a:canaryTest", "apps/a/test/Canary*.test.ts"),
      glob("//apps/a:typecheck", "apps/a/test/**/*.ts"),
      glob("//apps/b:test", "apps/b/test/**/*.test.ts", ["apps/b/test/**/*.benchmark.test.ts"]),
      glob("//:conformance", "**/*.ts"),
      glob("//apps/a:unselected", "apps/a/test/**/*.test.ts")
    ]
    const workflow = Yaml.parse(`
jobs:
  required:
    steps:
      - uses: actions/checkout@v7
      - run: pnpm exec smthrs test '//apps/a:canaryTest' '//apps/a:typecheck' --jobs 2 --verbose
      - run: pnpm exec smthrs ci '//apps/b/...' '//:conformance' --verbose
      - run: |
          node --test --test-concurrency=1 \\
            ./loose/named.test.mjs loose/*.spec.ts
      - run: node --test design/paper.test.mjs
        working-directory: loose/ui
      - run: pnpm --dir loose/native exec vitest run test/Confinement.test.ts
  ignored:
    continue-on-error: true
    steps:
      - run: pnpm exec smthrs test '//apps/a:unselected' --verbose
      - run: node --test loose/forgotten.test.vibe
`)
    assert.deepEqual(unreachedTests(files, rows, runsOf(workflow)), [
      "apps/a/test/Login.test.ts",
      "apps/b/test/Slow.benchmark.test.ts",
      "loose/forgotten.test.vibe"
    ])
  })
})
