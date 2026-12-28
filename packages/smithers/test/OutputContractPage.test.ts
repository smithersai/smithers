/** `docs/concepts/output-and-exit-codes.md`: every row of its tables, against the renderer and the executable. */
import { Effect, Redacted, Result } from "effect"
import { afterAll, describe, expect, it } from "vitest"
import * as CliError from "../src/CliError.ts"
import * as Output from "../src/Output.ts"
import * as Ui from "../src/Ui.ts"
import { freePort } from "./support/bin.ts"
import { eventually, makeProject, readPage, stop } from "./support/guide.ts"

const doc = readPage("concepts/output-and-exit-codes.md")
/** The first cell of each row, without its code marks. */
const rows = (heading: string) =>
  [...doc.section(heading).text.matchAll(/^\| (`.*?) \| (.*) \|$/gm)].map((row) => ({
    names: row[1]!.split(", ").map((name) => name.replaceAll("`", "")),
    meaning: row[2]!
  }))
const render = (value: unknown, format: Output.Format = "json") =>
  Effect.runSync(Effect.result(Output.make().render(value, format)))
const text = (value: unknown, format: Output.Format = "json") => {
  const result = render(value, format)
  if (Result.isFailure(result)) throw result.failure
  return result.success.text
}

const nested = (levels: number): unknown => levels === 0 ? 0 : [nested(levels - 1)]
const cycle: Record<string, unknown> = {}
cycle["self"] = cycle
const refused: Record<string, unknown> = {
  proxy: new Proxy({}, {}),
  callable: () => 0,
  accessor: Object.defineProperty({}, "x", { get: () => 0, enumerable: true }),
  to_json: { toJSON: 0 },
  cycle,
  // Each sits one member deep in `{ first, second }`, and is one over its bound there.
  depth_limit: nested(Output.maximumDepth),
  member_limit: Array.from({ length: Output.maximumMembers - 1 }, () => 0),
  byte_limit: "x".repeat(Output.maximumOutputBytes - "{\"first\":1,\"second\":\"\"}".length + 1),
  unsupported: new Date(0)
}

describe("what a rendering accepts", () => {
  it("refuses each documented value with its documented code and the path of the member", () => {
    const documented = rows("## What a rendering accepts").flatMap((row) => row.names)
    // A value no snapshot can provoke: the renderer refuses every trapping object as `proxy` first.
    expect(documented.filter((code) => code !== "unreadable").sort()).toEqual(Object.keys(refused).sort())
    for (const [code, value] of Object.entries(refused)) {
      const result = render({ first: 1, second: value })
      expect(Result.isFailure(result) ? result.failure : result, code).toMatchObject({
        _tag: "/cli/RenderingError",
        code,
        // The byte limit belongs to the whole document.
        path: code === "byte_limit" ? "$" : expect.stringContaining("$[\"second\"]")
      })
    }
    for (const value of [new Map(), { [Symbol("s")]: 0 }, new Array(1), Object.defineProperty({}, "x", { value: 0 })]) {
      expect(render(value)).toMatchObject({ failure: { code: "unsupported" } })
    }
  })

  it("accepts a document at each documented bound", () => {
    expect(doc.text).toContain(`deeper than ${Output.maximumDepth} levels`)
    expect(doc.text).toContain(`more than ${Output.maximumMembers.toLocaleString("en-US")} data members`)
    expect(doc.text).toContain(`exceeds ${Output.maximumOutputBytes / 1024 / 1024} MiB of UTF-8`)
    text({ first: 1, second: nested(Output.maximumDepth - 1) })
    text({ first: 1, second: Array.from({ length: Output.maximumMembers - 2 }, () => 0) })
    text({ first: 1, second: "x".repeat(Output.maximumOutputBytes - "{\"first\":1,\"second\":\"\"}".length) })
  })

  it("normalizes the documented special values, and omits an undefined object member", () => {
    expect(text([undefined, NaN, Infinity, -Infinity, -0, 5n, Redacted.make("secret")])).toBe(
      "[\"[Undefined]\",\"[NaN]\",\"[Infinity]\",\"[-Infinity]\",\"-0\",\"5n\",\"<redacted>\"]"
    )
    expect(text({ kept: 1, absent: undefined })).toBe("{\"kept\":1}")
    expect(doc.text.replace(/\s+/g, " ")).toContain("An object member whose value is `undefined` is left out")
  })

  it("orders members by UTF-16 code unit, indents for people and packs for --json", () => {
    const value = { b: [1], a: 0, B: 0, "\u{1F600}": 0, "\uFF5E": 0 }
    expect(text(value)).toBe("{\"B\":0,\"a\":0,\"b\":[1],\"\u{1F600}\":0,\"\uFF5E\":0}")
    expect(text({ b: [1], a: 0 }, "human")).toBe("{\n  \"a\": 0,\n  \"b\": [\n    1\n  ]\n}")
  })
})

