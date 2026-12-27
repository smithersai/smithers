import assert from "node:assert/strict"
import { test } from "node:test"
import { checkCommands } from "../coding/check-detection.ts"

test("blank scripts let a later alias or a Make target supply the required check", () => {
  const scripts = { test: " ", lint: "", typecheck: "\t", "check-types": "tsc --noEmit" }
  const files = [
    { path: "package.json", text: JSON.stringify({ scripts }) },
    { path: "Makefile", text: "test:\n\tgo test ./...\nlint:\n\tgo vet ./...\n" }
  ]
  assert.deepEqual(checkCommands({ paths: files.map((file) => file.path), files }), [
    { kind: "typecheck", argv: ["npm", "run", "check-types"], source: "package.json" },
    { kind: "test", argv: ["make", "test"], source: "Makefile" },
    { kind: "lint", argv: ["make", "lint"], source: "Makefile" }
  ])
})

test("blank scripts alone contribute no required checks", () => {
  const scripts = { test: " ", lint: "\t", build: "", typecheck: "\n" }
  const files = [{ path: "package.json", text: JSON.stringify({ scripts }) }]
  assert.deepEqual(checkCommands({ paths: ["package.json"], files }), [])
})
