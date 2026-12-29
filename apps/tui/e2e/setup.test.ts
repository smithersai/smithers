/**
 * The first session in a real terminal: the menu on a machine with no model, a
 * sign-in on the same terminal, leaving, and `smthrs` from a first edit to `-c`.
 */
import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import * as Approvals from "../src/approvals.ts"
import { bunCommand, drawn, key } from "./tmux.ts"
import { app, idle, installTerminalHooks, openTerminal, replayCells, repository } from "./tui-fixture.ts"

installTerminalHooks()

const login = JSON.stringify({ tokens: { access_token: "fixture-access-token" } })

/**
 * An empty home, no Claude on PATH and no key. `saved` saves a Codex login;
 * `codex` is a stand-in Codex's script; `files` fills the project; `modes`
 * prints the terminal's modes once Smithers ends, and keeps its exit code.
 * Everything the terminal is sent is also written to `output` under `root`.
 */
const bare = async ({ codex, env = {}, files = {}, modes = false, saved = false, supervised = false }: {
  readonly codex?: string
  readonly env?: Readonly<Record<string, string>>
  readonly files?: Readonly<Record<string, string>>
  readonly modes?: boolean
  readonly saved?: boolean
  readonly supervised?: boolean
} = {}) => {
  const root = mkdtempSync(join(tmpdir(), "tui-setup-"))
  const [home, project, scratch, tools] = ["home", "project", "scratch", "tools"].map((name) => join(root, name))
  for (const directory of [home!, project!, scratch!, tools!]) mkdirSync(directory)
  mkdirSync(join(home!, ".codex"))
  if (saved) writeFileSync(join(home!, ".codex", "auth.json"), login)
  if (codex !== undefined) writeFileSync(join(tools!, "codex"), `#!/bin/sh\n${codex}\n`, { mode: 0o755 })
  for (const [name, text] of Object.entries(files)) writeFileSync(join(project!, name), text)
  const smithers = `${bunCommand} ${join(app, "src", "main.tsx")} ${project}` +
    (supervised ? " --plugin supervised --approve all" : "")
  const wrapper = join(root, "run")
  // The shell outlives the signals the terminal sends both of them; its child gets their defaults back.
  writeFileSync(wrapper, `trap : INT QUIT TERM\n${smithers}\ncode=$?\nstty -a\nexit $code\n`)
  const tui = await openTerminal({
    cwd: project!,
    command: modes ? `/bin/sh ${wrapper}` : smithers,
    captureOutput: join(root, "output"),
    env: {
      PATH: `${tools}:/usr/bin:/bin`,
      HOME: home!,
      CODEX_HOME: join(home!, ".codex"),
      TMPDIR: scratch!,
      SMITHERS_TUI_SESSION_DIR: join(root, "sessions"),
      ...env
    }
  })
  await tui.until((screen) => screen.includes("No model is connected yet.") && screen.includes("> "), 30_000, "menu")
  return { tui, root, project: project!, scratch: scratch! }
}

test("a machine with no model runs the practice repair, returns to the menu and quits cleanly", async () => {
  const { project, scratch, tui } = await bare()
  expect(tui.screen()).toContain("Press Enter to look around without a model")
  await tui.type("3")
  await tui.press(key.enter)
  await tui.until((screen) => screen.includes("check.mjs passed in a new process"), 30_000, "practice repair")
  await tui.type("q")
  await tui.press(key.enter)
  expect(await tui.waitForExit()).toEqual({ code: 0 })
  expect(readdirSync(project)).toEqual([])
  expect(readdirSync(scratch).filter((name) => name.startsWith("smthrs-try-"))).toEqual([])
}, 90_000)

test("a file in a plain folder can be mentioned before sign-in", async () => {
  const { tui } = await bare({ files: { "math.js": "export const add = (a, b) => a - b" } })
  await tui.press(key.enter)
  await tui.until((screen) => drawn(screen) && screen.includes("no model · /connect"), 45_000, "chat")
  await tui.type("@m")
  await tui.until((screen) => screen.includes("math.js"), 15_000, "file suggestion")
  await tui.press(key.tab)
  await tui.until((screen) => screen.includes("@math.js"), 15_000, "inserted mention")
  await tui.press(key.ctrlC)
  await tui.until((screen) => !screen.includes("@math.js"), 15_000, "empty composer")
  await tui.type("/exit")
  await tui.press(key.enter)
  expect(await tui.waitForExit(15_000)).toEqual({ code: 0 })
}, 120_000)

