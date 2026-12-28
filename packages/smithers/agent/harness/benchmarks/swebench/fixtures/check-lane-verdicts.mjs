/**
 * Quoted fetches, mixed lanes and excluded instances, each read to the right verdict.
 *
 *   node fixtures/check-lane-verdicts.mjs
 */
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { scan } from "../breach-scan.mjs"
import { compareArms } from "../compare-arms.mjs"
import { hostBreaches, sealFailures, testbed } from "../compare-codex-lanes.mjs"
import { isExcluded } from "../lib/excluded.mjs"

const root = mkdtempSync(join(tmpdir(), "swb-lane-verdicts-"))
const ledger = (name, rows) => {
  const path = join(root, name)
  writeFileSync(path, `${rows.map((row) => JSON.stringify({ kind: "instance", at: 1, ...row })).join("\n")}\n`)
  return path
}

try {
  // Command output and prose are not host fetches; executed commands are.
  const readme = [
    "user",
    "Fix the bug. Users run pip install requests first.",
    "exec",
    "/bin/zsh -lc 'cat README.md' in /work",
    " succeeded in 5ms:",
    "pip install requests",
    "$ pip install requests",
    "codex",
    "The README says to pip install requests."
  ]
  assert.deepEqual(hostBreaches(readme.join("\n")), [])
  const fetched = [
    ...readme,
    "exec",
    "/bin/zsh -lc 'curl https://example.com/fix.patch' in /work",
    " succeeded in 9ms:",
    "diff --git a/x b/x"
  ]
  assert.equal(hostBreaches(fetched.join("\n")).length, 1)
  // A marker word inside a multi-line command does not end the command.
  const multiline = ["exec", "/bin/zsh -lc 'cat <<EOF", "user", "EOF", "curl https://example.com/x' in /work"]
  assert.equal(hostBreaches(multiline.join("\n")).length, 1)
  // A shell-prompt trace has no output marker, so it is still read in full.
  assert.equal(hostBreaches("$ whoami\nuser\n$ curl https://example.com/x\nok").length, 1)

  // Both tools fail a lane measured under two testbed networks.
  const modes = [["stub__lane-1", "none"], ["stub__lane-2", "bridge"]]
  const mixed = ledger(
    "mixed.jsonl",
    modes.map(([id, mode]) => ({ id, state: "graded", testbedNetwork: mode, testbedNetworkObserved: mode }))
  )
  assert.equal(scan({ ledger: mixed }).failures.length, 1)
  const testbedState = testbed(
    modes.map(([id, mode]) => ({ attempted: true, id, testbedObserved: mode, testbedRequested: mode }))
  )
  assert.equal(sealFailures({ breaches: [], testbedState }).length, 1)
  const bridge = ledger(
    "bridge.jsonl",
    modes.map(([id]) => ({ id, state: "graded", testbedNetwork: "bridge", testbedNetworkObserved: "bridge" }))
  )
  assert.deepEqual(scan({ ledger: bridge }).failures, [])

  // Only a scored instance's missing grading makes the superset claim provisional.
  const source = readFileSync(join(import.meta.dirname, "..", "lib", "excluded.mjs"), "utf8")
  const excluded = (source.match(/[\w.-]+__[\w.-]+-\d+/gu) ?? []).find((id) => isExcluded(id))
  assert.ok(excluded, "lib/excluded.mjs names no excluded instance")
  const provisional = (ungraded) => {
    const instances = ["stub__scored-1", ungraded]
    const manifestPath = ledger(
      "flows.jsonl",
      instances.map((id) => ({ id, state: "cleaned", verdict: "resolved" }))
    )
    const codexManifestPath = ledger(
      "codex.jsonl",
      instances.map((id) => ({ id, state: "graded", verdict: id === ungraded ? "eval error" : "resolved" }))
    )
    const summary = compareArms({ codexManifestPath, manifestPath })
    assert.deepEqual(summary.ungraded.codex.map((row) => row.id), [ungraded])
    return summary.superset.provisional
  }
  assert.equal(provisional(excluded), false)
  assert.equal(provisional("stub__scored-2"), true)
} finally {
  rmSync(root, { force: true, recursive: true })
}
console.log("check-lane-verdicts: ok")
