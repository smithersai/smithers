/**
 * What `smthrs` does when no model can answer: a short menu in the plain
 * terminal, before the renderer starts. It says what each sign-in is missing,
 * runs the one the person picks, offers the practice repair, and starts the
 * TUI once a model is connected.
 *
 * Nothing here signs anybody in unasked, reads a credential or writes a file.
 * A sign-in is the provider's own command, run on this terminal, and it keeps
 * what it stores. Using a Codex login takes the person's own choice, and lasts
 * for this session. Print mode has nobody to ask, so it prints `guidance` and
 * exits.
 */
import { codexEnvironment } from "@smthrs/cli/Agents"
import type { Refused } from "@smthrs/cli/CliError"
import * as Try from "@smthrs/cli/Try"
import { Effect } from "effect"
import { spawn, spawnSync } from "node:child_process"
import { createInterface } from "node:readline"
import { tuiRuntime } from "./effect-boundary.ts"
import * as Models from "./models.ts"
import { which } from "./subprocess.ts"
import * as Timer from "./timer.ts"

const missing = (login: { readonly reason: string; readonly setupHint: string }, offered: boolean): string =>
  offered || login.setupHint === "" ? `${login.reason}.` : `${login.reason}; ${login.setupHint}.`

/** One line for each way to connect a model: what is true now, then what to do unless the menu offers it. */
const connections = ({ codex, claude }: Models.Logins, offered: ReadonlySet<string>): ReadonlyArray<string> => [
  `  ChatGPT  ${missing(codex, offered.has("codex"))}`,
  `  Claude   ${missing(claude, offered.has("claude"))}`,
  "  API key  Set OPENAI_API_KEY, ANTHROPIC_API_KEY or another provider's key."
]

/** What print mode says instead of answering. */
export const guidance = (logins: Models.Logins): string =>
  [
    "No model is available. Connect one, then run this again:",
    ...connections(logins, new Set()),
    "To see Smithers fix a bug without a model, run `smthrs try`."
  ].join("\n")

/** The person's terminal, a line at a time. */
export interface Terminal {
  readonly write: (text: string) => void
  /** The next line typed, or `undefined` once input ends. */
  readonly line: () => Promise<string | undefined>
}

/** A provider's own sign-in: the program found on `PATH`, its fixed arguments, and the command as a person types it. */
export interface SignIn {
  readonly executable: string
  readonly args: ReadonlyArray<string>
  readonly command: string
}

/** What the menu asks of this machine, so tests can supply it. */
export interface Host {
  readonly terminal: Terminal
  readonly detect: (environment: NodeJS.ProcessEnv) => Effect.Effect<Models.Available>
  readonly logins: (environment: NodeJS.ProcessEnv) => Effect.Effect<Models.Logins>
  readonly practice: Effect.Effect<Try.Report, Refused>
  /** Gives the terminal to a sign-in until it ends: `undefined` once it succeeds, else what went wrong. */
  readonly signIn?: ((login: SignIn, environment: NodeJS.ProcessEnv) => Effect.Effect<string | undefined>) | undefined
}

interface Choice {
  readonly act: "codex" | "claude" | "practice" | "again"
  readonly label: string
  readonly signIn?: SignIn
}

const signInWith = (
  tool: "codex" | "claude",
  args: ReadonlyArray<string>,
  environment: NodeJS.ProcessEnv
): SignIn | undefined => {
  const executable = which(tool, environment)
  return executable === null ? undefined : { executable, args, command: [tool, ...args].join(" ") }
}

const choicesFor = (
  { claude, codex }: Models.Logins,
  environment: NodeJS.ProcessEnv,
  interactive: boolean
): ReadonlyArray<Choice> => {
  const choices: Array<Choice> = []
  if (codex.signedIn && !codex.optedIn) {
    choices.push({ act: "codex", label: "Use the saved ChatGPT login for this session" })
  }
  if (interactive && !codex.signedIn) {
    // Over SSH the browser's reply to `codex login` cannot reach this machine.
    const remote = (environment.SSH_CONNECTION ?? "") !== ""
    const signIn = signInWith("codex", remote ? ["login", "--device-auth"] : ["login"], environment)
    if (signIn !== undefined) {
      const label = `Sign in to ChatGPT and use it for this session (${signIn.command})`
      choices.push({ act: "codex", label, signIn })
    }
  }
  // A key file keeps Claude seats on the API, so a subscription login would change nothing.
  if (interactive && !claude.available && (environment.ANTHROPIC_API_KEY_FILE ?? "") === "") {
    const signIn = signInWith("claude", ["auth", "login"], environment)
    if (signIn !== undefined) choices.push({ act: "claude", label: `Sign in to Claude (${signIn.command})`, signIn })
  }
  choices.push(
    { act: "practice", label: "Watch a practice repair; no account needed" },
    { act: "again", label: "Check again" }
  )
  return choices
}

