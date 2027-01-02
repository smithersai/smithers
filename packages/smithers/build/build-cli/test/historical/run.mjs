import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { historicalTests } from "./suites.mjs"

process.env.ELAN_TOOLCHAIN = "leanprover/lean4:v4.32.0"
const lean = (...args) => execFileSync("lean", args, { encoding: "utf8", timeout: 60000 })
assert.match(lean("--version"), /Lean \(version 4\.32\.0[,)]/)
const directory = fileURLToPath(new URL(".", import.meta.url))
const source = await readFile(join(directory, "Contracts.lean"), "utf8")
const names = [...source.matchAll(/^theorem (\w+)/gm)].map(([, name]) => "BuildCliHistorical." + name)
assert.ok(names.length >= 23)
const audit = await mkdtemp(join(tmpdir(), "build-cli-lean-"))
try {
  const path = join(audit, "Check.lean")
  await writeFile(path, source + "\n" + names.map((name) => "#print axioms " + name).join("\n") + "\n")
  const receipts = lean("-R", audit, "-DwarningAsError=true", path).trim().split("\n")
  assert.equal(receipts.length, names.length)
  for (const [index, receipt] of receipts.entries()) {
    assert.ok(receipt.startsWith(`'${names[index]}' `), receipt)
    if (receipt.endsWith("does not depend on any axioms")) continue
    const axioms = receipt.match(/depends on axioms: \[(.*)\]$/)?.[1].split(", ")
    assert.ok(axioms?.every((name) => ["propext", "Classical.choice", "Quot.sound"].includes(name)), receipt)
  }
  console.log(receipts.join("\n"))
} finally {
  await rm(audit, { recursive: true, force: true })
}

const files = (await readdir(directory)).filter((name) => name.endsWith(".node.test.mjs")).sort()
assert.ok(files.length >= 13)
assert.deepEqual(files, historicalTests, "register every historical Node suite in suites.mjs")
execFileSync(process.execPath, [
  "--expose-gc",
  ...(process.env.SMITHERS_HISTORY_COVERAGE === "1"
    ? ["--experimental-test-coverage", "--test-coverage-include=**/src/**"]
    : []),
  "--test",
  "--test-concurrency=1",
  ...historicalTests.map((name) => join(directory, name))
], { stdio: "inherit", timeout: 240000 })
