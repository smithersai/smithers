/**
 * `smthrs try`: the practice repair on this machine, and what to do next.
 *
 * @since 1.0.0
 */

import { Effect } from "effect"
import * as Presentation from "../cli/Presentation.ts"
import type * as CliError from "../CliError.ts"
import type * as Environment from "../Environment.ts"
import * as Try from "../Try.ts"

/**
 * Runs the practice repair with this machine's files and runtime.
 *
 * @category constructors
 * @since 1.0.0
 */
export const practice = (environment: Environment.Source): Effect.Effect<Try.Report, CliError.Refused> =>
  Try.run.pipe(Effect.provide(Try.layer(environment)))

/** The folder rather than the page, because its address fits an 80-column frame unbroken. */
const guides = "https://github.com/smithersai/smithers/tree/main/packages/smithers/docs"

/** Shows a built-in flow's prompt about the failure this report just printed. */
const preview = (report: Try.Report): Presentation.Next => {
  const failure = JSON.stringify({ args: `${report.check} failed: ${report.before.output}` })
  return {
    command: `pack try explain-failure --data ${Presentation.quote(failure)}`,
    description: "Preview the prompt a built-in flow would send about this failure; calls no model and writes nothing"
  }
}

/**
 * How a person sees the report, and how they continue: in their own
 * repository, or with a built-in flow that needs no model to preview.
 *
 * @category formatting
 * @since 1.0.0
 */
export const rendering = (report: Try.Report): Presentation.Rendering => ({
  human: [
    Try.render(report),
    "",
    "In your project directory, run smthrs code --plugin workspace.",
    "Connect a model there. Review each edit and command before approving.",
    "",
    "Without a model, run smthrs pack try to preview the prompt a built-in",
    "flow would send about the failure above. It writes nothing.",
    "",
    "To make your first agent run and save it as a flow, read save-as-flow.md:",
    guides
  ].join("\n"),
  next: [
    { command: "code --plugin workspace", description: "Open the coding agent in this project" },
    preview(report)
  ]
})
