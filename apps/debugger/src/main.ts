/**
 * One program, three ways in: `serve` keeps the loopback listener up, `--mcp`
 * speaks MCP on stdio, and any other arguments run one command. The first
 * process to take the port hosts the engine; later ones send their commands
 * to it, so a run started from any of them shows in the one UI.
 */
import * as Catalog from "./Catalog.ts"
import * as Core from "./core/Core.ts"
import * as Store from "./core/Store.ts"
import * as Flags from "./Flags.ts"
import * as Session from "./Session.ts"

const note: Session.Note = (text) => process.stderr.write(`${text}\n`)

const stop = (error: unknown, code = 1): never => {
  note(`smithers-debugger: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(code)
}

const flags = (() => {
  try {
    return Flags.parse(process.argv.slice(2), process.env)
  } catch (error) {
    return stop(error, 2)
  }
})()
const url = Session.urlOf(flags.port)

/** Sets the UI switch of a debugger this process joined. */
const setUi = async (dispatch: Catalog.Dispatch): Promise<void> => {
  if (flags.ui === undefined) return
  try {
    await dispatch("ui/set", { enabled: flags.ui })
  } catch (error) {
    // An MCP client needs the commands, not the UI.
    if (flags.mode !== "stdio") throw error
    note(`smithers-debugger: the UI switch did not change (${error instanceof Error ? error.message : "error"}); continuing`)
  }
}

/** Prints the address that signs a browser in to the running debugger. */
const link = async (): Promise<void> => {
  const found = await Session.probe(flags.port)
  if (typeof found !== "object") throw new Error(`No debugger serves ${url}`)
  Session.refuseOther(flags, found.dataDir)
  const token = Store.readToken(found.dataDir)
  if (token === undefined) throw new Error(`The token in ${found.dataDir} cannot be read`)
  if (!found.ui) note("The UI is off. Turn it on with: ui set --enabled true")
  process.stdout.write(`${Session.linkOf(url, token)}\n`)
}

/** Keeps a session open: over HTTP until a signal, or over stdio until its client leaves. */
const stay = async (): Promise<void> => {
  const session = await Session.open(flags, note)
  let leaving = false
  const leave = async () => {
    if (leaving) return
    leaving = true
    await session.close()
    process.exit(0)
  }
  if (!session.hosting()) await setUi(session.dispatch)
  if (flags.mode === "serve") {
    if (!session.hosting()) {
      note(`smithers-debugger already serves ${url} (MCP ${url}/mcp)`)
      return leave()
    }
  } else {
    process.stdin.once("end", () => void leave())
  }
  process.once("SIGINT", () => void leave())
  process.once("SIGTERM", () => void leave())
  if (flags.mode === "stdio") await (await Catalog.make(session.dispatch)).serve([...flags.argv])
}

/** Runs one command: in the debugger that serves the port, or here, waiting for the runs it started. */
const once = async (): Promise<void> => {
  const found = await Session.probe(flags.port)
  let code = 0
  const exit = { exit: (value: number) => { code = value } }
  if (typeof found === "object") {
    Session.refuseOther(flags, found.dataDir)
    const dispatch = Catalog.remote(url, () => Store.readToken(found.dataDir))
    await setUi(dispatch)
    const cli = await Catalog.make(dispatch)
    await cli.serve([...flags.argv], exit)
    await cli.close()
    process.exit(code)
  }
  let core: Core.Core | undefined
  const open = (readOnly: boolean): Core.Core =>
    core ??= Core.make({ dataDir: flags.dataDir, hostId: Session.hostId, readOnly, holder: `a command (process ${process.pid})` })
  if (flags.ui !== undefined) open(false).store.setConfig({ ui: flags.ui })
  const cli = await Catalog.make((name, input) => Session.local(open(Core.reads.has(name)))(name, input))
  await cli.serve([...flags.argv], exit)
  await core?.engine.idle()
  await cli.close()
  await core?.close()
  process.exit(code)
}

await (flags.mode === "link" ? link() : flags.mode === "command" ? once() : stay()).catch(stop)
