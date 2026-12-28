/**
 * Exercise the installed CLI over a local SQLite journal. Each invocation is a
 * new OS process. Third loses its host before or after the write, or parks
 * before or after the write until cancelled. Each recovery decision must
 * preserve both the action attempts and the observed effects. A crashed run is
 * also carried to a second checkout and finished there instead.
 */
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

const source = `
import { Action, Flow } from "@smthrs/flow"
import { Node } from "@smthrs/plan"
import { Effect, Layer, Schema } from "effect"
import { appendFileSync, existsSync, writeFileSync } from "node:fs"
import { value } from "./helper.ts"

const tier = existsSync("lost-receipt") ? "irreversible" : "sealed"
const step = (name: string) => Action.make(name, {
  payload: {}, success: Schema.String, tier: name === "Third" ? tier : "sealed", implementationVersion: "1"
})
const first = step("First"), second = step("Second"), third = step("Third")
const handler = (name: string) => Effect.gen(function*() {
  appendFileSync("attempts", name + "\\n")
  if (name === "Third" && !existsSync("release")) {
    if (existsSync("cancel-before-write")) return yield* Effect.never
    if (existsSync("cancel")) {
      appendFileSync("effects", name + "\\n")
      return yield* Effect.never
    }
    // The parent signals only after the two other actions finish. Crash this
    // disposable detached host, leaving its journal for the next process.
    for (let i = 0; i < 1200 && !existsSync("crash"); i++) yield* Effect.sleep(100)
    if (tier === "irreversible") appendFileSync("effects", name + "\\n")
    writeFileSync("interrupted", tier)
    process.kill(process.pid, "SIGKILL")
    return yield* Effect.never
  }
  appendFileSync("effects", name + "\\n")
  return name
})
const version = { implementationVersion: "1" }
export const layer = Layer.mergeAll(
  first.toLayer(() => handler("First"), version),
  second.toLayer(() => handler("Second"), version),
  third.toLayer(() => handler(value), version)
)
export default Flow.make("release-proof", {
  description: "Interrupted parallel work", capabilities: ["fs:write:**"],
  effects: { reads: [], writes: ["**"], mode: "expected", onConflict: "serialize", tier },
  payload: {}, success: Schema.Unknown,
  // Parallel cancellation exercises the sibling-retry bug. For the crash,
  // make Third depend on durable completion of the first two calls.
  body: existsSync("cancel") || existsSync("cancel-before-write")
    ? Node.capture({}, () => Node.all({ a: first.call({}), b: second.call({}), c: third.call({}) }))
    : Node.capture({}, () =>
      Node.all({ a: first.call({}), b: second.call({}) }).pipe(Node.andThen(third.call({}))))
})
`

