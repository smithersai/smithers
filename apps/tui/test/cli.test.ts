import { Database } from "bun:sqlite"
import { expect, it } from "bun:test"
import { spawn, spawnSync } from "node:child_process"
import { mkdtempSync, readdirSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { isAbsolute, join, resolve } from "node:path"
import * as Cli from "../src/cli.ts"
import * as Models from "../src/models.ts"

// Reuse the two compiler caches declared by the test target, just like the
// tmux fixtures. Never forward arbitrary parent settings into a replay.
const compilerCaches = () => {
  const caches: Record<string, string> = {}
  for (const key of ["VIBELANG_CACHE_DIR", "NODE_COMPILE_CACHE"]) {
    const path = process.env[key]
    if (path !== undefined && isAbsolute(path)) caches[key] = path
  }
  return caches
}

// Print mode boots the full agent runtime in a separate process.
const printTimeout = 45_000

/** Only the CLI's runtime and replay inputs; all writes stay in the preload's temporary root. */
const childEnv = (fixture?: string, sessions = mkdtempSync(join(tmpdir(), "tui-print-sessions-"))) => ({
  ...compilerCaches(),
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  TMPDIR: process.env.TMPDIR,
  SMITHERS_TUI_SESSION_DIR: sessions,
  ...(fixture === undefined ? {} : { SMITHERS_TUI_REPLAY: resolve(import.meta.dir, `fixtures/${fixture}`) })
})

/** Every session transcript under `root`, relative to it. */
const transcripts = (root: string): ReadonlyArray<string> =>
  readdirSync(root, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".jsonl")).sort()

it("shows help without validating the workspace or starting a model", () => {
  expect(Cli.parse(["--help", "/missing"], "/")).toEqual({ help: true })
  const result = spawnSync("bun", [resolve(import.meta.dir, "../src/main.tsx"), "-h"], {
    encoding: "utf8",
    env: childEnv()
  })
  expect(result.status).toBe(0)
  expect(result.stdout).toContain("Usage: smithers-tui")
  expect(result.stdout).toContain("--approve")
  expect(result.stderr).toBe("")
})

it("refuses invalid options and ignored extra inputs before changing directory", () => {
  for (
    const args of [["--unknown"], ["--model"], ["/", "/tmp"], ["-c", "-r"], ["-p", "hi", "-r"], ["-m", ""], ["-p", " "]]
  ) {
    expect(Cli.parse(args, "/")).toHaveProperty("error")
  }
  expect(Cli.parse(["/missing-tui-directory-1987"], "/")).toEqual({
    error: "Cannot open directory: /missing-tui-directory-1987"
  })
  expect(Cli.parse(["Explain missing-1987.js"], "/")).toEqual({
    error: "Cannot open directory: /Explain missing-1987.js. To ask a question, use --print <prompt>"
  })
  expect(Cli.parse([import.meta.filename], "/")).toEqual({ error: `Not a directory: ${import.meta.filename}` })
  const result = spawnSync("bun", [resolve(import.meta.dir, "../src/main.tsx"), "--unknown"], {
    encoding: "utf8",
    env: childEnv()
  })
  expect(result.status).toBe(1)
  expect(result.stderr).toContain("--help")
  expect(result.stderr).not.toMatch(/\n\s+at /)
})

it("resolves a relative workspace and keeps prompt and model flags", () => {
  expect(Cli.parse(["tmp", "-m", "replay:recording", "-p", "hello", "--budget-tokens", "5000"], "/")).toMatchObject({
    cwd: "/tmp",
    values: { model: "replay:recording", print: "hello", "budget-tokens": "5000" }
  })
})

it("validates the workspace, approvals and budget before reporting a missing terminal", () => {
  const parsed = Cli.parse([], "/")
  if ("help" in parsed || "error" in parsed) throw new Error("Expected a valid workspace")
  const invalid = { SMITHERS_TUI_APPROVE: "invalid", SMITHERS_TUI_BUDGET_TOKENS: "invalid" }
  expect(Cli.configure(parsed, { ...invalid, SMITHERS_BOX: "bad" }, false)).toEqual({
    error: "SMITHERS_BOX needs owner/repo/workspace-id"
  })
  expect(Cli.configure(parsed, invalid, false)).toEqual({ error: "SMITHERS_TUI_APPROVE must be ask, all or deny" })
  expect(Cli.configure(parsed, { ...invalid, SMITHERS_TUI_APPROVE: "ask" }, false)).toEqual({
    error: "SMITHERS_TUI_BUDGET_TOKENS must be a positive whole number, 0, or none"
  })
  expect(Cli.configure(parsed, { SMITHERS_TUI_APPROVE: "ask" }, true)).toMatchObject({ approvals: "deny" })
})