test("a person looks around without a model, then connects one and keeps the conversation", async () => {
  const { tui } = await bare({ saved: true })
  await tui.press(key.enter)
  await tui.until((screen) => drawn(screen) && screen.includes("no model · /connect"), 45_000, "chat with no model")
  expect(tui.screen()).toContain("Sandbox: the model can't read files or run commands")
  expect(tui.screen()).toContain("smthrs code --plugin workspace")
  await tui.type("/model")
  await tui.press(key.enter)
  await tui.until((screen) => screen.includes("No model connected. Press esc, then type /login."), 15_000, "guidance")
  await tui.press(key.escape)
  await tui.until((screen) => !screen.includes("Select model"), 15_000, "closed picker")

  // A shell command needs no model. A message does, so it stays to be sent later.
  await tui.type("!echo looked-$((40 + 2))")
  await tui.press(key.enter)
  await tui.until((screen) => screen.includes("looked-42") && idle(screen), 15_000, "shell output")
  await tui.type("hello there")
  await tui.press(key.enter)
  await tui.until(
    (screen) => screen.includes("Your message is still a draft.") && screen.includes("> "),
    30_000,
    "setup"
  )
  // The setup prompt must not echo the message or send it as part of connecting.
  expect(tui.screen()).not.toContain("hello there")
  await tui.type("1")
  await tui.press(key.enter)
  await tui.until(
    (screen) => drawn(screen) && screen.includes("looked-42") && !screen.includes("no model"),
    45_000,
    "the same conversation with a model"
  )
  await tui.until((screen) => screen.includes("hello there") && idle(screen), 15_000, "unsent draft")
  await tui.type(" after connecting")
  await tui.until((screen) => screen.includes("hello there after connecting"), 15_000, "still editable")
  await tui.press(key.ctrlC)
  await tui.until((screen) => !screen.includes("hello there"), 15_000, "empty composer")
  await tui.type("/exit")
  await tui.press(key.enter)
  expect(await tui.waitForExit(15_000)).toEqual({ code: 0 })
}, 180_000)

test("leaving for the menu and quitting there ends the command", async () => {
  const { project, tui } = await bare()
  await tui.type("4")
  await tui.press(key.enter)
  await tui.until(drawn, 45_000, "chat with no model")
  await tui.type("/connect")
  await tui.press(key.enter)
  await tui.until((screen) => screen.includes("No model is connected yet.") && screen.includes("> "), 30_000, "menu")
  await tui.type("q")
  await tui.press(key.enter)
  expect(await tui.waitForExit()).toEqual({ code: 0 })
  expect(readdirSync(project)).toEqual([])
}, 120_000)

test("choosing the saved login opens the chat, which takes the keyboard", async () => {
  const { tui } = await bare({ saved: true })
  await tui.type("1")
  await tui.press(key.enter)
  await tui.until(drawn, 45_000, "chat")
  await tui.type("hello there")
  await tui.until((screen) => screen.includes("hello there"), 15_000, "draft")
}, 120_000)

test("a sign-in takes the keyboard on this terminal, then the chat does", async () => {
  const { tui } = await bare({
    codex: `[ "$*" = login ] || exit 64
printf 'Paste the code: '
read -r code
[ "$code" = "a pasted code" ] || exit 4
printf '%s' '${login}' > "$CODEX_HOME/auth.json"`
  })
  await tui.type("1")
  await tui.press(key.enter)
  await tui.until((screen) => screen.includes("Paste the code: "), 15_000, "provider prompt")
  await tui.type("a pasted code")
  await tui.press(key.enter)
  await tui.until(drawn, 45_000, "chat")
  await tui.type("hello there")
  await tui.until((screen) => screen.includes("hello there"), 15_000, "draft")
}, 120_000)

test("Ctrl+C cancels only the sign-in, and the menu answers again", async () => {
  const { tui } = await bare({ codex: "printf 'Waiting for the browser'\nread -r code" })
  await tui.type("1")
  await tui.press(key.enter)
  await tui.until((screen) => screen.includes("Waiting for the browser"), 15_000, "provider prompt")
  await tui.press(key.ctrlC)
  await tui.until((screen) => screen.includes("Sign-in cancelled."), 15_000, "menu")
  await tui.type("q")
  await tui.press(key.enter)
  expect(await tui.waitForExit()).toEqual({ code: 0 })
}, 90_000)

