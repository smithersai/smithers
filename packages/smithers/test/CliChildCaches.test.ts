/** Cached CLI children never enable caches in processes whose V8 coverage is collected. */
import { execFile } from "node:child_process"
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { promisify } from "node:util"
import ts from "typescript"
import { expect, it } from "vitest"

const execute = promisify(execFile)
type Coverage = {
  result: Array<{
    url: string
    functions: Array<{
      functionName: string
      ranges: Array<{ startOffset: number; endOffset: number; count: number }>
    }>
  }>
}

// Follow the CLI path and options at each launch. A compliant sibling launch
// or a helper name in a comment cannot vouch for the rest of the file.
const unowned = (source: string): Array<number> => {
  const file = ts.createSourceFile("test.ts", source, ts.ScriptTarget.Latest, true)
  const names = new Map<string, ts.Expression>()
  const findings: Array<number> = []
  const contains = (node: ts.Node, match: (node: ts.Node) => boolean, seen = new Set<ts.Node>()): boolean => {
    if (seen.has(node)) return false
    seen.add(node)
    if (match(node)) return true
    if (
      ts.isIdentifier(node) && !ts.isPropertyAccessExpression(node.parent) &&
      !(ts.isPropertyAssignment(node.parent) && node.parent.name === node)
    ) {
      const value = names.get(node.text)
      if (value) return contains(value, match, seen)
    }
    return Boolean(ts.forEachChild(node, (child) => contains(child, match, seen) || undefined))
  }
  const cli = (node: ts.Node) =>
    ts.isStringLiteralLike(node) && /^(?:\.\.\/)+(?:src\/bin\.ts|bin\/smithers\.mjs)$/.test(node.text)
  const owned = (node: ts.Node) =>
    ts.isCallExpression(node) && ts.isIdentifier(node.expression) &&
    ["childEnvironment", "temporaryEnvironment"].includes(node.expression.text)
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      names.set(node.name.text, node.initializer)
    }
    if (ts.isCallExpression(node)) {
      const [runtime, args, options] = node.arguments
      if (
        runtime?.getText(file) === "process.execPath" && args && contains(args, cli) &&
        !contains(options ?? node.expression, owned)
      ) {
        findings.push(file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return findings
}

it("detects the second of two launches even when the first uses the cache helper", () => {
  expect(unowned([
    "const bin = fileURLToPath(new URL('../src/bin.ts', import.meta.url))",
    "spawn(process.execPath, [bin], { env: childEnvironment() })",
    "const args = ['--no-warnings', bin]",
    "spawn(process.execPath, args, { env: process.env }) // childEnvironment()",
    "spawn(process.execPath, ['../bin/smithers.mjs'])",
    "spawnNodeSync([bin], { encoding: 'utf8' })"
  ].join("\n"))).toEqual([4, 5])
})

it("keeps CLI launches in the test run's cache scope", async () => {
  const bypassing: Array<string> = []
  for (const name of (await readdir(import.meta.dirname)).filter((entry) => entry.endsWith(".test.ts")).sort()) {
    const source = await readFile(join(import.meta.dirname, name), "utf8")
    if (!source.includes("bin.ts") && !source.includes("smithers.mjs")) continue
    if (unowned(source).length) bypassing.push(name)
  }
  // Both are opt-in live checks with an exact environment allowlist.
  expect(bypassing).toEqual(["ClaudeCodeHost.test.ts", "SubscriptionHost.test.ts"])
})

it.each([
  { label: "uncounted CLI", disable: "", measured: false, cached: true },
  { label: "explicit caller opt-out", disable: "1", measured: false, cached: false },
  { label: "externally collected V8 coverage", disable: "", measured: true, cached: false }
])("preserves cache and coverage ownership for $label", async ({ disable, measured, cached }) => {
  const directory = await mkdtemp(join(tmpdir(), "cli-child-cache-"))
  try {
    const reports = join(directory, "reports")
    await mkdir(reports)
    const probe = join(directory, "probe.mjs")
    const code = "export const classify = flag => flag ? 'left' : 'right';\n"
    await writeFile(probe, code)
    // V8 records the resolved module URL even if the temp directory is a symlink.
    const probeUrl = pathToFileURL(await realpath(probe)).href
    const childCode = `import { getCompileCacheDir } from "node:module";
import { classify } from ${JSON.stringify(probeUrl)};
console.log(JSON.stringify({ cached: Boolean(getCompileCacheDir()), counted: Boolean(process.env.NODE_V8_COVERAGE),
  leaked: process.env.PARENT_ONLY, values: [classify(true), classify(false)] }));`
    const parentCode = `import { getCompileCacheDir } from "node:module";
import { spawnNodeSync } from ${JSON.stringify(new URL("./support/node-child.ts", import.meta.url).href)};
const child = spawnNodeSync(["--input-type=module", "-e", ${JSON.stringify(childCode)}], {
  env: { PATH: process.env.PATH }, encoding: "utf8"
});
if (child.error) throw child.error;
if (child.status !== 0) throw new Error(child.stderr);
console.log(JSON.stringify({ workerCached: Boolean(getCompileCacheDir()), child: JSON.parse(child.stdout) }));`
    const result = await execute(process.execPath, ["--input-type=module", "-e", parentCode], {
      env: {
        ...process.env,
        PARENT_ONLY: "do not inherit",
        NODE_COMPILE_CACHE: undefined,
        NODE_DISABLE_COMPILE_CACHE: "1",
        NODE_V8_COVERAGE: measured ? reports : undefined,
        SMITHERS_CLI_NODE_COMPILE_CACHE: join(directory, "cache"),
        SMITHERS_CLI_DISABLE_COMPILE_CACHE: disable
      }
    })
    expect(JSON.parse(result.stdout), result.stderr).toEqual({
      workerCached: false,
      child: { cached, counted: measured, values: ["left", "right"] }
    })
    if (measured) {
      const results: Coverage["result"] = []
      for (const name of await readdir(reports)) {
        const report = JSON.parse(await readFile(join(reports, name), "utf8")) as Coverage
        results.push(...report.result)
      }
      const scripts = results.filter((script) => script.url === probeUrl)
      expect(scripts).toHaveLength(1)
      const ranges = scripts[0]!.functions.find((fn) => fn.functionName === "classify")!.ranges
      expect(ranges.length).toBeGreaterThanOrEqual(2)
      for (const range of ranges) {
        expect(range.count).toBeGreaterThan(0)
        expect(range.endOffset).toBeGreaterThan(range.startOffset)
        expect(range.endOffset).toBeLessThanOrEqual(code.length)
      }
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
