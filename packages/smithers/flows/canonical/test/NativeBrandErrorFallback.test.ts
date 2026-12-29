import { runInNewContext } from "node:vm"
import { describe, expect, it } from "vitest"
import { canonicalize } from "../src/internal/canonicalize.ts"
import { makeNativeBrands } from "../src/internal/nativeBrand.ts"

describe("Error detection without Error.isError", () => {
  const { nativeBrand } = makeNativeBrands({ Error: {} })

  it("recognizes errors whatever their prototype or realm", () => {
    expect(nativeBrand(new TypeError("x"))).toBe("Error")
    expect(nativeBrand(Object.setPrototypeOf(new Error("x"), null))).toBe("Error")
    expect(nativeBrand(Object.setPrototypeOf(new Error("x"), Object.prototype))).toBe("Error")
    expect(nativeBrand(runInNewContext("new Error('x')"))).toBe("Error")
  })

  it("does not mistake a plain or tagged object for an error", () => {
    expect(nativeBrand({ message: "x" })).toBeUndefined()
    expect(nativeBrand({ [Symbol.toStringTag]: "Error" })).toBeUndefined()
  })

  // Fails before the fix only on a host without Error.isError, such as Node 22.
  it("refuses to canonicalize an error with a replaced prototype", () => {
    for (const prototype of [null, Object.prototype]) {
      const error = Object.setPrototypeOf(new Error("x"), prototype)
      expect(() => canonicalize(error)).toThrow(expect.objectContaining({
        code: "canonical_unsupported_value",
        path: "$"
      }))
    }
  })
})
