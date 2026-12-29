/** What `smthrs` with no command starts, through the entry both the published and the source CLI run. */
import { EventEmitter } from "node:events"
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { type Host, main } from "../src/cli/Entry.ts"

const roots: Array<string> = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

interface Terminals {
  readonly stdin?: boolean | undefined
  readonly stdout?: boolean | undefined
  readonly stderr?: boolean | undefined
}

/** Runs `argv` where a stand-in TUI records its arguments and exits 7. Every stream is a terminal unless said. */
const run = async (argv: ReadonlyArray<string>, env: Host["env"] = {}, terminals: Terminals = {}) => {
  const root = mkdtempSync(join(tmpdir(), "smthrs-session-"))
  roots.push(root)
  const receipt = join(root, "receipt")
  const executable = join(root, "tui")
  writeFileSync(executable, `#!/bin/sh\nprintf '%s\\n' "$*" > '${receipt}'\nexit 7\n`)
  chmodSync(executable, 0o755)
  const signals = new EventEmitter()
  const codes: Array<number> = []
  let output = ""
  const terminal = (isTTY: boolean) => ({
    isTTY,
    columns: 80,
    write: (text: string) => {
      output += text
    }
  })
  await main({
    argv,
    env: { HOME: root, TERM: "xterm-256color", SMITHERS_TUI_BIN: executable, ...env },
    stdin: { isTTY: terminals.stdin ?? true },
    stdout: terminal(terminals.stdout ?? true),
    stderr: terminal(terminals.stderr ?? true),
    on: (signal, listener) => {
      signals.on(signal, listener)
    },
    removeListener: (signal, listener) => {
      signals.removeListener(signal, listener)
    },
    setExitCode: (code) => {
      codes.push(code)
    }
  })
  const launched = existsSync(receipt) ? readFileSync(receipt, "utf8").trim() : undefined
  return { launched, output, code: codes.at(-1) }
}

describe("smthrs with no command", { timeout: 90_000 }, () => {
  it.each(
    [
      [[], "--approve ask"],
      [["-c"], "--continue --approve ask"],
      [["--continue"], "--continue --approve ask"],
      [["-r"], "--resume --approve ask"],
      [["--resume"], "--resume --approve ask"]
    ] as const
  )("starts a coding session for a person at a terminal: %j", async (argv, launched) => {
    // `all` is a `smthrs tui` preset; the shortcut asks, as `smthrs code` does.
    const result = await run(argv, { SMITHERS_TUI_APPROVE: "all" })
    expect(result.launched, result.output).toBe(launched)
    expect(result.code).toBe(7)
  })

  it("keeps a configured denial", async () => {
    expect((await run([], { SMITHERS_TUI_APPROVE: "deny" })).launched).toBe("--approve deny")
  })

  it("starts for a person who says so inside a harness", async () => {
    expect((await run([], { CLAUDECODE: "1", SMITHERS_AUDIENCE: "human" })).launched).toBe("--approve ask")
  })

  it.each<[string, Host["env"], Terminals]>([
    ["stdin is a pipe", {}, { stdin: false }],
    ["stdout is a pipe", {}, { stdout: false }],
    ["stderr is a pipe", {}, { stderr: false }],
    ["CI runs it", { CI: "true" }, {}],
    ["CI runs it for a person", { CI: "true", SMITHERS_AUDIENCE: "human" }, {}],
    ["an agent harness runs it", { CLAUDECODE: "1" }, {}],
    ["the audience is an agent", { SMITHERS_AUDIENCE: "agent" }, {}],
    ["a delegate runs it", { SMITHERS_DELEGATE_ACT: "agent" }, {}],
    ["the terminal cannot draw", { TERM: "dumb" }, {}]
  ])("prints help when %s", async (_name, env, terminals) => {
    const result = await run([], env, terminals)
    expect(result.launched).toBeUndefined()
    expect(result.output).toContain("smthrs")
    expect(result.code).toBe(0)
  })

  it.each([
    [["--help"]],
    [["-h"]],
    [["--json"]],
    [["--audience", "human"]],
    [["code", "--help"]],
    [["tui", "--help"]]
  ])("leaves %j to the command tree", async (argv) => {
    expect((await run(argv)).launched).toBeUndefined()
  })

  it.each(
    [
      [["--plugin", "workspace"], "--plugin workspace --approve ask"],
      [["--plugin=workspace", "-c"], "--continue --plugin workspace --approve ask"],
      [["-m", "openai:chosen"], "--model openai:chosen --approve ask"],
      [
        ["-p", "Explain math.js", "-m", "openai:chosen"],
        "--model openai:chosen --print Explain math.js --approve deny"
      ],
      [["--model=openai:chosen", "--print", "ping"], "--model openai:chosen --print ping --approve deny"],
      [["--plugin", "workspace", "-p", "Fix it"], "--print Fix it --plugin workspace --approve deny"],
      [["-c", "-p", "status"], "--continue --print status --approve deny"],
      [["--print=--approve=all", "--plugin", "workspace"], "--print=--approve=all --plugin workspace --approve deny"]
    ] as const
  )("passes session flags to `smthrs code`: %j", async (argv, launched) => {
    const result = await run(argv, { SMITHERS_TUI_APPROVE: "all" })
    expect(result.launched, result.output).toBe(launched)
    expect(result.code).toBe(7)
  })

  it.each(
    [
      [["Explain math.js"], "To ask Smithers, run: smthrs --print \"<prompt>\""],
      [["Explain math.js", "--plugin", "workspace"], "smthrs --print \"<prompt>\" --plugin=workspace"],
      [["-p", "Explain", "math.js"], "Quote the whole prompt"],
      [["-p", "--approve=all", "ping"], undefined],
      [["-p", "--model=openai:chosen", "--plugin", "workspace"], "--print needs a prompt"],
      [["-p", "ping", "-m"], "--model needs a value"],
      [["-p", "ping", "--print=again"], "Use --print once"],
      [["-p", "ping", "--plugin", "workspce"], "workspace"],
      [["-p", "ping", "--unfamiliar"], undefined]
    ] as const
  )("starts nothing for %j", async (argv, message) => {
    const result = await run(argv)
    expect(result.launched).toBeUndefined()
    if (message === undefined) return
    expect(result.output).toContain(message)
    expect(result.output).not.toContain("Jev")
    expect(result.output).not.toContain("Explain math.js")
    expect(result.code).toBe(1)
  })

  it("leaves an explicit `smthrs tui` its own approval default", async () => {
    expect((await run(["tui"])).launched).toBe("")
    expect((await run(["tui", "-c"])).launched).toBe("--continue")
  })
})
