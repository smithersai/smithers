/** Starting with no model: what the menu offers, what it changes, and what print mode says instead. */
import { Refused } from "@smthrs/cli/CliError"
import * as Try from "@smthrs/cli/Try"
import { afterAll, describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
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

/** Stand-in provider CLIs, alone on `PATH`. Each records its launches beside the login it saves. */
const providers = (stubs: { readonly codex?: string; readonly claude?: string }) => {
  const root = mkdtempSync(join(scratch, "providers-"))
  for (const [tool, body] of Object.entries(stubs)) {
    writeFileSync(join(root, tool), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  }
  const launches = join(root, "launches")
  return {
    environment: { PATH: root, HOME: root, CODEX_HOME: root } as NodeJS.ProcessEnv,
    launches: () => existsSync(launches) ? readFileSync(launches, "utf8").trim().split("\n") : []
  }
}
const recordCodex = `printf '%s\\n' "codex $* key=\${OPENAI_API_KEY-none}" >> "$CODEX_HOME/launches"`
const saveCodex = `printf '%s' '{"tokens":{"access_token":"fixture-access-token"}}' > "$CODEX_HOME/auth.json"`
const codexStub = `${recordCodex}\n${saveCodex}`
const claudeStub = `case "$*" in
  "auth status")
    [ -f "$HOME/signed-in" ] || { echo '{"loggedIn":false,"authMethod":"none"}'; exit 1; }
    echo '{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"max"}' ;;
  "auth login")
    echo "claude $*" >> "$HOME/launches"
    : > "$HOME/signed-in" ;;
  *) exit 64 ;;
esac`
const here = { signIn: Setup.runSignIn }

describe("signing in from the menu", () => {
  test("signs in to ChatGPT, opts in for this session, and gives Codex no API key", async () => {
    const { environment, launches } = providers({ codex: codexStub })
    const keyed = { ...environment, OPENAI_API_KEY: "fixture-key" }
    const { available, screen } = await drive(["1"], keyed, here)
    expect(screen).toContain("1  Sign in to ChatGPT and use it for this session (codex login)")
    expect(launches()).toEqual(["codex login key=none"])
    expect(available?.environment.SMITHERS_OPENAI_AUTH).toBe("chatgpt")
    expect(available?.models.map((model) => model.provider)).toEqual(["Codex subscription"])
    expect(screen).toContain("export SMITHERS_OPENAI_AUTH=chatgpt")
    expect(screen).not.toContain("fixture-key")
    expect(screen).not.toContain("fixture-access-token")
    expect(keyed).toEqual({ ...environment, OPENAI_API_KEY: "fixture-key" })
  })

  test("signs in to Claude and finds the new login at once", async () => {
    const { environment, launches } = providers({ claude: claudeStub })
    const { available, screen } = await drive(["1"], environment, here)
    expect(screen).toContain("1  Sign in to Claude (claude auth login)")
    expect(launches()).toEqual(["claude auth login"])
    expect(available?.defaultSeat).toStartWith("claude-code:")
    expect(available?.environment.SMITHERS_OPENAI_AUTH).toBeUndefined()
    expect(screen).not.toContain("export SMITHERS_OPENAI_AUTH")
  })

  test("runs no sign-in until one is chosen", async () => {
    const { environment, launches } = providers({ codex: codexStub, claude: claudeStub })
    const { available, screen } = await drive(["", "3", "4", "q"], environment, here)
    expect(screen).toContain("2  Sign in to Claude")
    expect(screen).toContain("Still no model.")
    expect(available).toBeUndefined()
    expect(launches()).toEqual([])
  })

  test("a failed sign-in returns to the menu, where it can be retried", async () => {
    const { environment, launches } = providers({
      codex: `[ -f "$CODEX_HOME/launches" ] || { ${recordCodex}; exit 3; }\n${codexStub}`
    })
    const failed = await drive(["1", "q"], environment, here)
    expect(failed.available).toBeUndefined()
    expect(failed.screen).toContain("`codex login` exited with status 3.")
    expect(failed.screen).not.toContain("export SMITHERS_OPENAI_AUTH")

    const retried = await drive(["1"], environment, here)
    expect(retried.available?.defaultSeat).toBe(Models.delegateModels.sol)
    expect(launches()).toHaveLength(2)
  })

  test.each([
    ["interrupted", "kill -INT $$", "Sign-in cancelled."],
    ["cancelled by its own Ctrl+C handling", "exit 130", "Sign-in cancelled."],
    ["stopped", "kill -TERM $$", "`codex login` was stopped by SIGTERM."],
    ["finished without a login", "exit 0", "`codex login` finished, but Smithers found no subscription login."]
  ])("says when a sign-in was %s", async (_name, body, heading) => {
    const { available, screen } = await drive(["1", "q"], providers({ codex: body }).environment, here)
    expect(screen).toContain(heading)
    expect(available).toBeUndefined()
  })

  test("says when a sign-in cannot start", async () => {
    const problem = await Effect.runPromise(
      Setup.runSignIn({ executable: join(scratch, "absent"), args: ["login"], command: "codex login" }, {})
    )
    expect(problem).toStartWith("`codex login` could not start: ")
  })

  test("stops the sign-in when Smithers is told to stop", async () => {
    const { environment, launches } = providers({
      codex: `trap 'echo stopped >> "$HOME/launches"; exit 0' TERM
echo started >> "$HOME/launches"
while :; do /bin/sleep 0.05; done`
    })
    const login = { executable: join(environment.PATH!, "codex"), args: ["login"], command: "codex login" }
    const controller = new AbortController()
    const running = Effect.runPromise(Setup.runSignIn(login, environment), { signal: controller.signal })
      .then(() => "finished", () => "interrupted")
    while (launches().length === 0) await Bun.sleep(10)
    controller.abort()
    expect(await running).toBe("interrupted")
    expect(launches()).toEqual(["started", "stopped"])
  }, 10_000)

  test("uses the device code over SSH, where a browser cannot reach this machine", async () => {
    const { environment } = providers({ codex: codexStub })
    const { screen } = await drive(["q"], { ...environment, SSH_CONNECTION: "192.0.2.1 50000 192.0.2.2 22" }, here)
    expect(screen).toContain("(codex login --device-auth)")
  })

  test("offers only what this terminal and this machine can run", async () => {
    const { environment } = providers({ claude: claudeStub })
    const piped = await drive(["q"], environment)
    expect(piped.screen).toContain("1  Watch a practice repair")
    expect(piped.screen).toContain("run `claude auth login`")

    const oneTool = await drive(["q"], environment, here)
    expect(oneTool.screen).toContain("Codex is not installed; install Codex")
    expect(oneTool.screen).not.toContain("Sign in to ChatGPT")

    // The key wins over a subscription, so signing in would change nothing.
    const key = join(environment.HOME!, "key")
    writeFileSync(key, "fixture-key", { mode: 0o600 })
    const keyed = await drive(["q"], { ...environment, ANTHROPIC_API_KEY_FILE: key }, here)
    expect(keyed.screen).toContain("$ANTHROPIC_API_KEY_FILE is set")
    expect(keyed.screen).not.toContain("Sign in to Claude")
    expect(keyed.screen).not.toContain("fixture-key")
  })
})

describe("what counts as connected", () => {
  test("an exported opt-in with no login behind it is not the default over Claude, nor swapped for a key", async () => {
    const { environment } = providers({ claude: claudeStub })
    const exported = { ...environment, SMITHERS_OPENAI_AUTH: "chatgpt", OPENAI_API_KEY: "fixture-key" }
    const { available } = await drive(["1"], exported, here)
    expect(available?.defaultSeat).toStartWith("claude-code:")
    expect(available?.workerSeat).toStartWith("claude-code:")
    expect(available?.models.some((model) => model.seat.startsWith("openai:"))).toBe(false)
    expect(available?.environment.SMITHERS_OPENAI_AUTH).toBe("chatgpt")
  })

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

test("a paused terminal reads nothing until it is resumed", async () => {
  const input = new PassThrough()
  const terminal = Setup.lines(input, new PassThrough())
  input.write("1\n")
  expect(await terminal.line()).toBe("1")
  terminal.pause()
  input.write("q\n")
  await Bun.sleep(20)
  expect(input.readableLength).toBe(2)
  terminal.resume()
  expect(await terminal.line()).toBe("q")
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
