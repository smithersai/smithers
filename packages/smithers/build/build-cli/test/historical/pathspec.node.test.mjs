import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { gitPathspecBatches } from "../../src/internal/GitPathspecBatches.ts"

const cost = (text) => Buffer.byteLength(text, "utf8") + 9
const budget = 32 * 1024

test("literal pathspecs retain metacharacters and unicode without splitting names", () => {
  const paths = ["a b", "a\nb", "[wild]*", "!negative", ":(exclude)*", "漢字/🙂.ts", "--option", ""]
  assert.deepEqual(gitPathspecBatches(paths), [paths.map((p) => ":(literal)" + p)])
  assert.deepEqual(gitPathspecBatches([]), [])
})

test("exact UTF-8 plus pointer/terminator budget splits before overflow", () => {
  const exact = "x".repeat(budget - cost(":(literal)"))
  assert.equal(cost(":(literal)" + exact), budget)
  assert.deepEqual(gitPathspecBatches([exact, "y"]), [[":(literal)" + exact], [":(literal)y"]])
  const oversized = "🙂".repeat(9000)
  assert.deepEqual(gitPathspecBatches(["a", oversized, "z"]), [[":(literal)a"], [":(literal)" + oversized], [
    ":(literal)z"
  ]])
  // A single oversized filename is not split: caller/OS may refuse it.
})

test("seed 0xba7c4: 4000 path lists preserve exact order and greedy byte bounds", () => {
  let state = 0xba7c4
  const next = (n) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state % n
  }
  const symbols = ["a", "é", "漢", "🙂", "[x]*", ":(exclude)", "\n", " "]
  for (let trial = 0; trial < 4000; trial++) {
    const paths = Array.from(
      { length: next(60) },
      () => Array.from({ length: next(250) }, () => symbols[next(symbols.length)]).join("")
    )
    const batches = gitPathspecBatches(paths)
    assert.deepEqual(batches.flat(), paths.map((p) => ":(literal)" + p), `trial=${trial}`)
    for (let i = 0; i < batches.length; i++) {
      const size = batches[i].reduce((n, s) => n + cost(s), 0)
      assert.ok(size <= budget || batches[i].length === 1)
      if (i + 1 < batches.length) assert.ok(size + cost(batches[i + 1][0]) > budget)
    }
  }
})

test("real argv roundtrip on filesystem preserves hostile-looking literal names", async () => {
  const root = await mkdtemp(join(tmpdir(), "buildcli-history-argv-"))
  try {
    const paths = Array.from({ length: 1200 }, (_, i) => `name ${i}/[a]*🙂.ts`)
    const batches = gitPathspecBatches(paths), recovered = []
    for (let i = 0; i < batches.length; i++) {
      const file = join(root, `argv-${i}.json`)
      const script =
        "import{writeFileSync}from\"node:fs\";writeFileSync(process.argv[1],JSON.stringify(process.argv.slice(2)))"
      const child = spawnSync(process.execPath, ["--input-type=module", "-e", script, file, ...batches[i]], {
        encoding: "utf8",
        timeout: 10000
      })
      assert.equal(child.status, 0, child.stderr)
      recovered.push(...JSON.parse(await readFile(file, "utf8")))
    }
    assert.deepEqual(recovered, paths.map((p) => ":(literal)" + p))
    await writeFile(join(root, "names.json"), JSON.stringify(recovered))
    assert.ok(batches.length > 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