/** Asks until a model is connected, or `undefined` when the person quits or input ends. */
export const menu = (host: Host, environment: NodeJS.ProcessEnv): Effect.Effect<Models.Available | undefined> =>
  Effect.gen(function*() {
    const { terminal } = host
    let heading = "No model is connected yet."
    while (true) {
      const logins = yield* host.logins(environment)
      const choices = choicesFor(logins, environment, host.signIn !== undefined)
      terminal.write([
        "",
        heading,
        "",
        ...connections(logins, new Set(choices.map(({ act }) => act))),
        "",
        ...choices.map(({ label }, index) => `  ${index + 1}  ${label}`),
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
      if (choice.act === "practice") {
        const outcome = yield* host.practice.pipe(
          Effect.map(Try.render),
          Effect.catch((error) => Effect.succeed(error.message))
        )
        terminal.write(`\n${outcome}\n`)
        heading = "No model is connected yet."
        continue
      }
      if (choice.signIn !== undefined && host.signIn !== undefined) {
        terminal.write(`\nRunning \`${choice.signIn.command}\`. Ctrl+C cancels it and returns here.\n\n`)
        const problem = yield* host.signIn(
          choice.signIn,
          choice.act === "codex" ? codexEnvironment(environment) : environment
        )
        if (problem !== undefined) {
          heading = problem
          continue
        }
      }
      const session = choice.act === "codex" ? { ...environment, SMITHERS_OPENAI_AUTH: "chatgpt" } : environment
      const available = yield* Models.answering(yield* host.detect(session), host.logins)
      if (available !== undefined) {
        if (choice.act === "codex" && !logins.codex.optedIn) {
          terminal.write(
            "\nUsing it for this session. To keep it, add this to your shell profile:\n  export SMITHERS_OPENAI_AUTH=chatgpt\n"
          )
        }
        return available
      }
      heading = choice.signIn === undefined
        ? "Still no model."
        : `\`${choice.signIn.command}\` finished, but Smithers found no subscription login.`
    }
  })

/** How long a sign-in may take to stop once Smithers itself is told to. */
const stopMs = 1000

/**
 * Runs a sign-in as a child on this terminal, with no shell between: its
 * prompts and its Ctrl+C are its own. Interrupting it stops the child.
 */
export const runSignIn: NonNullable<Host["signIn"]> = ({ args, command, executable }, environment) =>
  Effect.callback((resume) => {
    const unstarted = (error: unknown) =>
      resume(Effect.succeed(`\`${command}\` could not start: ${error instanceof Error ? error.message : error}`))
    try {
      const child = spawn(executable, [...args], { stdio: "inherit", env: environment })
      const ended = new Promise<void>((resolve) => {
        child.once("error", (error) => {
          unstarted(error)
          resolve()
        })
        child.once("exit", (status, signal) => {
          resume(Effect.succeed(
            status === 0
              ? undefined
              : status === 130 || signal === "SIGINT"
              ? "Sign-in cancelled."
              : `\`${command}\` ${signal === null ? `exited with status ${status}` : `was stopped by ${signal}`}.`
          ))
          resolve()
        })
      })
      return Effect.promise(() => {
        const cancel = Timer.after(stopMs, () => {
          child.kill("SIGKILL")
        })
        child.kill("SIGTERM")
        return ended.finally(cancel)
      })
    } catch (error) {
      // Some start failures throw instead of reaching the child's `error` event.
      return unstarted(error)
    }
  })

/** The process's terminal in its ordinary line mode, so editing, Ctrl+C and Ctrl+D work as they do in a shell. */
export const lines = (
  input: NodeJS.ReadableStream,
  output: NodeJS.WritableStream
): Terminal & { readonly pause: () => void; readonly resume: () => void; readonly close: () => void } => {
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
    pause: () => {
      reader.pause()
    },
    resume: () => {
      reader.resume()
    },
    close: () => {
      reader.close()
    }
  }
}

/** One turn of the event loop: a paused stdin stops reading, and a signal already sent is delivered. */
const turn = Effect.callback<void>((resume) => {
  setImmediate(() => resume(Effect.void))
})

/** Asks `stty` about this terminal's modes, or sets them; `undefined` where it cannot. */
const stty = (modes: string): string | undefined => {
  const result = spawnSync("stty", [modes], { stdio: ["inherit", "pipe", "ignore"], encoding: "utf8" })
  return result.status === 0 ? result.stdout.trim() : undefined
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
  const answering = await tuiRuntime.runPromise(Models.answering(available, Models.logins))
  if (answering !== undefined) return answering
  const terminal = lines(process.stdin, process.stdout)
  const controller = new AbortController()
  let stopped: number | undefined
  let lent = false
  const listeners = Object.entries(signals).map(([signal, status]) => {
    const stop = () => {
      // The terminal sends Ctrl+C to every process on it. While a sign-in has it, only the sign-in stops.
      if (lent && signal === "SIGINT") return
      stopped ??= status
      controller.abort()
    }
    process.on(signal, stop)
    return () => process.removeListener(signal, stop)
  })
  /** Stops reading the terminal while `use` runs on it, then restores its modes and reads again. */
  const lend = <A>(use: Effect.Effect<A>): Effect.Effect<A> =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        lent = true
        terminal.pause()
        return stty("-g")
      }).pipe(Effect.tap(() => turn)),
      () => use,
      (modes) =>
        turn.pipe(Effect.andThen(Effect.sync(() => {
          if (modes !== undefined) stty(modes)
          terminal.resume()
          lent = false
        })))
    )
  try {
    const connected = await tuiRuntime.runPromise(
      menu({
        terminal,
        detect: (current) => Models.detect(current, undefined, true),
        logins: Models.logins,
        practice: Try.run.pipe(Effect.provide(Try.layer(environment))),
        // A sign-in needs a person at this terminal; a pipe is told what to run instead.
        signIn: process.stdin.isTTY && process.stdout.isTTY
          ? (login, current) => lend(runSignIn(login, current))
          : undefined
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
