/** `smthrs tui` in a real terminal on a machine with no model: the menu, a session's opt-in, and leaving. */
import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { bunCommand, drawn, key } from "./tmux.ts"
import { app, installTerminalHooks, openTerminal } from "./tui-fixture.ts"

installTerminalHooks()

/** An empty home, no Codex or Claude on PATH and no key; `login` saves a Codex login. */
const bare = async (login = false) => {
  const root = mkdtempSync(join(tmpdir(), "tui-setup-"))
  const [home, project, scratch] = ["home", "project", "scratch"].map((name) => join(root, name))
  for (const directory of [home!, project!, scratch!]) mkdirSync(directory)
  if (login) {
    mkdirSync(join(home!, ".codex"))
    writeFileSync(
      join(home!, ".codex", "auth.json"),
      JSON.stringify({ tokens: { access_token: "fixture-access-token" } })
    )
  }
  const tui = await openTerminal({
    cwd: project!,
    command: `${bunCommand} ${join(app, "src", "main.tsx")} ${project}`,
    env: {
      PATH: "/usr/bin:/bin",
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
  const { tui } = await bare(true)
  await tui.type("1")
  await tui.press(key.enter)
  await tui.until(drawn, 45_000, "chat")
  await tui.type("hello there")
  await tui.until((screen) => screen.includes("hello there"), 15_000, "draft")
}, 120_000)

test("Ctrl+C leaves the menu as an interrupt and Ctrl+D as a quit", async () => {
  const [interrupted, ended] = await Promise.all([bare(), bare()])
  await interrupted.tui.press(key.ctrlC)
  expect(await interrupted.tui.waitForExit()).toEqual({ code: 130 })
  await ended.tui.press(key.ctrlD)
  expect(await ended.tui.waitForExit()).toEqual({ code: 0 })
}, 90_000)
