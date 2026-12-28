import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import * as Shell from "../../src/Shell.ts"
import * as Target from "../../src/Target.ts"
import { check } from "./check.mjs"

// Lean 4.32, following prove-graph.mjs. Observations come from public
// declarations and real lowered payloads. Laws concern the arithmetic model,
// not general correctness of production parsing or operating-system timers.
let source = readFileSync(new URL("./Timeouts.lean", import.meta.url), "utf8") + "\nopen HistoricalTimeouts\n"
let seed = 0x1c6adea, checks = 0
const random = (n) => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  return seed % n
}
const example = (claim) => {
  source += `example : ${claim} := by decide\n`
  checks++
}
const flavors = [["Build", { outFiles: ["result"] }], ["Test", {}], ["Run", {}], ["Diff", { changes: ["result"] }]]
for (const [flavor, extra] of flavors) {
  const attrs = { shell: "printf timeout-regression", ...extra }
  const observe = (target, override) => {
    const { ast } = Target.plan(target, override)
    assert.equal(ast._tag, "ActionCall")
    assert.equal(ast.action, "smithers-build/exec")
    assert.ok(Number.isSafeInteger(ast.payload.timeoutMs) && ast.payload.timeoutMs > 0)
    return ast.payload.timeoutMs
  }
  example(`lower none = ${observe(Shell[flavor](attrs))}`)
  for (const [unit, scale] of [["ms", 1], ["s", 1000], ["m", 60000], ["h", 3600000]]) {
    const limit = Math.floor(86400000 / scale), middle = Math.floor(1800000 / scale)
    const values = new Set([1, 2, limit - 1, limit, ...[middle - 1, middle, middle + 1].filter((n) => n > 0)])
    for (let i = 0; i < 16; i++) values.add(1 + random(limit))
    for (const n of values) {
      const declared = { ...attrs, timeout: `${n}${unit}` }, target = Shell[flavor](declared)
      assert.equal(Target.metadata(target).attrs.timeout, declared.timeout)
      example(`lower (some (${n}, .${unit})) = ${observe(target)}`)
      example(`lower (some (${n}, .${unit})) = ${observe(target, { ...attrs, timeout: `00${n}${unit}` })}`)
      example(`admitted ${n} .${unit} = true`)
    }
    for (const n of [0, limit + 1]) {
      let accepted = true
      try {
        Shell[flavor]({ ...attrs, timeout: `${n}${unit}` })
      } catch (error) {
        assert.match(error.message, /timeout/)
        accepted = false
      }
      assert.equal(accepted, false)
      example(`admitted ${n} .${unit} = ${accepted}`)
    }
  }
}
check(source, checks, 6)
