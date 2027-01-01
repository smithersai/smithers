import { expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import * as Cli from "../src/cli.ts"

// The guide's copy/paste commands, parsed and configured like the CLI without starting it.
const guide = resolve(import.meta.dir, "../../../packages/smithers/agent/docs/guides/change-record.md")
const entry = "smthrs code "

/** Arguments of each `smthrs code` line in the guide, in order. */
const commands = readFileSync(guide, "utf8")
  .split("\n")
  .filter((line) => line.startsWith(entry))
  .map((line) => line.slice(entry.length).trim().split(/\s+/))

/** Parse and configure the arguments in a terminal with a clean environment. */
const run = (args: ReadonlyArray<string>) => {
  const parsed = Cli.parse(args, import.meta.dir)
  if ("help" in parsed || "error" in parsed) throw new Error(`Expected valid arguments: ${args.join(" ")}`)
  return { values: { ...parsed.values }, configured: Cli.configure(parsed, {}, true) }
}

it("launches and resumes with explicit workspace tools that ask first", () => {
  expect(commands).toHaveLength(3)
  const [launch, resume] = commands.map((args) => run(args))
  expect(launch!.values).toEqual({ plugin: "workspace" })
  expect(resume!.values).toEqual({ plugin: "workspace", resume: true })
  for (const { configured } of [launch!, resume!]) {
    expect(configured).toMatchObject({ cwd: import.meta.dir, plugin: "workspace", approvals: "ask" })
  }
})

it("inspects the latest record standalone, without a plugin or approval grant", () => {
  expect(commands).toHaveLength(3)
  const record = run(commands[2]!)
  expect(record.values).toEqual({ record: true })
  expect(record.configured).toEqual({ record: import.meta.dir })
})
