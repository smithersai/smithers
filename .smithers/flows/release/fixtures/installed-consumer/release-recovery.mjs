/**
 * Exercise the installed CLI over a local SQLite journal. Each invocation is a
 * new OS process. Third loses its host before or after the write, or parks
 * before or after the write until cancelled. Each recovery decision must
 * preserve both the action attempts and the observed effects. A crashed run is
 * also carried to a second checkout and finished there instead.
 */
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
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
  const cli = (args, expectedStatus = 0) => {
    const run = spawnSync(join(process.cwd(), "node_modules/.bin/smthrs"), [...args, "--json", "--root", root], {
      cwd: root,
      env,
      timeout: 120_000,
      encoding: "utf8"
    })
    assert.ifError(run.error)
    // A fast worker may already have settled by the time cancel returns.
    // Only the matching terminal cancellation receipt permits exit 130.
    if (args[0] === "cancel" && run.status === 130) {
      const receipt = JSON.parse(run.stdout)
      assert.equal(receipt._tag, "Terminal")
      assert.equal(receipt.runId, args[1])
      assert.equal(receipt.status, "cancelled")
      return receipt
    }
    assert.equal(run.status, expectedStatus, args.join(" ") + "\n" + run.stderr + run.stdout)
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
      const cancellation = cli(["cancel", runId])
      assert.equal(cancellation.runId, runId)
      await waitFor(() => show() === "cancelled", "Cancellation did not settle")
      active = undefined
      writeFileSync(join(root, "release"), "")
      for (const from of [[], ["--from", "Third"], ["--from", "First"], ["--from", "Second"]]) {
        const refusal = cli(["runs", "retry", runId, ...from, "--wait"], 1)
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
      const resumed = cli(["runs", "resume", runId], 1)
      assert.match(resumed.cause, /may have completed/)
      const failed = inspect()
      assert.equal(failed.status, "failed")
      assert.equal(failed.recovery.reason, "outcome-unknown")
      assert.equal(failed.failure.action, "Third")
      assert.equal(failed.failure.retryable, false)
      assert.match(failed.failure.message, /may have completed/)
      const terminal = cli(["runs", "resume", runId], 1)
      assert.match(terminal.next, /destination/)
      assert.doesNotMatch(terminal.next, /flow start/)
      const retry = cli(["runs", "retry", runId, "--from", "First", "--wait"], 1)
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
      // Cancel the source copy before resuming elsewhere, as the operator guide requires.
      const scratch = mkdtempSync(join(process.cwd(), "transfer-"))
      const bundle = join(scratch, "bundle")
      const other = join(scratch, "checkout")
      const offline = join(scratch, "offline")
      try {
        assert.deepEqual(cli(["runs", "export", bundle]).unfinished, [{ runId, status: "running" }])
        const cancellation = cli(["runs", "cancel", runId])
        assert.equal(cancellation.runId, runId)
        // A dead host can leave cancellation pending. A takeover may settle
        // that request, but must never re-enter Third, even if it can now finish.
        writeFileSync(join(root, "release"), "")
        if (show() !== "cancelled") {
          const stopped = cli(["runs", "resume", runId], 130)
          assert.equal(stopped.status, "cancelled")
        }
        assert.equal(show(), "cancelled")
        assert.deepEqual(lines("attempts"), all)
        assert.deepEqual(lines("effects"), finished)
        // The second checkout has only the edited sources. It must run the original
        // helper from the imported execution, even without the export or first checkout.
        const destination = join(other, ".smithers/flows/release-proof")
        mkdirSync(destination, { recursive: true })
        writeFileSync(join(destination, "flow.ts"), source)
        writeFileSync(join(destination, "helper.ts"), readFileSync(helper))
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
        writeFileSync(join(other, "package.json"), '{"private":true}')
        writeFileSync(join(other, "release"), "")
        assert.equal(spawnSync("git", ["init", "-q"], { cwd: other, env }).status, 0)
        renameSync(root, offline)
        try {
          assert.deepEqual(there("runs", "import", bundle).unfinished, [{ runId, status: "running" }])
          rmSync(bundle, { recursive: true })
          const resumed = there("runs", "resume", runId)
          assert.equal(resumed.runId, runId)
          assert.equal(resumed.status, "completed")
          assert.equal(there("runs", "show", runId).executionDigest, recorded.executionDigest)
          assert.equal(existsSync(root), false)
        } finally {
          renameSync(offline, root)
        }
        // Only the interrupted step ran here, and nothing more ran there.
        assert.deepEqual(written("attempts"), ["Third"])
        assert.deepEqual(written("effects"), ["Third"])
        assert.deepEqual(lines("attempts"), all)
        assert.deepEqual(lines("effects"), finished)
      } finally {
        rmSync(scratch, { recursive: true, force: true })
      }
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
    if (active) {
      try {
        cli(["cancel", active])
      } catch (error) {
        console.error("Cleanup cancellation failed", error)
      }
    }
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
