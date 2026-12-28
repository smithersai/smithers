import { test } from "node:test"
import { listing, suite } from "./wide-inputs.mjs"
test("confined directory yields before the next buffer including EOF", async () => {
  await listing()
})
test("Bun suite data reaches file discovery and digest material", async () => {
  await suite()
})
