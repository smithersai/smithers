import { describe, expect, test } from "vitest"
import {
  boundToolResult,
  MAX_TOOL_LEGS,
  MAX_TOOL_RESULT_BYTES,
  MAX_TOOL_RESULT_LINES,
  utf8Bytes
} from "../src/AgentToolResult.ts"

describe("one tool result is bounded before the next model request", () => {
  test("measures UTF-8 bytes rather than JS code units", () => {
    expect(utf8Bytes("🙂")).toBe(4)
    expect(MAX_TOOL_RESULT_BYTES).toBe(16_384)
    expect(MAX_TOOL_RESULT_LINES).toBe(1_000)
    expect(MAX_TOOL_LEGS).toBe(8)
  })

  test("tool outputs pass through losslessly under both limits", () => {
    expect(boundToolResult("ok\nvalue", 100, 10)).toEqual({
      modelOutput: "ok\nvalue",
      truncated: false,
      totalBytes: 8,
      totalLines: 2
    })
  })

  test("tool outputs truncate by line count with an explicit evidence marker", () => {
    const bounded = boundToolResult("one\ntwo\nthree", 200, 2)
    expect(bounded.truncated).toBe(true)
    expect(bounded.modelOutput.startsWith("one\ntwo")).toBe(true)
    expect(bounded.modelOutput).not.toContain("three")
    expect(bounded.modelOutput).toContain("13 bytes, 3 lines total")
  })

  test("tool outputs truncate on UTF-8 byte boundaries without replacement characters", () => {
    const bounded = boundToolResult("🙂".repeat(100), 100, 1_000)
    expect(bounded.truncated).toBe(true)
    expect(utf8Bytes(bounded.modelOutput)).toBeLessThanOrEqual(100)
    expect(bounded.modelOutput).not.toContain("�")
    expect(bounded.modelOutput).toContain("400 bytes")
  })

  test("line and byte caps preserve literal replacement characters and a leading BOM", () => {
    expect(boundToolResult("first�\nsecond", 200, 1).modelOutput).toMatch(/^first�\n\n\[/)
    const prefix = "\uFEFFabc�"
    const input = `${prefix}🙂${"x".repeat(100)}`
    const marker = "\n\n[Tool result truncated: 113 bytes, 1 lines total.]"
    for (const extra of [0, 1, 2, 3, 4]) {
      const bounded = boundToolResult(input, utf8Bytes(prefix + marker) + extra)
      expect(bounded.modelOutput).toBe(prefix + (extra === 4 ? "🙂" : "") + marker)
    }
  })

  test.each(
    [
      [0, "", ""],
      [1, "", ""],
      [10, "", ""],
      [51, "", ""],
      [52, "", ""],
      [53, "x", ""],
      [56, "xxxx", "🙂"]
    ] as const
  )("includes the truncation marker within %i bytes", (budget, ascii, emoji) => {
    const marker = "\n\n[Tool result truncated: 100 bytes, 1 lines total.]"
    for (const [input, prefix] of [["x".repeat(100), ascii], ["🙂".repeat(25), emoji]] as const) {
      const bounded = boundToolResult(input, budget)
      expect(bounded.truncated).toBe(true)
      expect(bounded.totalBytes).toBe(100)
      expect(bounded.totalLines).toBe(1)
      expect(utf8Bytes(bounded.modelOutput)).toBeLessThanOrEqual(budget)
      expect(bounded.modelOutput).toBe(prefix + marker.slice(0, budget))
    }
  })

  test("an exhausted byte and line budget retains only the size metadata", () => {
    expect(boundToolResult("large", 0, 0)).toEqual({
      modelOutput: "",
      truncated: true,
      totalBytes: 5,
      totalLines: 1
    })
  })

  test("the default bound is the shared byte limit", () => {
    const bounded = boundToolResult("x".repeat(MAX_TOOL_RESULT_BYTES + 1))
    expect(bounded.truncated).toBe(true)
    expect(utf8Bytes(bounded.modelOutput)).toBeLessThanOrEqual(MAX_TOOL_RESULT_BYTES)
  })
})