it("requires explicit workspace tools and rejects unknown plugins", () => {
  const launch = (...args: Array<string>) => {
    const parsed = Cli.parse(args, "/")
    if ("help" in parsed || "error" in parsed) throw new Error("Expected a valid workspace")
    return Cli.configure(parsed, {}, true)
  }
  expect(launch("--approve", "all")).toMatchObject({ plugin: undefined, approvals: "deny" })
  expect(launch("--plugin", "workspace")).toMatchObject({ plugin: "workspace", approvals: "ask" })
  expect(launch("--plugin", "workspace", "-p", "ping")).toMatchObject({ approvals: "deny" })
  expect(launch("--plugin", "other")).toEqual({ error: "--plugin must be workspace or supervised" })
})

it("refuses redirected interactive streams while print mode still works", () => {
  const app = resolve(import.meta.dir, "../src/main.tsx")
  const sessions = mkdtempSync(join(tmpdir(), "tui-print-sessions-"))
  const env = childEnv("pong.jsonl", sessions)
  const interactive = spawnSync("bun", [app], { encoding: "utf8", env, timeout: 10_000 })
  expect(interactive.error).toBeUndefined()
  expect(interactive.status).toBe(1)
  expect(interactive.stdout).toBe("")
  expect(interactive.stderr).toBe("Interactive mode requires a terminal. Use --print <prompt>.\n")
  expect(transcripts(sessions)).toEqual([])
  const printed = spawnSync("bun", [app, "--print", "ping"], { encoding: "utf8", env, timeout: printTimeout })
  expect(printed.error).toBeUndefined()
  expect(printed.status, printed.stderr).toBe(0)
  // The conversation and its root worker land in the session directory the child was given, nowhere else.
  const written = transcripts(sessions)
  expect(written).toHaveLength(2)
  const worker = written.find((name) => /\/workers\/[^/]+\.jsonl$/.test(name))
  const [header, prompt] = readFileSync(join(sessions, worker!), "utf8").split("\n")
  expect(JSON.parse(header!)).toMatchObject({ type: "session" })
  expect(JSON.parse(prompt!)).toMatchObject({ type: "user", text: "ping" })
  const journal = readdirSync(sessions, { recursive: true, encoding: "utf8" }).find((p) => p.endsWith("turns.sqlite"))
  expect(journal).toBeDefined()
  const db = new Database(join(sessions, journal!), { readonly: true })
  try {
    expect(db.query("select status from flows_runs").all()).toEqual([{ status: "completed" }])
    expect(db.query("select 1 from flows_attempts limit 1").get()).not.toBeNull()
  } finally {
    db.close()
  }
  expect(printed.stdout.trim()).toBe("pong")
  expect(printed.stderr).toBe("")
  // The test's own bound covers both child bounds under a loaded suite.
}, printTimeout + 15_000)

it("continues a printed conversation from another process, and refuses when there is none", () => {
  const app = resolve(import.meta.dir, "../src/main.tsx")
  const sessions = mkdtempSync(join(tmpdir(), "tui-print-sessions-"))
  const env = childEnv("pong.jsonl", sessions)
  const print = (...args: ReadonlyArray<string>) => {
    const result = spawnSync("bun", [app, ...args], { encoding: "utf8", env, timeout: printTimeout })
    expect(result.error).toBeUndefined()
    return result
  }
  const none = print("-c", "-p", "ping")
  expect(none.status).toBe(1)
  expect(none.stdout).toBe("")
  expect(none.stderr).toBe("No conversation to continue in this directory\n")
  expect(transcripts(sessions)).toEqual([])
  expect(print("-p", "ping").status).toBe(0)
  const again = print("-c", "-p", "ping again")
  expect(again.status, again.stderr).toBe(0)
  expect(again.stdout.trim()).toBe("pong")
  // One conversation holds both turns; each turn has its own worker.
  const written = transcripts(sessions)
  const conversations = written.filter((name) => !name.includes("/workers/"))
  expect(conversations).toHaveLength(1)
  expect(written).toHaveLength(3)
  const records = readFileSync(join(sessions, conversations[0]!), "utf8").trim().split("\n").map((line) =>
    JSON.parse(line)
  )
  expect(records.filter((record) => record.type === "user").map((record) => record.text)).toEqual([
    "ping",
    "ping again"
  ])
}, 3 * printTimeout + 5_000)

