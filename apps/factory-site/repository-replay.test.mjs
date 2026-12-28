import { test } from "node:test"
import assert from "node:assert/strict"
import { runInNewContext } from "node:vm"
import data from "./recordings/smithers-repository.json" with { type: "json" }
import { replayScript, validateRepository } from "./repository-build.mjs"
import { replay, checkBytes } from "./repository-replay.mjs"

test("the bundled generator replays all requests without Node globals", async () => {
  const page = { crypto: globalThis.crypto, TextEncoder }
  runInNewContext(replayScript(), page)
  const { replay, checkBytes } = page.repositoryReplay
  for (const run of data.runs) await checkBytes(replay(data, run.request))
})

test("replay the five MCP requests with the Flow generator and compare every emitted byte", async () => {
  await validateRepository(data)
  const get = (key) => replay(data, key)
  const failed = get("direct")
  assert.equal(failed.complete, false)
  assert.equal(failed.rows.length, 3)
  assert.equal(failed.rows.at(-1).missing.length, 12)
  assert.deepEqual(get("cold").rows, get("repair").rows)
  assert.deepEqual(get("warm").stack, data.stack)
  const target = get("target")
  assert.deepEqual(target.rows.slice(0, -1), get("cold").rows.slice(0, -1))
  assert.match(target.rows.at(-1).body, /^export const byTarget = /)
  assert.equal(target.stack.changes.at(-1).spec, "index by target")
  assert.equal(data.stack.changes.at(-1).spec, "index by path")
  assert.throws(() => get("toString"), /Unknown recording/)
  target.rows.at(-1).body += "\n"
  await assert.rejects(checkBytes(target), /impact.mjs/)
})

for (const [reason, edit] of Object.entries({
  "changed witness": (p) => p.expected.migration.pop(),
  "missing source": (p) => delete p.inputs.migration[p.stack.changes[2].sources[0]],
  "wrong CI target": (p) => (p.runs[1].ci.target = "//:other"),
  "false reuse": (p) => (p.runs[4].rows.at(-1).reused = true),
  "broken run with CI": (p) => (p.runs[2].ci = p.runs[1].ci),
  "truncated output": (p) => p.runs[3].rows.pop(),
  "altered tree": (p) => (p.proof.actual = "0".repeat(40)),
  "unsafe archive path": (p) => (p.stack.changes[3].output = "../stack.json")
})) {
  test("publishing rejects " + reason, async () => {
    const copy = structuredClone(data)
    edit(copy)
    await assert.rejects(validateRepository(copy))
  })
}
