import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { randomUUID } from "node:crypto"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { receipt } from "../../../.smithers/flows/bench/gate/receipt.ts"
import { measureAgent } from "./agent.ts"
import { collectReplay } from "./evidence.ts"
import { fingerprint, verifyCheckout, verifyGate } from "./provenance.ts"
import { buildReport, busyHost, gatePath, replayPath, type Gate } from "./report.ts"
import { render } from "./view.tsx"

const [directory, revision, gateFile] = process.argv.slice(2)
assert(directory && revision && /^[a-f0-9]{40}$/.test(revision),
  "Usage: bun .agents/uphill/product/run.ts <new-directory> <full-commit> [scheduled-result.json]")
const scheduled = process.env.GITHUB_ACTIONS === "true"
if (scheduled) {
  assert.equal(revision, process.env.GITHUB_SHA, "Wrong Actions revision")
} else {
  assert(!gateFile, "Only the same Actions job may reuse a gate file")
  verifyCheckout(revision)
}
const env = { ...process.env, SMITHERS_BENCH_REVISION: revision, SMITHERS_BENCH_RUN: randomUUID() }
const expected = receipt(env)
const out = resolve(directory)
mkdirSync(out)
const save = (name: string, data: unknown) => writeFileSync(join(out, name), JSON.stringify(data, null, 2) + "\n")
const node = ["--import", "vibelang/register"]
if (!gateFile) {
  execFileSync("node", [...node, "--expose-gc", gatePath + "/gate.mjs", "--measure"], {
    stdio: "inherit", env: { ...env, SMITHERS_BENCH_ARTIFACT_DIR: join(out, "bench") }
  })
}
const gate: Gate = JSON.parse(readFileSync(gateFile ?? join(out, "bench/result.json"), "utf8"))
const source = verifyGate(gate, expected, revision)
const scratch = mkdtempSync(join(tmpdir(), "smithers-product-"))
try {
  const replayDir = join(scratch, "replay")
  const replay = collectReplay(replayDir, join(out, "replay-changes.json"), () => {
    execFileSync("node", [...node, replayPath + "/run.mjs", replayDir], {
      stdio: "inherit",
      // The replay already starts one process per core. Bound each VibeLang compiler too.
      env: { ...process.env, SMITHERS_REPLAY_COMPACT: "1", GOMAXPROCS: process.env.GOMAXPROCS ?? "2" }
    })
  })
  save("replay.json", replay)
  const updatedAt = new Date().toISOString()
  const { observations, issues, incomplete } = await measureAgent(updatedAt)
  save("agent.json", observations)
  save("agent-issues.json", issues)
  assert(!incomplete, "Agent execution failed. See agent-issues.json")
  if (!scheduled) verifyCheckout(revision)
  const report = buildReport(gate, replay, observations)
  const environment = [gate.platform, gate.arch, "Node " + gate.node, "Bun " + Bun.version].join(" · ")
  const workload = fingerprint(source, replay)
  const artifact = { version: 2, commit: revision, environment, workload, run: source.run, busy: busyHost(gate), updatedAt, report }
  const html = render(artifact)
  save("product.json", artifact)
  writeFileSync(join(out, "product.html"), html)
  console.log("Product report written to " + join(out, "product.html"))
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