test("a sign-in that dies with the terminal in raw mode leaves a menu that echoes and interrupts", async () => {
  const { tui } = await bare({ codex: "stty raw -echo\nexit 3" })
  await tui.type("1")
  await tui.press(key.enter)
  await tui.until((screen) => screen.includes("exited with status 3."), 15_000, "menu")
  await tui.type("9")
  await tui.until((screen) => screen.includes("> 9"), 5_000, "echo")
  await tui.press(key.ctrlC)
  expect(await tui.waitForExit()).toEqual({ code: 130 })
}, 90_000)

test("Ctrl+C leaves the menu as an interrupt and Ctrl+D as a quit", async () => {
  const [interrupted, ended] = await Promise.all([bare(), bare()])
  await interrupted.tui.press(key.ctrlC)
  expect(await interrupted.tui.waitForExit()).toEqual({ code: 130 })
  await ended.tui.press(key.ctrlD)
  expect(await ended.tui.waitForExit()).toEqual({ code: 0 })
}, 90_000)

const refusedKey = "sk-synthetic-refused-0001"
const sessionKey = "sk-synthetic-accepted-0002"

const cell = (code: string) => `\`\`\`cell\n${code}\n\`\`\``
const coordinates = (body: string) => body.includes("You are the fast conversational coordinator")

/** Its coordinator delegates one fix, and its worker makes it. */
const fixing = () => {
  const turns = { coordinator: 0, worker: 0 }
  return (body: string): string => {
    if (body.includes("Summarize this background agent task")) return "Fix the addition function"
    if (coordinates(body)) {
      return cell(
        turns.coordinator++ === 0
          ? `await ctx.call("agent.delegate", { id: "add", title: "Fix add", prompt: "Fix the addition function." }); ctx.done("")`
          : `ctx.done("")`
      )
    }
    return cell(
      turns.worker++ === 0
        ? `const result = await ctx.call("edit", { path: "math.js", oldString: "a - b", newString: "a + b" }); if (result.ok !== false) ctx.done("Fixed math.js.")`
        : `ctx.done("Fixed math.js.")`
    )
  }
}

/** An OpenAI-compatible provider on this machine that accepts only `sessionKey` and says what `answerTo` does. */
const localProvider = (answerTo: (body: string) => string) => {
  const seen: Array<{ readonly path: string; readonly key: string | null }> = []
  const chunk = (delta: object, finish: string | null) =>
    `data: ${
      JSON.stringify({
        id: "c",
        object: "chat.completion.chunk",
        created: 0,
        model: "m",
        choices: [{ index: 0, delta, finish_reason: finish }],
        // The default budget meters what the provider reports.
        ...(finish === null ? {} : { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })
      })
    }\n\n`
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (request) => {
      const path = new URL(request.url).pathname
      const key = request.headers.get("authorization")
      seen.push({ path, key })
      if (key !== `Bearer ${sessionKey}`) return Response.json({ error: { message: "Bad key" } }, { status: 401 })
      if (path === "/v1/models") return Response.json({ object: "list", data: [] })
      const content = answerTo(await request.text())
      return new Response(`${chunk({ role: "assistant", content }, null)}${chunk({}, "stop")}data: [DONE]\n\n`, {
        headers: { "content-type": "text/event-stream" }
      })
    }
  })
  return { seen, server, env: { SMITHERS_OPENAI_COMPATIBLE_BASE_URL: `http://127.0.0.1:${server.port}` } }
}

/** The files under `root` whose bytes include `text`. */
const filesWith = (root: string, text: string): ReadonlyArray<string> =>
  readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((file) => readFileSync(file).includes(text))

const keyPrompt = (screen: string) => /OpenAI API key:\s*$/.test(screen)

