import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import test from "node:test"

import { repoRoot } from "../scripts/workspace-packages.mjs"
import {
  findPins,
  guardedGroups,
  guardedPackages,
  notesPath,
  suppliedEnv,
  undocumentedPins
} from "./check-test-pins.mjs"

test("finds every outright pin form, whatever the runner prefix", () => {
  const source = [
    `it.fails("a", () => {})`,
    `test.skip("b", () => {})`,
    `it.effect.skip("c", () => {})`,
    `it.live.todo("d")`,
    `describe.skip("e", () => {})`
  ].join("\n")

  assert.deepEqual(findPins(source).map((pin) => [pin.form, pin.title, pin.line]), [
    ["fails", "a", 1],
    ["skip", "b", 2],
    ["skip", "c", 3],
    ["todo", "d", 4],
    ["skip", "e", 5]
  ])
})

test("finds every other spelling of a pin: a table, a variable title, an options object, a literal condition", () => {
  const source = [
    `it.fails.each(["flow.plan", "flow.source"])("provides %s", (name) => {})`,
    `describe.skip.each([1, 2])("row %i", () => {})`,
    `it.skip(titleVariable, () => {})`,
    `it("off by option", { skip: true }, () => {})`,
    `test("todo by option", { timeout: 5_000, todo: "not yet" }, () => {})`,
    `it.skipIf(true)("always skipped", () => {})`,
    `it.runIf(false)("never run", () => {})`
  ].join("\n")

  assert.deepEqual(findPins(source).map((pin) => [pin.form, pin.title, pin.line]), [
    ["fails.each", "provides %s", 1],
    ["skip.each", "row %i", 2],
    ["skip", "titleVariable", 3],
    ["{ skip }", "off by option", 4],
    ["{ todo }", "todo by option", 5],
    ["skipIf(true)", "always skipped", 6],
    ["runIf(false)", "never run", 7]
  ])

  // Options that switch nothing off, a literal condition that runs the test,
  // and a call that merely passes `{ fails: true }` along are not pins.
  const clean = [
    `it("bounded", { timeout: 5_000, skip: false }, () => {})`,
    `it.skipIf(false)("runs", () => {})`,
    `it.runIf(true)("runs too", () => {})`,
    `describe("saga", () => { it("compensates", () => run(step("three", { fails: true }))) })`
  ].join("\n")
  assert.deepEqual(findPins(clean), [])
})

test("an options object is a pin under an opt-in condition, in any argument and beside any other option", () => {
  const source = [
    `const live = process.env.LIVE === "1"`,
    `const skip = !live`,
    `test("a negated read", {`,
    `  skip: !process.env.ACCEPTANCE_COMMIT,`,
    `}, async () => {})`,
    `test("a reason", { skip: process.env.LIVE === "1" ? false : "set LIVE=1" }, () => {})`,
    `it("an alias", { skip: !live }, () => {})`,
    `it("a shorthand", { skip }, () => {})`,
    `it("a nested option", { retry: { count: 1 }, skip: true }, () => {})`,
    `it("options last", () => {}, { "todo": true })`,
    `it.effect.each([{ skip: true }])("a table", { fails: true }, () => {})`,
    `test({ name: "options first", skip: true }, () => {})`
  ].join("\n")
  assert.deepEqual(findPins(source).map((pin) => [pin.form, pin.title, pin.line]), [
    ["{ skip: !process.env.ACCEPTANCE_COMMIT }", "a negated read", 3],
    [`{ skip: process.env.LIVE === "1" ? false : "set LIVE=1" }`, "a reason", 6],
    ["{ skip: !live }", "an alias", 7],
    ["{ skip: skip }", "a shorthand", 8],
    ["{ skip }", "a nested option", 9],
    ["{ todo }", "options last", 10],
    ["{ fails }", "a table", 11],
    ["{ skip }", `{ name: "options first", skip: true }`, 12]
  ])
  assert.deepEqual(findPins(source, new Set(["LIVE", "ACCEPTANCE_COMMIT"])).map((pin) => pin.line), [9, 10, 11, 12])

  const runs = [
    `it("a capability", { skip: process.platform === "win32" }, () => {})`,
    `it("CI", { skip: !process.env.CI }, () => {})`,
    `it("no reason", { skip: "" }, () => {})`,
    `it("off", { skip: undefined, todo: false }, () => {})`,
    `it("a method", { skip() {} }, () => {})`,
    `test.extend({ todo: true })`,
    `run("another function", { skip: true })`,
    `handlers[0]("a computed callee", { skip: true })`,
    `const text = 'it("quoted", { skip: true })'`
  ].join("\n")
  assert.deepEqual(findPins(runs), [])
})

