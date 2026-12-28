import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { generate, references } from "../../../../.smithers/flows/factory/recipe.ts"
import { prepare, repository, verify } from "./repository.mjs"

test("imports and re-exports use the literal value regardless of layout, comments and escapes", () => {
  for (const gap of ["", " ", "\t", "\n", "/**/", " /* helper */ "]) {
    for (const path of ['"./helper.ts"', "'./he\\u006cper.ts'"]) {
      for (const code of [
        "import" + gap + path,
        "import{x}from" + gap + path,
        "import x from" + gap + path,
        "import type { X } from" + gap + path,
        "export { x } from" + gap + path,
        "export * from" + gap + path,
        "export type { X } from" + gap + path,
        "import" + gap + "(" + path + ")"
      ]) {
        assert.deepEqual(references("src/task.ts", code), ["src/helper.ts"], code)
        assert.deepEqual(references("src/task.ts", "const note = " + JSON.stringify(code)), [])
      }
    }
  }
})

test("ignore inert text and computed paths, and follow nested literal imports", () => {
  const code = [
    '// import "./comment.ts"',
    '/* export * from "./comment.ts" */',
    'const example = \x60import "./template.ts"\x60',
    'const matcher = /import ".\\/regex.ts"/',
    'const obj = { import(x) {} }; obj.import("./member.ts")',
    'import("./prefix" + suffix)',
    'import(\x60./\x24{file}.ts\x60)',
    'const later = () => import(\x60./lazy.ts\x60)',
    'import("../data.json", { with: { type: "json" } })',
    'import "../../outside.ts"',
    'import "./.git/config"',
    'import "external"'
  ].join("\n")
  assert.deepEqual(references("src/main.ts", code), ["src/lazy.ts", "data.json"])
  assert.throws(() => references("src/broken.ts", 'import { oops from "./private.ts"'), /src\/broken\.ts/)
})

test("retain type dependencies and report unsupported dialect syntax without disclosing source", () => {
  assert.deepEqual(references("src/main.ts", 'type A = import("./helper.ts").A'), ["src/helper.ts"])
  assert.deepEqual(references("src/main.ts", 'import A = require("./legacy.ts")'), ["src/legacy.ts"])
  assert.deepEqual(references("src/main.vibe", 'import "./helper.vibe"'), ["src/helper.vibe"])
  assert.throws(
    () => references("src/main.vibe", 'import "./private.ts"\nexport const run = effect { try fetchData() }'),
    /^Error: Cannot parse references in src\/main\.vibe:2:\d+\. Factory reads only TypeScript-compatible VibeLang syntax$/
  )
})

test("non-dot asset literals are relative while absolute paths, URLs and package names stay external", () => {
  const code = [
    'import path from "node:path"',
    'import "fixtures/pkg.ts"',
    'path.join(import.meta.dirname, "fixtures", "case.json")',
    'path.join(import.meta.dirname, "/absolute")',
    'new URL("case.json", import.meta.url)',
    'new URL("file:///etc/other", import.meta.url)',
    'new URL("https://example.org/../other", import.meta.url)',
    'new URL("//example.org/asset", import.meta.url)',
    'new URL("/absolute", import.meta.url)'
  ].join("\n")
  assert.deepEqual(references("src/main.ts", code), ["src/fixtures/case.json", "src/case.json"])
})

test("asset reads honor import aliases, lexical bindings and the exact import.meta base", () => {
  const code = [
    'import { join as resolveAsset } from "node:path"',
    'import * as paths from "path"',
    'import { URL as AssetURL } from "node:url"',
    'resolveAsset(import.meta.dirname, /* helper */ "./script.mjs")',
    'paths.join(import.meta.dirname, "../data", "values.json")',
    'new URL(/* input */ "./corpus.json", import.meta.url)',
    'new AssetURL("./other.json", import.meta.url)',
    'new URL("./wrong-base.json", someOtherUrl)',
    'new URL("./partial" + name, import.meta.url)',
    'resolveAsset(import.meta.dirname, "./prefix", file)',
    'function shadow(resolveAsset, paths, URL) {',
    '  resolveAsset(import.meta.dirname, "./shadow.mjs")',
    '  paths.join(import.meta.dirname, "./shadow2.mjs")',
    '  new URL("./shadow.json", import.meta.url)',
    '}'
  ].join("\n")
  assert.deepEqual(references("src/main.ts", code), [
    "src/script.mjs", "data/values.json", "src/corpus.json", "src/other.json"
  ])
  assert.deepEqual(references("src/main.ts", 'join(import.meta.dirname, "./asset.txt")'), ["src/asset.txt"])
  assert.deepEqual(references("src/main.ts", 'import {join} from "other"; join(import.meta.dirname, "./fake")'), [])
})

test("planning and generation use the same tracked closure and still require an independent witness", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "factory-imports-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const git = (...args) => execFileSync("git", ["-C", dir, ...args])
  git("init", "-q")
  mkdirSync(join(dir, "src"))
  const write = (path, text) => writeFileSync(join(dir, path), text)
  const commit = () => {
    git("add", ".")
    git("-c", "user.name=Factory", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "inputs")
  }
  const main = 'import{ helper }from/* fixed */"./helper.ts"\n// import "./unused.ts"\nimport "../other.ts"\n'
  write("src/main.ts", main)
  write("src/helper.ts", 'export const helper = () => import("./nested.ts")')
  write("src/nested.ts", 'import "./helper.ts"')
  write("src/unused.ts", "")
  write("other.ts", "")
  write("PACKAGE.ts", 'const inputs = ["src/helper.ts", "src/nested.ts"]')
  commit()
  const repo = repository(dir)
  const change = {
    spec: "collect transitive", id: "check", target: "//:check", sources: ["src/main.ts"], scope: "src/",
    witness: "PACKAGE.ts", start: "inputs = [", end: "]"
  }
  const tree = repo.snapshot(repo.head())
  const packet = JSON.parse(prepare(change, tree, new Map()))
  assert.deepEqual(Object.keys(packet.files), ["src/main.ts", "src/helper.ts", "src/nested.ts"])
  assert.deepEqual(JSON.parse(generate(packet)).paths, ["src/helper.ts", "src/nested.ts"])
  verify(change, tree, generate(packet), new Map())
  const direct = JSON.parse(prepare({ ...change, spec: "collect direct" }, tree, new Map()))
  assert.equal(direct.files["src/helper.ts"], tree.files.get("src/helper.ts").oid)
  assert.deepEqual(JSON.parse(generate(direct)).paths, ["src/helper.ts"])
  write("src/main.ts", main + 'import"./added.ts"\n')
  write("src/added.ts", "")
  commit()
  const next = repo.snapshot(repo.head())
  const output = generate(JSON.parse(prepare(change, next, new Map())))
  assert.throws(() => verify(change, next, output, new Map()), /extra 1 .*src\/added\.ts/)
})
