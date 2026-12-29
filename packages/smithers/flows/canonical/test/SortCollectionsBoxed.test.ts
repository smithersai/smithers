import { describe, expect, it } from "vitest"
import { canonicalize, sortCollections } from "../src/index.ts"

const boxedWithTags = (primitive: unknown) => Object.assign(Object(primitive), { tags: new Set(["b", "a"]) })

describe("sortCollections on boxed primitives", () => {
  it("keeps the primitive value and sorts the collection beside it", () => {
    for (const primitive of [1, "ab", false, 1n, Symbol("s")]) {
      const source = boxedWithTags(primitive)
      const copy = sortCollections(source)
      expect(copy).not.toBe(source)
      expect(Object.getPrototypeOf(copy)).toBe(Object.getPrototypeOf(source))
      expect(copy.valueOf()).toBe(primitive)
      expect([...copy.tags]).toEqual(["a", "b"])
      expect([...source.tags]).toEqual(["b", "a"])
    }
  })

  it("leaves canonical bytes unchanged", () => {
    for (const primitive of [1, "ab", false]) {
      const source = boxedWithTags(primitive)
      expect(canonicalize(sortCollections(source))).toBe(canonicalize(source))
    }
  })
})