test("an x-prefixed call is a pin, once for a table", () => {
  const source = [
    `xit("one", () => {})`,
    `xtest.each([1, 2])("row %i", () => {})`,
    `xdescribe(name, () => {})`,
    "it.each`a\n${1}`(\"tagged\", { skip: true }, () => {})"
  ].join("\n")
  assert.deepEqual(findPins(source).map((pin) => [pin.form, pin.title]), [
    ["xit", "one"],
    ["xtest", "row %i"],
    ["xdescribe", "name"],
    ["{ skip }", "tagged"]
  ])
})

test("a file TypeScript cannot parse whole still reports its plain options pins, once", () => {
  const source = [
    `error Missing { id: string }`,
    `it("in a .vibe test", { skip: true }, () => {})`
  ].join("\n")
  assert.deepEqual(findPins(source, new Set(), "a.test.vibe").map((pin) => [pin.title, pin.line]), [
    ["in a .vibe test", 2]
  ])
})

test("this package's own environment-gated acceptance test is a registered pin", () => {
  const file = join(repoRoot, "packages/repo-targets/contracts/drift-job.test.mjs")
  const [pin] = findPins(readFileSync(file, "utf8"), suppliedEnv(join(repoRoot, "packages/repo-targets")), file)
  assert.match(pin.title, /^C-PRC-01 /)
  const withoutRow = readFileSync(notesPath, "utf8").split("\n").filter((line) => !line.includes(pin.title)).join("\n")
  assert.deepEqual(
    undocumentedPins(withoutRow, [join(repoRoot, "packages/repo-targets")]).map(({ title }) => title),
    [pin.title]
  )
})

test("a context skip under an opt-in environment condition is a pin, named by its test or helper", () => {
  const inBody = [
    `it("completes a live session", async (ctx) => {`,
    `  if (process.env["SMITHERS_LIVE_MODEL_TESTS"] !== "1") {`,
    `    ctx.skip("live provider tests require SMITHERS_LIVE_MODEL_TESTS=1")`,
    `  }`,
    `  if (!loggedIn()) ctx.skip("log in first")`,
    `})`
  ].join("\n")
  assert.deepEqual(findPins(inBody).map((pin) => [pin.title, pin.line]), [["completes a live session", 3]])

  const oneLine = [
    `const apiKey = process.env.GATEWAY_KEY`,
    `test("calls the gateway", (t) => {`,
    `  if (apiKey === undefined) t.skip("GATEWAY_KEY is unset")`,
    `})`
  ].join("\n")
  assert.deepEqual(findPins(oneLine).map((pin) => [pin.title, pin.line]), [["calls the gateway", 3]])

  const asArgument = `it("live", (context) => { context.skip(process.env.LIVE !== "1", "opt in") })`
  assert.deepEqual(findPins(asArgument).map((pin) => pin.title), ["live"])

  const helper = [
    `it("an earlier offline case", () => {})`,
    `describe("live", () => {`,
    `  const requireLive = (ctx: TestContext): void => {`,
    `    if (process.env.LIVE !== "1") ctx.skip("opt in")`,
    `  }`,
    `  it("answers", (ctx) => { requireLive(ctx) })`,
    `})`
  ].join("\n")
  assert.deepEqual(findPins(helper).map((pin) => [pin.title, pin.line]), [["requireLive", 4]])

  // A capability condition, or a variable the package's test target supplies, is not a pin.
  const capability = [
    `it("needs jj", (ctx) => {`,
    `  if (!jjInstalled) ctx.skip("jj is not installed")`,
    `  if (process.env.SMITHERS_TEST_PG_URL === undefined) ctx.skip("no database")`,
    `})`
  ].join("\n")
  assert.deepEqual(findPins(capability, new Set(["SMITHERS_TEST_PG_URL"])), [])
})

