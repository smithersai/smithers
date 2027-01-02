import { sep } from "node:path"

const windows = process.platform === "win32"

const shellQuote = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`

// TestRunner always invokes Bash, including Git Bash on Windows. A drive
// path must survive shell parsing as one word, even under Program Files.
export const nodeCommand = shellQuote(process.execPath.split(sep).join("/"))

/**
 * A command line that runs `script` in Node through the platform's own shell,
 * which is `cmd.exe` on Windows. Only `"` quotes there, a newline ends the
 * command and `%` expands even inside quotes, so a script holds none of them.
 */
export const nodeScript = (script: string): string =>
  windows ? `"${process.execPath}" -e "${script}"` : `${shellQuote(process.execPath)} -e ${shellQuote(script)}`

/**
 * `args` as Node must be given them for a shell to receive them unchanged.
 * An MSYS program splits its own command line, where a bare `'` or `*` is
 * syntax, and Node leaves both bare. Inside double quotes only `"` and `\`
 * need escaping. Pass them with `windowsVerbatimArguments`, which keeps Node
 * from quoting them a second time.
 */
export const shellArguments = (args: ReadonlyArray<string>): ReadonlyArray<string> =>
  windows ? args.map((arg) => `"${arg.replace(/["\\]/g, "\\$&")}"`) : args
