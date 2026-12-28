import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { affectedFiles, syntax } from "../workspace.mjs"

function checkout(t) {
  const original = process.cwd()
  const dir = mkdtempSync(join(tmpdir(), "affected-inputs-"))
  t.after(() => {
    process.chdir(original)
    rmSync(dir, { recursive: true, force: true })
  })
  process.chdir(dir)
  const files = new Set()
  const write = (file, text = "") => {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text)
    files.add(file)
  }
  return { files, write }
}

test("worker deadline follows the same package settings as the check", async (t) => {
  const { write } = checkout(t)
  const configure = (options) => write("package.json", JSON.stringify({ timeoutMs: 1, smithers: options }))
  configure({ timeoutMs: 300_000 })
  const { workerTimeout, settings } = await import("../inputs.mjs")
  assert.equal(workerTimeout(), 300_000)
  assert.equal(workerTimeout(), settings().timeoutMs)
  configure({ timeoutMs: 9, vitest: "//:offline" })
  assert.equal(workerTimeout(), 9)
  assert.throws(settings, /Missing .smithers/)
  configure({})
  assert.equal(workerTimeout(), 120_000)
  for (const timeoutMs of [0, -1, 1.5, null, "25", 2_147_483_648]) {
    configure({ timeoutMs })
    assert.throws(workerTimeout, /positive timeoutMs .*package.json/)
  }
})

test("standalone profiles retain their own deadline and take precedence", async (t) => {
  const { write } = checkout(t)
  write("package.json", "{\"smithers\":{\"timeoutMs\":18}}")
  write(".smithers/affected.json", "{\"timeoutMs\":2147483647}")
  const { workerTimeout, settings } = await import("../inputs.mjs?standalone")
  assert.equal(workerTimeout(), 2_147_483_647)
  assert.equal(workerTimeout(), settings().timeoutMs)
  write(".smithers/affected.json", "{\"timeoutMs\":0}")
  assert.throws(workerTimeout, /positive timeoutMs .*affected.json/)
})

test("one-shot run reports an invalid worker deadline and cleans up its server", (t) => {
  const { write } = checkout(t)
  write("package.json", "{\"smithers\":{\"timeoutMs\":0}}")
  const module = new URL("../run.mjs", import.meta.url).href
  const inputs = new URL("../inputs.mjs", import.meta.url).href
  const server = new URL("../server.mjs", import.meta.url).href
  const result = spawnSync(process.execPath, [
    "--input-type=module",
    "--eval",
    `
import { createHash } from "node:crypto"
import { mkdirSync, rmSync } from "node:fs"
import { digest } from ${JSON.stringify(inputs)}

const module = ${JSON.stringify(module)}
const dir = "/tmp/smithers-" + process.getuid()
mkdirSync(dir, { recursive: true, mode: 0o700 })
const key = createHash("sha256").update(JSON.stringify([
  process.cwd(), process.execPath, process.version, process.env.PATH, module,
  ...["run", "inputs", "server", "check", "engine"].map((name) => digest(new URL("./" + name + ".mjs", module)))
])).digest("hex")
const socket = dir + "/" + key.slice(0, 40) + ".sock"
process.argv[2] = socket
try {
  await import(${JSON.stringify(server)})
  const { run } = await import(module)
  await run(false)
} finally {
  try {
    rmSync(socket, { force: true })
  } catch (error) {
    console.error(error)
    process.exitCode = 1
  }
  process.exit()
}
`
  ], { encoding: "utf8" })
  assert.equal(result.error, undefined)
  assert.equal(result.signal, null)
  assert.equal(result.status, 1)
  assert.equal(result.stdout, "")
  assert.equal(result.stderr, "Expected a positive timeoutMs up to 2147483647 in package.json\n")
})

test("watch reports a persistent fingerprint failure once and rechecks after recovery", async (t) => {
  const { write } = checkout(t)
  write("package.json", "{\"smithers\":{}}")
  const { watchChanges } = await import("../run.mjs")
  const poll = watchChanges()
  assert.throws(poll, /pnpm-lock.yaml/)
  assert.equal(poll(), false)
  write("pnpm-lock.yaml")
  assert.throws(poll, /node_modules/)
  assert.equal(poll(), false)
  write("node_modules/.modules.yaml")
  write("node_modules/typescript/package.json")
  write("node_modules/vitest/package.json")
  assert.equal(poll(), true)
  assert.equal(poll(), false)
  rmSync("pnpm-lock.yaml")
  assert.throws(poll, /pnpm-lock.yaml/)
  assert.equal(poll(), false)
  write("pnpm-lock.yaml")
  assert.equal(poll(), true)
  write("src/dep.ts", "export const value = 1")
  assert.equal(poll(), true)
  assert.equal(poll(), false)
})

