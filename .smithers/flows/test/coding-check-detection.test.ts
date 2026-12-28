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

test("unusable aliases leave the next typecheck script available in every package manager", () => {
  const aliases = ["typecheck", "check-types", "tsc"] as const
  const choices = [null, " \t\n", "echo no test specified", "tsc --noEmit"] as const
  for (
    const [lock, manager] of [
      ["pnpm-lock.yaml", "pnpm"],
      ["yarn.lock", "yarn"],
      ["bun.lock", "bun"],
      ["package-lock.json", "npm"]
    ] as const
  ) {
    for (let mask = 0; mask < 64; mask++) {
      const scripts = Object.fromEntries(aliases.map((name, i) => [name, choices[(mask >> (i * 2)) & 3]]))
      const files = [{ path: "package.json", text: JSON.stringify({ scripts }) }]
      const winner = aliases.find((name) => scripts[name] === "tsc --noEmit")
      const actual = checkCommands({ paths: [lock, "package.json"], files })
      assert.deepEqual(
        actual,
        winner === undefined ? [] : [
          { kind: "typecheck", argv: [manager, "run", winner], source: "package.json" }
        ]
      )
    }
  }
})

test("mixed Make declarations preserve the Python fallback and cite its actual marker", () => {
  let seed = 0x56719e47
  const next = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed
  }
  const markers = ["pyproject.toml", "setup.py", "pytest.ini"]
  for (let i = 0; i < 512; i++) {
    const paths = markers.filter((_, bit) => (i & (1 << bit)) !== 0)
    const source = paths[0]
    const rule = (i & 8) !== 0
    const prefix = "test" + " \t".repeat(next() % 9)
    const lines = [
      prefix + [":=", "::=", ":::="][next() % 3] + " value",
      "test-helper: deps",
      "# test: docs"
    ]
    if (rule) lines.splice(next() % 4, 0, prefix + (i & 16 ? "::" : ":") + " deps")
    const files = [{ path: "Makefile", text: lines.join(i & 32 ? "\r\n" : "\n") }]
    const actual = checkCommands({ paths: ["Makefile", ...paths.reverse()], files })
    const expected = rule
      ? [{ kind: "test", argv: ["make", "test"], source: "Makefile" }]
      : source === undefined
      ? []
      : [{ kind: "test", argv: ["python3", "-m", "pytest", "-q"], source }]
    assert.deepEqual(actual, expected, "trial " + i)
  }
})
