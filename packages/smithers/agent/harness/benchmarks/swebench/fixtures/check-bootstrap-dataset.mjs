/**
 * A dataset download that dies midway does not break the next bootstrap.
 *
 *   node fixtures/check-bootstrap-dataset.mjs
 *
 * Runs a copy of bootstrap.sh over a stub venv and a stub `datasets` module. Needs python3.
 */
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const root = mkdtempSync(join(tmpdir(), "swb-bootstrap-"))
try {
  const bin = join(root, ".venv-swb", "bin")
  mkdirSync(bin, { recursive: true })
  mkdirSync(join(root, "lib"))
  mkdirSync(join(root, "modules"))
  copyFileSync(join(import.meta.dirname, "..", "bootstrap.sh"), join(root, "bootstrap.sh"))
  // The version probe passes; the download runs under the real interpreter.
  writeFileSync(
    join(bin, "python"),
    "#!/bin/bash\nif [ \"$1\" = \"-c\" ]; then exit 0; fi\nexec python3 \"$@\"\n",
    { mode: 0o755 }
  )
  writeFileSync(join(root, "lib", "sample.mjs"), "")
  writeFileSync(
    join(root, "modules", "datasets.py"),
    `import os

def load_dataset(name, split):
    rows = [{"instance_id": str(index), "repo": "stub/repo"} for index in range(500)]
    if os.environ["STUB_BROKEN"] == "1":
        rows[-1]["repo"] = object()
    return rows
`
  )
  const bootstrap = (broken) =>
    spawnSync("/bin/bash", [join(root, "bootstrap.sh")], {
      encoding: "utf8",
      env: { ...process.env, PYTHONPATH: join(root, "modules"), STUB_BROKEN: broken, SWB_TRANSPORT: "plue" }
    })
  const dataset = join(root, "swb-verified.json")

  assert.equal(bootstrap("1").status, 1, "the broken writer has to fail the bootstrap")
  assert.equal(existsSync(dataset), false, "a partial download was left as the dataset")

  const recovered = bootstrap("0")
  assert.equal(recovered.status, 0, `${recovered.stdout}${recovered.stderr}`)
  assert.equal(JSON.parse(readFileSync(dataset, "utf8")).length, 500)
} finally {
  rmSync(root, { force: true, recursive: true })
}
console.log("check-bootstrap-dataset: ok")
