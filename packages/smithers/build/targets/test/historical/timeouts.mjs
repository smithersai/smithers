import * as SchemaIssue from "effect/SchemaIssue"
import assert from "node:assert/strict"
import { test } from "node:test"
import * as Exec from "../../src/Exec.ts"
import * as Input from "../../src/Input.ts"
import * as Reference from "../../src/Reference.ts"
import * as Shell from "../../src/Shell.ts"
import * as Target from "../../src/Target.ts"

// 1c6adeafd91d78edd8dd30de3256eef0c538a031: declarations retained the
// timeout, but explicit plan lowering silently used the package default.
const units = [["ms", 1], ["s", 1000], ["m", 60000], ["h", 3600000]]
const flavors = [["Build", { outFiles: ["result"] }], ["Test", {}], ["Run", {}], ["Diff", { changes: ["result"] }]]
const executables = [
  { shell: "printf timeout-regression" },
  { bun: "console.log('timeout-regression')" },
  { bin: Reference.runtimeBin, args: ["--version"] },
  { script: Input.file("fixture.sh") }
]

function payload(target, attrs) {
  const { ast } = Target.plan(target, attrs)
  assert.equal(ast._tag, "ActionCall")
  assert.equal(ast.action, "smithers-build/exec")
  return structuredClone(ast.payload)
}

function verify(flavor, extra, executable, timeout, expected) {
  const attrs = { ...executable, ...extra, ...(timeout === undefined ? {} : { timeout }) }
  const target = Shell[flavor](attrs)
  assert.equal(Target.metadata(target).attrs.timeout, timeout)
  const actual = payload(target)
  assert.equal(actual.timeoutMs, expected, `${flavor}: ${timeout}`)
  assert.deepEqual(actual, { ...Shell.execPayload(attrs), secrets: [] })
}

test("Shell timeout units and default survive public declarations and explicit Target.plan for every executable flavor", () => {
  assert.equal(Shell.packageExecTimeoutMs, 1800000)
  assert.equal(Exec.maximumTimeoutMs, 86400000)
  for (const [flavor, extra] of flavors) {
    for (const executable of executables) {
      verify(flavor, extra, executable, undefined, 1800000)
      for (const [text, expected] of [["1ms", 1], ["001s", 1000], ["90s", 90000], ["31m", 1860000], ["6h", 21600000]]) {
        verify(flavor, extra, executable, text, expected)
      }
    }
  }
})

test("Shell timeout seeded generated values include each unit's lower, default-adjacent and upper boundaries", () => {
  let seed = 0x1c6adea
  const random = (n) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed % n
  }
  for (const [unit, scale] of units) {
    const limit = Math.floor(86400000 / scale), middle = Math.floor(1800000 / scale)
    const values = new Set([1, 2, limit - 1, limit, ...[middle - 1, middle, middle + 1].filter((n) => n > 0)])
    for (let i = 0; i < 24; i++) values.add(1 + random(limit))
    for (const n of values) {
      for (const [flavor, extra] of flavors) {
        verify(flavor, extra, executables[random(executables.length)], `${n}${unit}`, n * scale)
      }
    }
  }
})

test("Target.plan timeout overrides do not mutate the declaration", () => {
  for (const [flavor, extra] of flavors) {
    const attrs = { shell: "printf timeout-regression", ...extra, timeout: "6h" }
    const target = Shell[flavor](attrs)
    assert.equal(payload(target, { ...attrs, timeout: "1ms" }).timeoutMs, 1)
    const withoutTimeout = { shell: attrs.shell, ...extra }
    assert.equal(payload(target, withoutTimeout).timeoutMs, 1800000)
    assert.equal(payload(target).timeoutMs, 21600000)
    assert.equal(Target.metadata(target).attrs.timeout, "6h")
  }
})

test("current Shell declarations and plan overrides reject malformed and out-of-range timeouts", () => {
  const invalid = [
    "",
    "1",
    "ms",
    "-1s",
    "+1s",
    "1.5s",
    "1e3ms",
    " 1s",
    "1s ",
    "1S",
    "1d",
    "1s\nx",
    "1\nms",
    "１s",
    null,
    1000,
    {},
    []
  ]
  for (const [unit, scale] of units) {
    invalid.push(
      `0${unit}`,
      `000${unit}`,
      `${Math.floor(86400000 / scale) + 1}${unit}`,
      `${Number.MAX_SAFE_INTEGER}${unit}`,
      `${"9".repeat(400)}${unit}`
    )
  }
  const format = SchemaIssue.makeFormatterDefault()
  // Serve shares validation but intentionally does not produce an exec plan.
  for (const [flavor, extra] of [...flavors, ["Serve", {}]]) {
    const attrs = { shell: "printf timeout-regression", ...extra, timeout: "1s" }
    const target = Shell[flavor](attrs)
    for (const timeout of invalid) {
      assert.throws(() => Shell[flavor]({ ...attrs, timeout }), /timeout/, `${flavor}: ${String(timeout)}`)
      if (flavor === "Serve") continue
      assert.throws(() => Target.plan(target, { ...attrs, timeout }), (error) => {
        assert.ok(SchemaIssue.isIssue(error.cause))
        assert.match(format(error.cause), /timeout/)
        return true
      })
    }
  }
})