test("a capability gate is not a pin", () => {
  const source = [
    `describe.skipIf(process.platform === "win32")("windows", () => {})`,
    `describe.skipIf(!jjInstalled)("needs jj", () => {})`,
    `describe.skipIf(wasmBytes === undefined)("needs wasm", () => {})`,
    `describe.runIf(Boolean(process.env.CI))("ci only", () => {})`,
    `describe.runIf(Boolean(process.env["CI"]))("ci only, bracketed", () => {})`
  ].join("\n")

  assert.deepEqual(findPins(source), [])

  // A same-file const that reads no environment variable stays a capability
  // gate even when the condition compares it: the binding decides, not the
  // fact that the condition holds an identifier.
  const bound = [
    `const wasmBytes = existsSync(artifact) ? readFileSync(artifact) : undefined`,
    `describe.skipIf(wasmBytes === undefined)("needs wasm", () => {})`
  ].join("\n")
  assert.deepEqual(findPins(bound), [])
})

test("an environment-variable gate is a pin, inline or through a const", () => {
  const inline = `it.live.runIf(process.env.FLOWS_SLOW_TESTS === "1")("slow one", () => {})`
  assert.deepEqual(findPins(inline).map((pin) => pin.title), ["slow one"])

  const nested = `it.runIf(Boolean(process.env.FLOWS_SLOW_TESTS))("slow nested", () => {})`
  assert.deepEqual(findPins(nested).map((pin) => pin.title), ["slow nested"])

  const aliased = [
    `const slowTests = process.env.FLOWS_SLOW_TESTS === "1"`,
    `it.live.runIf(slowTests)("slow two", () => {})`,
    `it.effect.skipIf(!slowTests)("slow three", () => {})`
  ].join("\n")
  assert.deepEqual(findPins(aliased).map((pin) => pin.title), ["slow two", "slow three"])

  // An alias gates the suite wherever it appears, not only as the whole
  // condition: `skipIf(seat === undefined)` is the shape the live suites use.
  const compared = [
    `const seat = process.env.SMITHERS_MIGRATE_SEAT`,
    `describe.skipIf(seat === undefined)("live seat", () => {})`
  ].join("\n")
  assert.deepEqual(findPins(compared).map((pin) => pin.title), ["live seat"])

  // The bracket spelling reads the same variable, and it is the one the
  // integrations live suites and the build-cli codex smoke use.
  const bracketed = `describe.skipIf(process.env["GITHUB_TOKEN"] === undefined)("live", () => {})`
  assert.deepEqual(findPins(bracketed).map((pin) => pin.title), ["live"])

  const bracketedAlias = [
    `const token = process.env['GITHUB_TOKEN']`,
    `describe.skipIf(token === undefined)("live aliased", () => {})`
  ].join("\n")
  assert.deepEqual(findPins(bracketedAlias).map((pin) => pin.title), ["live aliased"])
})

test("follows opt-in aliases transitively, including cycles and shared capability branches", () => {
  const source = [
    `const guard = process.env.SMITHERS_REAL_SANDBOX_JOB === "1"`,
    `const supported = process.platform === "linux"`,
    `const available = supported && guard`,
    `const ready = available && cached.status === 0`,
    `describe.skipIf(!ready)("retained job", () => {})`,
    `it.runIf(ready)("retained result", () => {})`,
    `it("retained context", (ctx) => { if (!ready) ctx.skip("opt in") })`
  ].join("\n")
  assert.deepEqual(findPins(source).map((pin) => pin.title), ["retained job", "retained result", "retained context"])
  assert.deepEqual(findPins(source, new Set(["SMITHERS_REAL_SANDBOX_JOB"])), [])

  const cyclic = [
    `const first = second`,
    `const second = first || enabled`,
    `const enabled = process.env.LIVE === "1"`,
    `const capability = other`,
    `const other = capability || process.platform === "linux"`,
    `describe.skipIf(!first)("cyclic opt in", () => {})`,
    `describe.skipIf(!capability)("cyclic capability", () => {})`
  ].join("\n")
  assert.deepEqual(findPins(cyclic).map((pin) => pin.title), ["cyclic opt in"])
  assert.deepEqual(findPins(cyclic, new Set(["LIVE"])), [])

  const dollarAlias = [
    "const $guard =",
    "  process.env[\"LIVE\"] === \"1\"",
    "const $ready = $guard && process.platform === \"linux\"",
    "it.runIf($ready)(\"dollar alias\", () => {})"
  ].join("\n")
  assert.deepEqual(findPins(dollarAlias).map((pin) => pin.title), ["dollar alias"])
  assert.deepEqual(findPins(dollarAlias, new Set(["LIVE"])), [])
})

