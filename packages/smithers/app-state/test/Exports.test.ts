import { decidePin } from "@smthrs/app-state"
import { decidePin as fromPins } from "@smthrs/app-state/Pins"
import { expect, it } from "vitest"

it("exports the same pin reducer from the package root and Pins subpath", () => {
  expect(fromPins).toBe(decidePin)
})
