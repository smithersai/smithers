/**
 * A test can compile in a full checkout and fail in the build's declared
 * tree. Falling back to the full checkout costs a second compile and
 * prevents reuse. Script declarations, JSON fixtures and shared test
 * helpers are outside many packages' TypeScript source globs.
 * Check relative imports against the same index that workspace tools read.
 */
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join, posix } from "node:path"
import { describe, it } from "node:test"
import ts from "typescript"
import { listFiles } from "./check-tracked-hygiene.mjs"
import { repoRoot } from "../scripts/workspace-packages.mjs"

const covers = (input, name) => input.path === name || (
  input.pattern !== undefined && posix.matchesGlob(name, input.pattern) &&
  !(input.exclude ?? []).some((pattern) => posix.matchesGlob(name, pattern))
)

function imports(file, text, tracked) {
  // Limit parsing to candidate source files. Only actual module specifiers
  // count, never examples in comments or source strings written by a test.
  if (!/\.mjs|\.json|\/testing\/src\/|Policy\.ts|PACKAGE\.ts|vitest\.|\/evals\/|\/test\//.test(text)) return []
  const root = file.slice(0, file.indexOf("/test/"))
  const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false)
  const paths = []
  function add(ref) {
    if (!ref || !ts.isStringLiteral(ref) || !ref.text.startsWith(".")) return
    const name = posix.join(posix.dirname(file), ref.text).replace(/\.mjs$/, ".d.mts")
    const support = name.endsWith(".d.mts") ||
      (name.includes("/test/") && name.endsWith(".json")) ||
      (name.startsWith(root + "/evals/") && name.endsWith(".ts")) ||
      (posix.dirname(name) === root && /^vitest\..+\.ts$/.test(posix.basename(name))) ||
      (posix.dirname(name) === root && (name.endsWith("Policy.ts") || posix.basename(name) === "PACKAGE.ts")) ||
      (name.includes("/test/") && !name.startsWith(root + "/test/") && name.endsWith(".ts")) ||
      (name.startsWith("packages/testing/src/") && name.endsWith(".ts"))
    if (support && tracked.has(name)) paths.push(name)
  }
  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) add(node.moduleSpecifier)
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) add(node.argument.literal)
    ts.forEachChild(node, visit)
  }
  visit(tree)
  return paths
}

function missingInputs(rows, files, read) {
  const tracked = new Set(files)
  const byLabel = new Map(rows.map((row) => [row.label, row]))
  const check = new Map(rows.filter((row) => row.rule === "Typecheck" && row.name === "check")
    .map((row) => [row.package, row]))
  const declarations = new Map()
  function declared(row, path) {
    if (!declarations.has(row)) {
      const seen = new Set()
      const inputs = []
      function visit(target) {
        if (!target || seen.has(target)) return
        seen.add(target)
        inputs.push(...(target.inputs ?? []))
        for (const label of target.dependencies ?? []) visit(byLabel.get(label))
      }
      visit(row)
      declarations.set(row, inputs)
    }
    return declarations.get(row).some((input) => covers(input, path))
  }
  const missing = []
  for (const file of files) {
    if (!file.startsWith("packages/") || !file.endsWith(".ts") || !file.includes("/test/")) continue
    const row = check.get(file.slice(0, file.indexOf("/test/")))
    if (!row || !row.inputs.some((input) => covers(input, file))) continue
    for (const name of imports(file, read(file), tracked)) {
      if (!declared(row, name)) missing.push(`${row.label}: ${file} needs ${name}`)
    }
  }
  return missing.sort()
}