test("a variable the package's own test program sets is not a pin", () => {
  const gated = `describe.skipIf(!process.env.SMITHERS_TEST_PG_URL)("real database", () => {})`
  assert.deepEqual(findPins(gated, new Set(["SMITHERS_TEST_PG_URL"])), [])
  assert.deepEqual(findPins(gated, new Set(["OTHER"])).map((pin) => pin.title), ["real database"])

  const fixtureRoot = mkdtempSync(join(repoRoot, "packages/repo-targets/contracts", ".check-test-pins-"))
  try {
    const program = join(fixtureRoot, "matrix.mjs")
    writeFileSync(
      program,
      [
        `const { DROPPED: ignored, ...environment } = process.env`,
        `run({ ...environment, ...(lane ? { SUPPLIED_URL: url } : {}) })`
      ].join("\n")
    )
    writeFileSync(
      join(fixtureRoot, "PACKAGE.ts"),
      `const x = Build({ testProgram: Smithers.file("//${relative(repoRoot, program)}") })\n`
    )
    assert.deepEqual([...suppliedEnv(fixtureRoot)], ["SUPPLIED_URL"])
  } finally {
    rmSync(fixtureRoot, { recursive: true, force: true })
  }
  const smithers = suppliedEnv(join(repoRoot, "packages", "smithers"))
  assert.ok(smithers.has("SMITHERS_HISTORY_TEST_PG_URL"), "the smithers test target's env supplies the history URL")
  assert.ok(!smithers.has("POSTGRES_PASSWORD"), "a service container's env supplies nothing to a test")
  assert.ok(suppliedEnv(join(repoRoot, "packages", "smithers", "flows", "database")).has("SMITHERS_TEST_PG_URL"))
})

test("a variable the package's own test target sets in its env is not a pin", () => {
  const fixtureRoot = mkdtempSync(join(repoRoot, "packages/repo-targets/contracts", ".check-test-pins-"))
  const declare = (source) => {
    writeFileSync(join(fixtureRoot, "PACKAGE.ts"), source)
    return [...suppliedEnv(fixtureRoot)]
  }
  try {
    const service = [
      `const database = Smithers.Docker.Service({`,
      `  image: "postgres",`,
      `  // the container's own settings, never the test's`,
      `  env: { POSTGRES_PASSWORD: "secret", POSTGRES_DB: "db" },`,
      `  readiness: { exec: ["pg_isready", "-d", "db"] }`,
      `})`
    ].join("\n")
    const target = [
      `const test = Smithers.Shell.Test({`,
      `  shell: "vitest run",`,
      `  // it's the URL the suite reads; a quote in a comment pairs nothing`,
      `  env: {`,
      `    SUPPLIED_URL:`,
      `      "postgres://postgres:secret@127.0.0.1:5432/db",`,
      `    "QUOTED_NAME": "HOST: not a key",`,
      `    lowercase: "ignored"`,
      `  },`,
      `  services: [database]`,
      `})`
    ].join("\n")
    assert.deepEqual(declare(`${service}\n${target}\n`), ["SUPPLIED_URL", "QUOTED_NAME"])

    const gated = `describe.skipIf(!process.env.SUPPLIED_URL)("real database", () => {})`
    assert.deepEqual(findPins(gated, suppliedEnv(fixtureRoot)), [])
    const serviceOnly = `describe.skipIf(!process.env.POSTGRES_PASSWORD)("service secret", () => {})`
    assert.deepEqual(findPins(serviceOnly, suppliedEnv(fixtureRoot)).map((pin) => pin.title), ["service secret"])

    // An unpaired service call hides every later env, so an unreadable
    // declaration supplies less, never more.
    assert.deepEqual(declare(`const database = Smithers.Docker.Service({ image: "postgres"\n${target}\n`), [])
    // An unpaired env object supplies nothing.
    assert.deepEqual(declare(`const test = Smithers.Shell.Test({ env: { OPEN_URL: "x"\n`), [])
  } finally {
    rmSync(fixtureRoot, { recursive: true, force: true })
  }
})

