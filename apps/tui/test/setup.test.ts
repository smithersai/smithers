/** Starting with no model: what the menu offers, what it changes, and what print mode says instead. */
import { Refused } from "@smthrs/cli/CliError"
import * as Try from "@smthrs/cli/Try"
import { afterAll, describe, expect, test } from "bun:test"
import { Effect, Redacted } from "effect"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { PassThrough } from "node:stream"
import * as Log from "../src/log.ts"
import * as Models from "../src/models.ts"
import * as Setup from "../src/setup.ts"

const scratch = mkdtempSync(join(tmpdir(), "tui-setup-"))
const previousSessions = process.env.SMITHERS_TUI_SESSION_DIR
process.env.SMITHERS_TUI_SESSION_DIR = join(scratch, "sessions")
afterAll(() => {
  if (previousSessions === undefined) delete process.env.SMITHERS_TUI_SESSION_DIR
  else process.env.SMITHERS_TUI_SESSION_DIR = previousSessions
  rmSync(scratch, { recursive: true, force: true })
})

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

  test.each(
    [
      ["practice_unavailable", "infra", "The practice repair could not run; it needs a writable TMPDIR."],
      ["practice_check_unexpected", "bug", "The practice check did not fail as it should before the repair."],
      ["practice_recheck_failed", "bug", "The practice repair did not pass its recheck."],
      ["a_code_with_no_copy", "bug", "That command could not run."]
    ] as const
  )("shows %s as one sentence and keeps its raw text in the log", async (code, fault, sentence) => {
    const raw = `raw ${code} at check.mjs:3`
    const failure = new Refused({ fault, code, message: raw })
    const { screen } = await drive(["1", "q"], bare(signedOut), { practice: Effect.fail(failure) })
    expect(screen).toContain(`\n${sentence} Details: ${Log.path()}\n`)
    expect(screen).not.toContain(raw)
    expect(screen).not.toContain("passed in a new process")
    expect(readFileSync(Log.path(), "utf8")).toContain(raw)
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
    // A provider key cannot judge, so its workers run on the worker seat instead of being routed.
    expect(available).toEqual({ ...found, unjudged: true })
    expect(available?.environment).toBe(found.environment)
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

  test("Enter opens a model-free session without choosing a provider", async () => {
    const { available, screen, unread } = await drive(["", "1"], bare(signedOut), { browse: true })
    expect(screen).toContain("Press Enter to look around without a model")
    expect(available?.defaultSeat).toBe(Models.unconnected)
    expect(unread).toEqual(["1"])
  })

  test("opens without a model where a person can look around, and offers it nowhere else", async () => {
    const environment = { ...bare(signedOut), SMITHERS_OPENAI_AUTH: "chatgpt" }
    const { available, screen } = await drive(["2"], environment, { browse: true })
    expect(screen).toContain("2  Look around first; connect a model later with /connect")
    // An opt-in with no login behind it lists models that cannot answer, so none of them is kept.
    expect(available).toMatchObject({
      models: [],
      defaultSeat: Models.unconnected,
      workerSeat: Models.unconnected,
      unjudged: true
    })
    expect(Models.delegable(available!.models)).toEqual([])
    expect((await drive(["q"], environment)).screen).not.toContain("Look around")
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
    expect(problem).toBe(`\`codex login\` could not start. Details: ${Log.path()}`)
    expect(readFileSync(Log.path(), "utf8")).toMatch(/"tag":"failure\.sign-in".*ENOENT/)
  })

  test("stops the sign-in when Smithers is told to stop", async () => {
    const { environment, launches } = providers({})
    // A shell can defer its TERM trap until an external sleep exits. Make the
    // foreground child handle the signal itself and announce readiness last.
    const stub = String.raw`
      import { appendFileSync } from "node:fs"
      const record = event => appendFileSync(process.env.HOME + "/launches", event + "\n")
      process.once("SIGTERM", () => {
        record("stopped")
        process.exit(0)
      })
      setTimeout(() => process.exit(1), 8000)
      record("started")
    `
    const login = { executable: process.execPath, args: ["-e", stub], command: "codex login" }
    const controller = new AbortController()
    const running = Effect.runPromise(Setup.runSignIn(login, environment), { signal: controller.signal })
      .then(() => "finished", () => "interrupted")
    const deadline = performance.now() + 5000
    while (launches()[0] !== "started" && performance.now() < deadline) await Bun.sleep(10)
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
    expect(oneTool.screen).toContain(
      "Codex is not installed; install Codex (https://developers.openai.com/codex/cli), then run"
    )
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

/**
 * A person who types `typed` at the hidden prompts, where `cancelled` and
 * `unhidden` stand for those outcomes, and a provider that refuses `refuses`.
 */
const person = (typed: ReadonlyArray<string>, refuses: ReadonlyArray<string> = []) => {
  const input = [...typed]
  const prompts: Array<string> = []
  const checked: Array<readonly [string, string, string]> = []
  const keys: Setup.Keys = {
    read: (prompt) =>
      Effect.sync(() => {
        prompts.push(prompt)
        const line = input.shift()
        return line === undefined || line === "cancelled" || line === "unhidden" ? line : Redacted.make(line)
      }),
    refused: (variable, { url }, key) =>
      Effect.sync(() => {
        checked.push([variable, url, Redacted.value(key)])
        return refuses.includes(Redacted.value(key))
      })
  }
  return { keys, prompts, checked }
}
const openaiKey = "sk-proj-synthetic-openai"
const anthropicKey = "sk-ant-synthetic-anthropic"

describe("typing an API key for one session", () => {
  test.each([
    ["OpenAI", "1", "OPENAI_API_KEY", openaiKey, "https://api.openai.com/v1/models", "openai:"],
    ["Anthropic", "2", "ANTHROPIC_API_KEY", anthropicKey, "https://api.anthropic.com/v1/models", "anthropic:"]
  ])("starts on %s with the key, and shows and copies it nowhere", async (name, choice, variable, key, url, seat) => {
    const environment = bare(signedOut)
    const { checked, keys, prompts } = person([` ${key} `])
    const { available, screen } = await drive([choice], environment, { keys })

    expect(screen).toContain(`${choice}  Use an ${name} API key for this session; billed as API usage`)
    expect(screen).toContain("Start with 1, or 3 if you have no account.")
    expect(prompts[0]).toContain(new URL(url).host)
    expect(prompts[0]).toContain("never saved")
    expect(checked).toEqual([[variable, url, key]])

    expect(available?.defaultSeat).toStartWith(seat)
    expect(available?.workerSeat).toStartWith(seat)
    expect(available?.unjudged).toBe(true)
    expect(available?.environment[variable]).toBe(key)
    expect({ ...available?.environment }).toEqual(environment)
    expect(JSON.stringify(available)).not.toContain(key)
    expect(screen + prompts.join()).not.toContain(key)
    expect(environment).toEqual(bare(signedOut))
    expect(process.env[variable]).not.toBe(key)
  })

  test("asks for no key until one is chosen, and offers none where nobody can type it unseen", async () => {
    const { checked, keys, prompts } = person([openaiKey])
    expect((await drive(["", "q"], bare(signedOut), { keys })).available).toBeUndefined()
    expect(prompts).toEqual([])
    expect(checked).toEqual([])

    const piped = await drive(["q"], bare(signedOut))
    expect(piped.screen).not.toContain("API key for this session")
    expect(piped.screen).toContain("Start with 1; it needs no account.")
  })

  test("a refused key returns to the menu, where the next one works", async () => {
    const { checked, keys } = person(["sk-synthetic-refused", openaiKey], ["sk-synthetic-refused"])
    const { available, screen } = await drive(["1", "1"], bare(signedOut), { keys })
    expect(screen).toContain("api.openai.com refused that key. Check it, then try again.")
    expect(checked).toHaveLength(2)
    expect(available?.environment.OPENAI_API_KEY).toBe(openaiKey)
    expect(screen).not.toContain("sk-synthetic-refused")
  })

  test.each([
    ["1", "cancelled", "No key was used."],
    ["1", "  ", "No key was used."],
    ["1", "unhidden", "This terminal cannot hide what you type. Set OPENAI_API_KEY in your shell"],
    // Another provider's key, a menu answer typed ahead, and a paste that is not a key.
    ["1", anthropicKey, "That is not an OpenAI API key, so it was not sent."],
    ["1", "sk-or-synthetic", "That is not an OpenAI API key, so it was not sent."],
    ["1", "q", "That is not an OpenAI API key, so it was not sent."],
    ["1", "sk-synthetic key", "That is not an OpenAI API key, so it was not sent."],
    ["2", openaiKey, "That is not an Anthropic API key, so it was not sent."]
  ])("choice %s then %p sends nothing and returns to the menu", async (choice, typed, heading) => {
    const { checked, keys } = person([typed])
    const { available, screen } = await drive([choice, "q"], bare(signedOut), { keys })
    expect(screen).toContain(heading)
    expect(checked).toEqual([])
    expect(available).toBeUndefined()
  })

  test("quits when input ends at the key prompt", async () => {
    const { keys } = person([])
    const { available, unread } = await drive(["1", "unread"], bare(signedOut), { keys })
    expect(available).toBeUndefined()
    expect(unread).toEqual(["unread"])
  })

  test.each<[string, NodeJS.ProcessEnv, ReadonlyArray<string>]>([
    ["nothing set", {}, ["OpenAI", "Anthropic"]],
    ["an OpenAI key file", { OPENAI_API_KEY_FILE: "/absent" }, ["Anthropic"]],
    ["an explicit ChatGPT sign-in", { SMITHERS_OPENAI_AUTH: "chatgpt" }, ["Anthropic"]],
    ["an explicit API key mode", { SMITHERS_OPENAI_AUTH: "api-key" }, ["OpenAI", "Anthropic"]],
    ["an account pool", { SMITHERS_ACCOUNT_POOL_URL: "https://pool.test" }, []],
    ["a model proxy", { SMITHERS_MODEL_PROXY_URL: "https://proxy.test" }, []],
    ["an endpoint that would send the key in the clear", {
      SMITHERS_OPENAI_COMPATIBLE_BASE_URL: "http://models.test"
    }, ["Anthropic"]]
  ])("with %s, offers only a key this machine would use", (_name, settings, offered) => {
    const variables = { OpenAI: "OPENAI_API_KEY", Anthropic: "ANTHROPIC_API_KEY" } as const
    expect(
      (["OpenAI", "Anthropic"] as const).filter((name) => Models.keyCheck(variables[name], settings) !== undefined)
    ).toEqual([...offered] as Array<"OpenAI" | "Anthropic">)
  })

  test("a named OpenAI-compatible endpoint is where the key goes, whatever shape it has", async () => {
    const { checked, keys, prompts } = person(["local-synthetic"])
    const environment = { ...bare(signedOut), SMITHERS_OPENAI_COMPATIBLE_BASE_URL: "http://127.0.0.1:9" }
    const { available } = await drive(["1"], environment, { keys })
    expect(checked).toEqual([["OPENAI_API_KEY", "http://127.0.0.1:9/v1/models", "local-synthetic"]])
    expect(prompts[0]).toContain("127.0.0.1:9")
    expect(prompts[0]).not.toContain("platform.openai.com")
    expect(available?.defaultSeat).toStartWith("openai:")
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

test("a read nobody waits for any more leaves its line to the next one", async () => {
  const input = new PassThrough()
  const terminal = Setup.lines(input, new PassThrough())
  const cancelled = terminal.line()
  const next = terminal.line()
  input.end("1\nq\n")
  expect(await next).toBe("1")
  expect(await cancelled).toBe("1")
  expect([await terminal.line(), await terminal.line()]).toEqual(["q", undefined])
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
  [
    "signed out",
    signedOut,
    "Codex is not installed; install Codex (https://developers.openai.com/codex/cli), then run `codex login --device-auth`"
  ],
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