test("workspace package imports trace block lists and fall back for unsupported YAML", (t) => {
  const { files, write } = checkout(t)
  const tests = ["apps/web/src/api.test.ts", "apps/web/src/other.test.ts"]
  const module = "apps/server/src/index.ts"
  write("apps/server/package.json", "{\"name\":\"@app/api\",\"exports\":{\".\":\"./src/index.ts\"}}")
  write(module, "export const value = 1")
  write(tests[0], "import \"@app/api\"")
  write(tests[1])
  const plan = (yaml) => {
    write("pnpm-workspace.yaml", yaml)
    return affectedFiles(files, tests, [module], "apps/web")
  }
  for (
    const yaml of [
      "packages:\n  - apps/*\n",
      "packages:\n- \"apps/*\" # include server\n- packages/*\n",
      "'packages': # comment\n\n  - 'apps/*'\ncatalog:\n  dep: 1\n"
    ]
  ) {
    assert.deepEqual(plan(yaml).selected, [tests[0]], yaml)
  }
  for (
    const yaml of [
      "packages: [\"apps/*\", \"packages/*\"]",
      "{ \"packages\": [\"apps/*\"] }",
      "packages:\n  - packages/*\n  - *alias\n",
      "packages:\n  - packages/*\n  -\n    apps/*\n"
    ]
  ) {
    const result = plan(yaml)
    assert.equal(result.code, "workspace-pattern", yaml)
    assert.deepEqual(result.selected, tests)
  }
})

test("vi.importMock links literal dependencies and keeps computed reads open", (t) => {
  const { files, write } = checkout(t)
  const tests = ["apps/web/src/mock.test.ts", "apps/web/src/other.test.ts"]
  write(tests[0], "await vi.importMock(\"./dep\")")
  write(tests[1])
  const changed = "apps/web/src/dep.ts"
  write(changed, "export const renamed = true")
  assert.deepEqual(affectedFiles(files, tests, [changed], "apps/web").selected, [tests[0]])
  assert.equal(syntax(tests[0], "await vi.importMock(path)").open, true)
  const symbols = syntax(tests[0], "await vi.importMock(\"./dep\")", true)
  assert.deepEqual(symbols.dynamic, ["./dep"])
})

test("only referenced README and docs changes are inputs, including deleted prose", (t) => {
  const { files, write } = checkout(t)
  const tests = ["apps/web/src/read.test.ts", "apps/web/src/other.test.ts"]
  const readme = "apps/web/README.md"
  const doc = "docs/intro.md"
  write(readme, "old")
  write(doc, "intro")
  write("README.md", "unrelated")
  write(tests[0], "import \"./helper\"")
  write("apps/web/src/helper.ts", "import readme from \"../README.md?raw\"; import \"../../../docs/intro.md?raw\"")
  write(tests[1])
  const select = (...paths) => affectedFiles(files, tests, paths, "apps/web").selected
  assert.deepEqual(select(readme), [tests[0]])
  assert.deepEqual(select(doc), [tests[0]])
  assert.deepEqual(select("README.md"), [])
  assert.deepEqual(select(doc, tests[1]), tests)
  files.delete(readme)
  rmSync(readme)
  assert.deepEqual(select(readme), [tests[0]])
  assert.equal(files.has(readme), false)
  write(tests[1], "import.meta.glob(\"../*.md\")")
  assert.deepEqual(select(readme), tests)
})

test("shared documentation invalidates every test and Effect also traces raw imports", (t) => {
  const { files, write } = checkout(t)
  const root = "packages/effect"
  const tests = [root + "/test/one.test.ts", root + "/test/two.test.ts"]
  const config = root + "/setup.ts"
  const readme = root + "/README.md"
  write(readme, "new")
  write(config, "import \"./README.md?raw\"")
  write(tests[0], "import \"../README.md?raw\"")
  write(tests[1])
  assert.deepEqual(affectedFiles(files, tests, [readme], root, undefined, [config]).selected, tests)
  assert.deepEqual(affectedFiles(files, tests, [readme], root, "base").selected, [tests[0]])
  assert.deepEqual(affectedFiles(files, tests, [readme, tests[1]], root, "base").selected, tests)
})
