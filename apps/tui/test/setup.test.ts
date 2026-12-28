/** Starting with no model: what the menu offers, what it changes, and what print mode says instead. */
import { Refused } from "@smthrs/cli/CliError"
import * as Try from "@smthrs/cli/Try"
import { afterAll, describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { PassThrough } from "node:stream"
import * as Models from "../src/models.ts"
import * as Setup from "../src/setup.ts"

const scratch = mkdtempSync(join(tmpdir(), "tui-setup-"))
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

const signedIn = join(scratch, "signed-in")
const signedOut = join(scratch, "signed-out")
mkdirSync(signedIn)
mkdirSync(signedOut)
writeFileSync(join(signedIn, "auth.json"), JSON.stringify({ tokens: { access_token: "fixture-access-token" } }))

/** No tool on PATH and no key: only `CODEX_HOME` says whether there is a login. */
const bare = (codexHome: string): NodeJS.ProcessEnv => ({ PATH: "", CODEX_HOME: codexHome })
const practice = Try.run.pipe(Effect.provide(Try.layer({})))

const drive = async (
  typed: ReadonlyArray<string>,
  environment: NodeJS.ProcessEnv,
  overrides: Partial<Setup.Host> = {}
) => {
  const input = [...typed]
  let screen = ""
  const available = await Effect.runPromise(Setup.menu({
    terminal: {
      write: (text) => {
        screen += text
      },
      line: async () => input.shift()
    },
    detect: (current) => Models.detect(current, undefined, true),
    logins: Models.logins,
    practice,
    ...overrides
  }, environment))
  return { available, screen, unread: input }
}

describe("the setup menu", () => {
  test("runs the practice repair and returns to the menu", async () => {
    const { available, screen } = await drive(["1", "q"], bare(signedOut))
    expect(screen).toContain("check.mjs failed: expected 10, got 7")
    expect(screen).toContain("check.mjs passed in a new process: expected 10, got 10")
    expect(screen.split("No model is connected yet.")).toHaveLength(3)
    expect(available).toBeUndefined()
  })

  test("shows a practice repair that failed as a failure", async () => {
    const failure = new Refused({ fault: "bug", code: "practice_recheck_failed", message: "The recheck failed." })
    const { screen } = await drive(["1", "q"], bare(signedOut), { practice: Effect.fail(failure) })
    expect(screen).toContain("The recheck failed.")
    expect(screen).not.toContain("passed in a new process")
  })

  test("uses a saved Codex login only once the person chooses it, for this session", async () => {
    const environment = bare(signedIn)
    const declined = await drive(["q"], environment)
    expect(declined.screen).toContain("1  Use the saved ChatGPT login for this session")
    expect(declined.available).toBeUndefined()

    const chosen = await drive(["1"], environment)
    expect(chosen.available?.environment.SMITHERS_OPENAI_AUTH).toBe("chatgpt")
    expect(chosen.available?.defaultSeat).toBe(Models.delegateModels.sol)
    expect(chosen.screen).toContain("export SMITHERS_OPENAI_AUTH=chatgpt")
    expect(chosen.screen).not.toContain("fixture-access-token")
    expect(environment).toEqual(bare(signedIn))
  })

  test("never offers a login that is not there", async () => {
    const { screen } = await drive(["q"], bare(signedOut))
    expect(screen).not.toContain("saved ChatGPT login for this session")
    expect(screen).toContain("Codex is not installed")
  })

  test("does not start on the opt-in alone when checked again", async () => {
    const { available, screen } = await drive(["2", "q"], { ...bare(signedOut), SMITHERS_OPENAI_AUTH: "chatgpt" })
    expect(screen).toContain("Still no model.")
    expect(available).toBeUndefined()
  })

  test("starts once a check finds a model", async () => {
    const found = Models.detectWithoutClaude({ OPENAI_API_KEY: "fixture-key" })
    let checks = 0
    const { available, unread } = await drive(["2", "2", "unread"], bare(signedOut), {
      detect: (current) => ++checks === 1 ? Models.detect(current, undefined, true) : Effect.succeed(found)
    })
    expect(checks).toBe(2)
    expect(available).toBe(found)
    expect(unread).toEqual(["unread"])
  })

  test.each(["", "0", "9", "yes", "11"])("asks again after %p", async (answer) => {
    const { available, screen } = await drive([answer, "q"], bare(signedOut))
    expect(screen).toContain("Type a number from 1 to 2, or q.")
    expect(available).toBeUndefined()
  })

  test("quits when input ends", async () => {
    expect((await drive([], bare(signedOut))).available).toBeUndefined()
  })
})

describe("what counts as connected", () => {
  test("an opt-in needs a login behind it; a key or another provider does not", () => {
    const chatgpt = { SMITHERS_OPENAI_AUTH: "chatgpt" }
    expect(Models.onlyOptedIn(Models.detectWithoutClaude(chatgpt))).toBe(true)
    expect(Models.onlyOptedIn(Models.detectWithoutClaude({ ...chatgpt, MOONSHOT_API_KEY: "key" }))).toBe(false)
    expect(Models.onlyOptedIn(Models.detectWithoutClaude({ OPENAI_API_KEY: "key" }))).toBe(false)
    // An operator's explicit default is theirs, whatever else is configured.
    expect(Models.onlyOptedIn(Models.detectWithoutClaude({ ...chatgpt, SMITHERS_TUI_SEAT: "custom:chat" }))).toBe(false)
    expect(Models.onlyOptedIn(Models.detectWithoutClaude({}))).toBe(false)
  })
})

test("lines that arrive together are answered in order, then input ends", async () => {
  const input = new PassThrough()
  const terminal = Setup.lines(input, new PassThrough())
  input.end("1\nq\n")
  expect([await terminal.line(), await terminal.line(), await terminal.line()]).toEqual(["1", "q", undefined])
  terminal.close()
})

test.each([
  ["signed out", signedOut, "Codex is not installed; install Codex, then run `codex login --device-auth`"],
  ["signed in", signedIn, "Smithers is not set to use it; set SMITHERS_OPENAI_AUTH=chatgpt"]
])("print mode with an empty home, %s, exits 1 and says what is missing", (_name, codexHome, expected) => {
  const result = spawnSync(
    process.execPath,
    ["--preload", import.meta.resolve("vibelang/bun"), resolve(import.meta.dir, "../src/main.tsx"), "--print", "hi"],
    {
      cwd: scratch,
      encoding: "utf8",
      timeout: 55_000,
      env: { ...bare(codexHome), HOME: scratch, TMPDIR: tmpdir() }
    }
  )
  expect(result.status, result.stderr).toBe(1)
  expect(result.stdout).toBe("")
  expect(result.stderr).toContain("No model is available")
  expect(result.stderr).toContain(expected)
  expect(result.stderr).toContain("smthrs try")
}, 60_000)
