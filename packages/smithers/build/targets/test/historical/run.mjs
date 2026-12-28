import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"
process.env.ELAN_TOOLCHAIN = "leanprover/lean4:v4.32.0"
assert.match(execFileSync("lean", ["--version"], { encoding: "utf8", timeout: 60000 }), /Lean \(version 4\.32\.0[,)]/)
const path = (name) => fileURLToPath(new URL(name + ".mjs", import.meta.url))
const run = (args) => execFileSync(process.execPath, args, { stdio: "inherit", timeout: 180000 })
run([
  "--test",
  "--test-concurrency=2",
  ...[
    "scheduler",
    "references-closure",
    "graph",
    "import-probe",
    "http-response",
    "paths",
    "input-links",
    "exclusive",
    "walk",
    "timeouts",
    "command-execution",
    "file-costs",
    "wide",
    "guidance-test"
  ]
    .map(path)
])
for (
  const name of [
    "performance",
    "prove",
    "prove-upload",
    "prove-graph",
    "prove-discovery",
    "prove-timeouts",
    "prove-commands",
    "prove-costs",
    "prove-wide",
    "prove-guidance"
  ]
) {
  run([path(name)])
}
