import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createHash } from "node:crypto"
import { cpus, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { measureAgent } from "./agent.ts"
import { buildReport, busyHost, gatePath, replayPath, type Gate, type Replay } from "./report.ts"
import { render } from "./view.tsx"

const [directory, revision, gateFile] = process.argv.slice(2)
assert(directory && revision && /^[a-f0-9]{40}$/.test(revision),
  "Usage: bun .agents/uphill/product/run.ts <new-directory> <full-commit> [scheduled-result.json]")
const out = resolve(directory)
mkdirSync(out)
const scratch = mkdtempSync(join(tmpdir(), "smithers-product-"))
const json = (path: string) => JSON.parse(readFileSync(path, "utf8"))
const save = (name: string, data: unknown) => writeFileSync(join(out, name), JSON.stringify(data, null, 2) + "\n")
try {
  const node = ["--import", "vibelang/register"]
  if (!gateFile) {
    execFileSync("node", [...node, "--expose-gc", gatePath + "/gate.mjs", "--measure"], {
      stdio: "inherit", env: { ...process.env, SMITHERS_BENCH_ARTIFACT_DIR: join(out, "bench") }
    })
  }
  const gate: Gate = json(gateFile ?? join(out, "bench/result.json"))
  const replayDir = join(scratch, "replay")
  execFileSync("node", [...node, replayPath + "/run.mjs", replayDir], {
    stdio: "inherit",
    // The replay already starts one process per core. Bound each VibeLang compiler too.
    env: { ...process.env, GOMAXPROCS: process.env.GOMAXPROCS ?? "2" }
  })
  const replay: Replay = json(join(replayDir, "report.json"))
  save("replay.json", replay)
  const updatedAt = new Date().toISOString()
  const observations = await measureAgent(updatedAt)
  save("agent.json", observations)
  const report = buildReport(gate, replay, observations)
  const environment = [gate.platform, gate.arch, "Node " + gate.node, "Bun " + Bun.version].join(" · ")
  const workload = createHash("sha256").update(JSON.stringify([
    cpus()[0]?.model, gate.baselineSha256, replay.corpusSha256, replay.seed, replay.workers,
    observations.map(o => [o.case, o.scorer]).sort()
  ])).digest("hex")
  const artifact = { version: 1, commit: revision, environment, workload, busy: busyHost(gate), updatedAt, report }
  const html = render(artifact)
  save("product.json", artifact)
  writeFileSync(join(out, "product.html"), html)
  console.log("Product report written to", join(out, "product.html"))
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
