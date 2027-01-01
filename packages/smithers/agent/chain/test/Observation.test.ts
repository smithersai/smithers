import { describe, expect, it } from "vitest"
import * as Observation from "../src/Observation.ts"

describe("Observation", () => {
  it("builds a typed observation", () => {
    expect(Observation.make("catalog", `"x" is not a catalog entry`)).toEqual({
      kind: "catalog",
      message: `"x" is not a catalog entry`
    })
  })

  it("caps a message on a code point and keeps it well-formed", () => {
    const cut = 8192 - "[truncated]".length
    const message = Observation.make("call_failed", `${"x".repeat(cut - 1)}\u{1F680}${"y".repeat(100)}`).message
    expect(message === `${"x".repeat(cut - 1)}[truncated]`).toBe(true)
    expect(Observation.make("script_failed", "bad \uD83D").message).toBe("bad \uFFFD")
    expect(Observation.render({ kind: "shape", message: "old \uDE80" })).toBe("[shape] old \uFFFD")
  })

  it("keeps multiline failures on one context line without rewriting journal text", () => {
    const message = "first\r\nsecond\n\nthird\rfourth\u2028fifth\u2029sixth\u0085last"
    const observation = Observation.make("call_failed", message)
    expect(Observation.render(observation)).toBe("[call_failed] first second third fourth fifth sixth last")
    expect(observation.message).toBe(message)
  })

  it("caps older messages before collapsing line breaks", () => {
    const message = "first" + "\n".repeat(8192) + "last"
    expect(Observation.render({ kind: "shape", message })).toBe("[shape] first [truncated]")
  })

  it("renders one context line", () => {
    expect(Observation.render(Observation.make("shape", "no block"))).toBe("[shape] no block")
  })
})