describe("test compiler inputs", () => {
  it("declares script types, JSON fixtures and shared test helpers imported by tests", () => {
    const files = listFiles(repoRoot, { includeUntracked: true, projectedTree: true })
    assert.ok(files.includes("packages/smithers/build/build-cli/test/RecordedCalls.test.ts"))
    const rows = JSON.parse(readFileSync(join(repoRoot, ".smithers/target-index.json"), "utf8"))
    assert.ok(rows.some((row) => row.label === "//packages/smithers/build/build-cli:check"))
    assert.deepEqual(missingInputs(rows, files, (file) => readFileSync(join(repoRoot, file), "utf8")), [])
  })

  it("requires package declarations, test policies and fixtures reached across package boundaries", () => {
    const root = "packages/example"
    const file = root + "/test/example.test.ts"
    const declaration = root + "/PACKAGE.ts"
    const policy = root + "/TestPolicy.ts"
    const fixture = root + "/lib/test/fixtures/handler.ts"
    const row = {
      label: "//packages/example:check", name: "check", rule: "Typecheck", package: root,
      inputs: [{ path: file }]
    }
    const source = 'import { Package } from "../PACKAGE.ts"\nimport "../TestPolicy.ts"\nimport "../lib/test/fixtures/handler.ts"'
    const check = () => missingInputs([row], [file, declaration, policy, fixture], () => source)
    assert.deepEqual(check(), [declaration, policy, fixture].map((name) => `${row.label}: ${file} needs ${name}`))
    row.inputs.push({ path: declaration }, { path: policy }, { path: fixture })
    assert.deepEqual(check(), [])
  })

  it("tracks imported Vitest settings and evaluation sources alongside test files", () => {
    const root = "packages/example"
    const file = root + "/test/settings.test.ts"
    const files = [file, root + "/evals/score.ts", root + "/vitest.config.ts"]
    const row = {
      label: "//packages/example:check", name: "check", rule: "Typecheck", package: root,
      inputs: [{ path: file }]
    }
    const source = 'import config from "../vitest.config.ts"\nimport { score } from "../evals/score.ts"'
    const check = () => missingInputs([row], files, () => source)
    assert.deepEqual(check(), files.slice(1).map((name) => `${row.label}: ${file} needs ${name}`))
    row.inputs.push({ path: files[2] }, { pattern: root + "/evals/**/*.ts" })
    assert.deepEqual(check(), [])
  })

  it("requires sibling test harnesses referenced only through a type query", () => {
    const file = "packages/example/test/types.test.ts"
    const other = "packages/example/lib/test/Harness.ts"
    const row = {
      label: "//packages/example:check", name: "check", rule: "Typecheck", package: "packages/example",
      inputs: [{ path: file }]
    }
    const source = 'type Service = typeof import("../lib/test/Harness.ts")'
    const check = () => missingInputs([row], [file, other], () => source)
    assert.deepEqual(check(), [`${row.label}: ${file} needs ${other}`])
    row.inputs.push({ path: other })
    assert.deepEqual(check(), [])
  })

  it("rejects missing and excluded inputs but follows dependencies without cycles", () => {
    const root = "packages/example"
    const file = root + "/test/case.ts"
    const files = [file, root + "/scripts/tool.d.mts", root + "/test/data.json", "packages/testing/src/probe.ts"]
    const source = `
      import { run } from "../scripts/tool.mjs"
      import data from "./data.json" with { type: "json" }
      export { probe } from "../../testing/src/probe.ts"
      const example = 'import other from "./other.json"'
    `
    const row = {
      label: "//packages/example:check", name: "check", rule: "Typecheck", package: root,
      inputs: [{ pattern: root + "/test/**", exclude: [files[2]] }], dependencies: ["support"]
    }
    const support = { label: "support", inputs: [{ path: files[3] }], dependencies: [row.label] }
    const check = () => missingInputs([row, support], [...files, root + "/test/other.json"], () => source)
    assert.deepEqual(check(), files.slice(1, 3).map((name) => `${row.label}: ${file} needs ${name}`))
    support.inputs.push({ path: files[1] }, { path: files[2] })
    assert.deepEqual(check(), [])
  })
})

// URL.pathname keeps a leading slash before a Windows drive letter and
// leaves escaped spaces encoded. Look at expressions, not code samples
// embedded in the build CLI's test fixtures.
function fileUrlPathnames(file, source) {
  if (!source.includes("pathname")) return []
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false)
  const findings = []
  function visit(node) {
    if (ts.isPropertyAccessExpression(node) && node.name.text === "pathname") {
      const url = node.expression
      if (ts.isNewExpression(url) && url.expression.getText(tree) === "URL" &&
        url.arguments?.[1]?.getText(tree) === "import.meta.url") {
        const { line } = tree.getLineAndCharacterOfPosition(node.getStart(tree))
        findings.push(`${file}:${line + 1} use fileURLToPath for a module-relative file`)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
  return findings
}

describe("portable test paths", () => {
  it("distinguishes module file paths from HTTP URLs and quoted examples", () => {
    const source = [
      'new URL("https://example.org/").pathname',
      'new URL("./child.ts", import.meta.url).pathname',
      'fileURLToPath(new URL("./child.ts", import.meta.url))',
      '\'new URL("./quoted.ts", import.meta.url).pathname\''
    ].join("\n")
    assert.deepEqual(fileUrlPathnames("suite.ts", source), ["suite.ts:2 use fileURLToPath for a module-relative file"])
  })

  it("decodes module-relative files in package tests", () => {
    const files = listFiles(repoRoot, { includeUntracked: true, projectedTree: true })
      .filter((file) => file.startsWith("packages/") && file.endsWith(".test.ts"))
    assert.ok(files.includes("packages/smithers/agent/test/examples/environment.test.ts"))
    assert.deepEqual(files.flatMap((file) => fileUrlPathnames(file, readFileSync(join(repoRoot, file), "utf8"))), [])
  })
})
