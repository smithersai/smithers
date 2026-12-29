/**
 * Process lifetime, cancellation, and cache-secret isolation for the unified CLI.
 * @since 1.0.0
 */

import * as Audience from "@smthrs/build-cli/Audience"
import type { Host as BuildHost } from "@smthrs/build-cli/Entry"
import * as Environment from "@smthrs/build-cli/Environment"
import * as Positionals from "@smthrs/build-cli/Positionals"
import * as Redaction from "@smthrs/journal/Redaction"
import { type Context, Effect } from "effect"
import { Cli } from "incur"
import * as CliError from "../CliError.ts"
import * as Delegate from "../Delegate.ts"
import type { mount as mountCheckout } from "../internal/backend/Commands.ts"
import { profileInvocation, withRegistryProject } from "../internal/Bootstrap.ts"
import * as Failure from "../internal/Failure.ts"
import type { earlyRefusal } from "../internal/FlowProject.ts"
import * as Invocation from "../internal/Invocation.ts"
import { monitorArguments, normalizeArguments } from "./Arguments.ts"
import * as Argv from "./Argv.ts"
import type { Runtime } from "./ControlBridge.ts"
import { createEnvironmentCli } from "./EnvironmentCommands.ts"
import { cacheFromLogin } from "./McpRemote.ts"
import * as Presentation from "./Presentation.ts"

/**
 * Process hosts keep MCP alive until stdin closes or the operator interrupts.
 * @category models
 * @since 1.0.0
 */
export interface Host extends BuildHost {
  /** Host eligibility for read-only inventory plans. Action keys still measure the local checkout. */
  readonly planHost?: NodeJS.Platform | undefined
  /** Optional declaration snapshot for read-only plans of one checkout. */
  readonly planIndex?: Runtime["planIndex"]
  readonly waitForDisconnect?: ((signal: AbortSignal) => Promise<void>) | undefined
}

type FlowRefusal = ReturnType<typeof earlyRefusal>

// Local jj commands have no competing build or control-plane handler. Keep
// discovery, transports, forwarding and unfamiliar switches on the full tree.
const checkoutInvocation = ([group, verb, ...tail]: ReadonlyArray<string>) =>
  (group === "change" && ["status", "diff", "show", "files", "conflicts", "list"].includes(verb ?? "") ||
    group === "bookmark" && ["create", "list", "delete"].includes(verb ?? "")) &&
  tail.every((word) =>
    !word.startsWith("-") || /^(?:--(?:json|silent)|--(?:limit|change|format|audience)(?:=.*)?)$/.test(word)
  )

const codeFlags: Readonly<Record<string, string>> = {
  "-p": "print",
  "--print": "print",
  "-m": "model",
  "--model": "model",
  "--plugin": "plugin",
  "-c": "continue",
  "--continue": "continue",
  "-r": "resume",
  "--resume": "resume"
}

const quotePrompt = "Quote the whole prompt: smthrs --print \"<prompt>\""

// `smthrs` with only these flags is `smthrs code` with them, once one of them
// names a prompt, a model or a plugin. Each value is bound to its flag before
// global options are parsed, so its text cannot change the invocation. Any
// other word leaves the invocation to the command tree. A quoted sentence is a
// forgotten `-p`: it is refused here, and never sent to a model.
const codeArguments = (args: ReadonlyArray<string>): ReadonlyArray<string> | CliError.UsageError | undefined => {
  // Beside nothing else, the word after `-p` is the prompt, whatever it starts with.
  if (args.length === 2 && codeFlags[args[0]!] === "print") return ["code", "--print=" + args[1]]
  const found = new Map<string, string>()
  let sentence: string | undefined
  let problem: string | undefined
  for (let index = 0; index < args.length; index++) {
    const word = args[index]!
    if (!word.startsWith("-")) {
      if (found.has("print")) {
        problem ??= quotePrompt
        continue
      }
      // A build label may hold a space, so it stays with the command tree.
      if (sentence !== undefined || !/\S\s+\S/.test(word) || /^(?:\/\/|@|:)/.test(word)) return undefined
      sentence = word
      continue
    }
    const equals = word.startsWith("--") ? word.indexOf("=") : -1
    const flag = equals < 0 ? word : word.slice(0, equals)
    const name = Object.hasOwn(codeFlags, flag) ? codeFlags[flag] : undefined
    if (name === undefined) return undefined
    if (found.has(name)) problem ??= `Use --${name} once`
    if (name === "continue" || name === "resume") {
      if (equals >= 0) return undefined
      found.set(name, `--${name}`)
      continue
    }
    const next = args[index + 1]
    if (equals < 0 && (next === undefined || next.startsWith("-"))) {
      problem ??= name === "print"
        ? "--print needs a prompt. Write --print=<prompt> for one that starts with a dash"
        : `--${name} needs a value`
      found.set(name, `--${name}`)
      continue
    }
    if (equals < 0) index++
    found.set(name, `--${name}=${equals < 0 ? next : word.slice(equals + 1)}`)
  }
  if (sentence !== undefined && found.has("print")) problem ??= quotePrompt
  if (problem !== undefined) return new CliError.UsageError({ message: problem })
  if (sentence !== undefined) {
    // Help without copying a private message or arbitrary flag values into diagnostics.
    const workspace = found.get("plugin") === "--plugin=workspace"
    const command = "smthrs --print \"<prompt>\"" + (workspace ? " --plugin=workspace" : "")
    return new CliError.UsageError({ message: `That is not a command. To ask Smithers, run: ${command}` })
  }
  return ["print", "model", "plugin"].some((name) => found.has(name)) ? ["code", ...found.values()] : undefined
}

