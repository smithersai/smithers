import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import * as Bench from "../../src/BenchReport.ts"

const table = (hz, samples) =>
  `name  hz min max mean p75 p99 rme samples\nwork  ${hz} 0.2 1.1 0.5 0.7 1.0 ±1% ${samples}`

test("malformed separators and overflowing counts never become numeric benchmark samples", () => {
  for (const raw of [",", ",1", "1,", "1,2", "12,34", "1234,567", "1,,000", "1.2.3", "9".repeat(310)]) {
    const [row] = Bench.parse(table(raw, raw))
    // The table grammar may reject the complete row (e.g. decimal sample count).
    if (row) {
      assert.equal(row.hz, undefined, raw)
      assert.equal(row.samples, undefined, raw)
      assert.equal(row.meanMs, 0.5)
    }
  }
  assert.equal(Bench.parse(table("0", "0"))[0].samples, 0)
  assert.equal(Bench.parse(table("1,234.5", "1,000"))[0].hz, 1234.5)
})

test("seed 0xbe4c4: valid grouping matches integer model, malformed grouping loses only bad field", () => {
  let state = 0xbe4c4
  for (let i = 0; i < 3000; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    const number = state + 1000, digits = String(number), grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",")
    const [row] = Bench.parse(table(grouped, grouped))
    assert.equal(row.hz, number)
    assert.equal(row.samples, number)
    const malformed = grouped.replace(",", ".,")
    const [bad] = Bench.parse(table(malformed, grouped))
    assert.equal(bad.hz, undefined, `seed=0xbe4c4 iteration=${i}`)
    assert.equal(bad.samples, number)
  }
})

test("comparison distinguishes real throughput regressions from missing measurements", () => {
  const target = (benchmarks) => [{ label: "//pkg:bench", status: "ran", benchmarks }]
  const baseline = target([{ name: "throughput", hz: 100 }, { name: "latency", meanMs: 20 }])
  const current = target([{ name: "throughput", hz: 80 }, { name: "latency", meanMs: 10 }, { name: "new", hz: 10 }])
  const deltas = Bench.compare(current, baseline)
  assert.deepEqual(deltas.map((x) => x.status), ["slower", "faster", "new"])
  assert.ok(Math.abs(deltas[0].regressionPercent - 20) < 1e-10)
  assert.equal(deltas[1].speedupRatio, 2)
  assert.deepEqual(Bench.regressions(deltas, 19).map((x) => x.benchmark), ["throughput"])
  assert.deepEqual(Bench.regressions(deltas, 21), [])
})

test("actual file-to-child parser roundtrip handles colored Vitest table and writes baseline JSON", async () => {
  const root = await mkdtemp(join(tmpdir(), "buildcli-history-bench-"))
  try {
    const input = join(root, "benchmark.log"), output = join(root, "baseline.json")
    await writeFile(input, "\u001b[32m" + table("1,234.5", "1,000") + "\u001b[0m")
    const url = new URL("../../src/BenchReport.ts", import.meta.url).href
    const script = `import{readFileSync,writeFileSync}from'node:fs';import{parse}from${
      JSON.stringify(url)
    };writeFileSync(process.argv[2],JSON.stringify({results:[{label:'//pkg:bench',status:'ran',benchmarks:parse(readFileSync(process.argv[1],'utf8'))}]}))`
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", script, input, output], {
      encoding: "utf8",
      timeout: 10000
    })
    assert.equal(child.status, 0, child.stderr)
    const baseline = Bench.loadBaseline(JSON.parse(await readFile(output, "utf8")))
    assert.equal(baseline[0].benchmarks[0].samples, 1000)
    assert.equal(baseline[0].benchmarks[0].hz, 1234.5)
    assert.equal(Bench.compare(baseline, baseline)[0].status, "same")
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