it("refuses to continue a printed conversation that is still running", async () => {
  const app = resolve(import.meta.dir, "../src/main.tsx")
  const sessions = mkdtempSync(join(tmpdir(), "tui-print-sessions-"))
  const env = childEnv("pong.jsonl", sessions)
  const canPause = process.platform !== "win32"
  const running = spawn("bun", [app, "-p", "ping"], {
    env: { ...env, SMITHERS_TUI_REPLAY_HOLD_MS: canPause ? "8000" : String(printTimeout + 5_000) }
  })
  const exited = new Promise((settle) => running.once("exit", settle))
  try {
    const deadline = Date.now() + printTimeout
    while (transcripts(sessions).length < 2 && running.exitCode === null && Date.now() < deadline) await Bun.sleep(100)
    expect(transcripts(sessions).length).toBeGreaterThanOrEqual(2)
    // Hold the owner through the entire competing launch on POSIX. A cold
    // second process can otherwise outlast the replay's eight-second delay.
    if (canPause) process.kill(running.pid!, "SIGSTOP")
    try {
      const second = spawnSync("bun", [app, "-c", "-p", "ping again"], { encoding: "utf8", env, timeout: printTimeout })
      expect(second.error).toBeUndefined()
      expect(second.status).toBe(1)
      expect(second.stderr).toContain("open in another Smithers process")
    } finally {
      if (canPause) process.kill(running.pid!, "SIGCONT")
    }
    // The refused run settled nothing: the first still answers, and then it can be continued.
    expect(await exited).toBe(0)
  } finally {
    running.kill()
  }
  const third = spawnSync("bun", [app, "-c", "-p", "ping again"], { encoding: "utf8", env, timeout: printTimeout })
  expect(third.error).toBeUndefined()
  expect(third.status, third.stderr).toBe(0)
}, 4 * printTimeout + 15_000)

it.each([
  { args: [], model: Models.delegateModels.sol.slice("openai:".length) },
  { args: ["-m", "openai:chosen-model"], model: "chosen-model" }
])("asks only the sole provider's model, with no judge, for %j", async ({ args, model }) => {
  const asked: Array<unknown> = []
  const provider = Bun.serve({
    port: 0,
    fetch: async (request) => {
      if (request.method === "POST") asked.push((await request.json() as { readonly model?: unknown }).model)
      return Response.json({ error: { message: "Refused by the fixture", code: "invalid_api_key" } }, { status: 401 })
    }
  })
  try {
    const app = resolve(import.meta.dir, "../src/main.tsx")
    const child = spawn(process.execPath, [app, "--plugin", "supervised", ...args, "-p", "ping"], {
      env: {
        ...childEnv(),
        // No `claude` or `codex` of this machine, whose login could judge.
        PATH: "/usr/bin:/bin",
        OPENAI_API_KEY: "fixture-key",
        SMITHERS_OPENAI_COMPATIBLE_BASE_URL: `http://127.0.0.1:${provider.port}`
      },
      stdio: ["ignore", "ignore", "pipe"],
      timeout: printTimeout
    })
    let stderr = ""
    child.stderr!.on("data", (chunk) => stderr += String(chunk))
    const status = await new Promise((settle) => child.once("close", settle))
    // The refusal ends the turn; before that, the request had to reach the model unrouted.
    expect(status, stderr).toBe(1)
    expect([...new Set(asked)], stderr).toEqual([model])
  } finally {
    provider.stop(true)
  }
}, printTimeout + 5_000)

it("print mode delegates, waits for its children and prints their aggregate", () => {
  const app = resolve(import.meta.dir, "../src/main.tsx")
  // Every worker replays the same cell: delegate a part and wait for it, until depth four is refused.
  const env = childEnv("fan-out.jsonl")
  const printed = spawnSync("bun", [app, "--plugin", "supervised", "--print", "Review the range"], {
    encoding: "utf8",
    env,
    timeout: printTimeout
  })
  expect(printed.error).toBeUndefined()
  expect(printed.status, printed.stderr).toBe(0)
  expect(printed.stdout.split("\n")[0]).toBe("parent of parent of parent of leaf")
  expect(printed.stdout).toContain("AgentDepthExceeded (depth_exceeded)")
  expect(printed.stdout).not.toContain("Unknown flow")
}, printTimeout + 5_000)

