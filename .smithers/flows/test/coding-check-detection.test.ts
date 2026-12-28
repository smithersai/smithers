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

for (const operator of [":=", "::=", ":::="]) {
  test(`Makefile ${operator} assignments leave Go checks available`, () => {
    const text = `test${operator}unit\nlint ${operator}strict\nbuild ${operator} ./bin\n`
    const files = [{ path: "Makefile", text }]
    assert.deepEqual(checkCommands({ paths: ["Makefile", "go.mod"], files }), [
      { kind: "test", argv: ["go", "test", "./..."], source: "go.mod" },
      { kind: "lint", argv: ["go", "vet", "./..."], source: "go.mod" },
      { kind: "build", argv: ["go", "build", "./..."], source: "go.mod" }
    ])
  })
}

for (const separator of [":", "::"]) {
  test(`a build${separator} rule after an assignment still takes precedence over Go`, () => {
    const files = [{ path: "Makefile", text: `build := ./bin\nbuild${separator} main.go\n` }]
    const commands = checkCommands({ paths: ["Makefile", "go.mod"], files })
    assert.deepEqual(commands.filter((command) => command.kind === "build"), [
      { kind: "build", argv: ["make", "build"], source: "Makefile" }
    ])
  })
}

test("pytest cites the first available Python marker in detection order", () => {
  const cases = [
    [["pyproject.toml"], "pyproject.toml"],
    [["setup.py"], "setup.py"],
    [["pytest.ini"], "pytest.ini"],
    [["pytest.ini", "setup.py"], "setup.py"],
    [["pytest.ini", "setup.py", "pyproject.toml"], "pyproject.toml"]
  ] as const
  for (const [paths, source] of cases) {
    assert.deepEqual(checkCommands({ paths, files: [] }), [
      { kind: "test", argv: ["python3", "-m", "pytest", "-q"], source }
    ])
  }
})
