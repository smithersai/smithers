import { expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { spawnSync } from "node:child_process"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, dirname, join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { afterAll } from "vitest"
import { main, quote } from "../../examples/41-check-evidence.ts"

const directory = mkdtempSync(join(tmpdir(), "check-evidence-"))
const inputs = join(directory, "inputs")
mkdirSync(inputs)

afterAll(() => rmSync(directory, { recursive: true, force: true }))

const write = (name: string, data: string | Uint8Array) => {
  const path = join(inputs, name)
  writeFileSync(path, data)
  return path
}

const environment = (backend: string) => ({
  ...process.env,
  SMITHERS_POSTGRES_URL: undefined,
  DATABASE_URL: undefined,
  SMITHERS_BACKEND: backend
})

/** The example as its own Node process, started directly with no shell, on an explicit backend and no PostgreSQL URL. */
const example = fileURLToPath(new URL("../../examples/41-check-evidence.ts", import.meta.url))
const cli = (cwd: string, args: ReadonlyArray<string>, backend = "sqlite") =>
  spawnSync(process.execPath, [example, ...args], {
    cwd,
    encoding: "utf8",
    timeout: 30_000,
    env: environment(backend)
  })

/** The shell whose quoting the example promises, then every shell that must run an ordinary printed command. */
type Shell = readonly [string, ...Array<string>]
const quotingShell: Shell = process.platform === "win32"
  ? ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command"]
  : ["sh", "-c"]
const shells: ReadonlyArray<Shell> = process.platform === "win32"
  ? [quotingShell, ["cmd.exe", "/d", "/s", "/c"]]
  : [quotingShell]

/** Runs one command line exactly as printed. Its `node` is the Node running this test, so both share a cache key. */
const paste = (cwd: string, command: string, [shell, ...flags]: Shell = quotingShell) => {
  const { error, status, stderr, stdout } = spawnSync(shell, [...flags, command], {
    cwd,
    encoding: "utf8",
    timeout: 30_000,
    env: {
      ...environment("sqlite"),
      PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ""}`
    }
  })
  const evidence = `${shell} ran: ${command}\nerror: ${error}\nstdout: ${stdout}\nstderr: ${stderr}`
  return { status, stdout, evidence }
}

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

// Each input must be a distinct file, so a second name for the same file is refused before any state exists.
it.live("refuses an input named twice, directly or through an alias", () =>
  Effect.gen(function*() {
    const scratch = join(directory, "twice")
    const input = write("twice.json", "{}")
    const aliases = [input, relative(process.cwd(), input)]
    if (process.platform !== "win32") {
      const link = join(directory, "twice-link.json")
      symlinkSync(input, link)
      aliases.push(link)
    }

    for (const alias of aliases) {
      const error = yield* Effect.flip(main(scratch, [input, alias]))
      expect(String(error)).toContain("Pass each input file once")
    }
    expect(existsSync(scratch)).toBe(false)
  }))

// Paths count by where they really lead, so a symlink back into scratch cannot feed engine state in as input.
it.live("refuses an input that reaches scratch through a symlink", () =>
  Effect.gen(function*() {
    if (process.platform !== "win32") {
      const scratch = join(directory, "linked")
      const input = write("linked.json", "{}")
      expect((yield* main(scratch, [input])).verified).toBe(true)

      const back = join(directory, "linked-back")
      const state = join(directory, "linked-state.json")
      symlinkSync(scratch, back)
      symlinkSync(join(scratch, "engine.sqlite"), state)
      for (const path of [state, join(back, "engine.sqlite"), join(back, "workspace", "absent.json")]) {
        const error = yield* Effect.flip(main(scratch, [input, path]))
        expect(String(error)).toContain("Pass a scratch directory")
      }
    }
  }), 120_000)

// The system follows a symlink before "..", while resolve only drops its name, so one path can mean two files.
it.live(
  "refuses a path whose .. leaves a symlink or missing folder, and keeps an ordinary ..",
  () =>
    Effect.gen(function*() {
      if (process.platform !== "win32") {
        const folder = join(directory, "climb")
        const scratch = join(directory, "climb-state")
        const input = join(folder, "a.json")
        mkdirSync(join(folder, "src", "deep"), { recursive: true })
        writeFileSync(input, "{}")
        writeFileSync(join(folder, "src", "a.json"), "{\"name\":")
        symlinkSync(join("src", "deep"), join(folder, "jump"))
        symlinkSync(join("src", "absent"), join(folder, "dangling"))

        // Opened as given, this path is the malformed src/a.json, not the valid a.json beside the symlink.
        expect(readFileSync(`${folder}/jump/../a.json`, "utf8")).toBe("{\"name\":")
        const refused = cli(folder, [scratch, "jump/../a.json"])
        expect(refused.status).toBe(2)
        expect(refused.stdout).toBe("")
        expect(refused.stderr).toContain("Pass the real path instead of jump/../a.json")

        const cases = [
          [scratch, `${folder}/jump/../a.json`],
          [scratch, `${folder}/dangling/../a.json`],
          [scratch, `${folder}/absent/../a.json`],
          [`${folder}/jump/../state`, input],
          [`${folder}/jump/../new/state`, input],
          [`${folder}/dangling/../state`, input]
        ] as const
        for (const [state, file] of cases) {
          const error = yield* Effect.flip(main(state, [file]))
          expect(String(error)).toContain("leaves a symlink or missing folder")
        }
        expect(existsSync(scratch)).toBe(false)
        expect(readdirSync(folder).sort()).toEqual(["a.json", "dangling", "jump", "src"])
        expect(readdirSync(join(folder, "src")).sort()).toEqual(["a.json", "deep"])

        // Out of a real folder both readings agree, so the scratch, a present input and a missing one all still work.
        const report = yield* main(`${folder}/src/../state`, [
          `${folder}/src/../a.json`,
          `${folder}/src/../absent.json`
        ])
        expect(report.checks.map(({ status, ran }) => [status, ran])).toEqual([["passed", 1], ["not-run", 0]])
        expect(existsSync(join(folder, "state", "workspace"))).toBe(true)

        // Vitest transforms the validator source that keys the cache, so its result is not reusable from plain Node.
        // Store one from a plain Node process first, without assuming whether that run finds the cache cold.
        const primed = cli(folder, [join(folder, "state"), input])
        expect(primed.status).toBe(0)
        expect(JSON.parse(primed.stdout)).toMatchObject({ verified: true })

        // The same holds for relative paths, which reach the same state and reuse the plain Node result.
        const below = cli(join(folder, "src"), ["../state", "../a.json"])
        expect(below.status).toBe(0)
        expect(JSON.parse(below.stdout)).toMatchObject({ verified: true, bodies: 0, checks: [{ status: "reused" }] })
      }
    }),
  120_000
)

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

// From an empty folder the demo writes only inside one new private folder and prints a rerun command that works.
it("runs the demo in a new private folder and reruns it from the printed paths", () => {
  mkdirSync(join(directory, "demo"))
  // Each cached check is keyed by its full path, so start from the long name in case a shell expands a short one.
  const cwd = realpathSync.native(join(directory, "demo"))
  const first = cli(cwd, ["--demo"])
  expect(first.status).toBe(0)
  const [folder = ""] = readdirSync(cwd)
  expect(readdirSync(cwd)).toEqual([folder])
  expect(folder).toMatch(/^check-evidence-demo-/)
  expect(readdirSync(join(cwd, folder)).sort()).toEqual(["a.json", "b.json", "state"])
  if (process.platform !== "win32") expect(statSync(join(cwd, folder)).mode & 0o077).toBe(0)

  const a = join(folder, "a.json")
  const b = join(folder, "b.json")
  const args = [join(folder, "state"), a, b]
  const lines = first.stdout.trimEnd().split("\n")
  expect(lines.slice(0, -1)).toEqual([
    `Demo files and SQLite state are in ${folder}`,
    "1 cold check of two files: a.json passed, b.json passed, ran 2 of 2, verified true",
    "2 engine restart on the same SQLite state: a.json reused, b.json reused, ran 0 of 2, verified true",
    "3 after editing b.json: a.json reused, b.json passed, ran 1 of 2, verified true",
    "4 intentional failure, malformed b.json blocks verification: a.json reused, b.json failed (Not valid JSON), ran 1 of 2, verified false",
    `Demo OK. Edit ${a} or ${b} and rerun the same check with`
  ])
  // The script path is relative to the real current directory and quoted only when it needs it.
  const script = relative(realpathSync(cwd), realpathSync(example))
  expect([`node ${script} ${args.join(" ")}`, `node '${script}' ${args.join(" ")}`]).toContain(lines.at(-1))

  // A second demo gets its own folder and leaves the first one as it was.
  expect(cli(cwd, ["--demo"]).status).toBe(0)
  expect(readdirSync(cwd)).toHaveLength(2)
  expect(readFileSync(join(cwd, b), "utf8")).toBe("{\"port\":")

  // The printed paths reach the same engine state, so a.json is reused and the cached failure stays a failure.
  const rerun = cli(cwd, args)
  expect(rerun.status).toBe(1)
  expect(JSON.parse(rerun.stdout)).toMatchObject({
    verified: false,
    bodies: 0,
    checks: [{ status: "reused", ran: 0 }, { status: "failed", ran: 0 }]
  })

  // The printed command itself, run unedited by each real shell, gives that same exit code and whole report.
  const printed = lines.at(-1) ?? ""
  for (const shell of shells) {
    const pasted = paste(cwd, printed, shell)
    expect(pasted.status, pasted.evidence).toBe(1)
    expect(pasted.stdout.replaceAll("\r\n", "\n"), pasted.evidence).toBe(rerun.stdout)
  }
}, 120_000)

// A checkout path may hold spaces, quotes or shell syntax, and the shell must hand each word to Node unchanged.
it("quotes words so a real shell passes them on unchanged", () => {
  const words = [
    "plain/word.json",
    "D:\\a\\word.json",
    "C:\\two words\\it's.json",
    "\u2018curly\u2019 \u201aquotes\u201b",
    "$HOME $(exit 3) `exit 3` %PATH%; exit 3 & exit 3 | exit 3"
  ]
  // Percent-encoding keeps the reply ASCII, so no console code page can change it.
  const reply = "process.stdout.write(process.argv.slice(1).map(encodeURIComponent).join())"
  const echoed = paste(directory, ["node", "-e", reply, ...words].map(quote).join(" "))
  expect(echoed.status, echoed.evidence).toBe(0)
  expect(echoed.stdout.trimEnd().split(",").map(decodeURIComponent), echoed.evidence).toEqual(words)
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

  // The demo refuses the same way before it makes its folder.
  const demo = cli(cwd, ["--demo"], "postgres")
  expect(demo.status).toBe(2)
  expect(demo.stdout).toBe("")
  expect(demo.stderr).toContain("SMITHERS_BACKEND=sqlite")
  expect(readdirSync(cwd)).toEqual([])
}, 120_000)

// Bad arguments stop the command before it writes anything, and stderr says why.
it("refuses extra demo arguments, a repeated input and a scratch that aliases the current directory", () => {
  const cwd = join(directory, "aliases")
  mkdirSync(cwd, { mode: 0o700 })
  writeFileSync(join(cwd, "a.json"), "{}")

  const demo = cli(cwd, ["--demo", "a.json"])
  expect(demo.status).toBe(2)
  expect(demo.stdout).toBe("")
  expect(demo.stderr).toContain("Pass --demo alone")

  const scratch = join(directory, "aliases-scratch")
  const twice = cli(cwd, [scratch, "a.json", "./a.json"])
  expect(twice.status).toBe(2)
  expect(twice.stdout).toBe("")
  expect(twice.stderr).toContain("Pass each input file once, but ./a.json repeats an earlier input")
  expect(existsSync(scratch)).toBe(false)

  if (process.platform !== "win32") {
    // The scratch path reaches the current directory through a symlinked ancestor.
    symlinkSync(directory, join(directory, "aliases-up"))
    const here = cli(cwd, [join(directory, "aliases-up", "aliases"), "a.json"])
    expect(here.status).toBe(2)
    expect(here.stdout).toBe("")
    expect(here.stderr).toContain("Pass a scratch directory")
  }
  expect(readdirSync(cwd)).toEqual(["a.json"])
}, 120_000)
