import { describe, expect, it } from "vitest"
import { sourceShape } from "../src/internal/sourceShape.ts"

const names = ["escape", "unescape", "clearImmediate", "Bun", "Deno", "global", "Temporal", "SuppressedError"]

describe("sourceShape built-in and host names", () => {
  it.each(names)("keeps a free %s by name", (name) => {
    expect(sourceShape(`(x) => ${name}(x)`)).not.toBe(sourceShape("(x) => outer(x)"))
  })

  it("distinguishes escape from unescape", () => {
    expect(sourceShape("(x) => escape(x)")).not.toBe(sourceShape("(x) => unescape(x)"))
  })

  it.each(names)("still renames a local called %s", (name) => {
    expect(sourceShape(`(${name}) => ${name}(1)`)).toBe(sourceShape("(a) => a(1)"))
  })
})