// A person at a terminal who names no command means a coding session: `smthrs`
// is `smthrs code`, and one lone session flag continues or resumes it. Beside
// anything else the command tree decides, and a pipe, CI, a harness or a
// delegate keeps the help that a bare command prints.
const sessionArguments = (host: Host, presentation: Audience.Policy): ReadonlyArray<string> =>
  (host.argv.length === 0 ||
      host.argv.length === 1 && ["-c", "--continue", "-r", "--resume"].includes(host.argv[0]!)) &&
    presentation.interactive && host.stdin?.isTTY === true && host.stdout.isTTY &&
    Delegate.principalOf(host.env) === "person"
    ? ["code", ...host.argv]
    : host.argv

const scopedCli = (
  config: Runtime,
  refusal?: FlowRefusal,
  mountBackend?: typeof mountCheckout
) => {
  const globals = Positionals.globalOptions
  const cli = Positionals.guard(
    Cli.create(Invocation.identity.cliName, {
      version: Invocation.identity.cliVersion,
      description: Invocation.identity.cliDescription,
      globals,
      sync: Invocation.skills()
    }),
    globals
  )
  cli.use(Invocation.personOnly(config.environment ?? process.env, () => false))
  cli.use((context, next) => Presentation.scope(context, config, next))
  if (refusal) cli.command(refusal)
  else if (mountBackend) mountBackend(cli, config)
  else cli.command(createEnvironmentCli(config))
  const invoke = cli.serve.bind(cli)
  cli.serve = (argv = process.argv.slice(2), options) => {
    const prepared = Invocation.prepare(cli, argv, options)
    return Invocation.present((output) => invoke(prepared.argv, output), prepared.serveOptions)
  }
  return cli
}

/**
 * Runs one invocation; help and validation do not construct a durable runtime.
 * Relative `PATH` entries are fixed to the launch directory first.
 * @category constructors
 * @since 1.0.0
 */
