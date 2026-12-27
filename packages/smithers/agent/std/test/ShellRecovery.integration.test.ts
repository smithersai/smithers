import * as NodeChildProcessSpawner from "@effect/platform-node/NodeChildProcessSpawner"
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import { Effect, Layer } from "effect"
import * as Path from "effect/Path"
import { describe, expect, it } from "vitest"
import * as ShellCommand from "../src/ShellCommand.ts"

const run = (command: string, workdir?: string) =>
  Effect.runPromise(
    ShellCommand.run({ command, ...(workdir === undefined ? {} : { workdir }) }).pipe(
      Effect.provide(Layer.provide(NodeChildProcessSpawner.layer, Layer.merge(NodeFileSystem.layer, Path.layer)))
    )
  )

describe.skipIf(process.platform === "win32")("shell command recovery context", () => {
  it("locates a missing relative input without rereading the project", async () => {
    const result = await run("cat ./missing-smithers-fixture", "test")
    expect(result.exitCode).not.toBe(0)
    expect(result.output).toContain("Requested workdir \"test\"")
    expect(result.output).toContain("Output:\ncat:")
  })

  it("keeps a missing executable distinct from an arbitrary exit 127", async () => {
    const failed = await run("smithers_nonexistent_utility_1227")
    expect(failed.exitCode).toBe(127)
    expect(failed.output).toContain("executable lookup")
    expect(failed.output).toContain("default workdir")
    expect((await run("exit 127")).output).not.toContain("Check ")
  })

  it("uses the observed diagnostic without interpolating the command or absolute path", async () => {
    const result = await run("private_value=secret; printf 'unknown option --color\\n' >&2; exit 2", process.cwd())
    expect(result.output).toContain("Check supported options")
    expect(result.output).not.toContain(process.cwd())
    expect(result.output).not.toContain("secret")
    expect(result.output).toMatch(/Output:\nunknown option --color\n$/)
  })

  it("reports an empty test search separately from a failing test", async () => {
    const result = await run("printf warn >&2; printf 'No test files found\\n'; exit 1", ".")
    expect(result.output).toContain("Check test discovery")
    expect(result.output).toContain("Requested workdir \".\"")
    expect(result.output).toMatch(/Output:\nNo test files found\nwarn$/)
    expect((await run("printf 'Assertion failed\\n'; exit 1")).output).toMatch(/^Exit code: 1/)
  })

  it("keeps successes and arbitrary program output unchanged", async () => {
    expect((await run("printf 'No tests found\\n'")).output).toMatch(/^Exit code: 0/)
    expect((await run("printf 'unknown option\\n'; exit 1")).output).toMatch(/^Exit code: 1/)
  })
})
