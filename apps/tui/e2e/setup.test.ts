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

/** An empty home, no Claude on PATH and no key. `saved` saves a Codex login; `codex` is a stand-in Codex's script. */
const bare = async ({ codex, saved = false }: { readonly codex?: string; readonly saved?: boolean } = {}) => {
  const root = mkdtempSync(join(tmpdir(), "tui-setup-"))
  const [home, project, scratch, tools] = ["home", "project", "scratch", "tools"].map((name) => join(root, name))
  for (const directory of [home!, project!, scratch!, tools!]) mkdirSync(directory)
  mkdirSync(join(home!, ".codex"))
  if (saved) writeFileSync(join(home!, ".codex", "auth.json"), login)
  if (codex !== undefined) writeFileSync(join(tools!, "codex"), `#!/bin/sh\n${codex}\n`, { mode: 0o755 })
  const tui = await openTerminal({
    cwd: project!,
    command: `${bunCommand} ${join(app, "src", "main.tsx")} ${project}`,
    env: {
      PATH: `${tools}:/usr/bin:/bin`,
      HOME: home!,
      CODEX_HOME: join(home!, ".codex"),
      TMPDIR: scratch!,
      SMITHERS_TUI_SESSION_DIR: join(root, "sessions")
    }
  })
  await tui.until((screen) => screen.includes("No model is connected yet.") && screen.includes("> "), 30_000, "menu")
  return { tui, project: project!, scratch: scratch! }
}

test("a machine with no model runs the practice repair, returns to the menu and quits cleanly", async () => {
  const { project, scratch, tui } = await bare()
  await tui.type("1")
  await tui.press(key.enter)
  await tui.until((screen) => screen.includes("check.mjs passed in a new process"), 30_000, "practice repair")
  await tui.type("q")
  await tui.press(key.enter)
  expect(await tui.waitForExit()).toEqual({ code: 0 })
  expect(readdirSync(project)).toEqual([])
  expect(readdirSync(scratch).filter((name) => name.startsWith("smthrs-try-"))).toEqual([])
}, 90_000)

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

test("`smthrs` asks before a first edit, and `smthrs -c` continues that conversation", async () => {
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
  const first = await smthrs()
  await first.until(drawn, 150_000, "chat from a bare command")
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
