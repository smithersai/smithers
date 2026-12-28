import { strict as assert } from "node:assert"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { render, summarize, type Run } from "./report.ts"

const run: Run = JSON.parse(readFileSync(new URL("latest.json", import.meta.url), "utf8"))

test("complete campaign covers the exact rosters and keeps seven-object reference scores distinct", () => {
  const { rows } = summarize(run)
  assert.equal(rows.length, 18)
  assert.equal(rows.reduce((n, row) => n + row.count, 0), 5175)
  assert.ok(rows.every(row => row.total === row.count))
  assert.deepEqual(rows.find(r => r.key === "logical_deduction_seven_objects")?.runs.map(r => r.score), [38.8, 26])
  assert.equal(rows.find(r => r.key === "cell")?.count, 50)
  assert.equal(rows.filter(r => r.family === "Smithers").length, 3)
  assert.equal(rows.reduce((n, row) => n + row.runs.length, 0), 32)
})

test("partial batches retain original case numbers", () => {
  const batch = run.batches.find(b => b.name === "gsm8k" && b.start === 10)!
  const { rows } = summarize({ ...run, batches: [{ ...batch, missed: [11] }] })
  assert.equal(rows.length, 1)
  assert.equal(rows[0]?.count, 40)
  assert.equal(rows[0]?.total, 1319)
  assert.deepEqual(rows[0]?.missed, ["gsm8k/11"])
  assert.equal(rows[0]?.score, 97.5)
  assert.deepEqual(rows[0]?.parts[0]?.pending.slice(8, 11), [8, 9, 50])
})

test("malformed, mismatched and overlapping evidence is refused", () => {
  const b = run.batches[0]!
  for (const batches of [[], [b, b], [{ ...b, n: 0 }], [{ ...b, missed: [-1] }],
    [{ ...b, n: 30 }], [{ ...b, promptHash: "0".repeat(64) }], [{ ...b, start: -1 }], [{ ...b, name: "unknown" }], [{ ...b, promptHash: "" }]]) {
    assert.throws(() => summarize({ ...run, batches }))
  }
  assert.throws(() => summarize({ ...run, sizes: { ...run.sizes, crux: 799 } }))
})

test("report embeds the snapshots, escapes model labels and needs no external assets", () => {
  const html = render([{ ...run, model: "</script><script>fail()" }, run])
  assert.ok(!html.includes("</script><script>fail()"))
  assert.ok(html.includes("data:font/woff2;base64,"))
  assert.ok(html.includes("Smithers Factory"))
  assert.ok(html.includes("DeepSeek-R1-0528"))
  assert.ok(!html.includes("/* RUNS */"))
})
