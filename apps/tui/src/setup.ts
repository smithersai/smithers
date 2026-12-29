/**
 * What `smthrs` does when no model can answer: a short menu in the plain
 * terminal, before the renderer starts. It says what each sign-in is missing,
 * runs the one the person picks, takes a provider's API key for this session,
 * offers the practice repair, and starts the TUI once a model is connected or
 * the person chooses to look around without one.
 *
 * Nothing here signs anybody in unasked, and the only file it writes is
 * `tui.log`, with the raw text of a failure. A sign-in is the
 * provider's own command, run on this terminal, and it keeps what it stores.
 * Using a Codex login takes the person's own choice, and lasts for this
 * session. So does an API key: it is typed with the terminal's echo off, sent
 * only to its provider, and held where the model seats read it and no child
 * process, log or session does (`Models.withSessionKey`). Print mode has
 * nobody to ask, so it prints `guidance` and exits.
 */
import { codexEnvironment } from "@smthrs/cli/Agents"
import type { Refused } from "@smthrs/cli/CliError"
import * as Try from "@smthrs/cli/Try"
import { Effect, Redacted } from "effect"
import { spawn, spawnSync } from "node:child_process"
import { createInterface } from "node:readline"
import { tuiRuntime } from "./effect-boundary.ts"
import * as Failures from "./failures.ts"
import * as Log from "./log.ts"
import * as Models from "./models.ts"
import { which } from "./subprocess.ts"
import * as Timer from "./timer.ts"

const missing = (login: { readonly reason: string; readonly setupHint: string }, offered: boolean): string =>
  offered || login.setupHint === "" ? `${login.reason}.` : `${login.reason}; ${login.setupHint}.`