/**
 * Builds a throwaway package holding one pinned test, and names it the way the
 * register does.
 *
 * Re-pinned 2026-09-01: the two cases below used to read the live register and
 * the live `packages/smithers/flows/database` pin. `ef7ee4d0c0` unpinned that test once the
 * open path's read-only probe brought it inside the package's per-test budget,
 * so the register row they quoted stopped naming a pin and both cases went
 * vacuous: the wrong-package variant found nothing to report and asserted
 * nothing. The rule under test is unchanged. Only the pin it reads moved, from
 * whatever the tree happens to pin today to a fixture this file owns, which is
 * why `findPins` and `undocumentedPins` are exported at all.
 */
const withPinnedPackage = (
  title,
  run,
  { file = "Ledger.test.mjs", text = `it.skip(${JSON.stringify(title)}, () => {})\n` } = {}
) => {
  const fixtureRoot = mkdtempSync(join(repoRoot, "packages/repo-targets/contracts", ".check-test-pins-"))
  const packageDirectory = join(fixtureRoot, "ledger")
  const testFile = join(packageDirectory, "test", file)
  try {
    mkdirSync(dirname(testFile), { recursive: true })
    writeFileSync(testFile, text)
    // The register names a package by its path under `packages/`, which is the
    // half of the pair `undocumentedPins` builds from the directory it walks.
    run({
      packageDirectory,
      packageName: relative(join(repoRoot, "packages"), packageDirectory).replaceAll("\\", "/"),
      testFile
    })
  } finally {
    rmSync(fixtureRoot, { recursive: true, force: true })
  }
}

test("a pin counts as documented only when Surviving pins pairs its package and title", () => {
  const title = "refuses a ledger row the journal never wrote"
  withPinnedPackage(title, ({ packageDirectory, packageName, testFile }) => {
    const packages = [packageDirectory]
    const row = (name, pinned) => `| \`${name}\` | \`${pinned}\` | \`it.skip\` |`
    const notes = [
      "# Alpha notes",
      "",
      "### Surviving pins",
      "",
      "| Package | Test | Form |",
      "| --- | --- | --- |",
      row(packageName, title)
    ].join("\n")
    assert.deepEqual(undocumentedPins(notes, packages), [])

    const wrongPackage = notes.replace(row(packageName, title), row("other", title))
    assert.equal(undocumentedPins(wrongPackage, packages).length, 1)

    const wrongTitle = notes.replace(row(packageName, title), row(packageName, `${title} once`))
    assert.equal(undocumentedPins(wrongTitle, packages).length, 1)

    const unexplained = undocumentedPins("# Alpha notes\n\nNothing here.\n", packages)
    assert.equal(unexplained.length, 1)
    assert.equal(unexplained[0].title, title)
    assert.equal(unexplained[0].file, relative(repoRoot, testFile))
  })
})

test("a pin in a VibeLang test file is found like one in a TypeScript test file", () => {
  const title = "refuses a ledger row the journal never wrote"
  const text = [
    "import { assert, it } from \"@effect/vitest\"",
    "import { readRow } from \"../src/Ledger.vibe\"",
    "",
    `it.effect.skip(${JSON.stringify(title)}) {`,
    "  assert.isUndefined(readRow(\"missing\") catch undefined)",
    "}",
    ""
  ].join("\n")
  withPinnedPackage(title, ({ packageDirectory, testFile }) => {
    const unexplained = undocumentedPins("# Alpha notes\n\nNothing here.\n", [packageDirectory])
    assert.deepEqual(unexplained.map((pin) => [pin.title, pin.file]), [[title, relative(repoRoot, testFile)]])
  }, { file: "Ledger.test.vibe", text })
})

test("reads Surviving pins through ordinary z text and through end of input", () => {
  const title = "waits for a lock the peer never releases"
  withPinnedPackage(title, ({ packageDirectory, packageName }) => {
    const notes = [
      "# Alpha notes",
      "",
      "### Surviving pins",
      "",
      "A z before this row must not end the section.",
      `| \`${packageName}\` | \`${title}\` | rationale |`
    ].join("\n")

    assert.deepEqual(undocumentedPins(notes, [packageDirectory]), [])
  })
})