describe("the exit status", () => {
  const receipt = { receiptId: "r", runId: "run-1" }
  it("comes from the documented receipts and from nothing else", () => {
    const documented = Object.fromEntries(rows("## The status vocabulary").map((row) => [row.names[0]!, row.meaning]))
    expect(Object.keys(documented)).toEqual(["0", "1", "2", "3", "130", "143"])
    const parked = { _tag: "Parked", receiptId: "r", planId: "p", status: "waiting-approval" }
    const cancelled = { _tag: "Terminal", ...receipt, status: "cancelled" }
    const failed = { _tag: "Terminal", ...receipt, status: "failed" }
    expect([parked, cancelled, failed].map(Output.exitCode)).toEqual([3, 130, 1])
    expect(Output.exitCode({ _tag: "Accepted", receiptId: "r" })).toBe(0)
    expect(Output.exitCode({ _tag: "Conflict", message: "idempotency key k was used for another mutation" })).toBe(1)
    // Receipt-shaped names are not a receipt, and wrapped caller data never is one.
    expect(Output.exitCode({ _tag: "Parked" })).toBe(0)
    expect(Output.exitCode(Output.renderValue(failed))).toBe(0)
  })

  it("is 2 for a usage error and 1 for the other three", () => {
    const sentence = /a `(\w+)` exits 2, and an\s+`(\w+)`, a `(\w+)`, or a `(\w+)` exits 1/.exec(doc.text)!.slice(1)
    const failures = [
      new CliError.UsageError({ message: "x" }),
      new CliError.UnsupportedError({ message: "x" }),
      new CliError.ResourceLimitError({ operation: "read", subject: "run", limit: 1, unit: "bytes" } as never),
      new CliError.RenderingError({ code: "cycle", path: "$", message: "x" } as never)
    ]
    expect(failures.map((failure) => failure._tag)).toEqual(sentence.map((name) => `/cli/${name}`))
    expect(failures.map(CliError.exitCode)).toEqual([2, 1, 1, 1])
  })
})

describe("the terminal rendering", () => {
  it("needs two terminals, a person, no CI and a capable TERM", () => {
    const tty = { isTTY: true } as never
    const pipe = { isTTY: false } as never
    expect(Ui.isInteractive(tty, tty, { TERM: "xterm" })).toBe(true)
    expect(Ui.isInteractive(tty, pipe, { TERM: "xterm" })).toBe(false)
    expect(Ui.isInteractive(pipe, tty, { TERM: "xterm" })).toBe(false)
    for (
      const automated of [{ CI: "true" }, { CI: "1" }, { GITHUB_ACTIONS: "true" }, { CLAUDECODE: "1" }, {
        SMITHERS_AUDIENCE: "agent"
      }]
    ) {
      expect(Ui.isInteractive(tty, tty, { TERM: "xterm", ...automated }), JSON.stringify(automated)).toBe(false)
    }
    expect(Ui.isInteractive(tty, tty, { TERM: "xterm", CI: "false" })).toBe(true)
    expect(Ui.isInteractive(tty, tty, { TERM: "xterm", CLAUDECODE: "1", SMITHERS_AUDIENCE: "human" })).toBe(true)
    expect(Ui.isInteractive(tty, tty, { TERM: "xterm", CI: "true", SMITHERS_AUDIENCE: "human" })).toBe(false)
    expect(Ui.isInteractive(tty, tty, { TERM: "dumb" })).toBe(false)
  })
})

