import project from "../../site/src/data/project.json" with { type: "json" }

const { cli, terminal } = project.install

/** The published commands index.html names as `{{fields}}`. project.json also pins the README and docs. */
export const LOCAL_VALUES = {
  cliInstall: cli,
  terminalNode: terminal.node,
  openaiLogin: terminal.openaiLogin,
  terminalStart: terminal.start,
  terminalTask: terminal.task,
}

export const LOCAL_TITLE = "Run an agent in your terminal"
export const LOCAL_SUMMARY = "Use your Codex or Claude Code login, or a provider API key."
export const LOCAL_GUIDE = { label: "Sign-in options", href: "/docs/local-quickstart/#connect-a-model" }

/** One published path from install to a result the reader can check. `copies` completes the button's name. */
export const LOCAL_STEPS = [
  {
    id: "install", title: `Install with Node.js ${terminal.node} or later`,
    command: cli, copies: "install command", note: null,
  },
  {
    id: "login", title: "Opt in to your Codex login",
    command: terminal.openaiLogin, copies: "login setting", note: "Claude Code logins need no opt-in.",
  },
  {
    id: "start", title: "Start in your repo",
    command: terminal.start, copies: "start command", note: "Add --approve ask to confirm each edit and command.",
  },
  {
    id: "task", title: "Ask for something you can check",
    command: terminal.task, copies: "example task", note: null,
  },
] as const