test("an API key typed at the menu starts a first edit on the same terminal, and nothing else gets it", async () => {
  const { env, seen, server } = localProvider(fixing())
  try {
    const { project, root, tui } = await bare({
      env,
      supervised: true,
      files: { "math.js": "export const add = (a, b) => a - b\n" }
    })
    await tui.type("1")
    await tui.press(key.enter)
    await tui.until(keyPrompt, 15_000, "key prompt")
    await tui.type(refusedKey)
    expect(tui.screen()).not.toContain("sk-synthetic")
    await tui.press(key.enter)
    await tui.until((screen) => screen.includes("refused that key."), 15_000, "refusal")

    await tui.type("1")
    await tui.press(key.enter)
    await tui.until(keyPrompt, 15_000, "second key prompt")
    await tui.type(sessionKey)
    await tui.press(key.enter)
    await tui.until(drawn, 45_000, "chat")

    await tui.type("Fix the addition function.")
    await tui.press(key.enter)
    await tui.until((screen) => screen.includes("Fixed math.js.") && idle(screen), 60_000, "worker answer")
    expect(readFileSync(join(project, "math.js"), "utf8")).toContain("a + b")

    await tui.type("!echo typed:${OPENAI_API_KEY-none}")
    await tui.press(key.enter)
    await tui.until((screen) => screen.includes("typed:none"), 15_000, "shell without the key")
    await tui.until(idle, 15_000, "idle chat")
    await tui.type("/exit")
    await tui.press(key.enter)
    expect(await tui.waitForExit(15_000)).toEqual({ code: 0 })

    expect(seen.filter(({ path }) => path === "/v1/models").map((request) => request.key)).toEqual([
      `Bearer ${refusedKey}`,
      `Bearer ${sessionKey}`
    ])
    const calls = seen.filter(({ path }) => path === "/v1/chat/completions")
    expect(calls.length).toBeGreaterThanOrEqual(2)
    expect(calls.every((request) => request.key === `Bearer ${sessionKey}`)).toBe(true)
    // The home, project, sessions, engine stores and everything the terminal showed.
    expect(filesWith(root, "Fixed math.js.").length).toBeGreaterThan(0)
    expect(filesWith(root, refusedKey)).toEqual([])
    expect(filesWith(root, sessionKey)).toEqual([])
  } finally {
    await server.stop(true)
  }
}, 240_000)