const runMain = async (
  host: Host,
  effectContext: Context.Context<never>,
  signal: AbortSignal
): Promise<void> => {
  Environment.anchorSearchPath(host.env, host.cwd ?? process.cwd())
  const explicitCache = Environment.takeCache(host.env)
  const cache = explicitCache.cacheLogin
    ? cacheFromLogin(host.env, explicitCache.cacheLogin) ?? explicitCache
    : explicitCache
  const controller = new AbortController()
  let interrupted: number | undefined
  let status = 0
  let mcp = false
  const requested = codeArguments(host.argv)
  const code = requested instanceof CliError.UsageError ? undefined : requested
  let argv = code ?? host.argv
  // Only a host that supplies stdin can say whether it is a terminal.
  const stdin = host.stdin === undefined ? undefined : host.stdin.isTTY === true
  const exit = (code: number) => {
    if (code !== 0) status = code
    host.setExitCode(interrupted ?? status)
  }
  const interrupt = (signal: "SIGINT" | "SIGTERM", listener: () => void) => {
    interrupted = signal === "SIGINT" ? 130 : 143
    host.setExitCode(interrupted)
    controller.abort(new Error(`smthrs interrupted by ${signal}`))
    queueMicrotask(() => host.removeListener(signal, listener))
  }
  const onSigint = () => {
    // Interactive sessions own Ctrl+C. Print and record mode remain cancellable.
    const parsed = Argv.parse(normalizeArguments(argv))
    let offset = 0
    while (parsed.rest[offset]?.startsWith("-") && parsed.rest[offset] !== "--") {
      const flag = parsed.rest[offset]!
      const value = parsed.options.get(flag.split("=")[0]!)
      offset += !flag.includes("=") && typeof value === "string" ? 2 : 1
    }
    const args = parsed.rest.slice(offset)
    if (
      !mcp && (args[0] === "tui" || args[0] === "code") &&
      !args.some((arg) => arg === "--record" || arg === "--print" || arg.startsWith("--print=") || arg.startsWith("-p"))
    ) return
    interrupt("SIGINT", onSigint)
  }
  const onSigterm = () => interrupt("SIGTERM", onSigterm)
  const onAbort = () => {
    interrupted ??= 130
    host.setExitCode(interrupted)
    controller.abort(signal.reason)
  }
  host.on("SIGINT", onSigint)
  host.on("SIGTERM", onSigterm)
  signal.addEventListener("abort", onAbort, { once: true })
  if (signal.aborted) onAbort()
  try {
    if (requested instanceof CliError.UsageError) throw requested
    const presentation = Audience.fromArguments(argv, {
      env: host.env,
      stdin,
      stdout: host.stdout.isTTY,
      stderr: host.stderr.isTTY,
      mcp
    })
    argv = code ?? sessionArguments(host, presentation)
    const executable = host.env === process.env ? process.argv[1] : undefined
    const refusal = argv[0] === "flow" && argv[1] === "start"
      ? (await withRegistryProject(() => import("../internal/FlowProject.ts"), host.env, executable))
        .earlyRefusal(argv, host.env, process.cwd())
      : undefined
    const mountBackend = checkoutInvocation(argv)
      ? (await withRegistryProject(() => import("../internal/backend/Commands.ts"), host.env, executable)).mount
      : undefined
    const makeCli = refusal || mountBackend || profileInvocation(argv)
      ? (config: Runtime) => scopedCli(config, refusal, mountBackend)
      : (await withRegistryProject(() => import("../Cli.ts"), host.env, executable)).makeCli
    if (controller.signal.aborted) return
    const cli = makeCli({
      planIndex: host.planIndex,
      planHost: host.planHost,
      effectContext,
      ...cache,
      signal: controller.signal,
      environment: host.env,
      stdout: host.stdout,
      stderr: host.stderr,
      presentation,
      exit: (code) => {
        if (!mcp) exit(code)
      }
    })
    const monitored = monitorArguments(argv, cli)
    const parsed = Argv.parse(normalizeArguments(monitored), cli)
    mcp = parsed.mcp
    Object.assign(
      presentation,
      Audience.resolve({
        env: host.env,
        stdin,
        stdout: host.stdout.isTTY,
        stderr: host.stderr.isTTY,
        audience: parsed.audience === "auto" || parsed.audience === "human" || parsed.audience === "agent"
          ? parsed.audience
          : undefined,
        silent: parsed.silent || parsed.quiet,
        verbose: monitored !== argv || parsed.verbose,
        formatExplicit: parsed.json || parsed.format !== undefined,
        mcp
      })
    )
    await cli.serve(Audience.incurArguments(parsed.incurArgv, presentation), {
      env: host.env,
      exit,
      stdout: (text) => host.stdout.write(text)
    })
    if (mcp) await host.waitForDisconnect?.(controller.signal)
  } catch (cause) {
    if (interrupted === undefined) {
      const text = Failure.commandReport(cause, Argv.parse(argv).verbose)
      host.stderr.write(`${String(Redaction.redactDiagnostic(text))}\n`)
      exit(1)
    }
  } finally {
    host.removeListener("SIGINT", onSigint)
    host.removeListener("SIGTERM", onSigterm)
    signal.removeEventListener("abort", onAbort)
    host.setExitCode(interrupted ?? status)
  }
}

/**
 * Runs an embedded invocation with its host's Effect services available to
 * shared command and suggestion runtimes, including module-loading services.
 * @category constructors
 * @since 1.0.0
 */
export const mainEffect = (host: Host): Effect.Effect<void> =>
  Effect.gen(function*() {
    const context = yield* Effect.context<never>()
    yield* Effect.callback<void>((resume, signal) => {
      const running = runMain(host, context, signal)
      void running.then(() => resume(Effect.void), (error) => resume(Effect.die(error)))
      // Cancellation aborts runMain's controller and waits for command cleanup
      // before the embedding host can close the services it supplied.
      return Effect.promise(() => running.catch(() => {}))
    })
  })

/**
 * The process boundary for one invocation. Embedded Effect hosts use mainEffect.
 * @category constructors
 * @since 1.0.0
 */
export const main = (host: Host): Promise<void> => Effect.runPromise(mainEffect(host))
