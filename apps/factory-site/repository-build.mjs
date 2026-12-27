import assert from "node:assert/strict"
import { buildSync } from "esbuild"
import { fileURLToPath } from "node:url"
import { checkBytes, replay } from "./repository-replay.mjs"

const oid = /^[a-f0-9]{40}$/
const digest = /^[a-f0-9]{64}$/
export async function validateRepository(packet) {
  assert.equal(packet.schema, "smithers/repository/1")
  const { proof, stack, base, runs } = packet
  assert.match(base, oid)
  assert.equal(stack.version, 1)
  assert.deepEqual(
    stack.changes.map((c) => c.id),
    ["quickstart", "onboarding", "migration", "registry", "impact"]
  )
  assert.deepEqual(
    stack.changes.map((c) => c.output),
    ["inputs/replay.json", "inputs/onboarding.json", "inputs/migrate.json", "inputs/registry.json", "impact.mjs"]
  )
  assert.match(proof.expected, oid)
  assert.equal(proof.actual, proof.expected)
  assert.equal(proof.files.length, 3)
  for (const file of proof.files) {
    assert.match(file.oid, oid)
    assert.match(file.digest, digest)
    assert.match(file.path, /^packages\/[\w/-]+\/PACKAGE\.ts$/)
    assert.deepEqual(
      file.changes,
      stack.changes.filter((c) => c.witness === file.path).map((c) => c.id)
    )
  }
  assert.deepEqual(
    proof.files.flatMap((f) => f.changes),
    ["quickstart", "onboarding", "migration", "registry"]
  )
  assert.deepEqual(
    runs.map((r) => r.request),
    ["cold", "warm", "direct", "repair", "target"]
  )
  const cache = new Map()
  for (const run of runs) {
    assert.equal(run.toolchain, runs[0].toolchain)
    assert.match(run.toolchain, digest)
    assert.match(run.edition, digest)
    assert(Number.isSafeInteger(run.ms) && run.ms >= 0)
    const result = replay(packet, run.request)
    await checkBytes(result)
    if (run.request === "direct") {
      assert.equal(run.state, "Failed")
      assert.equal(run.ci, null)
      assert.equal(result.rows.at(-1).recipe.id, "migration")
      assert(result.rows.at(-1).missing.length > 0)
    } else {
      assert.equal(run.state, "Passed")
      assert.equal(run.ci.target, "//:verify")
      assert.equal(run.ci.count, stack.changes.length + proof.files.length)
    }
    assert.equal(run.reused, run.rows.filter((row) => row.reused).length)
    for (const row of run.rows) {
      assert.match(row.input, digest)
      assert.equal(row.reused, cache.has(row.input))
      if (row.reused) assert.equal(row.digest, cache.get(row.input))
      cache.set(row.input, row.digest)
    }
  }
  assert.equal(runs[0].edition, runs[1].edition)
  assert.deepEqual(
    runs.map((r) => r.reused),
    [0, 5, 2, 5, 4]
  )
  assert.notEqual(runs[4].rows.at(-1).digest, runs[0].rows.at(-1).digest)
  return packet
}

export function replayScript() {
  return buildSync({
    entryPoints: [fileURLToPath(new URL("./repository-replay.mjs", import.meta.url))],
    format: "iife",
    globalName: "repositoryReplay",
    target: "es2023",
    minify: true,
    bundle: true,
    write: false
  }).outputFiles[0].text
}
