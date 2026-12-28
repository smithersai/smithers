/**
 * One change through the product, on one real repository.
 *
 * 1. Factory captures "follow imports through helpers" and proves direct imports miss a file.
 * 2. Flows edits the repair workflow on the canvas and through an agent. The helper someone wrote stays.
 * 3. CI reuses an unchanged input and names the file that made a check run again.
 * 4. A second edit to a different helper needs no new rule and no help.
 *
 * Run from a checkout with dependencies installed and jj on PATH:
 *   node --test apps/mvp/scripts/factory/journey.test.mjs
 * Set FACTORY_ROOT to run Factory from an installed host. Flows and CI always run from this checkout.
 * Uses real Git trees, SQLite, Smithers Flows and the Smithers CI command. No network, model or credentials.
 */
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { test } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"

const checkout = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..")
const host = resolve(process.env.FACTORY_ROOT ?? checkout)
const load = (root, path) => import(pathToFileURL(join(root, path)).href)
const flows = (path) => load(checkout, "apps/patterns-site/" + path)

const files = {
  "lib/invoice.mjs": 'import { cents } from "./money.mjs"\nexport const total = (rows) => rows.reduce((sum, row) => sum + cents(row), 0)\n',
  "lib/money.mjs": "export const cents = (row) => Math.round(row.amount * 100)\n",
  "lib/calendar.mjs": 'import { iso } from "./dates.mjs"\nexport const due = (day) => "due " + iso(day)\n',
  "lib/dates.mjs": 'export const iso = (day) => "2027-01-" + String(day).padStart(2, "0")\n',
  "checks/invoice.test.mjs":
    'import assert from "node:assert/strict"\nimport { total } from "../lib/invoice.mjs"\nassert.equal(total([{ amount: 1.1 }, { amount: 2.2 }]), 330)\n',
  "checks/calendar.test.mjs":
    'import assert from "node:assert/strict"\nimport { due } from "../lib/calendar.mjs"\nassert.equal(due(4), "due 2027-01-04")\n',
  // The maintainer's own list. Factory compares a rule with it and never writes it.
  "checks/reads.json":
    '{\n  "invoice": ["//lib/invoice.mjs", "//lib/money.mjs"],\n  "calendar": ["//lib/calendar.mjs", "//lib/dates.mjs"]\n}\n',
  "package.json": '{ "name": "journey", "private": true, "type": "module" }\n',
  ".gitignore": "node_modules\n.flows\n",
  ".smithers/WORKSPACE.ts": `import { Smithers as S } from "@smthrs/targets"
export const Workspace = S.Workspace("journey", {
  repository: "git+https://example.invalid/journey.git",
  cache: S.Cache({ directory: ".flows" }),
  host: S.Host({ bins: ["node"] }),
  sandboxes: S.Sandboxes({ default: S.Sandbox.None() })
})
`,
  // Each check reads the files Factory collected for it. Nothing here lists a helper by hand.
  "PACKAGE.ts": `import { Smithers as S } from "@smthrs/targets"
import { readFileSync } from "node:fs"
const check = (name: string) => {
  const inputs = "factory-output/inputs/" + name + ".json"
  const { paths } = JSON.parse(readFileSync(new URL(inputs, import.meta.url), "utf8")) as { paths: Array<string> }
  return S.Shell.Test({
    shell: "node checks/" + name + ".test.mjs",
    sandbox: "none",
    data: [S.file("//checks/" + name + ".test.mjs"), S.file("//" + inputs), ...paths.map((path) => S.file("//" + path))]
  })
}
export const Package = S.Package({ targets: { invoice: check("invoice"), calendar: check("calendar") } })
`
}

function repository(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "one-change-")))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const env = {
    PATH: process.env.PATH,
    HOME: dir,
    TMPDIR: tmpdir(),
    CI: "true",
    NO_COLOR: "1",
    JJ_CONFIG: "",
    JJ_USER: "Maintainer",
    JJ_EMAIL: "maintainer@example.invalid",
    GIT_CONFIG_GLOBAL: "/dev/null"
  }
  const run = (program, args, input) =>
    execFileSync(program, args, { cwd: dir, env, input, encoding: "utf8", timeout: 30000, stdio: ["pipe", "pipe", "pipe"] })
  const write = (path, text) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
  let runs = 0
  run("jj", ["git", "init", "--colocate", "."])
  for (const [path, text] of Object.entries(files)) write(path, text)
  symlinkSync(join(checkout, "node_modules"), join(dir, "node_modules"))
  const commit = (message) => {
    run("jj", ["describe", "-m", message])
    run("jj", ["new"])
  }
  commit("Add two checks and their helpers")

  /** Run Smithers CI and answer each check's status and reason. */
  const ci = () => {
    const cli = join(checkout, "packages/smithers/build/build-cli/src/main.js")
    const record = join(dir, ".flows", "run-" + ++runs + ".json")
    mkdirSync(dirname(record), { recursive: true })
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      [cli, "test", "//...", "--jobs", "1", "--results-file", record],
      { cwd: dir, env, encoding: "utf8", timeout: 120000, maxBuffer: 16 * 1024 * 1024 }
    )
    const output = stdout + stderr
    assert.ok(existsSync(record), output)
    const { results } = JSON.parse(readFileSync(record, "utf8"))
    const checks = Object.fromEntries(
      results.map(({ label, status, notReused }) => [label.slice(3), notReused === undefined ? [status] : [status, notReused]])
    )
    return { code: status, output, checks }
  }
  return { dir, run, write, commit, ci }
}

