import * as NodeServices from "@effect/platform-node/NodeServices"
import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as PlatformError from "effect/PlatformError"
import { ChildProcessSpawner, make as makeSpawner, makeHandle, ProcessId } from "effect/process/ChildProcessSpawner"
import * as Sink from "effect/Sink"
import * as Stream from "effect/Stream"
import * as Fs from "node:fs"
import * as Path from "node:path"
import { run } from "../../src/adapters/Process.ts"
import { temp } from "../execution/host.ts"

describe("run", () => {
  it.effect("starts the child through the caller's spawner, with its exact input, environment and bytes", () =>
    Effect.gen(function*() {
      const real = yield* ChildProcessSpawner
      let spawned = 0
      const host = makeSpawner((command) => {
        spawned += 1
        return real.spawn(command)
      })
      const script = `process.stdout.write("\\uFEFF")
process.stdin.pipe(process.stdout)
process.stderr.write(JSON.stringify([process.env.GIVEN, process.env.PATH]))`
      const exited = yield* run(process.execPath, ["-e", script], { env: { GIVEN: "yes" }, input: "é\n" }).pipe(
        Effect.provideService(ChildProcessSpawner, host)
      )
      // The byte order mark stays, and the host's own PATH never reaches the child.
      expect(exited).toEqual({ code: 0, signal: null, stdout: "\uFEFFé\n", stderr: `["yes",null]` })
      expect(spawned).toBe(1)
    }).pipe(Effect.provide(NodeServices.layer)))

  it.effect("answers a child a signal ended with the signal and what it wrote", () =>
    Effect.gen(function*() {
      const script = `process.stdout.write("partial", () => process.kill(process.pid, "SIGKILL"))`
      expect(yield* run(process.execPath, ["-e", script], { env: {} })).toEqual({
        code: null,
        signal: "SIGKILL",
        stdout: "partial",
        stderr: ""
      })
    }))

  it.effect("fails with the system's words when the command does not exist", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip(run("/nonexistent/program", [], { env: {} }))
      expect(error).toMatchObject({
        _tag: "SpawnError",
        command: "/nonexistent/program",
        detail: "spawn /nonexistent/program ENOENT"
      })
    }))

  it.effect("reports a host that throws during spawn without claiming a process exit", () =>
    Effect.gen(function*() {
      const host = makeSpawner(() => Effect.die(new TypeError("invalid executable")))
      const error = yield* Effect.flip(
        run("tool", [], { env: {} }).pipe(
          Effect.provideService(ChildProcessSpawner, host)
        )
      )
      expect(error).toMatchObject({ _tag: "SpawnError", command: "tool", detail: "TypeError: invalid executable" })
    }))

  it.effect("fails when the spawner refuses the child or loses its exit status", () =>
    Effect.gen(function*() {
      const lost = (method: string) => PlatformError.systemError({ _tag: "Unknown", module: "ChildProcess", method })
      const refusing = makeSpawner(() => Effect.fail(lost("spawn")))
      const losing = makeSpawner(() =>
        Effect.succeed(makeHandle({
          pid: ProcessId(12345),
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
          unref: Effect.succeed(Effect.void),
          stdin: Sink.drain,
          stdout: Stream.empty,
          stderr: Stream.empty,
          all: Stream.empty,
          exitCode: Effect.fail(lost("exitCode")),
          isRunning: Effect.succeed(false),
          kill: () => Effect.void
        }))
      )
      for (const [host, method] of [[refusing, "spawn"], [losing, "exitCode"]] as const) {
        const error = yield* Effect.flip(
          run("program", [], { env: {} }).pipe(Effect.provideService(ChildProcessSpawner, host))
        )
        expect(error._tag).toBe("SpawnError")
        expect(error.detail).toContain(`ChildProcess.${method}`)
      }
    }))

  it("stops the child before an interrupted run ends", async () => {
    const started = Path.join(temp("interrupted"), "pid")
    // The child ends by itself after a minute, so a failure here leaves nothing running.
    const script = `require("node:fs").writeFileSync(process.argv[1], String(process.pid))
setTimeout(() => {}, 60_000)`
    const fiber = Effect.runFork(run(process.execPath, ["-e", script, started], { env: {} }))
    const pid = () => Fs.existsSync(started) ? Fs.readFileSync(started, "utf8") : ""
    await expect.poll(pid, { timeout: 30_000 }).toMatch(/^\d+$/)
    await Effect.runPromise(Fiber.interrupt(fiber))
    expect(() => process.kill(Number(pid()), 0)).toThrow("ESRCH")
  })
})
