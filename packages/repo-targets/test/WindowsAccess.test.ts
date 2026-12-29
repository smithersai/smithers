import assert from "node:assert/strict"
import { test } from "vitest"
import { checkGrants } from "../test-utils/windows-access.mjs"

const owner = "S-1-5-21-211-1001"
const grants = [owner, "S-1-5-18", "S-1-5-32-544"].join(" ")

test("private entries grant access to the owner and privileged accounts only", () => {
  checkGrants(["a", "b"], [owner, grants, owner, ""].join("\r\n"))
  for (const extra of ["S-1-1-0", "S-1-5-11", "S-1-5-21-211-1002"]) {
    assert.throws(() => checkGrants(["a", "b"], `${owner}\n${grants}\n${owner} ${extra}`), /Unexpected access to b/)
  }
})

test("a missing grant, malformed SID or partial reply cannot prove privacy", () => {
  for (const reply of ["", "success\nsuccess", owner, `${owner}\nS-1-5-18`, `${owner}\n${owner}\n${owner}`]) {
    assert.throws(() => checkGrants(["a"], reply))
  }
})
