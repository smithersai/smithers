import { expect, it } from "bun:test"
import { join } from "node:path"
import * as Cli from "../src/cli.ts"

it("accepts --record with the current or a relative directory and no terminal", () => {
  const cwd = import.meta.dir
  expect(Cli.usage).toContain("--record")
  expect(Cli.parse(["--record"], cwd)).toEqual({ cwd, values: { record: true } })
  for (const approve of ["ask", "deny", "all"]) {
    const parsed = Cli.parse(["fixtures", "--record", "--approve", approve], cwd)
    if ("help" in parsed || "error" in parsed) throw new Error("Expected record mode")
    expect(Cli.configure(parsed, { SMITHERS_BOX: "invalid", SMITHERS_TUI_BUDGET_TOKENS: "invalid" }, false))
      .toEqual({ record: join(cwd, "fixtures") })
  }
})

it("rejects execution flags, values and extra directories with --record", () => {
  const incompatible = [
    ["-c"],
    ["--resume"],
    ["-p", "prompt"],
    ["--box", "a/b/c"],
    ["--model=m"],
    ["--budget-tokens", "1"],
    ["--budget-daily-tokens", "none"]
  ]
  for (const args of incompatible) {
    const parsed = Cli.parse([...args, "--record"], import.meta.dir)
    expect(parsed).toMatchObject({ error: expect.stringContaining("--record") })
  }
  expect(Cli.parse(["--record=yes"], import.meta.dir)).toEqual({ error: "--record takes no value" })
  expect(Cli.parse(["--record", ".", "."], import.meta.dir)).toEqual({ error: "Expected one directory" })
  const parsed = Cli.parse(["--record", "--approve", "bad"], import.meta.dir)
  if ("help" in parsed || "error" in parsed) throw new Error("Expected record mode")
  expect(Cli.configure(parsed, {}, false)).toEqual({ error: "--approve must be ask, all or deny" })
})
