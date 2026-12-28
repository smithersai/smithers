/**
 * CLI flags and report formatting shared with the standalone planner.
 *
 * @since 1.0.0-rc.30
 */

import { resolve } from "node:path"
import * as Report from "../../Report.ts"
import type { Flags } from "../Command.ts"
import * as Options from "../Options.ts"

const count = (label: string, total: number): string => `${total} ${label}${total === 1 ? "" : "s"}`

/**
 * Renders a report for a person or for a script.
 *
 * The human rendering is a summary, not the report: `report.md` is the report,
 * and the last line says where it is.
 *
 * @category conversions
 * @since 1.0.0-rc.0
 */
export const render = (
  report: Report.MigrationReport,
  format: "human" | "json",
  reportDirectory?: string
): string => {
  if (format === "json") return Report.toJson(report)
  const byStatus = (status: Report.UnitReport["status"]): number =>
    report.units.filter((unit) => unit.status === status).length
  const lines: Array<string> = [
    `smithers-migrate ${report.mode}: ${report.root}`,
    "",
    `Units: ${byStatus("planned")} planned, ${byStatus("migrated")} migrated, ${byStatus("failed")} failed, ${
      byStatus("blocked")
    } blocked.`,
    `Constructs: ${count("row", report.inventory.length)} across ${count("mapping decision", report.mapping.length)}.`,
    `Run state: ${report.runState.verdict}.`
  ]
  if (report.runState.instructions.length > 0) {
    lines.push("", "Run state the operator owns:")
    for (const instruction of report.runState.instructions) lines.push(`  - ${instruction}`)
  }
  const must = report.followUps.filter((entry) => entry.severity === "must")
  if (must.length > 0) {
    lines.push("", `Must be settled by a person (${must.length}):`)
    for (const entry of must.slice(0, 10)) lines.push(`  - ${entry.text}`)
    if (must.length > 10) lines.push(`  ... and ${must.length - 10} more in the report`)
  }
  lines.push(
    "",
    `${count("unresolved item", report.unresolved.length)}, ${
      count("unsupported construct", report.unsupported.length)
    }.`
  )
  if (reportDirectory !== undefined && report.mode !== "scan") {
    lines.push(`Report: ${reportDirectory}/report.md`)
  }
  lines.push(`Exit ${report.exitCode}.`)
  return lines.join("\n")
}

/**
 * The directory this run wrote its report into.
 *
 * @category accessors
 * @since 1.0.0-rc.0
 */
export const reportDirectory = (options: Options.MigrateOptions): string =>
  `${options.root}/${Options.reportDir(options)}`

const list = (value: string | undefined): ReadonlyArray<string> | undefined =>
  value === undefined ? undefined : value.split(",").map((entry) => entry.trim()).filter((entry) => entry !== "")

/**
 * Turns parsed flags into the flow's payload.
 *
 * `--scan` wins over `--apply` when both are given: of two contradictory
 * instructions, the safer one is the one to obey.
 *
 * `environment` is where the three state paths come from (`SMITHERS_HOME`,
 * `HOME`, `TMPDIR`); nothing else in it reaches the payload.
 *
 * @category conversions
 * @since 1.0.0-rc.0
 */
export const optionsOf = (
  flags: Flags,
  cwd: string,
  environment: Readonly<Record<string, string | undefined>> = {}
): Options.MigrateOptions => {
  const state = Options.stateOf(environment)
  const unsafe = flags.allowUnsafe
  const units = list(flags.unit)
  // One empty value is how a shell says "none": `--verify-typecheck ""` runs no
  // typecheck, where the flag's absence keeps whatever the project implies.
  const typecheck = flags.verifyTypecheck === undefined || flags.verifyTypecheck.length === 0
    ? undefined
    : flags.verifyTypecheck.filter((entry) => entry.trim() !== "")
  const commands = {
    ...(flags.verifyInstall === undefined ? {} : { install: flags.verifyInstall }),
    ...(flags.verifyFormat === undefined ? {} : { format: flags.verifyFormat }),
    ...(typecheck === undefined ? {} : { typecheck }),
    ...(flags.verifyTest === undefined ? {} : { test: flags.verifyTest })
  }
  return {
    // The CLI passes its positional target as both values, so an explicit path
    // must resolve from the process rather than treating that target as a base.
    root: resolve(flags.root ?? cwd),
    mode: flags.scan ? "scan" : flags.apply ? "apply" : "plan",
    ...(flags.seat === undefined ? {} : { seat: flags.seat }),
    ...(unsafe === undefined
      ? {}
      : { allowUnsafe: unsafe.trim() === "all" ? "all" as const : list(unsafe) ?? [] }),
    ...(flags.acknowledgeRunState ? { acknowledgeRunState: true } : {}),
    ...(flags.allowNoVcs ? { allowNoVcs: true } : {}),
    ...(flags.keepOldSources ? { keepOldSources: true } : {}),
    ...(units === undefined ? {} : { units }),
    ...(flags.maxRepairRounds === undefined ? {} : { maxRepairRounds: flags.maxRepairRounds }),
    ...(flags.reportDir === undefined ? {} : { reportDir: flags.reportDir }),
    ...(flags.flowsDir === undefined ? {} : { layout: { flowsDir: flags.flowsDir } }),
    ...(Object.keys(commands).length === 0 ? {} : { commands }),
    ...(state === undefined ? {} : { state })
  }
}
