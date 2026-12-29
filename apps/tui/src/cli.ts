/** Command-line validation before a model, session, or terminal is opened. */
import { statSync } from "node:fs"
import { resolve } from "node:path"
import { parseArgs } from "node:util"
import * as ApprovalMode from "./approval-mode.ts"
import * as Budget from "./budget.ts"

export const usage = `Usage: smithers-tui [directory] [options]

  -m, --model <provider:id>  Chat model
  -c, --continue             Continue the latest session, also with --print
  -r, --resume               Choose a session
  -p, --print <prompt>       Print one answer and exit
      --record               Print the latest session's change record as JSON
      --plugin <name>        workspace (files and shell) or supervised (also memory and delegation)
      --approve <mode>       Workspace policy (ask interactively, deny with --print, or explicit all)
      --budget-tokens <n>    Token cap per turn and worker (default 200M; 0 or none disables)
      --budget-daily-tokens <n>  Token cap per UTC day on this machine (default 2B; 0 or none disables)
      --box <owner/repo/id>  Run worker tools in this Smithers Cloud workspace (or SMITHERS_BOX)
  -h, --help                 Show help`

/** Whether `reference` names a Smithers Cloud workspace: `OWNER/REPO/WORKSPACE_ID`. */
export const validBox = (reference: string): boolean => /^[\w.-]+\/[\w.-]+\/[\w-]+$/.test(reference)

const options = {
  model: { type: "string", short: "m" },
  continue: { type: "boolean", short: "c" },
  resume: { type: "boolean", short: "r" },
  print: { type: "string", short: "p" },
  record: { type: "boolean" },
  plugin: { type: "string" },
  approve: { type: "string" },
  "budget-tokens": { type: "string" },
  "budget-daily-tokens": { type: "string" },
  box: { type: "string" },
  help: { type: "boolean", short: "h" }
} as const

const optionOf = (arg: string) => {
  const name = arg.split("=")[0]!
  return Object.entries(options).find(([long, option]) =>
    name === `--${long}` || ("short" in option && name === `-${option.short}`)
  )?.[1]
}
const known = (arg: string): boolean => optionOf(arg) !== undefined

/** A `parseArgs` refusal as one sentence naming the argument, by its error code. */
const refusal = (args: ReadonlyArray<string>, error: unknown): string => {
  const code = (error as { readonly code?: unknown } | null)?.code
  if (code === "ERR_PARSE_ARGS_UNKNOWN_OPTION") {
    const option = args.find((arg) => arg.startsWith("-") && arg !== "--" && !known(arg))
    return option === undefined ? "Unknown option" : `Unknown option ${option.split("=")[0]}`
  }
  if (code === "ERR_PARSE_ARGS_INVALID_OPTION_VALUE") {
    const flag = args.find((arg) => arg.includes("=") && optionOf(arg)?.type === "boolean")
    if (flag !== undefined) return `${flag.split("=")[0]} takes no value`
    const last = args.at(-1)
    return last !== undefined && known(last) ? `${last} needs a value` : "An option is missing its value"
  }
  if (code === "ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL") return "Expected one directory"
  return "Could not read the arguments"
}

export const parse = (args: ReadonlyArray<string>, cwd: string) => {
  try {
    const { values, positionals } = parseArgs({ args: [...args], options, allowPositionals: true })
    if (values.help === true) return { help: true } as const
    if (positionals.length > 1) return { error: "Expected one directory" } as const
    if (values.record) {
      const conflict = Object.keys(values).find((name) => name !== "record" && name !== "approve")
      if (conflict !== undefined) return { error: `--record cannot be used with --${conflict}` } as const
    }
    if (values.continue && values.resume) return { error: "Choose --continue or --resume" } as const
    if (values.print !== undefined && values.resume) {
      return { error: "--resume opens a picker; use --continue with --print" } as const
    }
    if (values.model !== undefined && values.model.trim() === "") return { error: "--model needs a model" } as const
    if (values.print !== undefined && values.print.trim() === "") return { error: "--print needs a prompt" } as const
    if (values.box !== undefined && !validBox(values.box)) {
      return { error: "--box needs owner/repo/workspace-id" } as const
    }
    const directory = resolve(cwd, positionals[0] ?? ".")
    try {
      if (!statSync(directory).isDirectory()) return { error: `Not a directory: ${directory}` } as const
    } catch {
      // A quoted sentence is a prompt without its flag.
      const hint = /\S\s+\S/.test(positionals[0] ?? "") ? ". To ask a question, use --print <prompt>" : ""
      return { error: `Cannot open directory: ${directory}${hint}` } as const
    }
    return { values, cwd: directory } as const
  } catch (error) {
    return { error: refusal(args, error) } as const
  }
}

/** Validate the environment and streams before loading the agent, host or session modules. */
export const configure = (
  parsed: Extract<ReturnType<typeof parse>, { cwd: string }>,
  env: Readonly<Record<string, string | undefined>>,
  terminal: boolean
) => {
  const { values } = parsed
  if (values.record) {
    // The launcher can supply an approval default. Inspection runs no actions.
    const mode = ApprovalMode.mode({}, { print: false, flag: values.approve })
    if (typeof mode === "object") return mode
    return { record: parsed.cwd } as const
  }
  const box = values.box ?? (env.SMITHERS_BOX || undefined)
  if (box !== undefined && !validBox(box)) return { error: "SMITHERS_BOX needs owner/repo/workspace-id" } as const
  const plugin = values.plugin ?? (box === undefined ? undefined : "workspace")
  if (plugin !== undefined && plugin !== "workspace" && plugin !== "supervised") {
    return { error: "--plugin must be workspace or supervised" } as const
  }
  const approvals = ApprovalMode.mode(env, { print: values.print !== undefined, flag: values.approve })
  if (typeof approvals === "object") return approvals
  const budget = Budget.policy(env, { tokens: values["budget-tokens"], daily: values["budget-daily-tokens"] })
  if (budget !== undefined && "error" in budget) return budget
  if (values.print === undefined && !terminal) {
    return { error: "Interactive mode requires a terminal. Use --print <prompt>." } as const
  }
  const mode = plugin === undefined ? "deny" : approvals
  return { ...parsed, box, plugin, approvals: mode, budget } as const
}
