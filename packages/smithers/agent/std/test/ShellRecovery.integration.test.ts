import * as NodeChildProcessSpawner from "@effect/platform-node/NodeChildProcessSpawner"
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import { Effect, Layer } from "effect"
import * as Path from "effect/Path"
import { EOL } from "node:os"
import { describe, expect, it } from "vitest"
import * as ShellCommand from "../src/ShellCommand.ts"

// The flow runs the platform's own shell, so each command is written in the
// language of the one that reads it: `cmd.exe` on Windows, `sh` elsewhere.
const windows = process.platform === "win32"

const run = (command: string, workdir?: string) =>
  Effect.runPromise(
    ShellCommand.run({ command, ...(workdir === undefined ? {} : { workdir }) }).pipe(
      Effect.provide(Layer.provide(NodeChildProcessSpawner.layer, Layer.merge(NodeFileSystem.layer, Path.layer)))
    )
  )

describe("shell command recovery context", () => {
  it("locates a missing relative input without rereading the project", async () => {
    const command = "cat ./missing-smithers-fixture"
    const result = await run(windows ? `bash -c "${command}"` : command, "test")
    expect(result.exitCode).not.toBe(0)
    expect(result.output).toContain("Requested workdir \"test\"")
    expect(result.output).toContain("Output:\ncat:")
  })

  it("keeps a missing executable distinct from an arbitrary exit 127", async () => {
    // `cmd.exe` answers 1 for a missing program; 127 on Windows is Git Bash's answer.
    const failed = await run(`${windows ? "bash -c " : ""}smithers_nonexistent_utility_1227`)
    expect(failed.exitCode).toBe(127)
    expect(failed.output).toContain("executable lookup")
    expect(failed.output).toContain("default workdir")
    const arbitrary = await run("exit 127")
    expect(arbitrary.exitCode).toBe(127)
    expect(arbitrary.output).not.toContain("Check ")
  })

  it("uses the observed diagnostic without interpolating the command or absolute path", async () => {
    const result = await run(
      windows
        ? "set private_value=secret& >&2 echo unknown option --color& exit 2"
        : "private_value=secret; printf 'unknown option --color\\n' >&2; exit 2",
      process.cwd()
    )
    expect(result.exitCode).toBe(2)
    expect(result.output).toContain("Check supported options")
    expect(result.output).toContain("Using explicit workdir")
    expect(result.output).not.toContain(process.cwd())
    expect(result.output).not.toContain("secret")
    expect(result.output).toMatch(new RegExp(`Output:\nunknown option --color${EOL}$`))
  })

  it("reports an empty test search separately from a failing test", async () => {
    const result = await run(
      windows
        ? ">&2 echo warn& echo No test files found& exit 1"
        : "printf warn >&2; printf 'No test files found\\n'; exit 1",
      "."
    )
    expect(result.output).toContain("Check test discovery")
    expect(result.output).toContain("Requested workdir \".\"")
    expect(result.output).toMatch(
      windows ? /Output:\nNo test files found\r\nwarn\r\n$/ : /Output:\nNo test files found\nwarn$/
    )
    const failing = await run(windows ? "echo Assertion failed& exit 1" : "printf 'Assertion failed\\n'; exit 1")
    expect(failing.output).toMatch(/^Exit code: 1/)
  })

  it("keeps successes and arbitrary program output unchanged", async () => {
    const success = await run(windows ? "echo No tests found" : "printf 'No tests found\\n'")
    expect(success.output).toMatch(/^Exit code: 0/)
    const failure = await run(windows ? "echo unknown option& exit 1" : "printf 'unknown option\\n'; exit 1")
    expect(failure.output).toMatch(/^Exit code: 1/)
  })
})