/** Factory through its command line, as a maintainer or an agent uses it. */
async function factory(t, dir) {
  const { service } = await load(host, "apps/mvp/scripts/factory/service.mjs")
  const app = service(dir)
  t.after(async () => {
    await app.wait()
    app.close()
  })
  const cli = async (tag, fields) => {
    const result = await app.cli(["factory/" + tag, ...Object.entries(fields).flatMap(([key, value]) => ["--" + key, value])])
    assert.equal(result.exitCode, 0, result.stderr)
    return JSON.parse(result.stdout)
  }
  const build = async (request) => {
    await cli("rebuild", { request, edition: app.snapshot().edition })
    await app.wait()
    return app.details(request)
  }
  /** Accept every checked output in the host strip, then take the Git patch. */
  const patch = async () => {
    const { proposal } = await load(host, "apps/mvp/scripts/factory/output.mjs")
    for (const { id, seal, state } of app.snapshot().artifacts) if (state === "Review") await app.gui("approve", { id, seal })
    const { edition, runs } = app.snapshot()
    return proposal(app, proposal(app, { edition, request: runs[0].request, outputs: true }), true).patch
  }
  return { app, cli, build, patch }
}

const rule = (name) => ({
  id: name,
  title: "Files the " + name + " check reads",
  output: "inputs/" + name + ".json",
  sources: "checks/" + name + ".test.mjs",
  scope: "lib/",
  target: "//:" + name,
  witness: "checks/reads.json",
  start: `"${name}": [`,
  end: "]"
})

