import { expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { spawnSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterAll } from "vitest"
import { main } from "../../examples/41-check-evidence.ts"

const directory = mkdtempSync(join(tmpdir(), "check-evidence-"))
const inputs = join(directory, "inputs")
mkdirSync(inputs)

afterAll(() => rmSync(directory, { recursive: true, force: true }))

const write = (name: string, data: string | Uint8Array) => {
  const path = join(inputs, name)
  writeFileSync(path, data)
  return path
}

/** The example as its own Node process, started directly with no shell, on an explicit backend and no PostgreSQL URL. */
const example = fileURLToPath(new URL("../../examples/41-check-evidence.ts", import.meta.url))
const cli = (cwd: string, args: ReadonlyArray<string>, backend = "sqlite") =>
  spawnSync(process.execPath, [example, ...args], {
    cwd,
    encoding: "utf8",
    timeout: 30_000,
    env: { ...process.env, SMITHERS_POSTGRES_URL: undefined, DATABASE_URL: undefined, SMITHERS_BACKEND: backend }
  })

// Each `main` call builds the engine on the scratch database and closes it
// before returning, so a later call over the same scratch is a real restart.
it.live("reuses both checks after a restart and reruns only the edited file", () =>
  Effect.gen(function*() {
    const scratch = join(directory, "restart")
    const a = write("a.json", JSON.stringify({ name: "a" }))
    const b = write("b.json", JSON.stringify({ port: 8080 }))

    const cold = yield* main(scratch, [a, b])
    expect(cold.verified).toBe(true)
    expect(cold.bodies).toBe(2)
    expect(cold.checks.map(({ status, ran }) => [status, ran])).toEqual([["passed", 1], ["passed", 1]])

    const warm = yield* main(scratch, [a, b])
    expect(warm.verified).toBe(true)
    expect(warm.bodies).toBe(0)
    expect(warm.checks.map(({ status, ran }) => [status, ran])).toEqual([["reused", 0], ["reused", 0]])

    writeFileSync(b, JSON.stringify({ port: 8081 }))
    const edited = yield* main(scratch, [a, b])
    expect(edited.verified).toBe(true)
    expect(edited.bodies).toBe(1)
    expect(edited.checks.map(({ status, ran }) => [status, ran])).toEqual([["reused", 0], ["passed", 1]])
  }), 120_000)

it.live("fails malformed input, and a cached failure is never reported as reused", () =>
  Effect.gen(function*() {
    const scratch = join(directory, "malformed")
    const files = [
      write("good.json", JSON.stringify({ name: "good" })),
      write("truncated.json", "{\"name\":"),
      write("list.json", "[]"),
      write("latin1.json", Uint8Array.of(0x7b, 0xff, 0x7d))
    ]

    const first = yield* main(scratch, files)
    expect(first.verified).toBe(false)
    expect(first.checks.map(({ status, ran, finding }) => [status, ran, finding])).toEqual([
      ["passed", 1, "Top-level JSON object"],
      ["failed", 1, "Not valid JSON"],
      ["failed", 1, "Top-level value is not a JSON object"],
      ["failed", 1, "Not UTF-8 text"]
    ])

    // After a restart the cached failures stay failures. Only the pass is reused.
    const again = yield* main(scratch, files)
    expect(again.verified).toBe(false)
    expect(again.bodies).toBe(0)
    expect(again.checks.map(({ status }) => status)).toEqual(["reused", "failed", "failed", "failed"])
  }), 120_000)

it.live("never verifies when an input is missing", () =>
  Effect.gen(function*() {
    const present = write("present.json", JSON.stringify({ name: "present" }))
    const report = yield* main(join(directory, "missing"), [present, join(inputs, "absent.json")])

    expect(report.verified).toBe(false)
    expect(report.bodies).toBe(1)
    expect(report.checks.map(({ status, ran }) => [status, ran])).toEqual([["passed", 1], ["not-run", 0]])
  }), 120_000)

it.live("refuses a scratch directory that is shared or holds an input or the current directory", () =>
  Effect.gen(function*() {
    const input = write("guard.json", "{}")

    expect(yield* Effect.flip(main(inputs, [input]))).toBeInstanceOf(Error)
    expect(yield* Effect.flip(main(process.cwd(), [input]))).toBeInstanceOf(Error)
    expect(yield* Effect.flip(main(join(directory, "empty"), []))).toBeInstanceOf(Error)
    expect(existsSync(join(inputs, "workspace"))).toBe(false)
    expect(existsSync(join(directory, "empty"))).toBe(false)

    if (process.platform !== "win32") {
      const shared = join(directory, "shared")
      mkdirSync(shared)
      chmodSync(shared, 0o755)
      expect(yield* Effect.flip(main(shared, [input]))).toBeInstanceOf(Error)
      expect(existsSync(join(shared, "workspace"))).toBe(false)
    }
  }))

it.live("counts only its own bodies while another scratch directory runs concurrently", () =>
  Effect.gen(function*() {
    const files = [
      write("alpha.json", JSON.stringify({ name: "alpha" })),
      write("beta.json", JSON.stringify({ name: "beta" }))
    ]
    const reports = yield* Effect.all([
      main(join(directory, "left"), files),
      main(join(directory, "right"), files)
    ], { concurrency: "unbounded" })

    for (const report of reports) {
      expect(report.verified).toBe(true)
      expect(report.bodies).toBe(2)
      expect(report.checks.map(({ status, ran }) => [status, ran])).toEqual([["passed", 1], ["passed", 1]])
    }
  }), 120_000)

// The command runs from its own folder inside the test directory, so stdout must parse as one JSON document.
it("prints only the JSON report to stdout and keeps refusals on stderr", () => {
  const cwd = join(directory, "cli")
  mkdirSync(cwd)
  const scratch = join(cwd, "scratch")
  const good = write("cli.json", JSON.stringify({ name: "cli" }))
  const list = write("cli-list.json", "[]")

  const cold = cli(cwd, [scratch, good])
  expect(cold.status).toBe(0)
  expect(JSON.parse(cold.stdout)).toMatchObject({ verified: true, bodies: 1, checks: [{ status: "passed", ran: 1 }] })

  const warm = cli(cwd, [scratch, good])
  expect(warm.status).toBe(0)
  expect(JSON.parse(warm.stdout)).toMatchObject({ verified: true, bodies: 0, checks: [{ status: "reused", ran: 0 }] })

  const failed = cli(cwd, [scratch, good, list])
  expect(failed.status).toBe(1)
  expect(JSON.parse(failed.stdout)).toMatchObject({
    verified: false,
    bodies: 1,
    checks: [{ status: "reused", ran: 0 }, { status: "failed", ran: 1 }]
  })

  const refused = cli(cwd, [scratch])
  expect(refused.status).toBe(2)
  expect(refused.stdout).toBe("")
  expect(refused.stderr).toContain("Pass a scratch directory")
}, 120_000)

// The harmless backend setting alone, with no connection URL, must stop the command before it creates any state.
it("refuses a PostgreSQL backend before creating state", () => {
  const cwd = join(directory, "offline")
  mkdirSync(cwd)
  const scratch = join(cwd, "scratch")

  const refused = cli(cwd, [scratch, write("offline.json", "{}")], "postgres")
  expect(refused.status).toBe(2)
  expect(refused.stdout).toBe("")
  expect(refused.stderr).toContain("SMITHERS_BACKEND=sqlite")
  expect(existsSync(scratch)).toBe(false)
}, 120_000)
