import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

// Every generated example must elaborate without diagnostics. Named laws also
// emit their axiom lists. The impact model contains examples only.
export function check(source, count, laws) {
  const dir = mkdtempSync(join(tmpdir(), "targets-lean-"))
  try {
    const file = join(dir, "Observations.lean")
    assert.ok(count > 0)
    assert.equal((source.match(/^example /gm) ?? []).length, count + (laws === 0 ? 2 : 0))
    const names = [...source.matchAll(/^theorem (\w+)/gm)].map(([, name]) => name)
    assert.equal(names.length, laws)
    writeFileSync(file, source)
    const out = execFileSync("lean", ["-R", dir, "-DwarningAsError=true", file], { encoding: "utf8", timeout: 120000 })
    const reports = out.trim() ? out.trim().split("\n") : []
    assert.equal(reports.length, laws, out)
    for (const [i, line] of reports.entries()) {
      assert.ok(line.includes(`.${names[i]}' `), line)
      if (line.endsWith("does not depend on any axioms")) continue
      const axioms = line.match(/depends on axioms: \[(.*)\]$/)?.[1].split(", ")
      assert.ok(axioms?.every((x) => ["propext", "Classical.choice", "Quot.sound"].includes(x)), line)
    }
    console.log(out, `Checked ${count} generated obligations`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
