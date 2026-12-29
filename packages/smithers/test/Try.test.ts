/**
 * The practice repair: real files and real checks, then every way it must
 * refuse to report a pass. Faults come from a checker that wraps the real one.
 */
import { Effect, Exit, Fiber, Layer } from "effect"
import * as FileSystem from "effect/FileSystem"
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import * as Try from "../src/Try.ts"
import { invoke } from "./support/unified-cli.ts"

afterEach(() => {
  vi.unstubAllEnvs()
})

/** One check as the wrapped checker saw it. */
interface Seen {
  readonly directory: string
  readonly source: string
  readonly check: string
  readonly result: Try.Check
}

/** Runs the exercise with every check recorded, and `alter` deciding what the exercise hears back. */
const observed = async (alter: (result: Try.Check, index: number, directory: string) => Try.Check) => {
  const seen: Array<Seen> = []
  const exit = await Effect.runPromiseExit(
    Effect.gen(function*() {
      const real = yield* Try.Checker
      return yield* Try.run.pipe(
        Effect.provideService(Try.Checker, {
          check: (directory) =>
            Effect.map(real.check(directory), (result) => {
              seen.push({
                directory,
                source: readFileSync(join(directory, "cart.mjs"), "utf8"),
                check: readFileSync(join(directory, "check.mjs"), "utf8"),
                result
              })
              return alter(result, seen.length - 1, directory)
            })
        })
      )
    }).pipe(Effect.provide(Try.layer({})))
  )
  return { exit, seen }
}

const refusal = (exit: Exit.Exit<unknown, unknown>) => Exit.isFailure(exit) ? exit.cause.reasons[0] : undefined

describe("the practice repair", () => {
  it("fails for the planted bug, changes one line, and passes the same check in the same scratch directory", async () => {
    const { exit, seen } = await observed((result) => result)

    expect(exit).toEqual(Exit.succeed({
      status: "passed",
      modelUsed: false,
      check: "check.mjs",
      before: { exitCode: 1, output: "expected 10, got 7" },
      edit: Try.edit,
      after: { exitCode: 0, output: "expected 10, got 10" }
    }))
    expect(seen).toHaveLength(2)
    expect(seen[1]!.check).toBe(seen[0]!.check)
    expect(seen[1]!.source).toBe(seen[0]!.source.replace(Try.edit.before, Try.edit.after))
    expect(seen[1]!.source).not.toBe(seen[0]!.source)
    expect(existsSync(seen[0]!.directory)).toBe(false)
  })

  it.each([
    ["the recheck still fails", { exitCode: 1, output: "expected 10, got 7" }],
    ["the recheck exits 0 without computing the total", { exitCode: 0, output: "" }],
    ["the recheck prints the right total and exits nonzero", { exitCode: 2, output: "expected 10, got 10" }],
    ["a signal stops the recheck", { exitCode: null, output: "expected 10, got 10" }]
  ])("reports no pass when %s", async (_name, faulty) => {
    const { exit, seen } = await observed((result, index) => index === 1 ? faulty : result)

    expect(refusal(exit)).toMatchObject({ error: { _tag: "/cli/Refused", code: "practice_recheck_failed" } })
    expect(existsSync(seen[0]!.directory)).toBe(false)
  })

  it("reports no pass when the check itself changed between runs", async () => {
    const { exit } = await observed((result, index, directory) => {
      if (index === 0) writeFileSync(join(directory, "check.mjs"), "console.log(\"expected 10, got 10\")\n")
      return result
    })

    expect(refusal(exit)).toMatchObject({
      error: { code: "practice_recheck_failed", message: expect.stringContaining("check changed") }
    })
  })

  it("stops before the edit when the first check does not catch the bug", async () => {
    const { exit, seen } = await observed(() => ({ exitCode: 0, output: "expected 10, got 10" }))

    expect(refusal(exit)).toMatchObject({ error: { code: "practice_check_unexpected" } })
    expect(seen).toHaveLength(1)
  })

  it("stops the running check and removes the scratch directory when interrupted", async () => {
    let directory = ""
    let pid = 0
    const exit = await Effect.runPromise(
      Effect.gen(function*() {
        const real = yield* Try.Checker
        const fiber = yield* Effect.forkChild(
          Try.run.pipe(
            Effect.provideService(Try.Checker, {
              check: (scratch) => {
                directory = scratch
                // A real check process that says who it is, then never ends by itself.
                writeFileSync(
                  join(scratch, "check.mjs"),
                  "import { writeFileSync } from \"node:fs\"\n" +
                    "writeFileSync(\"pid\", String(process.pid))\nsetInterval(() => {}, 1000)\n"
                )
                return real.check(scratch)
              }
            })
          )
        )
        while (pid === 0) {
          yield* Effect.sleep(20)
          const running = join(directory, "pid")
          if (directory !== "" && existsSync(running)) pid = Number(readFileSync(running, "utf8"))
        }
        yield* Fiber.interrupt(fiber)
        return yield* Fiber.await(fiber)
      }).pipe(Effect.provide(Try.layer({})))
    )

    expect(Exit.isFailure(exit)).toBe(true)
    expect(() => process.kill(pid, 0)).toThrow("ESRCH")
    expect(existsSync(directory)).toBe(false)
  })

  it("names the temporary directory when it cannot be used", async () => {
    vi.stubEnv("TMPDIR", "/nonexistent/smthrs-try")
    const exit = await Effect.runPromiseExit(Try.run.pipe(Effect.provide(Try.layer({}))))

    expect(refusal(exit)).toMatchObject({
      error: { fault: "infra", code: "practice_unavailable", message: expect.stringContaining("TMPDIR") }
    })
  })

  it("keeps the caller's environment out of the check", async () => {
    // Inherited, this would stop every Node child before it ran the check.
    vi.stubEnv("NODE_OPTIONS", "--require /nonexistent/smthrs-try.cjs")
    const report = await Effect.runPromise(Try.run.pipe(Effect.provide(Try.layer(process.env))))

    expect(report.after).toEqual({ exitCode: 0, output: "expected 10, got 10" })
  })

  it("needs only the two declared services", async () => {
    const written = new Map<string, string>()
    const files = FileSystem.layerNoop({
      makeTempDirectoryScoped: () => Effect.succeed("/scratch"),
      readFileString: (path) => Effect.succeed(written.get(path) ?? ""),
      writeFileString: (path, text) =>
        Effect.sync(() => {
          written.set(path, text)
        })
    })
    const checker = Layer.succeed(Try.Checker)({
      check: () =>
        Effect.sync(() =>
          written.get("/scratch/cart.mjs")!.includes("item.quantity")
            ? { exitCode: 0, output: "expected 10, got 10" }
            : { exitCode: 1, output: "expected 10, got 7" }
        )
    })
    const report = await Effect.runPromise(Try.run.pipe(Effect.provide(Layer.merge(files, checker))))

    expect(report.status).toBe("passed")
    expect([...written.keys()].sort()).toEqual(["/scratch/cart.mjs", "/scratch/check.mjs"])
  })
})