/** One line for each way to connect a model: what is true now, then what to do unless the menu offers it. */
const connections = ({ codex, claude }: Models.Logins, offered: ReadonlySet<string>): ReadonlyArray<string> => [
  `  ChatGPT  ${missing(codex, offered.has("codex"))}`,
  `  Claude   ${missing(claude, offered.has("claude"))}`,
  offered.has("key")
    ? "  API key  Enter one below for this session, or set another provider's key and start again."
    : "  API key  Set OPENAI_API_KEY, ANTHROPIC_API_KEY or another provider's key."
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

/**
 * A line typed with echo off, or why there is none: the person cancelled it,
 * this terminal cannot hide it, or (`undefined`) input ended.
 */
export type Hidden = Redacted.Redacted<string> | "cancelled" | "unhidden" | undefined

/** Takes a provider key from a person at this terminal. */
export interface Keys {
  readonly read: (prompt: string) => Effect.Effect<Hidden>
  readonly refused: (
    variable: Models.KeyVariable,
    check: Models.KeyCheck,
    key: Redacted.Redacted<string>
  ) => Effect.Effect<boolean>
}

/** What the menu asks of this machine, so tests can supply it. */
export interface Host {
  readonly terminal: Terminal
  readonly detect: (environment: NodeJS.ProcessEnv) => Effect.Effect<Models.Available>
  readonly logins: (environment: NodeJS.ProcessEnv) => Effect.Effect<Models.Logins>
  readonly practice: Effect.Effect<Try.Report, Refused>
  /** Gives the terminal to a sign-in until it ends: `undefined` once it succeeds, else what went wrong. */
  readonly signIn?: ((login: SignIn, environment: NodeJS.ProcessEnv) => Effect.Effect<string | undefined>) | undefined
  /** Absent where nobody can type a key unseen, so none is offered. */
  readonly keys?: Keys | undefined
  /** Whether the TUI can open here without a model, for a person to look around in. */
  readonly browse?: boolean | undefined
}

/** A provider whose API key the menu takes. `shape` is how its own keys start, so another's is not sent to it. */
interface KeyProvider {
  readonly name: string
  readonly variable: Models.KeyVariable
  readonly shape: RegExp
  readonly create: string
}

const keyProviders: ReadonlyArray<KeyProvider> = [
  {
    name: "OpenAI",
    variable: "OPENAI_API_KEY",
    shape: /^sk-(?!ant-|or-)/,
    create: "https://platform.openai.com/api-keys"
  },
  {
    name: "Anthropic",
    variable: "ANTHROPIC_API_KEY",
    shape: /^sk-ant-/,
    create: "https://console.anthropic.com/settings/keys"
  }
]

interface Choice {
  readonly act: "codex" | "claude" | "key" | "practice" | "browse" | "again"
  readonly label: string
  readonly signIn?: SignIn
  readonly key?: { readonly provider: KeyProvider; readonly check: Models.KeyCheck }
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
  { browse, keys, signIn: interactive }: {
    readonly signIn: boolean
    readonly keys: boolean
    readonly browse: boolean
  }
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
  for (const provider of keys ? keyProviders : []) {
    const check = Models.keyCheck(provider.variable, environment)
    if (check === undefined) continue
    const label = `Use an ${provider.name} API key for this session; billed as API usage`
    choices.push({ act: "key", label, key: { provider, check } })
  }
  choices.push({ act: "practice", label: "Watch a practice repair; no account needed" })
  if (browse) choices.push({ act: "browse", label: "Look around first; connect a model later with /connect" })
  choices.push({ act: "again", label: "Check again" })
  return choices
}

/** A typed key its provider did not refuse, else the sentence that says why not; `undefined` once input ends. */
const readKey = (
  terminal: Terminal,
  keys: Keys,
  { check, provider: { create, name, shape, variable } }: NonNullable<Choice["key"]>
): Effect.Effect<Redacted.Redacted<string> | string | undefined> =>
  Effect.gen(function*() {
    const { host } = new URL(check.url)
    const typed = yield* keys.read([
      "",
      `Your ${name} API key is checked with ${host}, kept in memory for this session and never saved.`,
      `Every model call is billed to its API account.${check.own ? ` Create a key at ${create}` : ""}`,
      "What you type stays hidden. Enter alone goes back.",
      "",
      `${name} API key: `
    ].join("\n"))
    if (typed === undefined) return undefined
    if (typed === "cancelled") return "No key was used."
    if (typed === "unhidden") {
      return `This terminal cannot hide what you type. Set ${variable} in your shell, then start again.`
    }
    const text = Redacted.value(typed).trim()
    if (text === "") return "No key was used."
    if (!/^[A-Za-z0-9._~+/=-]+$/.test(text) || (check.own && !shape.test(text))) {
      return `That is not an ${name} API key, so it was not sent.`
    }
    terminal.write("Checking the key.\n")
    const key = Redacted.make(text)
    return (yield* keys.refused(variable, check, key)) ? `${host} refused that key. Check it, then try again.` : key
  })

/** Asks until a model is connected, or `undefined` when the person quits or input ends. */
export const menu = (host: Host, environment: NodeJS.ProcessEnv): Effect.Effect<Models.Available | undefined> =>
  Effect.gen(function*() {
    const { terminal } = host
    let heading = "No model is connected yet."
    while (true) {
      const logins = yield* host.logins(environment)
      const choices = choicesFor(logins, environment, {
        signIn: host.signIn !== undefined,
        keys: host.keys !== undefined,
        browse: host.browse === true
      })
      const practice = choices.findIndex(({ act }) => act === "practice") + 1
      terminal.write([
        "",
        heading,
        "",
        ...connections(logins, new Set(choices.map(({ act }) => act))),
        "",
        ...choices.map(({ label }, index) => `  ${index + 1}  ${label}`),
        "  q  Quit",
        "",
        host.browse === true
          ? "Press Enter to look around without a model, or choose a number."
          : practice === 1
          ? "Start with 1; it needs no account."
          : `Start with 1, or ${practice} if you have no account.`,
        ""
      ].join("\n"))
      let choice: Choice | undefined
      while (choice === undefined) {
        terminal.write("\n> ")
        const line = yield* Effect.promise(() => terminal.line())
        const typed = line?.trim().toLowerCase()
        if (typed === undefined || typed === "q" || typed === "quit") return undefined
        choice = typed === ""
          ? choices.find(({ act }) => act === "browse")
          : /^\d$/.test(typed)
          ? choices[Number(typed) - 1]
          : undefined
        if (choice === undefined) terminal.write(`Type a number from 1 to ${choices.length}, or q.`)
      }
      if (choice.act === "practice") {
        const outcome = yield* host.practice.pipe(
          Effect.map(Try.render),
          Effect.catch((error) => Effect.sync(() => Failures.line("practice", error, `Details: ${Log.path()}`)))
        )
        terminal.write(`\n${outcome}\n`)
        heading = "No model is connected yet."
        continue
      }
      if (choice.act === "browse") return Models.withoutModel(yield* host.detect(environment))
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
      let session: NodeJS.ProcessEnv = choice.act === "codex"
        ? { ...environment, SMITHERS_OPENAI_AUTH: "chatgpt" }
        : environment
      if (choice.key !== undefined && host.keys !== undefined) {
        const key = yield* readKey(terminal, host.keys, choice.key)
        if (key === undefined) return undefined
        if (typeof key === "string") {
          heading = key
          continue
        }
        session = Models.withSessionKey(environment, choice.key.provider.variable, key)
      }
      const available = yield* Models.answering(yield* host.detect(session), host.logins)
      if (available !== undefined) {
        if (choice.act === "codex" && !logins.codex.optedIn) {
          terminal.write(
            "\nUsing it for this session. To keep it, add this to your shell profile:\n  export SMITHERS_OPENAI_AUTH=chatgpt\n"
          )
        }
        if (choice.key !== undefined) {
          terminal.write(
            `\nUsing the key for this session; commands Smithers runs do not get it. To skip this step, set ${choice.key.provider.variable} before you start Smithers.\n`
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
      resume(Effect.sync(() => `\`${command}\` could not start. ${Failures.detailsIn(error, "failure.sign-in")}`))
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
  // A cancelled read is still waiting for its line. The next caller takes it over, so that line is not lost.
  let reading: Promise<string | undefined> | undefined
  return {
    write: (text) => {
      output.write(text)
    },
    line: () => {
      reading ??= typed.next()
        .finally(() => {
          reading = undefined
        })
        .then((next) => next.done === true ? undefined : next.value)
      return reading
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

const signals = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129, SIGQUIT: 131 } as const

/**
 * The models the TUI starts with: `available` when one can answer, else what
 * the person connects in the menu, or the status to exit with. A signal stops
 * a practice repair and removes its scratch directory, and gives a terminal
 * reading a key its echo back, before the process ends.
 */
export const connect = async (
  available: Models.Available,
  environment: NodeJS.ProcessEnv,
  hasDraft = false
): Promise<Models.Available | { readonly exit: number }> => {
  const answering = await tuiRuntime.runPromise(Models.answering(available, Models.logins))
  if (answering !== undefined) return answering
  const terminal = lines(process.stdin, process.stdout)
  if (hasDraft) {
    terminal.write(
      "Your message is still a draft. Choose a number to connect, then review your message back in chat.\n"
    )
  }
  const controller = new AbortController()
  let stopped: number | undefined
  let lent = false
  /** Set while a key is being typed: Ctrl+C then drops the key and returns to the menu. */
  let dropKey: (() => void) | undefined
  const listeners = Object.entries(signals).map(([signal, status]) => {
    const stop = () => {
      // The terminal sends Ctrl+C to every process on it. While a sign-in has it, only the sign-in stops.
      if (lent && signal === "SIGINT") return
      if (dropKey !== undefined && signal === "SIGINT") return dropKey()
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
  /**
   * Reads a line with the terminal's echo off, and restores its modes however
   * the read ends. A terminal whose modes cannot be saved, or whose echo stays
   * on, is never asked for a key.
   */
  const readHidden: Keys["read"] = (prompt) => {
    // Resuming a suspended Smithers can turn the echo back on.
    const hide = () => {
      stty("-echo")
    }
    const cancelled = Effect.callback<"cancelled">((resume) => {
      dropKey = () => resume(Effect.succeed("cancelled"))
    })
    return Effect.acquireUseRelease(
      Effect.sync(() => {
        const modes = stty("-g")
        const hidden = modes !== undefined && stty("-echo") !== undefined
        if (hidden) process.on("SIGCONT", hide)
        return { modes, hidden }
      }),
      ({ hidden }): Effect.Effect<Hidden> => {
        if (!hidden) return Effect.succeed("unhidden")
        terminal.write(prompt)
        return Effect.promise(() => terminal.line()).pipe(
          Effect.map((line) => line === undefined ? undefined : Redacted.make(line)),
          Effect.raceFirst(cancelled)
        )
      },
      ({ hidden, modes }) =>
        Effect.sync(() => {
          dropKey = undefined
          process.removeListener("SIGCONT", hide)
          if (modes !== undefined) stty(modes)
          if (hidden) terminal.write("\n")
        })
    )
  }
  // A sign-in and a key need a person at this terminal; a pipe is told what to run or set instead.
  const person = process.stdin.isTTY && process.stdout.isTTY
  try {
    const connected = await tuiRuntime.runPromise(
      menu({
        terminal,
        detect: (current) => Models.detect(current, undefined, true),
        logins: Models.logins,
        practice: Try.run.pipe(Effect.provide(Try.layer(environment))),
        signIn: person ? (login, current) => lend(runSignIn(login, current)) : undefined,
        keys: person ? { read: readHidden, refused: Models.keyRefused } : undefined,
        browse: person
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
