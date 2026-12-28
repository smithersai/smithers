/** What the process tests share: the program, free ports, clients and scripts. Nothing here is mocked. */
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { type ChildProcess, execFile, spawn } from "node:child_process"
import * as fs from "node:fs"
import * as net from "node:net"
import * as os from "node:os"
import * as path from "node:path"
import { fileURLToPath } from "node:url"

export const bin = fileURLToPath(new URL("../bin/smithers-debugger.mjs", import.meta.url))

export const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const probe = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as net.AddressInfo
      probe.close(() => resolve(port))
    })
  })

export const makeDataDir = (): string => fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "smithers-debugger-"))

/** The header a command needs, read as a client reads it. */
export const authorization = (dataDir: string): Record<string, string> => {
  const file = path.join(dataDir, "token")
  return { authorization: `Bearer ${fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim() : ""}` }
}

/** Polls `read` until it answers something other than `undefined`. */
export const until = async <A>(what: string, read: () => Promise<A | undefined> | A | undefined, timeoutMs = 60_000): Promise<A> => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = await read()
    if (value !== undefined) return value
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`Timed out waiting for ${what}`)
}

/** Calls one command through MCP's `tools/call`, as an agent does. */
export const call = async <A = any>(client: Client, name: string, args: Record<string, unknown> = {}): Promise<A> => {
  const result = await client.callTool({ name: "call_write_tool", arguments: { name, arguments: args } })
  const text = (result.content as Array<{ text: string }>)[0]!.text
  if (result.isError === true) throw new Error(text)
  return JSON.parse(text) as A
}

/** One data directory and port, and the processes started on them. */
export const makeBench = async () => {
  const dataDir = makeDataDir()
  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  const place = ["--port", String(port), "--data", dataDir]
  const children: Array<ChildProcess> = []
  const clients: Array<Client> = []

  const serve = async (...flags: Array<string>): Promise<ChildProcess> => {
    const child = spawn(process.execPath, [bin, "serve", ...place, ...flags], { stdio: ["ignore", "ignore", "pipe"] })
    children.push(child)
    await until("the debugger to serve", async () => {
      if (child.exitCode !== null) throw new Error(`serve exited with ${child.exitCode}`)
      return (await fetch(`${url}/health`).catch(() => undefined))?.ok === true ? true : undefined
    })
    return child
  }

  const stop = async (child: ChildProcess, signal: NodeJS.Signals): Promise<void> => {
    if (child.exitCode !== null || child.signalCode !== null) return
    const exited = new Promise((resolve) => child.once("exit", resolve))
    child.kill(signal)
    await exited
  }

  /** An agent's session over stdio. */
  const session = async (...flags: Array<string>): Promise<Client> => {
    const client = new Client({ name: "debugger-test", version: "0.0.0" })
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [bin, "--mcp", ...place, ...flags], stderr: "ignore" }))
    clients.push(client)
    return client
  }

  /** One command in its own process, as a shell runs it. */
  const cli = (...args: Array<string>): Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string; readonly ms: number }> => {
    const began = Date.now()
    return new Promise((resolve) => {
      execFile(process.execPath, [bin, ...args, ...place], { timeout: 90_000 }, (error, stdout, stderr) =>
        resolve({ code: error === null ? 0 : typeof error.code === "number" ? error.code : -1, stdout, stderr, ms: Date.now() - began }))
    })
  }

  /** One command's answer as data. */
  const ask = async <A = any>(...args: Array<string>): Promise<A> => {
    const { stderr, stdout } = await cli(...args, "--format", "json")
    try {
      return JSON.parse(stdout) as A
    } catch {
      throw new Error(`${args.join(" ").slice(0, 80)}: ${stdout}${stderr}`)
    }
  }

  const post = async (command: string, body: unknown, headers: Record<string, string> = authorization(dataDir)): Promise<{ readonly status: number; readonly body: any }> => {
    const response = await fetch(`${url}/${command}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) })
    return { status: response.status, body: await response.json() }
  }

  const close = async (): Promise<void> => {
    for (const client of clients) await client.close()
    for (const child of children) await stop(child, "SIGKILL")
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 })
  }

  return { dataDir, port, url, serve, stop, session, cli, ask, post, close }
}

/** A script of one action that logs `began`, then takes `seconds`. */
export const sleeper = (id: string, seconds: number): string =>
  `import { Action, Flow } from "@smthrs/flow"

const Wait = Action.make("${id}/wait", { payload: { label: Schema.String }, success: Schema.String })

export default Flow.make("${id}", {
  description: "One step that takes a while.",
  payload: { label: Schema.String },
  success: Schema.String,
  body: ({ label }) => Wait.call({ label })
})

export const layer = Wait.toLayer(effect ({ label }) => {
  try log("began")
  try sleep("${seconds} seconds")
  return \`\${label} done\`
})
`
