import { ChildProcessSpawner } from "@smthrs/kernel/ChildProcessSpawner"
import * as Path from "@smthrs/kernel/Path"
import { Effect } from "effect"
import { beforeEach, expect, it, vi } from "vitest"
import * as Bash from "../src/Bash.ts"
import * as Container from "../src/Container.ts"
import * as StdError from "../src/StdError.ts"

const refreshes = vi.hoisted(() => ({ count: 0 }))

vi.mock("../src/internal/Diagnostics.ts", async (importOriginal) => {
  const { Effect } = await import("effect")
  return {
    ...(await importOriginal<typeof import("../src/internal/Diagnostics.ts")>()),
    refresh: Effect.sync(() => {
      refreshes.count += 1
    })
  }
})

// Every spawned command times out.
vi.mock("../src/internal/Exec.ts", async (importOriginal) => {
  const { Effect } = await import("effect")
  return {
    ...(await importOriginal<typeof import("../src/internal/Exec.ts")>()),
    exec: () =>
      Effect.fail({
        code: "timeout",
        captured: { stdout: "", stderr: "", stdoutDroppedBytes: 0, stderrDroppedBytes: 0 }
      })
  }
})

beforeEach(() => {
  refreshes.count = 0
})

const failureOf = (input: Bash.Input) =>
  Effect.runPromise(
    Bash.run(input).pipe(
      Effect.provideService(Container.Container, Container.makeCommand()),
      Effect.provideService(ChildProcessSpawner, {} as never),
      Effect.provideService(Path.Path, {} as never),
      Effect.flip
    )
  )

it("refreshes diagnostics once after a host command times out", async () => {
  expect((await failureOf({ mode: "unhermetic", command: "slow", timeoutMs: 100 })).code).toBe("timeout")
  expect(refreshes.count).toBe(1)
})

it("does not refresh diagnostics after a container command times out", async () => {
  const error = await failureOf({ mode: "unhermetic", command: "slow", container: "c", timeoutMs: 100 })
  expect(error.code).toBe("timeout")
  expect(refreshes.count).toBe(0)
})

it.each([["timeout", 1], ["command_failed", 0]] as const)(
  "after a terminal %s refreshes diagnostics %i times",
  async (code, count) => {
    const run = Bash.inTerminal(() => Effect.fail(new StdError.StdError({ code, message: "stopped" })))
    const error = await Effect.runPromise(
      run({ mode: "unhermetic", command: "slow" }).pipe(Effect.provideService(Path.Path, {} as never), Effect.flip)
    )
    expect(error.code).toBe(code)
    expect(refreshes.count).toBe(count)
  }
)
