/**
 * One program, three ways in: `serve` keeps the loopback listener up, `--mcp`
 * speaks MCP on stdio, and any other arguments run one command. The first
 * process to take the port hosts the engine; later ones send their commands
 * to it, so a run started from any of them shows in the one UI.
 */
import * as os from "node:os"
import * as path from "node:path"
import * as Catalog from "./Catalog.ts"
import * as Core from "./core/Core.ts"
import * as Server from "./Server.ts"
import * as UiBuild from "./UiBuild.ts"

const take = (argv: Array<string>, flag: string): string | undefined => {
  const index = argv.indexOf(flag)
  if (index === -1) return undefined
  const [, value] = argv.splice(index, 2)
  return value
}

const has = (argv: Array<string>, flag: string): boolean => {
  const index = argv.indexOf(flag)
  if (index === -1) return false
  argv.splice(index, 1)
  return true
}

const argv = process.argv.slice(2)
const chosenData = take(argv, "--data") ?? process.env.SMITHERS_DEBUGGER_DATA
const dataDir = path.resolve(chosenData ?? path.join(os.homedir(), ".smithers", "debugger"))
const port = Number(take(argv, "--port") ?? process.env.SMITHERS_DEBUGGER_PORT ?? 4317)
const uiOn = has(argv, "--ui")
const uiOff = has(argv, "--no-ui")
const stdio = argv.includes("--mcp")
const serve = argv[0] === "serve"
const note = (text: string) => process.stderr.write(`${text}\n`)

/** The commands that start or change a run, and so need unfinished runs recovered first. */
const drivesRuns: ReadonlySet<string> = new Set(["script/run", "script/skill/run", "run/cancel", "run/retry"])

/** The data directory of the debugger serving `url`, or `undefined` when none answers there. */
const serving = async (url: string): Promise<string | undefined> => {
  try {
    const response = await fetch(`${url}/health`, { signal: AbortSignal.timeout(1500) })
    const body = await response.json() as { name?: string; dataDir?: string }
    return response.ok && body.name === Catalog.name ? body.dataDir ?? "" : undefined
  } catch {
    return undefined
  }
}

const url = `http://127.0.0.1:${port}`

const host = await serving(url)

if (host !== undefined && chosenData !== undefined && host !== dataDir) {
  note(`smithers-debugger: ${url} serves ${host}, not ${dataDir}. Pass another --port, or drop --data to use that debugger.`)
  process.exit(1)
}

if (host !== undefined) {
  // A debugger already hosts this port: be its client.
  const cli = await Catalog.make(Catalog.remote(url))
  if (uiOn || uiOff) {
    try {
      await Catalog.remote(url)("ui/set", { enabled: uiOn })
    } catch (error) {
      // An MCP client needs the commands, not the UI.
      if (!stdio) throw error
      note(`smithers-debugger: the UI switch did not change (${error instanceof Error ? error.message : "error"}); continuing`)
    }
  }
  if (serve) {
    note(`smithers-debugger already serves ${url} (MCP ${url}/mcp)`)
  } else {
    await cli.serve(argv)
  }
  if (!stdio) await cli.close()
} else if (!serve && !stdio) {
  // One command with no host running: run it here, and let its runs finish before leaving.
  const core = Core.make({ dataDir, hostId: "smithers-debugger" })
  // A command that only reads must not resume a run and then wait for it.
  let recovered: Promise<number> | undefined
  const cli = await Catalog.make(async (name, input) => {
    const command = core.commands[name]
    if (command === undefined) throw new Catalog.DispatchError("unknown_command", `No command "${name}"`)
    if (drivesRuns.has(name)) await (recovered ??= core.recover())
    return command(input)
  })
  if (uiOn || uiOff) core.store.setConfig({ ui: uiOn })
  let code = 0
  await cli.serve(argv, { exit: (value: number) => { code = value } })
  await core.engine.idle()
  await cli.close()
  await core.close()
  process.exit(code)
} else {
  let server: Server.Server | undefined
  let uiDir: string | undefined
  const core = Core.make({
    dataDir,
    hostId: "smithers-debugger",
    url: () => server?.url ?? null,
    onUi: async (enabled) => {
      uiDir = enabled ? await UiBuild.ensure() : undefined
      return enabled && server !== undefined ? server.url : null
    }
  })
  if (uiOn || uiOff) core.store.setConfig({ ui: uiOn })
  // Runs are recovered only once this process holds the port. Commands that arrive before then
  // wait, so none can register a revision ahead of an unfinished run's own.
  let release!: () => void
  const recovered = new Promise<void>((resolve) => {
    release = resolve
  })
  const cli = await Catalog.make(async (name, input) => {
    const command = core.commands[name]
    if (command === undefined) throw new Catalog.DispatchError("unknown_command", `No command "${name}"`)
    await recovered
    return command(input)
  })
  if (core.store.config().ui) {
    try {
      uiDir = await UiBuild.ensure()
    } catch (error) {
      note(`smithers-debugger: the UI did not build (${error instanceof Error ? error.message.split("\n")[0] : "error"}); serving without it`)
    }
  }
  try {
    server = await Server.listen({ port, cli, dataDir, ui: () => uiDir })
  } catch (error) {
    note(`smithers-debugger: cannot listen on 127.0.0.1:${port} (${(error as NodeJS.ErrnoException).code ?? "error"}). Another program holds the port; pass --port.`)
    await core.close()
    process.exit(1)
  }
  const resumed = await core.recover()
  release()
  note(`smithers-debugger serving ${server.url}`)
  note(`  MCP   ${server.url}/mcp`)
  note(`  UI    ${uiDir === undefined ? "off (ui set --enabled true)" : `${server.url}/`}`)
  note(`  data  ${dataDir}${resumed > 0 ? `  (resumed ${resumed} runs)` : ""}`)
  const shutdown = async () => {
    await server?.close()
    await cli.close()
    await core.close()
    process.exit(0)
  }
  process.once("SIGINT", () => void shutdown())
  process.once("SIGTERM", () => void shutdown())
  if (stdio) {
    process.stdin.once("end", () => void shutdown())
    await cli.serve(argv)
  }
}
