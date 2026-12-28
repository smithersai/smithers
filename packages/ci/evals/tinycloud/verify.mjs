// Use disposable clones. No pushes, workflow dispatch, release commands or credentials.
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parse } from "yaml"

const { current, revisions } = JSON.parse(readFileSync(new URL("revisions.json", import.meta.url), "utf8"))
const base = process.env.TINYCLOUD_BASE ?? current
const counts = revisions[base]
assert.ok(counts, "Unknown base " + base)
const source = resolve(process.argv[2] ?? ".")
const setup = fileURLToPath(new URL("setup.mjs", import.meta.url))
const run = (cwd, bin, ...args) => execFileSync(bin, args, {
  cwd, maxBuffer: 32 * 1024 * 1024, encoding: "utf8", env: { ...process.env, TURBO_TELEMETRY_DISABLED: "1" }
}).trim()
const git = (cwd, ...args) => run(cwd, "git", ...args)
const bun = (cwd, ...args) => run(cwd, "bun", ...args)
const read = (cwd, path) => readFileSync(join(cwd, path), "utf8")
const temp = mkdtempSync(join(tmpdir(), "smithers-tinycloud-"))
const clone = name => {
  const dir = join(temp, name)
  git(temp, "clone", "-q", "--no-local", "--no-checkout", source, dir)
  git(dir, "remote", "set-url", "origin", "https://github.com/TinyCloudLabs/js-sdk.git")
  git(dir, "checkout", "-q", "--detach", base)
  return dir
}

/** The tasks a script plans, without the groups of files they read. */
function plan(dir, script) {
  const planned = JSON.parse(bun(dir, "run", script, "--plan", "--format", "json"))
  const groups = new Set(planned.targets.filter(t => t.rule === "Filegroup").map(t => t.label))
  const targets = planned.targets.filter(t => !groups.has(t.label))
    .map(t => ({ ...t, dependencies: t.dependencies.filter(label => !groups.has(label)) }))
  return { ...planned, targets }
}

function compare(original, next, script, task, ...filters) {
  const { tasks } = JSON.parse(bun(original, "run", "turbo", task, ...filters, "--dry=json"))
  const labels = new Map(tasks.map(t => [t.taskId, "//.smithers:" + t.task.replaceAll(":", "_") + "_" + t.directory.replaceAll("/", "_")]))
  const targets = plan(next, script).targets
  assert.equal(targets.length, tasks.length + Number(filters.length === 0), script)
  for (const t of tasks) {
    const target = targets.find(n => n.label === labels.get(t.taskId))
    assert.ok(target, t.taskId)
    assert.deepEqual(target.dependencies.sort(), t.dependencies.map(id => labels.get(id)).sort(), t.taskId)
    if (t.command === "<NONEXISTENT>") assert.ok(!target.argv.includes("--cwd"))
    else {
      assert.deepEqual(target.argv.slice(-4), ["run", "--cwd", t.directory, t.task])
      assert.equal(JSON.parse(read(next, t.directory + "/package.json")).scripts[t.task], t.command)
    }
  }
  console.log(script, tasks.length, "matching package tasks including prerequisites")
}

function actions(original, next) {
  for (const file of ["workspace", "web-sdk-tests", "changesets", "courier-stable-stage"]) {
    const path = ".github/workflows/" + file + ".yml"
    const a = parse(read(original, path)), b = parse(read(next, path))
    for (const key of ["on", "permissions", "concurrency"]) assert.deepEqual(b[key], a[key])
    assert.deepEqual(Object.keys(b.jobs), Object.keys(a.jobs))
    for (const [name, job] of Object.entries(a.jobs)) {
      const { steps, ...settings } = job
      const { steps: after, ...updated } = b.jobs[name]
      assert.deepEqual(updated, settings)
      // Only the job named after its file moves to Smithers. Every other job keeps the steps it had.
      if (name !== file && file !== "changesets" && file !== "courier-stable-stage") assert.deepEqual(after, steps, name)
      if (name === file && (file === "workspace" || file === "web-sdk-tests")) {
        assert.ok(after.some(step => step.uses === "./.github/actions/setup-smithers"))
        for (const cmd of file === "workspace"
          ? ["bun run check:workspace", "bun run smoke:cli-node20"]
          : ["bun run build:web", "bun run test:web --no-cache", "check-package-exports-exist", "test:e2e"]) {
          assert.ok(after.some(step => step.run?.includes(cmd)), cmd)
        }
      }
    }
  }
}

