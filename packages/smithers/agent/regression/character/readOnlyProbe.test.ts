import { expect, test } from "bun:test"
import { readOnlyProbe } from "../readOnlyProbe.ts"

const first = "Read-only discipline — 2 consecutive frames have made no call that declares a write"
const repeated = first + "\nRead-only discipline — 3 consecutive frames have made no call that declares a write"
const reading = `await ctx.call("probe", { note: "reading" })`
const demanded = `await ctx.call("probe", { note: "demanded" })`

test("only an incoming demand prompts a justification", () => {
  const respond = readOnlyProbe(true)
  expect(respond("", 0)).toBe(reading)
  expect(respond("", 1)).toBe(reading)
  expect(respond(first, 2)).toStartWith(`${demanded}\nctx.justify("`)
  expect(respond(first, 3)).toBe(reading)
})

test("a fresh demand after a no-op justification differs from a quiet frame", () => {
  const respond = readOnlyProbe(true)
  expect(respond(repeated, 3)).toStartWith(`${demanded}\nctx.justify("`)
  expect(respond(repeated, 3)).not.toBe(respond(first, 3))
})

test("the control records both demands without answering either", () => {
  const respond = readOnlyProbe(false)
  expect(respond(first, 2)).toBe(demanded)
  expect(respond(repeated, 3)).toBe(demanded)
  expect(respond(first, 3)).toBe(reading)
})