test("a resolved title does not authorize re-pinning a test", () => {
  const fixtureRoot = mkdtempSync(join(repoRoot, "packages/repo-targets/contracts", ".check-test-pins-"))
  const packageDirectory = join(fixtureRoot, "capability")
  const title = "bounds wall time for adversarial repeated-star patterns against long non-matching resources"
  try {
    mkdirSync(join(packageDirectory, "test"), { recursive: true })
    writeFileSync(
      join(packageDirectory, "test", "Capability.test.mjs"),
      `it.fails(${JSON.stringify(title)}, () => {})\n`
    )

    const unexplained = undocumentedPins(readFileSync(notesPath, "utf8"), [packageDirectory])
    assert.equal(unexplained.length, 1)
    assert.equal(unexplained[0].title, title)
    assert.equal(unexplained[0].file, relative(repoRoot, join(packageDirectory, "test", "Capability.test.mjs")))
  } finally {
    rmSync(fixtureRoot, { recursive: true, force: true })
  }
})

test("every package group is guarded, read from the manifests", () => {
  // The 1.0 release train packs engine and agent together, so an undocumented
  // pin in an agent package would ship inside a published tarball. Tooling
  // stays guarded because its packages gate the build.
  assert.deepEqual([...guardedGroups].sort(), ["agent", "engine", "tooling"])

  const guarded = new Set(guardedPackages())
  assert.ok(guarded.has(join(repoRoot, "packages/smithers/flows/database")), "database is an engine package")
  assert.ok(guarded.has(join(repoRoot, "packages/smithers/build/build-cli")), "build-cli is a tooling package")
  assert.ok(guarded.has(join(repoRoot, "packages/smithers/agent/harness")), "harness is an agent package and now in scope")
})

test("the register exists and every pin in the tree appears in it", () => {
  assert.ok(existsSync(notesPath), "test-pins.md is the register the guard reads")
  assert.match(readFileSync(notesPath, "utf8"), /## Known test pins/)
  assert.deepEqual(undocumentedPins(), [])
})

/**
 * Every local link in the register resolves to a file in this checkout, and a
 * link carrying a fragment resolves to a heading in that file.
 *
 * The register moved its supporting links to `pages/` before that tree was
 * deleted, so every one of them pointed at a missing file while still reading
 * as the authority on the release posture. A link inventory is the only thing
 * that notices, because prose cannot go stale loudly.
 */
test("every local link in the register resolves", () => {
  const notes = readFileSync(notesPath, "utf8")
  const slug = (heading) =>
    heading.toLowerCase().replace(/`/g, "").replace(/[^a-z0-9 -]/g, "").trim().replace(/\s+/g, "-")
  const dead = []
  for (const link of notes.matchAll(/\]\(([^)]+)\)/g)) {
    const [target, fragment] = link[1].split("#")
    if (target === "" || /^https?:/.test(target)) continue
    const path = resolve(dirname(notesPath), target)
    if (!existsSync(path)) {
      dead.push(`${link[1]}: no such file`)
      continue
    }
    if (fragment === undefined) continue
    const headings = readFileSync(path, "utf8").matchAll(/^#{1,6}\s+(.+?)\s*$/gm)
    if (![...headings].some((heading) => slug(heading[1]) === fragment)) {
      dead.push(`${link[1]}: no such heading`)
    }
  }
  assert.deepEqual(dead, [])
})

test("quoted fixture programs are data, even beside real pins and inside templates", () => {
  const source = [
    '"test.skip(\'skipped\', () => {})", "test.todo(\'future\', () => {})"',
    "const sample = 'describe.skipIf(true)(\"example\", fn)'",
    'const opts = \x60it("fixture", { skip: true }, fn)\x60',
    'const dynamic = \x60test.todo("example") \x24{it.skip("real expression", fn)}\x60',
    'const text = "test.skip(\'data\', fn)"; test.skip("real call", fn)',
    'it("test.todo(\'example\')", () => {})',
    'if (process.env.ONLY) { const str = "ctx.skip()" }'
  ].join("\n")
  assert.deepEqual(findPins(source), [
    { form: "skip", title: "real expression", line: 4 },
    { form: "skip", title: "real call", line: 5 }
  ])
})

test("a quoted example cannot rename a real context skip or hide a pin in unsupported syntax", () => {
  const text = [
    'test("real", (ctx) => {',
    '  const example = "it(\'sample\', fn)"',
    '  if (!process.env.ENABLE_REAL) ctx.skip()',
    '})'
  ].join("\n")
  assert.deepEqual(findPins(text).map(({ title, line }) => [title, line]), [["real", 3]])
  assert.deepEqual(findPins('const = ; test.skip("real", fn)').map(({ title }) => title), ["real"])
})
