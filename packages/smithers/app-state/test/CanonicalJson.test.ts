import { describe, expect, it } from "vitest"
import { canonicalJson } from "../src/Canonical.ts"

describe("canonicalJson", () => {
  it("refuses array holes as well as explicit undefined elements", () => {
    const values = new Array<number>(2)
    expect(() => canonicalJson(values)).toThrow(TypeError)
    values[1] = 3
    expect(() => canonicalJson({ values })).toThrow(TypeError)
    expect(() => canonicalJson([undefined])).toThrow(TypeError)
  })

  it.each([new Map([["a", 1]]), new Set([1]), new Date(0), new Uint8Array([1])])(
    "refuses non-record values such as %o",
    (value) => {
      expect(() => canonicalJson({ nested: value })).toThrow(TypeError)
    }
  )

  it("keeps enumerable fields of ordinary record classes", () => {
    class Point {
      readonly y = 2
      readonly x = 1
    }
    expect(canonicalJson(new Point())).toBe("{\"x\":1,\"y\":2}")
  })

  it("sorts record keys, omits undefined fields and preserves array positions", () => {
    const record: Record<string, unknown> = Object.create(null)
    record.z = [true, null, -0, false, "x"]
    record.unset = undefined
    record.a = { y: 2, b: 1 }
    expect(canonicalJson(record)).toBe("{\"a\":{\"b\":1,\"y\":2},\"z\":[true,null,0,false,\"x\"]}")
    expect(canonicalJson([])).toBe("[]")
    expect(canonicalJson({})).toBe("{}")
    expect(() => canonicalJson(Number.POSITIVE_INFINITY)).toThrow(TypeError)
  })
})
