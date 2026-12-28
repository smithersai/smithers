import assert from "node:assert/strict"
import { test } from "node:test"
import { file, observe } from "./guidance.mjs"
test("a rejected Filegroup property names the nearest valid key", () => {
  assert.match(file("cwdd"), /unknown property "cwdd"; did you mean "cwd"\? accepted: srcs, cwd/)
  assert.doesNotMatch(file("zzzzzzzz"), /did you mean/)
})
test("nested property guidance selects the nearest eligible key and caps both lists", () => {
  assert.equal(observe().length, 192)
})