/** Both release builds install `.smithers` first, and no job keeps a Bun version apart from its archive. */
function release(next) {
  const { jobs } = parse(read(next, ".github/workflows/changesets.yml"))
  const steps = Object.values(jobs).flatMap(job => job.steps ?? [])
  const builds = steps.filter(step => step.run?.includes("bun run build:release"))
  assert.equal(builds.length, 2)
  for (const { run: script } of builds) {
    assert.ok(script.indexOf("bun install --cwd .smithers --frozen-lockfile") >= 0)
    assert.ok(script.indexOf("--cwd .smithers") < script.indexOf("bun run build:release"))
  }
  for (const step of steps.filter(step => step.with?.["bun-version"])) {
    assert.equal(step.with["bun-version"], "1.4.5")
    const archive = step.with["bun-download-url"]
    if (archive !== undefined) assert.match(archive, /bun-v1\.4\.5\//)
  }
  assert.ok(!steps.some(step => step.run?.includes("9fd36f87e4b9")), "checksum of the former Bun")
}

try {
  assert.equal(bun(source, "--version"), "1.4.5")
  const original = clone("original"), next = clone("next")
  const generate = dir => {
    run(dir, process.execPath, setup)
    git(dir, "add", "-A")
    return git(dir, "write-tree")
  }
  const tree = generate(next)
  assert.equal(generate(next), tree, "second setup changed files")
  assert.equal(generate(clone("repeat")), tree, "independent generation differed")
  console.log("Generated tree", tree)
  if (process.argv[3]) assert.equal(tree, git(source, "rev-parse", process.argv[3] + "^{tree}"), "review branch differs")
  const pkg = JSON.parse(read(next, "package.json"))
  assert.ok(!pkg.scripts.smithers && pkg.scripts.all.endsWith("/smithers-build"))
  assert.doesNotMatch(JSON.stringify(pkg) + read(next,"bun.lock") + read(next,".smithers/bun.lock"), /turbo|codeload\.github\.com/)
  assert.match(read(next,".smithers/README.md"), /cheat sheet/i)
  actions(original, next)
  release(next)
  bun(original, "install", "--ignore-scripts", "--frozen-lockfile")
  bun(next, "install", "--ignore-scripts", "--frozen-lockfile")
  bun(next, "install", "--cwd", ".smithers", "--ignore-scripts", "--frozen-lockfile")
  for (const task of ["build", "lint", "test", "dev", "doc"]) compare(original, next, task, task)
  const combined = plan(next, "check:workspace")
  assert.deepEqual(combined.roots.sort(), ["//.smithers:build", "//.smithers:lint"])
  assert.equal(combined.targets.filter(t => t.argv?.at(-1) === "build").length, counts.builds)
  assert.equal(combined.targets.filter(t => t.argv?.at(-1) === "lint").length, counts.lints)
  assert.equal(new Set(combined.targets.map(t => t.label)).size, combined.targets.length)
  // Turbo reuses a passing lint, so the migrated one is a check Smithers can reuse. No other package task is.
  for (const t of combined.targets.filter(t => t.argv?.at(-1) === "lint")) assert.equal(t.rule, "Shell.Test", t.label)
  compare(original, next, "docs:generate-api", "doc:documenter")
  compare(original, next, "build:web", "build", "--filter=@tinycloud/web-sdk...")
  const files = plan(next, "test:web").targets.filter(t => t.rule === "Shell.Test")
  const ci = read(original, ".github/workflows/web-sdk-tests.yml").match(/for file in ([^;]+); do/)[1]
  const expected = run(join(original, "packages/web-sdk"), "git", "ls-files", "--", ...ci.split(" ").map(x => ":(glob)" + x)).split("\n")
  assert.equal(expected.length, counts.webTests)
  assert.deepEqual(files.map(t => t.argv.at(-1)).sort(), expected.sort())
  git(next, "-c", "user.name=Eval", "-c", "user.email=eval@example.invalid", "commit", "-qm", "Local test baseline")
  const file = join(next, "packages/web-sdk/tests/BrowserWalletSigner.test.ts")
  const clean = readFileSync(file,"utf8")
  appendFileSync(file, "\n// edit\n")
  const affected = (...args) => JSON.parse(bun(next,"run","test:affected",...args,"--format","json"))
  assert.deepEqual(affected("--list").targets.map(t=>t.label), ["//.smithers/web:tests_BrowserWalletSigner.test.ts"])
  assert.ok(affected().ok)
  appendFileSync(file, '\nthrow new Error("deliberate failure from eval")\n')
  const failure = spawnSync("bun", ["run","test:affected","--format","json"],{ cwd: next, encoding:"utf8" })
  assert.equal(failure.status, 1)
  assert.match(failure.stderr, /deliberate failure from eval/)
  writeFileSync(file, clean + "\n// repair\n")
  assert.ok(affected().ok)
  writeFileSync(file, clean)
  assert.equal(affected("--list","--files","packages/web-sdk/src/index.ts").targets.length, counts.webTests)
  const bootstrap = "//.smithers:build_packages_bootstrap"
  const build = () => JSON.parse(bun(next,"run","all","build",bootstrap,"--format","json")).results.find(r => r.label === bootstrap).status
  assert.equal(build(), "ran")
  rmSync(join(next, "packages/bootstrap/dist"), {recursive:true})
  assert.equal(build(), "hit")
  assert.ok(read(next,"packages/bootstrap/dist/index.js").length)
  // A source edit reaches the key of its build and of every Web SDK test.
  const entry = join(next, "packages/bootstrap/src/index.ts"), before = readFileSync(entry, "utf8")
  const keys = () => plan(next, "test:web").targets.filter(t => t.rule === "Shell.Test").map(t => t.key)
  const unedited = keys()
  assert.ok(unedited.every(Boolean))
  appendFileSync(entry, "\n// edit\n")
  assert.equal(build(), "ran")
  assert.ok(keys().every((key, at) => key !== unedited[at]))
  writeFileSync(entry, before)
  assert.equal(build(), "hit")
  assert.equal(git(next,"status","--porcelain"), "")
  console.log("PASS GitHub gates, " + counts.webTests + " Web SDK files, edit, failure, repair, shared change, cache restoration")
} finally {
  rmSync(temp, {recursive:true,force:true})
}