it.each([
  { args: ["--help"], status: 0, message: "Usage: smithers-tui" },
  { args: ["--unknown"], status: 1, message: "Run smithers-tui --help" },
  { args: [], status: 1, message: "Interactive mode requires a terminal. Use --print <prompt>." }
])("handles $args before loading the agent runtime", ({ args, status, message }) => {
  const app = resolve(import.meta.dir, "../src/main.tsx")
  const probe = `Bun.plugin({
    name: "refuse-runtime",
    setup(build) {
      build.onLoad({ filter: /\\/src\\/run\\.tsx$/ }, () => { throw new Error("agent runtime loaded") })
    }
  })
  process.argv = ${JSON.stringify(["bun", app, ...args])}
  await import(${JSON.stringify(app)})`
  const result = spawnSync("bun", ["-e", probe], { encoding: "utf8", env: childEnv() })
  expect(result.status, result.stderr).toBe(status)
  expect(result.stderr).not.toContain("agent runtime loaded")
  expect(status === 0 ? result.stdout : result.stderr).toContain(message)
})

it.each([{ args: ["--help"] }, { args: ["--print", "ping"] }])(
  "does not load terminal libraries or interactive flow controls for %j",
  ({ args }) => {
    const app = resolve(import.meta.dir, "../src/main.tsx")
    const probe = `Bun.plugin({
        name: "refuse-terminal",
        setup(build) {
          build.onLoad({ filter: /\\/@opentui\\// }, () => { throw new Error("terminal library must not load") })
          build.onLoad({ filter: /\\/src\\/flow-control\\.ts$/ }, () => { throw new Error("interactive flow controls loaded") })
        }
      })
      process.argv = ${JSON.stringify(["bun", app, ...args])}
      await import(${JSON.stringify(app)})`
    const result = spawnSync("bun", ["-e", probe], {
      encoding: "utf8",
      timeout: 10_000,
      env: childEnv("pong.jsonl")
    })
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain(args[0] === "--help" ? "Usage: smithers-tui" : "pong")
    expect(result.stderr).toBe("")
  },
  12_000
)

it("refuses an invalid budget before starting a model", () => {
  const app = resolve(import.meta.dir, "../src/main.tsx")
  const result = spawnSync("bun", [app, "--budget-tokens", "ten", "--print", "ping"], {
    encoding: "utf8",
    env: childEnv("pong.jsonl"),
    timeout: 10_000
  })
  expect(result.status).toBe(1)
  expect(result.stderr).toBe("--budget-tokens must be a positive whole number, 0, or none\n")
})

it("refuses an invalid daily cap before starting a model", () => {
  const app = resolve(import.meta.dir, "../src/main.tsx")
  const result = spawnSync("bun", [app, "--budget-daily-tokens", "ten", "--print", "ping"], {
    encoding: "utf8",
    env: childEnv("pong.jsonl"),
    timeout: 10_000
  })
  expect(result.status).toBe(1)
  expect(result.stderr).toBe("--budget-daily-tokens must be a positive whole number, 0, or none\n")
})

it("disables both caps with 0 or none and still answers", () => {
  const app = resolve(import.meta.dir, "../src/main.tsx")
  const result = spawnSync("bun", [app, "--budget-tokens", "none", "--budget-daily-tokens", "0", "--print", "ping"], {
    encoding: "utf8",
    env: childEnv("pong.jsonl"),
    timeout: 10_000
  })
  expect(result.error).toBeUndefined()
  expect(result.status, result.stderr).toBe(0)
  expect(result.stdout.trim()).toBe("pong")
  expect(result.stderr).toBe("")
  // Keep the real child deadline. Bun's 5s default otherwise races the 10s child on busy runners.
}, 12_000)

it("takes a Smithers Cloud workspace for worker tools and refuses a malformed one", () => {
  expect(Cli.parse(["--box", "acme/app/ws_01"], "/")).toMatchObject({ values: { box: "acme/app/ws_01" } })
  expect(Cli.parse(["--box", "acme/app"], "/")).toEqual({ error: "--box needs owner/repo/workspace-id" })
  expect(Cli.parse(["--box", "acme/app/ws;rm"], "/")).toEqual({ error: "--box needs owner/repo/workspace-id" })
})

it("refuses the retired provider-specific remote option", () => {
  expect(Cli.parse(["--harness", "acme/app/ws_02"], "/")).toEqual({ error: "Unknown option --harness" })
})