test("one change through Factory, Flows and CI, then a second edit without help", { timeout: 600000 }, async (t) => {
  const repo = repository(t)

  await t.test("1. Factory captures the rule and shows what it fixes", async (t) => {
    const { cli, build, patch } = await factory(t, repo.dir)
    await cli("create", { ...rule("invoice"), spec: "collect direct" })
    const missed = await build("direct")
    assert.equal(missed.state, "Failed")
    assert.match(missed.error, /missing 1, extra 0 · lib\/money\.mjs/)

    await cli("amend", { id: "invoice", rev: "1", spec: "collect transitive" })
    await cli("create", { ...rule("calendar"), spec: "collect transitive" })
    const fixed = await build("transitive")
    assert.equal(fixed.state, "Passed", fixed.error)
    assert.equal(fixed.rows[0].why, "The rule changed, lib/money.mjs added since run direct")

    const again = await build("again")
    assert.deepEqual(again.rows.map(({ reused, why }) => [reused, why]), Array(2).fill([true, "Same inputs as run transitive"]))
    repo.run("git", ["apply", "-"], await patch())
    repo.commit("Collect each check's files through helper imports")
  })

  await t.test("2. Flows edits the workflow and keeps the maintainer's code", async () => {
    const { templates, readDraft } = await flows("site/flow.mjs")
    const { exportTypeScript, typeScriptFile } = await flows("site/codegen.mjs")
    const { codeEdit } = await flows("site/instruction-edit.mjs")
    const { applyUpdateBlock } = await flows("site/workflow-ops.mjs")
    const { SessionCore } = await flows("session-core.mjs")
    const helper = `/** Name the check whose collected files include a changed one. */
export const affected = (changed: string, inputs: Record<string, ReadonlyArray<string>>): ReadonlyArray<string> =>
  Object.keys(inputs).filter((name) => inputs[name]!.includes(changed))

`
    // A person adds a helper the canvas has no block for.
    const draft = templates.review()
    const { code } = codeEdit(draft, exportTypeScript(draft).replace("const FlowState = ", () => helper + "const FlowState = "))
    // They change a neighboring step on the canvas.
    const canvas = applyUpdateBlock({ ...draft, code }, { nodeIndex: 1, text: "Follow each import through its helpers." }).flow
    // An agent adds a step through the connected session.
    const store = new Map()
    const session = new SessionCore({
      get: async (key) => store.get(key),
      put: async (key, value) => void store.set(key, structuredClone(value)),
      deleteAll: async () => store.clear()
    }, { getSockets: () => [], isAuthenticated: () => false, markAuthenticated() {} })
    const { mcpToken } = await session.init({ sessionId: "journey", initialFlow: canvas })
    const agent = (command, args) => session.invokeFromMcp(mcpToken.split(".").at(-1), command, args)
    await agent("get_studio_state", {})
    const { flow } = await agent("add_block", { kind: "output", name: "Explain the rerun", text: "Name the file that changed." })

    const { source, owned } = typeScriptFile(readDraft(JSON.stringify(flow)))
    assert.ok(source.includes(helper))
    assert.equal(owned.length, helper.split("\n").length - 1)
    assert.ok(source.includes("Follow each import through its helpers."))
    assert.ok(source.includes("export const ExplainTheRerun = Action.make("))
    // The file still loads, and the helper still does its job.
    repo.write(".smithers/flows/repair/flow.ts", source)
    const program = await import(pathToFileURL(join(repo.dir, ".smithers/flows/repair/flow.ts")).href)
    assert.equal(program.default._tag ?? program.default.name, "pull-request-review")
    assert.deepEqual(program.affected("lib/money.mjs", { invoice: ["lib/money.mjs"], calendar: ["lib/dates.mjs"] }), ["invoice"])
    repo.commit("Review changed helpers")
  })

  await t.test("3. CI reuses unchanged checks and says why one ran again", () => {
    const cold = repo.ci()
    assert.deepEqual(cold.checks, { invoice: ["ran"], calendar: ["ran"] }, cold.output)
    const unchanged = repo.ci()
    assert.deepEqual(unchanged.checks, { invoice: ["hit"], calendar: ["hit"] }, unchanged.output)

    repo.write("lib/money.mjs", "export const cents = (row) => Math.round(Number(row.amount) * 100)\n")
    const changed = repo.ci()
    assert.deepEqual(changed.checks, { invoice: ["ran", "lib/money.mjs changed"], calendar: ["hit"] }, changed.output)
    repo.commit("Accept amounts written as text")

    // Control: with direct imports only, CI answers from before the helper broke.
    const collected = "factory-output/inputs/invoice.json"
    const kept = repo.run("git", ["show", "HEAD:" + collected])
    repo.write(collected, JSON.stringify({ target: "//:invoice", paths: ["lib/invoice.mjs"] }))
    assert.equal(repo.ci().checks.invoice[0], "ran")
    repo.write("lib/money.mjs", "export const cents = () => 0\n")
    assert.equal(repo.ci().checks.invoice[0], "hit", "the narrow rule hides the broken helper")
    repo.write(collected, kept)
    const caught = repo.ci()
    assert.equal(caught.code === 0, false)
    assert.equal(caught.checks.invoice[0], "failed")
    repo.run("jj", ["restore", "lib/money.mjs"])
  })

  await t.test("4. A second edit to a different helper", async (t) => {
    // The maintainer moves padding out of the date helper into a new one.
    repo.write("lib/dates.mjs", 'import { pad } from "./pad.mjs"\nexport const iso = (day) => "2027-01-" + pad(day)\n')
    repo.write("lib/pad.mjs", 'export const pad = (value) => String(value).padStart(2, "0")\n')
    repo.commit("Share date padding")

    const { app, build, patch } = await factory(t, repo.dir)
    // The rule finds the new file. The maintainer's list is what is out of date.
    const stale = await build("second-edit")
    assert.equal(stale.state, "Failed")
    assert.match(stale.error, /missing 0, extra 1 · lib\/pad\.mjs/)
    assert.equal(stale.rows[0].why, "lib/money.mjs changed since run again")
    assert.equal(stale.rows[1].why, "lib/dates.mjs changed, lib/pad.mjs added since run again")

    repo.write("checks/reads.json", files["checks/reads.json"].replace('"//lib/dates.mjs"', '"//lib/dates.mjs", "//lib/pad.mjs"'))
    repo.commit("Expect the calendar check to read the padding helper")
    const accepted = await build("second-accepted")
    assert.equal(accepted.state, "Passed", accepted.error)
    assert.equal(accepted.rows[0].why, "Same inputs as run second-edit")
    assert.deepEqual(app.snapshot().changes.map(({ rev, spec }) => [rev, spec]), [[2, "collect transitive"], [1, "collect transitive"]])
    repo.run("git", ["apply", "-"], await patch())
    repo.commit("Collect the padding helper")

    const moved = repo.ci()
    assert.equal(moved.checks.calendar[0], "ran", moved.output)
    assert.match(moved.checks.calendar[1], /lib\/dates\.mjs changed/)
    assert.match(moved.checks.calendar[1], /lib\/pad\.mjs added/)

    repo.write("lib/pad.mjs", "export const pad = (value) => String(value)\n")
    const broken = repo.ci()
    assert.deepEqual(broken.checks.calendar, ["failed", "lib/pad.mjs changed"], broken.output)
    assert.equal(broken.checks.invoice[0], "hit")
    repo.run("jj", ["restore", "lib/pad.mjs"])
    assert.deepEqual(Object.values(repo.ci().checks).map(([status]) => status), ["hit", "hit"])
  })
})
