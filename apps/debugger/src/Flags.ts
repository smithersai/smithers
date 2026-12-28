/**
 * The flags this program reads before Incur sees the rest. A value that is
 * missing or wrong stops the start: `--data --ui` must never create a
 * directory named `--ui`, and a bad port must never look like a busy one.
 */
import * as os from "node:os"
import * as path from "node:path"

export class FlagError extends Error {}

export interface Flags {
  /** What is left for Incur: a command and its options. */
  readonly argv: ReadonlyArray<string>
  readonly dataDir: string
  /** Whether the caller named the data directory, rather than taking the default. */
  readonly chosen: boolean
  readonly port: number
  /** The UI switch, when the caller sets it. */
  readonly ui: boolean | undefined
  readonly mode: "serve" | "stdio" | "link" | "command"
}

/** Takes `--flag value` or `--flag=value` out of `argv`. */
const take = (argv: Array<string>, flag: string): string | undefined => {
  const index = argv.findIndex((entry) => entry === flag || entry.startsWith(`${flag}=`))
  if (index === -1) return undefined
  const joined = argv[index] !== flag
  const [first, second] = argv.splice(index, joined ? 1 : 2)
  const value = joined ? first!.slice(flag.length + 1) : second
  if (value === undefined || value === "" || value.startsWith("--")) throw new FlagError(`${flag} needs a value`)
  return value
}

const has = (argv: Array<string>, flag: string): boolean => {
  const index = argv.indexOf(flag)
  if (index === -1) return false
  argv.splice(index, 1)
  return true
}

const portOf = (text: string, name: string): number => {
  const port = Number(text)
  if (!/^\d+$/.test(text) || port < 1 || port > 65_535) throw new FlagError(`${name} takes a whole number from 1 to 65535, not "${text}"`)
  return port
}

export const parse = (args: ReadonlyArray<string>, env: Readonly<Record<string, string | undefined>>): Flags => {
  const argv = [...args]
  const data = take(argv, "--data")
  const port = take(argv, "--port")
  const on = has(argv, "--ui")
  const off = has(argv, "--no-ui")
  // An empty variable counts as unset: resolved as a path it would name the current directory.
  const chosen = data ?? (env.SMITHERS_DEBUGGER_DATA || undefined)
  const envPort = env.SMITHERS_DEBUGGER_PORT || undefined
  return {
    argv,
    dataDir: path.resolve(chosen ?? path.join(os.homedir(), ".smithers", "debugger")),
    chosen: chosen !== undefined,
    port: port !== undefined ? portOf(port, "--port") : envPort !== undefined ? portOf(envPort, "SMITHERS_DEBUGGER_PORT") : 4317,
    ui: on ? true : off ? false : undefined,
    mode: argv.includes("--mcp") ? "stdio" : argv[0] === "serve" ? "serve" : argv[0] === "link" ? "link" : "command"
  }
}
