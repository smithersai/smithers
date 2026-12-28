import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { pathToFileURL } from "node:url"

const fixture = (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "gate-entry-points-")))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const alias = join(root, "symlink to contracts")
  symlinkSync(import.meta.dirname, alias, "dir")
  return { root, alias }
}

test("three gate entry points run through an absolute directory symlink", (t) => {
  const { root, alias } = fixture(t)
  writeFileSync(join(root, "vitest.config.ts"), "const reportsDirectory = process.pid.toString()")
  for (
    const [script, args, status, output] of [
      ["check-conflict-markers.mjs", [join(root, "missing")], 2, /conflict markers:/],
      ["check-coverage-directories.mjs", [root], 0, /coverage directories: 1/],
      ["check-tracked-hygiene.mjs", [root, "--files-from-stdin"], 0, /tracked hygiene: no dangling/]
    ]
  ) {
    const result = spawnSync(process.execPath, [join(alias, script), ...args], {
      encoding: "utf8",
      input: "",
      // The missing working directory case exercises the entry point without
      // starting the underlying version-control process.
      env: { ...process.env, PATH: "" }
    })
    assert.equal(result.status, status, result.stderr)
    assert.match(result.stdout + result.stderr, output)
  }
})

test("the shared package ESLint config excludes generated VibeLang declarations", async () => {
  const { packageConfig } = await import("../../../eslint.package.js")
  const packageRoot = join(import.meta.dirname, "../../smithers/flows/database")
  const config = await packageConfig({ tsconfigRootDir: packageRoot, bun: true })
  const ignores = config.flatMap((entry) => entry.ignores ?? [])
  for (const pattern of ["**/*.d.vibe.ts", "**/*.d.vibex.ts", "**/*.vibe.text.d.ts", "**/*.vibex.text.d.ts"]) {
    assert.ok(ignores.includes(pattern), pattern)
  }
})

test("mixed packages enforce the same production invariants on VibeLang and TypeScript", async () => {
  const { mixedSourceLint } = await import("../../../eslint.invariants.js")
  const fromPackage = createRequire(new URL("../../smithers/flows/database/package.json", import.meta.url))
  const load = async (name) => (await import(pathToFileURL(fromPackage.resolve(name)).href)).default
  const { Linter } = fromPackage("eslint")
  const config = mixedSourceLint({
    js: await load("@eslint/js"),
    importPlugin: await load("eslint-plugin-import"),
    tseslint: await load("typescript-eslint"),
    vibelang: await load("vibelang/eslint")
  })
  const linter = new Linter()
  for (const extension of ["ts", "vibe"]) {
    const filename = `src/internal/worker.${extension}`
    const lint = (code) => linter.verify(code, config, { filename })
    assert.deepEqual(lint("export const read = (env) => env"), [])
    for (const [code, reason] of [
      ["export const read = (env = process.env) => env", /process.env/],
      ["export const policy = QuotaPolicy.layerUnclassified", /uninstalls a safety service/],
      ["export const run = Effect.catchCause(() => Effect.void)", /handler that takes no parameter/]
    ]) {
      const messages = lint(code).filter((message) => message.ruleId === "no-restricted-syntax")
      assert.equal(messages.length, 1, `${filename} should reject ${code}`)
      assert.match(messages[0].message, reason)
    }
  }
  const effect = "export effect function ping(): void!never!never {}"
  assert.deepEqual(linter.verify(effect, config, { filename: "src/Ping.vibe" }), [])
})

// ESLint skips a globbed file that no config entry names and still exits 0, so
// a package's published examples can go unlinted without anyone noticing.
test("the errors package lints its VibeLang examples", async () => {
  const packageRoot = join(import.meta.dirname, "../../errors")
  const { ESLint } = createRequire(join(packageRoot, "package.json"))("eslint")
  const eslint = new ESLint({ cwd: packageRoot })
  for (const directory of ["src", "examples"]) {
    const [result] = await eslint.lintText("export interface Seeded {}\n", {
      filePath: join(packageRoot, directory, "Seeded.vibe")
    })
    assert.deepEqual(result?.messages.map(({ ruleId }) => ruleId), ["@typescript-eslint/no-empty-object-type"], directory)
  }
})