describe("the executable", () => {
  const project = makeProject()
  afterAll(project.remove)

  const failure = doc.section("## What a failure looks like")

  it("indents a command's document and prints a short form's on one line", async () => {
    const listed = await project.bash("smthrs runs list --json")
    expect(listed.status, listed.stderr).toBe(0)
    const { cta, ...document } = JSON.parse(listed.stdout)
    expect(listed.stdout).toMatch(/^\{\n {2}"/)
    expect(cta.commands[0].command).toMatch(/^smthrs /)
    const short = await project.bash("smthrs ps --json")
    expect(short.status, short.stderr).toBe(0)
    expect(short.stdout.trimEnd().split("\n")).toHaveLength(1)
    expect(JSON.parse(short.stdout)).toEqual(document)
  }, 120_000)

  it("prints a failure as the documented document on stdout, with status 1", async () => {
    const failed = await project.bash(failure.blocks("bash")[0]!)
    expect(failed).toEqual({ status: 1, stdout: failure.blocks("json")[0], stderr: "" })
  }, 120_000)

  it("writes one stderr line and no stdout for a removed command and a short form", async () => {
    const [removed, short] = [...failure.text.matchAll(/such as `(smthrs [^`]+)`/g)].map((command) => command[1]!)
    for (const [command, starts] of [[removed, "smthrs gateway status was removed"], [short, "RunNotFound: "]]) {
      const failed = await project.bash(command!)
      expect(failed).toMatchObject({ status: 1, stdout: "" })
      expect(failed.stderr.trimEnd().split("\n")).toHaveLength(1)
      expect(failed.stderr.startsWith(starts!), failed.stderr).toBe(true)
    }
  }, 120_000)

  it("exits 143 after SIGTERM and 130 after SIGINT", async () => {
    for (const [signal, status] of [["SIGTERM", 143], ["SIGINT", 130]] as const) {
      const port = await freePort()
      const server = project.start(`exec smthrs serve --port ${port}`)
      try {
        await eventually(
          "the server",
          async () => (await fetch(`http://127.0.0.1:${port}/health`).catch(() => undefined))?.ok ? true : undefined
        )
        const closed = new Promise((resolve) => server.once("close", resolve))
        server.kill(signal)
        expect(await closed, signal).toBe(status)
      } finally {
        await stop(server)
      }
    }
  }, 180_000)

  it("exits 2 for a refused argument, and 1 with the documented code for an unknown flag or a bad value", async () => {
    const refused = await project.bash("smthrs approvals approve '{}' --json")
    expect(refused.status).toBe(2)
    expect(JSON.parse(refused.stdout)).toMatchObject({ code: "UsageError", message: expect.stringContaining("target") })
    for (
      const [flags, code] of [["runs list --no-such-flag", "UNKNOWN"], ["runs list --limit abc", "VALIDATION_ERROR"], [
        "runs show",
        "VALIDATION_ERROR"
      ]]
    ) {
      const failed = await project.bash(`smthrs ${flags} --json`)
      expect(failed.status, flags).toBe(1)
      expect(JSON.parse(failed.stdout).code, flags).toBe(code)
      expect(doc.text).toContain(`\`${code}\``)
    }
    const short = await project.bash("smthrs ps --no-such-flag")
    expect(short.status).toBe(2)
    expect(short.stdout).toContain("USAGE\n  smthrs ps [flags]")
    expect(short.stderr).toContain("--no-such-flag")
  }, 180_000)
})