test("a key typed at the menu also runs the flow saved from that chat, on the same terminal", async () => {
  const { env, seen, server } = localProvider((body) =>
    cell(
      coordinates(body)
        ? `ctx.done("math.js exports add.")`
        : body.includes("Say what [args] exports.") && body.includes("## args\\n\\nother.js")
        ? `ctx.done("other.js exports sub.")`
        : `ctx.done("Unexpected request.")`
    )
  )
  try {
    const { project, root, tui } = await bare({
      env,
      supervised: true,
      files: { "math.js": "export const add = (a, b) => a + b\n", "other.js": "export const sub = (a, b) => a - b\n" }
    })
    await tui.type("1")
    await tui.press(key.enter)
    await tui.until(keyPrompt, 15_000, "key prompt")
    await tui.type(sessionKey)
    await tui.press(key.enter)
    await tui.until(drawn, 45_000, "chat")
    await tui.type("Say what math.js exports.")
    await tui.press(key.enter)
    await tui.until((screen) => screen.includes("math.js exports add.") && idle(screen), 60_000, "answer")

    await tui.type("/save-flow")
    await tui.press(key.enter)
    await tui.until((screen) => screen.includes("[x] Say what math.js exports."), 30_000, "steps")
    await tui.press(key.enter)
    await tui.until((screen) => screen.includes("Text to change"), 15_000, "draft form")
    // Name, then the new text past the suggested `math.js`, then read access. The chat's model stays chosen.
    await tui.type("say-exports")
    await tui.press(key.tab)
    await tui.press(key.tab)
    await tui.type("other.js")
    await tui.press(key.tab)
    await tui.press("\x1b[C")
    await tui.press(key.enter)
    await tui.until((screen) => screen.includes("not saved yet"), 30_000, "draft")
    await Bun.sleep(Approvals.armMs + 100)
    await tui.press("y")
    await tui.until((screen) => screen.includes("saved as a draft"), 30_000, "saved flow")
    const saved = readFileSync(join(project, ".smithers", "flows", "say-exports", "flow.mdx"), "utf8")
    expect(saved).toMatch(/^model: "openai:/m)
    expect(saved).toContain("Say what [args] exports.")

    await tui.press("r")
    await tui.until((screen) => screen.includes("Run say-exports"), 15_000, "run form")
    await tui.type("other.js")
    await tui.press(key.enter)
    await tui.until((screen) => /✓ say-exports · \S+ → other\.js exports sub\./.test(screen), 90_000, "flow answer")
    await tui.type("/exit")
    await tui.press(key.enter)
    expect(await tui.waitForExit(15_000)).toEqual({ code: 0 })

    expect(seen.every((request) => request.key === `Bearer ${sessionKey}`)).toBe(true)
    // The home, project, saved flow, sessions, engine stores and everything the terminal showed.
    expect(filesWith(root, "other.js exports sub.").length).toBeGreaterThan(0)
    expect(filesWith(root, sessionKey)).toEqual([])
  } finally {
    await server.stop(true)
  }
}, 300_000)

test("Ctrl+C drops a half-typed key, and the menu echoes and answers again", async () => {
  const { root, tui } = await bare()
  await tui.type("1")
  await tui.press(key.enter)
  await tui.until(keyPrompt, 15_000, "key prompt")
  await tui.type("sk-synthetic-half")
  await tui.press(key.ctrlC)
  await tui.until((screen) => screen.includes("No key was used."), 15_000, "menu")
  await tui.type("9")
  await tui.until((screen) => screen.includes("> 9"), 5_000, "echo")
  // The first line after the cancelled read reaches the menu.
  await tui.press(key.enter)
  await tui.until((screen) => screen.includes("Type a number from 1 to 5, or q."), 5_000, "menu answer")
  await tui.type("q")
  await tui.press(key.enter)
  expect(await tui.waitForExit()).toEqual({ code: 0 })
  expect(filesWith(root, "sk-synthetic-half")).toEqual([])
}, 90_000)

test.each([
  ["Ctrl+D", key.ctrlD, 0],
  ["Ctrl+\\", key.ctrlBackslash, 131]
])("%s at the key prompt ends Smithers with the terminal's echo back on", async (_name, press, code) => {
  const { tui } = await bare({ modes: true })
  await tui.type("1")
  await tui.press(key.enter)
  await tui.until(keyPrompt, 15_000, "key prompt")
  await tui.press(press)
  expect(await tui.waitForExit(10_000)).toEqual({ code })
  expect(tui.screen()).toMatch(/(^|\s)icanon(\s|$)/m)
  expect(tui.screen()).toMatch(/(^|\s)echo(\s|$)/m)
}, 90_000)

test("workspace asks before a first edit, and `smthrs -c` continues the conversation", async () => {
  const cwd = repository()
  const home = mkdtempSync(join(tmpdir(), "tui-first-home-"))
  const smthrs = (flag = "") =>
    openTerminal({
      cwd,
      command: `${Bun.which("node")} ${resolve(app, "../../packages/smithers/bin/smithers.mjs")} ${flag}`,
      env: {
        PATH: process.env.PATH ?? "",
        HOME: home,
        XDG_CONFIG_HOME: join(home, "config"),
        SMITHERS_BUN: process.execPath,
        SMITHERS_TUI_SESSION_DIR: join(home, "sessions"),
        SMITHERS_TUI_REPLAY_SPEED: "20",
        SMITHERS_TUI_REPLAY: replayCells([
          `const result = await ctx.call("edit", { path: "math.js", oldString: "a - b", newString: "a + b" }); if (result.ok !== false) ctx.done("Edit request settled.");`
        ])
      }
    })
  const first = await smthrs("code --plugin workspace")
  await first.until(drawn, 150_000, "workspace chat")
  expect(first.screen()).not.toContain("Sandbox:")
  await first.type("Fix the addition function.")
  await first.press(key.enter)
  await first.until((screen) => /\? edit math\.js[\s\S]*?y Allow once/.test(screen), 60_000, "edit approval")
  expect(readFileSync(join(cwd, "math.js"), "utf8")).toContain("a - b")
  await Bun.sleep(Approvals.armMs + 100)
  await first.press("y")
  await first.until((screen) => screen.includes("Edit request settled.") && idle(screen), 60_000, "answer")
  expect(readFileSync(join(cwd, "math.js"), "utf8")).toContain("a + b")
  await first.type("/exit")
  await first.press(key.enter)
  expect(await first.waitForExit(15_000)).toEqual({ code: 0 })

  const second = await smthrs("-c")
  await second.until(
    (screen) => screen.includes("Fix the addition function.") && screen.includes("Edit request settled."),
    150_000,
    "continued conversation"
  )
}, 480_000)
