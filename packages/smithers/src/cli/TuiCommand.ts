/**
 * Terminal entry points for Smithers Agent.
 * @since 1.0.0
 */

import type { makeCli } from "@smthrs/build-cli/Cli"
import { hasGlobalFlag } from "@smthrs/build-cli/Positionals"
import { z } from "incur"
import * as CliError from "../CliError.ts"
import type { Runtime } from "./ControlBridge.ts"
import * as Presentation from "./Presentation.ts"

const args = z.object({ directory: z.string().optional().describe("Working directory (defaults to cwd)") })
const options = z.object({
  model: z.string().optional().describe("Chat model as provider:model"),
  continue: z.boolean().default(false).describe("Continue the latest session in the directory"),
  resume: z.boolean().default(false).describe("Pick a session to continue"),
  print: z.string().optional().describe("Answer one prompt, print it, and exit"),
  record: z.boolean().optional().describe("Print the latest session's change record as JSON without a model call"),
  plugin: z.enum(["workspace", "supervised"]).optional().describe("Enable workspace tools or supervised workers"),
  approve: z.enum(["all", "ask", "deny"]).optional().describe("Approval mode for consequential calls"),
  budgetTokens: z.string().optional().describe("Token cap per turn and worker (default 200M, 0 or none disables)"),
  budgetDailyTokens: z.string().optional().describe(
    "Token cap per UTC day on this machine (default 2B, 0 or none disables)"
  ),
  box: z.string().optional().describe("Run worker tools in a Smithers Cloud workspace (owner/repo/id)"),
  environment: z.string().optional().describe("Run in a saved environment or ssh://[user@]host/absolute/path")
})

const approval = (name: "code" | "tui", flags: z.output<typeof options>, preset: string | undefined) => {
  // Incur coerces --record=true to true and every other inline value to false.
  if (flags.record === false || hasGlobalFlag("record=true")) {
    throw new CliError.UsageError({ message: "--record takes no value" })
  }
  if (flags.record) {
    const conflict =
      (["plugin", "print", "continue", "resume", "model", "budgetTokens", "budgetDailyTokens", "box"] as const)
        .find((key) => flags[key] !== undefined && flags[key] !== false)
    if (conflict) {
      const flag = conflict.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)
      throw new CliError.UsageError({ message: `--record cannot be used with --${flag}` })
    }
    return flags.approve
  }
  // Keep the original launcher's validation, exit status and environment defaults.
  if (name === "tui") return flags.approve
  if (flags.continue && flags.resume) throw new CliError.UsageError({ message: "Choose --continue or --resume" })
  if (flags.print !== undefined) {
    if (flags.resume) {
      throw new CliError.UsageError({ message: "--resume opens a picker; use --continue with --print" })
    }
    if (flags.approve === "ask") throw new CliError.UsageError({ message: "--approve ask needs the interactive TUI" })
    if (!flags.print.trim()) throw new CliError.UsageError({ message: "--print needs a prompt" })
    return flags.approve ?? "deny"
  }
  return flags.approve ?? (preset === "deny" ? "deny" : "ask")
}

/**
 * Both commands use the same launcher, including in a saved environment.
 * @category commands
 * @since 1.0.0
 */
export const registerTuiCommands = (cli: ReturnType<typeof makeCli>, runtime: Runtime): void => {
  for (const name of ["code", "tui"] as const) {
    cli.command(name, {
      description: name === "code" ? "Start Smithers Agent in the terminal" : "Open the terminal coding agent",
      mcp: false,
      args,
      options: name === "code"
        ? options.extend({
          approve: options.shape.approve.describe(
            "Defaults to --approve ask interactively and --approve deny with --print"
          )
        })
        : options,
      alias: { model: "m", continue: "c", resume: "r", print: "p" },
      run: (c) =>
        Presentation.guard(c, async () => {
          const approve = approval(name, c.options, (runtime.environment ?? process.env).SMITHERS_TUI_APPROVE)
          const Tui = await import("../commands/Tui.ts")
          const status = await Tui.run(
            { ...c.options, directory: c.args.directory, approve },
            runtime.environment ?? process.env,
            undefined,
            undefined,
            runtime.signal
          )
          runtime.exit?.(status)
          if (c.options.record) Presentation.stdoutHandled()
        })
    })
  }
}
