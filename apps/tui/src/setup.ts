/**
 * What `smthrs tui` does when no model can answer: a short menu in the plain
 * terminal, before the renderer starts. It says what each sign-in is missing,
 * offers the practice repair, and starts the TUI once a model is connected.
 *
 * It writes no file and signs nobody in. Using a saved Codex login takes the
 * person's own choice here, and lasts for this session. Print mode has nobody
 * to ask, so it prints `guidance` and exits.
 */
import type { Refused } from "@smthrs/cli/CliError"
import * as Try from "@smthrs/cli/Try"
import { Effect } from "effect"
import { createInterface } from "node:readline"
import { tuiRuntime } from "./effect-boundary.ts"
import * as Models from "./models.ts"

/** One line for each way to connect a model: what is true now, then what to do. */
const connections = ({ codex, claude }: Models.Logins): ReadonlyArray<string> => [
  `  ChatGPT  ${codex.reason}${codex.setupHint === "" ? "" : `; ${codex.setupHint}`}.`,
  `  Claude   ${claude.reason}; ${claude.setupHint}.`,
  "  API key  Set OPENAI_API_KEY, ANTHROPIC_API_KEY or another provider's key."
]

/** What print mode says instead of answering. */
export const guidance = (logins: Models.Logins): string =>
  [
    "No model is available. Connect one, then run this again:",
    ...connections(logins),
    "To see Smithers fix a bug without a model, run `smthrs try`."
  ].join("\n")

/** The person's terminal, a line at a time. */
export interface Terminal {
  readonly write: (text: string) => void
  /** The next line typed, or `undefined` once input ends. */
  readonly line: () => Promise<string | undefined>
}

/** What the menu asks of this machine, so tests can supply it. */
export interface Host {
  readonly terminal: Terminal
  readonly detect: (environment: NodeJS.ProcessEnv) => Effect.Effect<Models.Available>
  readonly logins: (environment: NodeJS.ProcessEnv) => Effect.Effect<Models.Logins>
  readonly practice: Effect.Effect<Try.Report, Refused>
}

/** Whether a turn can start: a default model that does not rest on an opt-in with no login behind it. */
const ready = (available: Models.Available, logins: Host["logins"]): Effect.Effect<boolean> =>
  available.defaultSeat === undefined
    ? Effect.succeed(false)
    : Models.onlyOptedIn(available)
    ? Effect.map(logins(available.environment), ({ codex }) => codex.available)
    : Effect.succeed(true)

type Choice = readonly [act: "codex" | "practice" | "again", label: string]

const choicesFor = ({ codex }: Models.Logins): ReadonlyArray<Choice> => [
  ...(codex.signedIn && !codex.optedIn
    ? [["codex", "Use the saved ChatGPT login for this session"] as const]
    : []),
  ["practice", "Watch a practice repair; no account needed"],
  ["again", "Check again after signing in from another terminal"]
]

/** Asks until a model is connected, or `undefined` when the person quits or input ends. */
export const menu = (host: Host, environment: NodeJS.ProcessEnv): Effect.Effect<Models.Available | undefined> =>
  Effect.gen(function*() {
    const { terminal } = host
    let current = environment
    let heading = "No model is connected yet."
    while (true) {
      const logins = yield* host.logins(current)
      const choices = choicesFor(logins)
      terminal.write([
        "",
        heading,
        "",
        ...connections(logins),
        "",
        ...choices.map(([, label], index) => `  ${index + 1}  ${label}`),
        "  q  Quit",
        ""
      ].join("\n"))
      let choice: Choice | undefined
      while (choice === undefined) {
        terminal.write("\n> ")
        const line = yield* Effect.promise(() => terminal.line())
        const typed = line?.trim().toLowerCase()
        if (typed === undefined || typed === "q" || typed === "quit") return undefined
        choice = /^\d$/.test(typed) ? choices[Number(typed) - 1] : undefined
        if (choice === undefined) terminal.write(`Type a number from 1 to ${choices.length}, or q.`)
      }
      if (choice[0] === "practice") {
        const outcome = yield* host.practice.pipe(
          Effect.map(Try.render),
          Effect.catch((error) => Effect.succeed(error.message))
        )
        terminal.write(`\n${outcome}\n`)
        heading = "No model is connected yet."
        continue
      }
      if (choice[0] === "codex") {
        current = { ...current, SMITHERS_OPENAI_AUTH: "chatgpt" }
        terminal.write(
          "\nUsing it for this session. To keep it, add this to your shell profile:\n  export SMITHERS_OPENAI_AUTH=chatgpt\n"
        )
      }
      const available = yield* host.detect(current)
      if (yield* ready(available, host.logins)) return available
      heading = "Still no model."
    }
  })

/** The process's terminal in its ordinary line mode, so editing, Ctrl+C and Ctrl+D work as they do in a shell. */
export const lines = (
  input: NodeJS.ReadableStream,
  output: NodeJS.WritableStream
): Terminal & { readonly close: () => void } => {
  const reader = createInterface({ input, terminal: false })
  // The iterator keeps lines that arrive together, so a typed-ahead answer is not lost.
  const typed = reader[Symbol.asyncIterator]()
  return {
    write: (text) => {
      output.write(text)
    },
    line: async () => {
      const next = await typed.next()
      return next.done === true ? undefined : next.value
    },
    close: () => {
      reader.close()
    }
  }
}

const signals = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 } as const

/**
 * The models the TUI starts with: `available` when one can answer, else what
 * the person connects in the menu, or the status to exit with. A signal stops
 * a practice repair and removes its scratch directory before the process ends.
 */
export const connect = async (
  available: Models.Available,
  environment: NodeJS.ProcessEnv
): Promise<Models.Available | { readonly exit: number }> => {
  if (await tuiRuntime.runPromise(ready(available, Models.logins))) return available
  const terminal = lines(process.stdin, process.stdout)
  const controller = new AbortController()
  let stopped: number | undefined
  const listeners = Object.entries(signals).map(([signal, status]) => {
    const stop = () => {
      stopped ??= status
      controller.abort()
    }
    process.on(signal, stop)
    return () => process.removeListener(signal, stop)
  })
  try {
    const connected = await tuiRuntime.runPromise(
      menu({
        terminal,
        detect: (current) => Models.detect(current, undefined, true),
        logins: Models.logins,
        practice: Try.run.pipe(Effect.provide(Try.layer(environment)))
      }, environment),
      { signal: controller.signal }
    )
    return connected ?? { exit: 0 }
  } catch (error) {
    if (stopped !== undefined) return { exit: stopped }
    throw error
  } finally {
    terminal.close()
    for (const remove of listeners) remove()
  }
}
