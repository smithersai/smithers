import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { digest, type Receipt } from "../../../.smithers/flows/bench/gate/receipt.ts"
import { replayPath, type Gate, type Replay } from "./report.ts"

export function verifyCheckout(revision: string, cwd = process.cwd()) {
  assert(existsSync(cwd + "/.jj"), "Run from the root of a clean jj workspace")
  const parent = execFileSync("jj", ["log", "--no-graph", "-r", "parents(@ & empty())", "-T", "commit_id"], {
    cwd, encoding: "utf8"
  })
  assert.equal(revision, parent, "Measure an empty working copy above the supplied commit")
}

export function verifyGate(gate: Gate, expected: Receipt | undefined, revision: string): Receipt {
  assert(expected && expected.revision === revision, "Report revision does not match this run")
  assert.deepEqual(gate.provenance, expected, "Measurement is from another revision, run, host or fixture set")
  assert(gate.platform === process.platform && gate.arch === process.arch && gate.gcExposed === true,
    "Expected a same-platform measurement with exposed GC")
  return expected
}

export function fingerprint(source: Receipt, replay: Replay, read = (path: string) => readFileSync(path, "utf8")) {
  // Include scripted inputs, expectations, scorer, holdout and measurement methods.
  // Exclude the code under test, revision and job identifiers.
  const fixtures = [
    ".agents/uphill/product/report.ts",
    ".agents/uphill/product/agent.ts",
    ".agents/uphill/product/evidence.ts",
    "packages/smithers/agent/regression/agent.eval.ts",
    "packages/smithers/agent/regression/subject.ts",
    "packages/smithers/agent/regression/baseline.json",
    replayPath + "/run.mjs", replayPath + "/summarize.mjs"
  ]
  return digest([source.hardware, source.definition, replay.corpusSha256, replay.seed,
    replay.workers, replay.holdout, fixtures.map(read)])
}