const verify = async (scenario) => {
  const root = mkdtempSync(join(process.cwd(), "recovery-"))
  const flow = join(root, ".smithers/flows/release-proof")
  const env = {
    ...process.env,
    HOME: root,
    SMITHERS_HOME: join(root, "home"),
    SMITHERS_BACKEND: "sqlite",
    SMITHERS_TELEMETRY_DISABLED: "1"
  }
  const cli = (args, success = true) => {
    const run = spawnSync(join(process.cwd(), "node_modules/.bin/smthrs"), [...args, "--json", "--root", root], {
      cwd: root,
      env,
      timeout: 120_000,
      encoding: "utf8"
    })
    assert.ifError(run.error)
    assert.equal(run.status, success ? 0 : 1, args.join(" ") + "\n" + run.stderr + run.stdout)
    return JSON.parse(run.stdout)
  }
  const lines = (name) => existsSync(join(root, name))
    ? readFileSync(join(root, name), "utf8").trim().split("\n").sort()
    : []
  const waitFor = async (ready, message) => {
    const deadline = Date.now() + 60_000
    while (Date.now() < deadline) {
      if (ready()) return
      await sleep(100)
    }
    assert.fail(message + ": " + JSON.stringify({ attempts: lines("attempts"), effects: lines("effects") }))
  }
  const all = ["First", "Second", "Third"]
  const finished = ["First", "Second"]
  let active
  try {
    mkdirSync(flow, { recursive: true })
    writeFileSync(join(root, "package.json"), '{"private":true}')
    assert.equal(spawnSync("git", ["init", "-q"], { cwd: root, env }).status, 0)
    if (scenario !== "crash" && scenario !== "move") writeFileSync(join(root, scenario), "")
    const helper = join(flow, "helper.ts")
    writeFileSync(helper, 'export const value = "Third"')
    writeFileSync(join(flow, "flow.ts"), source)
    const plan = () => cli(["plan", "release-proof", "--data", "{}"])
    const { runId } = cli(["up", "release-proof", "-d", "--data", "{}"])
    active = runId
    const expected = scenario === "cancel" ? all : finished
    await waitFor(() => lines("attempts").length >= 3 && lines("effects").length >= expected.length, "Actions stalled")
    assert.deepEqual(lines("attempts"), all)
    assert.deepEqual(lines("effects"), expected)
    const inspect = () => cli(["runs", "show", runId])
    const show = () => inspect().status
    assert.equal(show(), "running")
    if (scenario === "cancel" || scenario === "cancel-before-write") {
      cli(["cancel", runId])
      assert.equal(show(), "cancelled")
      active = undefined
      writeFileSync(join(root, "release"), "")
      for (const from of [[], ["--from", "Third"], ["--from", "First"], ["--from", "Second"]]) {
        const refusal = cli(["runs", "retry", runId, ...from, "--wait"], false)
        assert.equal(refusal.code, "InvalidInput")
        assert.match(refusal.message, /scheduled Third/)
        assert.match(refusal.message, /Check the journal and external effects/)
        assert.deepEqual(lines("attempts"), all)
        assert.deepEqual(lines("effects"), expected)
      }
      assert.equal(show(), "cancelled")
      return
    }
    writeFileSync(join(root, "crash"), "")
    await waitFor(() => existsSync(join(root, "interrupted")), "Host did not reach crash point")
    await waitFor(() => inspect().recovery?.reason === "local-worker-exited", "Worker exit not detected")
    active = undefined
    const recorded = inspect()
    assert.equal(recorded.status, "running")
    assert.equal(recorded.health.attention, "unhealthy")
    if (scenario === "lost-receipt") {
      assert.deepEqual(lines("effects"), all)
      // A replay would now finish and append another write to the destination.
      writeFileSync(join(root, "release"), "")
      const resumed = cli(["runs", "resume", runId], false)
      assert.match(resumed.cause, /may have completed/)
      const failed = inspect()
      assert.equal(failed.status, "failed")
      assert.equal(failed.recovery.reason, "outcome-unknown")
      assert.equal(failed.failure.action, "Third")
      assert.equal(failed.failure.retryable, false)
      assert.match(failed.failure.message, /may have completed/)
      const terminal = cli(["runs", "resume", runId], false)
      assert.match(terminal.next, /destination/)
      assert.doesNotMatch(terminal.next, /flow start/)
      const retry = cli(["runs", "retry", runId, "--from", "First", "--wait"], false)
      assert.match(retry.message, /destination/)
      assert.deepEqual(lines("attempts"), all)
      assert.deepEqual(lines("effects"), all)
      return
    }
    // Reconcile against the effect sink before authorizing the missing write.
    assert.deepEqual(lines("effects"), finished)
    // A helper edit with the same declared step version must affect the next
    // plan, while the old execution must finish using the original helper.
    const unchanged = plan()
    const repeated = plan()
    writeFileSync(helper, 'export const value = "Edited"')
    const edited = plan()
    assert.equal(recorded.executionDigest, unchanged.executionDigest)
    assert.ok(unchanged.executionDigest)
    assert.equal(repeated.executionDigest, unchanged.executionDigest)
    assert.ok(edited.executionDigest)
    assert.notEqual(edited.executionDigest, unchanged.executionDigest)
    if (scenario === "move") {
      // A second checkout stands for the other machine: its own root, home and
      // effect log, and no file of this one but the export.
      writeFileSync(helper, 'export const value = "Third"')
      const bundle = join(root, "bundle")
      assert.deepEqual(cli(["runs", "export", bundle]).unfinished, [{ runId, status: "running" }])
      const other = mkdtempSync(join(process.cwd(), "recovery-"))
      try {
        const there = (...args) => {
          const run = spawnSync(join(process.cwd(), "node_modules/.bin/smthrs"), [...args, "--json", "--root", other], {
            cwd: other,
            env: { ...env, HOME: other, SMITHERS_HOME: join(other, "home") },
            timeout: 120_000,
            encoding: "utf8"
          })
          assert.ifError(run.error)
          assert.equal(run.status, 0, args.join(" ") + "\n" + run.stderr + run.stdout)
          return JSON.parse(run.stdout)
        }
        const written = (name) => readFileSync(join(other, name), "utf8").trim().split("\n")
        cpSync(join(root, ".smithers"), join(other, ".smithers"), { recursive: true })
        writeFileSync(join(other, "package.json"), '{"private":true}')
        writeFileSync(join(other, "release"), "")
        assert.equal(spawnSync("git", ["init", "-q"], { cwd: other, env }).status, 0)
        assert.deepEqual(there("runs", "import", bundle).unfinished, [{ runId, status: "running" }])
        assert.equal(there("runs", "resume", runId).status, "completed")
        assert.equal(there("runs", "show", runId).executionDigest, recorded.executionDigest)
        // Only the interrupted step ran here, and nothing more ran there.
        assert.deepEqual(written("attempts"), ["Third"])
        assert.deepEqual(written("effects"), ["Third"])
        assert.deepEqual(lines("attempts"), all)
        assert.deepEqual(lines("effects"), finished)
      } finally {
        rmSync(other, { recursive: true, force: true })
      }
      cli(["cancel", runId])
      return
    }
    writeFileSync(join(root, "release"), "")
    const receipt = cli(["runs", "resume", runId])
    assert.equal(receipt.runId, runId)
    assert.equal(receipt.status, "completed")
    const finishedRun = inspect()
    assert.equal(finishedRun.status, "completed")
    assert.equal(finishedRun.executionDigest, recorded.executionDigest)
    assert.deepEqual(lines("attempts"), [...all, "Third"])
    assert.deepEqual(lines("effects"), all)
  } finally {
    if (active) cli(["cancel", active])
    rmSync(root, { recursive: true, force: true })
  }
}

for (const scenario of ["crash", "move", "cancel-before-write", "cancel", "lost-receipt"]) {
  try {
    await verify(scenario)
    console.log("CLI recovery ok", scenario)
  } catch (error) {
    console.error("CLI recovery failed", scenario, error)
    process.exitCode = 1
  }
}
