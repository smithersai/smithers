// Exercise the shipped instant queries against synthetic records in a disposable local Loki.
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"

const port = Number(process.argv[2] ?? 3100)
assert(Number.isInteger(port) && port > 0 && port < 65536, "Expected a local Loki port")
const base = `http://127.0.0.1:${port}/loki/api/v1`
const dashboard = JSON.parse(readFileSync(new URL("./flow-usage.json", import.meta.url), "utf8"))
const stream = { service_name: "smithers-dashboard-test", fixture: randomUUID() }
const time = BigInt(Date.now()) * 1_000_000n
const values = []
function log(message, annotations) {
  values.push([String(time - 1_000_000_000n + BigInt(values.length)), JSON.stringify({ message, annotations })])
}
function settle(flow, outcome) {
  log("flow.run.settled", { flow, outcome, code: outcome === "succeeded" ? "none" : "defect", durationMs: 50 })
}
log("flow.run.started", { flow: "open", door: "button", placement: "browser" })
settle("failed", "failed")
settle("mixed", "failed")
settle("mixed", "succeeded")
settle("passed", "succeeded")
log("flow.model.call", { flow: "passed", inputTokens: 3, outputTokens: 4 })
log("model.spend", { role: "agent", tokens: 7, costUsd: 0.25 })
// Metric snapshots can carry the same record name as a real warning.
log("flows_log_failures", { record: "flow.run.settled", flow: "passed", outcome: "failed", code: "defect" })
log("flow.run.settled", { outcome: "failed" })
log("flow.run.settled", { flow: "incomplete" })
log("model.spend.alert", { role: "agent", tokens: 300, costUsd: 50 })
const push = await fetch(`${base}/push`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ streams: [{ stream, values }] }),
  redirect: "error",
  signal: AbortSignal.timeout(5000),
})
assert.equal(push.status, 204, await push.text())
const expected = {
  "Top flows by runs": [{ open: 1 }],
  "Success rate by flow": [{ failed: 0, mixed: 0.5, passed: 1 }],
  "Duration p50 and p95 by flow": Array(2).fill({ failed: 50, mixed: 50, passed: 50 }),
  Doors: [{ button: 1 }],
  Placements: [{ browser: 1 }],
  "Failures by code": [{ failed: 1, mixed: 1 }],
  "Model tokens by flow": [{ passed: 3 }, { passed: 4 }],
  "Metered tokens and spend by role": [{ agent: 7 }, { agent: 0.25 }],
}
let checks = 0
for (const panel of dashboard.panels) {
  for (const [i, target] of panel.targets.entries()) {
    const query = target.expr.replaceAll("$stream", `{fixture="${stream.fixture}"}`).replaceAll("$__range", "5m")
    const params = new URLSearchParams({ query, time: String(time) })
    const response = await fetch(`${base}/query?${params}`, { signal: AbortSignal.timeout(10000), redirect: "error" })
    const body = await response.text()
    assert.equal(response.status, 200, `${panel.title}: ${body}`)
    const rows = JSON.parse(body).data.result
    const actual = Object.fromEntries(rows.map(({ metric, value }) => [
      metric.flow ?? metric.door ?? metric.placement ?? metric.role, Number(value[1]),
    ]))
    assert.equal(Object.keys(actual).length, rows.length, panel.title)
    assert.deepEqual(actual, expected[panel.title][i], panel.title)
    checks++
  }
}
assert.equal(checks, 11)
console.log(`Verified ${checks} Loki queries across ${dashboard.panels.length} panels`)
