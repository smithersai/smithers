/**
 * Which process answers a session's commands. One process hosts: it holds the
 * data directory's lock and the port, runs the engine and serves the UI. Every
 * other is its client, and takes over as host when a command finds it gone, so
 * closing one agent's session never breaks another's.
 */
import * as Catalog from "./Catalog.ts"
import * as Core from "./core/Core.ts"
import * as Store from "./core/Store.ts"
import type { Flags } from "./Flags.ts"
import * as Server from "./Server.ts"
import * as UiBuild from "./UiBuild.ts"

/** The id every process that opens a data directory gives the engine, so a later one can resume an earlier one's runs. */
export const hostId = "smithers-debugger"

export type Note = (text: string) => void

const messageOf = (error: unknown): string => error instanceof Error ? error.message.split("\n")[0]! : "error"

export const urlOf = (port: number): string => `http://127.0.0.1:${port}`

/** What answers on a port: a debugger, another program, or nothing in time. */
export type Found = { readonly dataDir: string; readonly ui: boolean } | "other" | "none"

export const probe = async (port: number): Promise<Found> => {
  let response: Response
  try {
    response = await fetch(`${urlOf(port)}/health`, { signal: AbortSignal.timeout(1500) })
  } catch {
    return "none"
  }
  try {
    const body = await response.json() as { readonly name?: string; readonly dataDir?: string; readonly ui?: boolean }
    return response.ok && body.name === Catalog.name ? { dataDir: body.dataDir ?? "", ui: body.ui === true } : "other"
  } catch {
    return "other"
  }
}

/** Refuses a debugger that serves another data directory than the one the caller named. */
export const refuseOther = (flags: Flags, dataDir: string): void => {
  if (!flags.chosen || dataDir === flags.dataDir) return
  throw new Catalog.DispatchError(
    "port_in_use",
    `${urlOf(flags.port)} serves ${dataDir}, not ${flags.dataDir}. Pass another --port, or drop --data to use that debugger.`
  )
}

/** Answers a command from a core in this process. */
export const local = (core: Core.Core): Catalog.Dispatch => (name, input) => {
  const command = core.commands[name]
  if (command === undefined) throw new Catalog.DispatchError("unknown_command", `No command "${name}"`)
  return command(input)
}

interface Place {
  readonly dispatch: Catalog.Dispatch
  readonly dataDir: string
  /** Set while this process hosts. */
  readonly close?: () => Promise<void>
}

/** Hosts the debugger in this process, or answers `undefined` when the port is taken. */
const host = async (flags: Flags, dataDir: string, note: Note): Promise<Place | undefined> => {
  const url = urlOf(flags.port)
  let server: Server.Server | undefined
  let uiDir: string | undefined
  const core = Core.make({
    dataDir,
    hostId,
    holder: `the debugger at ${url} (process ${process.pid})`,
    url: () => server?.url ?? null,
    onUi: async (enabled) => {
      uiDir = enabled ? await UiBuild.ensure() : undefined
      return enabled && server !== undefined ? server.url : null
    }
  })
  let release!: () => void
  const ready = new Promise<void>((resolve) => {
    release = resolve
  })
  const dispatch = local(core)
  const cli = await Catalog.make(dispatch)
  const close = async () => {
    await server?.close()
    await cli.close()
    await core.close()
  }
  try {
    // The port is taken before the slow part, so a second session starting now finds this one and joins.
    // Its commands wait until the unfinished runs are back on their own revisions.
    server = await Server.listen({ port: flags.port, token: core.store.token, cli, dataDir, ready, ui: () => uiDir })
    if (flags.ui !== undefined) core.store.setConfig({ ui: flags.ui })
    if (core.store.config().ui) {
      try {
        uiDir = await UiBuild.ensure()
      } catch (error) {
        note(`smithers-debugger: the UI did not build (${messageOf(error)}); serving without it`)
      }
    }
    const resumed = await core.recover()
    release()
    note(`smithers-debugger serving ${url}`)
    note(`  MCP   ${url}/mcp`)
    // The link signs a person in, so it goes to their terminal and never to a log.
    note(`  UI    ${uiDir === undefined ? "off (ui set --enabled true)" : flags.mode === "serve" && process.stderr.isTTY ? linkOf(url, core.store.token) : `${url}/`}`)
    note(`  data  ${dataDir}${resumed > 0 ? `  (resumed ${resumed} runs)` : ""}`)
  } catch (error) {
    release()
    await close()
    if ((error as NodeJS.ErrnoException).code === "EADDRINUSE") return undefined
    throw error
  }
  return { dispatch, dataDir, close }
}

/** The UI's address with the token that signs a browser in. A fragment stays in the browser. */
export const linkOf = (url: string, token: string): string => `${url}/#token=${token}`

/** How long a start waits for a debugger that is starting or stopping beside it. */
const settleMs = 5000

/** Joins the debugger on the port, or becomes it. */
const place = async (flags: Flags, dataDir: string, note: Note): Promise<Place> => {
  const deadline = Date.now() + settleMs
  for (;;) {
    const found = await probe(flags.port)
    if (typeof found === "object") {
      refuseOther(flags, found.dataDir)
      return { dispatch: Catalog.remote(urlOf(flags.port), () => Store.readToken(found.dataDir)), dataDir: found.dataDir }
    }
    let refusal: Error
    try {
      const hosting = await host(flags, dataDir, note)
      if (hosting !== undefined) return hosting
      refusal = new Catalog.DispatchError("port_in_use", `Another program holds 127.0.0.1:${flags.port}. Pass --port.`)
      if (found === "other") throw refusal
    } catch (error) {
      if (!(error instanceof Store.StoreError) || error.code !== "data_in_use") throw error
      refusal = error
    }
    if (Date.now() >= deadline) throw refusal
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

export interface Session {
  readonly dispatch: Catalog.Dispatch
  /** Whether this process hosts now. */
  readonly hosting: () => boolean
  readonly close: () => Promise<void>
}

export const open = async (flags: Flags, note: Note): Promise<Session> => {
  let current = await place(flags, flags.dataDir, note)
  let moving: Promise<Place> | undefined
  const dispatch: Catalog.Dispatch = async (name, input) => {
    for (;;) {
      const used = current
      try {
        return await used.dispatch(name, input)
      } catch (error) {
        // Only a command that never arrived is sent again: one that did may have started a run.
        if (!(error instanceof Catalog.DispatchError) || error.code !== "host_gone") throw error
      }
      if (current !== used) continue
      // The scripts and runs this session has seen are in the old host's directory, whatever this one was given.
      moving ??= place(flags, used.dataDir, note).finally(() => {
        moving = undefined
      })
      current = await moving
    }
  }
  return {
    dispatch,
    hosting: () => current.close !== undefined,
    close: async () => {
      // A takeover that is under way ends first, so its lock and port are released too.
      if (moving !== undefined) current = await moving.catch(() => current)
      await current.close?.()
    }
  }
}
