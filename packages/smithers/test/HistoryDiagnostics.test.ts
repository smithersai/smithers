import { describe, expect, it } from "vitest"
import * as History from "../src/cli/RunHistory.ts"
import * as Failure from "../src/internal/Failure.ts"

// These checks cover the formatting boundary used by historical run diagnostics;
// full command reporting still needs the missing CLI fixture support.
describe("historical inert run diagnostics", () => {
  it("preserves decoded JSON while escaping terminal format controls in keys and values", () => {
    const controls = String.fromCodePoint(...Array.from({ length: 33 }, (_, i) => 0x7f + i), 0x200d, 0x202e, 0xe0001)
    const value = { [controls]: [controls, { failure: "\u001b[2J\u001b]0;title\u0007é😀\ud800" }] }
    const text = JSON.stringify(value, null, 2)
    const safe = Failure.terminalSafeJson(text)
    expect(JSON.parse(safe)).toEqual(value)
    expect(safe).not.toMatch(/[\u007f-\u009f\p{Cf}]/u)
    expect(History.jsonBytes(value, { indent: 2, initialDepth: 0, maxDepth: 40, maxBytes: Infinity }))
      .toBe(Buffer.byteLength(safe))
    expect(safe).toContain("\\udb40\\udc01")
  })

  it("prefers the innermost legacy cause but keeps a typed failure's stable leading code", () => {
    const legacy = "Error: wrapper\n    [cause]: Error: middle\n    [cause]: actual failure\u001b[2J\u202e"
    expect(Failure.causeLine(legacy)).toBe("actual failure")
    expect(Failure.causeLine("claim_lost: run unavailable\n    [cause]: misleading old cause"))
      .toBe("claim_lost: run unavailable")
    expect(Failure.causeLine("x".repeat(5000))).toHaveLength(1024)
  })

  it("does not traverse cyclic refusal metadata and bounds scalar detail", () => {
    const metadata: Record<string, unknown> = {}
    const error = Object.assign(new Error(""), {
      code: "claim_lost",
      runId: "run-4438",
      field: "😀".repeat(1000),
      metadata
    })
    error.metadata.self = error
    const text = Failure.fields(error)
    expect(text).toContain("claim_lost")
    expect(text).toContain("runId=run-4438")
    expect(text).toContain("field=" + "😀".repeat(256))
    expect(text).not.toContain("metadata")
    expect(text).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/u)
  })

  it("keeps omission addresses distinct from structured failures with similar fields", () => {
    const receipt = { omitted: true, bytes: 9001, path: "/events/4438:1/payload/fault" }
    expect(History.errorText(receipt)).toBe("omitted 9001 bytes; read /events/4438:1/payload/fault")
    const actual = { omitted: false, bytes: 9001, path: receipt.path, message: "recorded failure" }
    expect(JSON.parse(History.errorText(actual))).toEqual(actual)
  })
})
