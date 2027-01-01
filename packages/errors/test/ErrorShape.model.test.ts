import { expect, it } from "vitest"
import { hasSmithersErrorShape, readSmithersErrorCode } from "../src/ErrorShape.ts"

it("classifies every combination of valid, missing, invalid and throwing fields", () => {
  const fields = ["code", "summary", "docsUrl", "details"] as const
  const invalid = { code: "constructor", summary: 0, docsUrl: null, details: [] }

  // Two bits per field. Only details may be missing, so the only accepted
  // states on an Error are the intact record and the record without details.
  for (const code of ["INVALID_INPUT", "INTEGRATION_ERROR"]) {
    const valid = { code, summary: "", docsUrl: "", details: {} }
    for (const isError of [true, false]) {
      for (let state = 0; state < 4 ** fields.length; state++) {
        const value = isError ? new Error() : {}
        for (const [index, field] of fields.entries()) {
          const mode = (state >> (2 * index)) & 3
          if (mode === 1) continue
          if (mode === 3) {
            Object.defineProperty(value, field, {
              get() {
                throw new Error(field)
              }
            })
          } else {
            Object.assign(value, { [field]: mode === 0 ? valid[field] : invalid[field] })
          }
        }
        const accepted = isError && (state === 0 || state === 4 ** fields.indexOf("details"))
        const label = JSON.stringify({ code, isError, state })
        expect(readSmithersErrorCode(value), label).toBe(accepted ? code : undefined)
        expect(hasSmithersErrorShape(value), label).toBe(accepted)
      }
    }
  }
})
