#!/usr/bin/env bun
/**
 * The TUI entry. Static imports link before any code runs, so an old Bun fails
 * with an unexplained `No such built-in module: node:sqlite`; this checks the
 * runtime first and loads the TUI only once it can run.
 */
import { resolve } from "node:path"
import * as Runtime from "./runtime-version.ts"

const problem = Runtime.problem(process.versions)
if (problem !== undefined) {
  process.stderr.write(`${problem}\n`)
  process.exit(1)
}
// Handle help and invalid arguments before loading the model, session and flow runtime.
const Cli = await import("./cli.ts")
const parsed = Cli.parse(process.argv.slice(2), process.cwd())
if ("help" in parsed) {
  console.log(Cli.usage)
  process.exit(0)
}
if ("error" in parsed) {
  console.error(`${parsed.error}\nRun smithers-tui --help for usage.`)
  process.exit(1)
}
const configured = Cli.configure(parsed, process.env, Boolean(process.stdin.isTTY && process.stdout.isTTY))
if ("error" in configured) {
  console.error(configured.error)
  process.exit(1)
}
if (configured.record !== undefined) {
  // A slow session read must not create debug.log, even with tracing enabled.
  process.env.SMITHERS_DEBUG = "false"
  // Interactive sessions resolve relative storage after switching to the project.
  const sessions = process.env.SMITHERS_TUI_SESSION_DIR
  if (sessions !== undefined) process.env.SMITHERS_TUI_SESSION_DIR = resolve(configured.record, sessions)
  const { inspect } = await import("./record-command.ts")
  const result = inspect(configured.record)
  if ("error" in result) {
    console.error(result.error)
    process.exitCode = 1
  } else {
    process.stdout.write(`${result.json}\n`)
  }
} else {
  if (!process.versions.bun) await (await import("./compiled.ts")).enable()
  const { run } = await import("./run.tsx")
  await run(configured)
}
