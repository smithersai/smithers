import * as Record from "@smthrs/agent/ChangeRecord"
import { describe, expect, test } from "vitest"

const id = { implementation: "suite-v1", environment: "runner-v1", inputs: { lib: "abc", spec: "def" } }
const attempt = { started: id, finished: id, exitCode: 0 }
const check = { name: "parse", attempt, current: id }

describe("check evidence", () => {
  test("keeps successful work only for identical inputs, independent of key order", () => {
    const current = { ...id, inputs: { spec: "def", lib: "abc" } }
    expect(Record.evaluate(attempt, current).status).toBe("passed")
    const reuse = { ...check, name: "docs", attempt: { ...attempt, reused: true } }
    expect(Record.assess([check, reuse])).toMatchObject({
      version: 1,
      verified: true,
      checks: [{ status: "passed" }, { status: "reused" }]
    })
  })
  test("distinguishes no run, interruption, a failure and a missing dependency", () => {
    expect(Record.evaluate(undefined, id).status).toBe("not-run")
    for (const exitCode of [undefined, -1, NaN, 0.5, 256]) {
      expect(Record.evaluate({ ...attempt, exitCode }, id).status).toBe("unknown")
    }
    expect(Record.evaluate({ ...attempt, reused: true, exitCode: 1 }, id).status).toBe("failed")
    for (
      const evidence of [undefined, { ...id, inputs: {} }, { ...id, environment: " " }, { ...id, implementation: "" }, {
        ...id,
        inputs: { spec: "" }
      }, { ...id, inputs: { "": "abc" } }]
    ) {
      expect(Record.evaluate(attempt, evidence).status).toBe("unknown")
      expect(Record.evaluate({ ...attempt, started: evidence }, id).status).toBe("unknown")
      expect(Record.evaluate({ ...attempt, finished: evidence }, id).status).toBe("unknown")
    }
  })
  test("invalidates path, test, environment and content changes during or after a check", () => {
    for (
      const changed of [
        { ...id, environment: "runner-v2" },
        { ...id, implementation: "suite-v2" },
        { ...id, inputs: { lib: "abc" } },
        { ...id, inputs: { ...id.inputs, extra: "x" } },
        { ...id, inputs: { lib: "abc", newSpec: "def" } },
        { ...id, inputs: { ...id.inputs, lib: "changed" } }
      ]
    ) {
      expect(Record.evaluate({ ...attempt, finished: changed }, id).reason).toContain("during")
      const result = Record.evaluate({ ...attempt, reused: true }, changed)
      expect(result.status).toBe("stale")
      expect(result.reason).toContain("after")
    }
  })
  test("never hides an absent, ambiguous or unfinished requirement behind a pass", () => {
    for (
      const list of [[], [check, check], [check, { ...check, name: " parse" }], [{ ...check, name: " " }], [check, {
        name: "suite"
      }], [check, { ...check, name: "suite", attempt: {} }]]
    ) {
      expect(Record.assess(list).verified).toBe(false)
    }
  })
  test("a missing slot is an unrun requirement, even beside a success", () => {
    const required = new Array<Record.Check>(2)
    expect(Record.assess(required).verified).toBe(false)
    required[1] = check
    expect(Record.assess(required)).toMatchObject({
      verified: false,
      checks: [{ status: "not-run" }, { status: "passed" }]
    })
  })
  test("never accepts a superseded result after an edit or an interruption", () => {
    for (let n = 1; n <= 1000; n++) {
      const changed = { ...id, inputs: { ...id.inputs, lib: String(n) } }
      const variant = n % 4
      const interrupted = variant === 0 ? {} : variant === 1 ? { ...attempt, finished: changed } : attempt
      expect(Record.assess([{ ...check, attempt: interrupted, current: variant === 2 ? undefined : changed }]).verified)
        .toBe(false)
    }
  })
})