describe("smthrs try", () => {
  it("returns the evidence as JSON with the next commands", async () => {
    const result = await invoke(["try", "--json"])

    expect(result.codes, result.stdout + result.stderr).toEqual([])
    expect(JSON.parse(result.stdout)).toMatchObject({
      status: "passed",
      modelUsed: false,
      before: { exitCode: 1 },
      after: { exitCode: 0 },
      cta: {
        commands: [
          expect.objectContaining({ command: expect.stringContaining("code --plugin workspace") }),
          expect.objectContaining({ command: expect.stringContaining("pack try explain-failure --data ") })
        ]
      }
    })
  })

  it("suggests a preview that runs in an empty directory, says the real failure and writes nothing", async () => {
    const report = JSON.parse((await invoke(["try", "--json"])).stdout)
    const command: string = report.cta.commands[1].command
    const [, data] = /pack try explain-failure --data '([^']+)'$/.exec(command) ?? []
    const root = mkdtempSync(join(tmpdir(), "smthrs-try-next-"))
    try {
      const result = await invoke(["pack", "try", "explain-failure", "--data", data!, "--root", root, "--json"])

      expect(result.codes, result.stdout + result.stderr).toEqual([])
      const preview = JSON.parse(result.stdout)
      expect(preview).toMatchObject({ flow: "explain-failure", example: false, modelCalled: false, kept: false })
      expect(preview.prompt).toContain(`${report.check} failed: ${report.before.output}`)
      expect(readdirSync(root)).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it.each([
    ["in a frame when stderr is a terminal too", true],
    ["as plain lines when stderr is redirected", false]
  ])("shows a person the failure, the edit, the recheck and how to continue, %s", async (_name, framed) => {
    let screen = ""
    // A redirected stdout is structured even for a person, so stdout must be a terminal here.
    const { codes, stdout } = await invoke(["try", "--audience", "human"], {
      stdout: {
        isTTY: true,
        columns: 80,
        write: (text) => {
          screen += text
        }
      },
      stderr: { isTTY: framed, columns: 80, write: () => {} }
    })
    const order = [
      "no model ran",
      "check.mjs failed: expected 10, got 7",
      "- items.reduce((sum, item) => sum + item.price, 0)",
      "+ items.reduce((sum, item) => sum + item.price * item.quantity, 0)",
      "check.mjs passed in a new process: expected 10, got 10",
      "Your files are unchanged",
      "run smthrs code --plugin workspace",
      "read save-as-flow.md",
      // Whole on one line even inside an 80-column frame, so a terminal can open it.
      "https://github.com/smithersai/smithers/tree/main/packages/smithers/docs",
      "Next:",
      "smthrs code --plugin workspace\n",
      "smthrs pack try explain-failure --data '{\"args\":\"check.mjs failed: expected 10, got 7\"}'"
    ].map((text) => screen.indexOf(text))

    expect(codes, screen + stdout).toEqual([])
    expect(order.every((at) => at >= 0), screen + stdout).toBe(true)
    expect(order).toEqual([...order].sort((a, b) => a - b))
    // Only the plain form starts its lines at the left edge.
    expect(/^Practice repair/m.test(screen), screen).toBe(!framed)
    expect(screen + stdout).not.toContain("modelUsed")
  })

  it("exits 1 with a stable code when the exercise cannot run", async () => {
    vi.stubEnv("TMPDIR", "/nonexistent/smthrs-try")
    const result = await invoke(["try", "--json"])

    expect(result.codes).toContain(1)
    expect(result.stdout).toContain("practice_unavailable")
    expect(result.stdout).not.toContain("\"passed\"")
  })
})
