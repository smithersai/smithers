/** Run the package's own TypeScript compiler in an ordinary Node process. */
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import * as ts from "typescript"

const source = readFileSync(0, "utf8")
// The compiler host receives forward slashes even for Windows drives.
const inDocs = (name: string) => fileURLToPath(new URL(`../../docs/${name}.mts`, import.meta.url)).replaceAll("\\", "/")
const filename = inDocs("quickstart")
const probe = inDocs("invalid-consumer")
const consumer = "import { Measure } from \"./quickstart.mjs\"\nMeasure.nonexistentMethod()"
const inputs = new Map([[filename, source], [probe, consumer]])
const options: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2024,
  module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext,
  strict: true,
  skipLibCheck: true,
  allowImportingTsExtensions: true,
  noEmit: true,
  types: ["node"]
}
const host = ts.createCompilerHost(options)
const read = host.readFile.bind(host)
const exists = host.fileExists.bind(host)
host.readFile = (path) => inputs.get(path) ?? read(path)
host.fileExists = (path) => inputs.has(path) || exists(path)
const program = ts.createProgram([filename, probe], options, host)
const quickstart = program.getSourceFile(filename)
const invalid = program.getSourceFile(probe)
assert.equal(quickstart?.text, source)
assert.equal(invalid?.text, consumer)

// Check the assembled example itself. Dependency sources have their own checks.
const diagnostics = ts.getPreEmitDiagnostics(program, quickstart).map((diagnostic) =>
  ts.formatDiagnosticsWithColorAndContext([diagnostic], {
    getCanonicalFileName: (path) => path,
    getCurrentDirectory: () => host.getCurrentDirectory(),
    getNewLine: () => "\n"
  })
)
const errors = ts.getPreEmitDiagnostics(program, invalid).map(({ code, file, length, start }) => ({
  code,
  token: file !== invalid || start === undefined || length === undefined
    ? undefined
    : consumer.slice(start, start + length)
}))
process.stdout.write(JSON.stringify({ diagnostics, errors }))
