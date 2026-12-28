/**
 * Which process may touch unfinished runs, and what a failed UI switch costs a
 * client that joins a running debugger.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { execFile } from "node:child_process"
import * as fs from "node:fs"
import * as http from "node:http"
import type { AddressInfo } from "node:net"
import * as os from "node:os"
import * as path from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, assert, beforeEach, describe, it } from "vitest"

const bin = fileURLToPath(new URL("../bin/smithers-debugger.mjs", import.meta.url))

let dataDir: string
let server: http.Server | undefined

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "debugger-main-"))
})

afterEach(() => {
  server?.closeAllConnections()
  server?.close()
  server = undefined
  fs.rmSync(dataDir, { force: true, recursive: true })
})

/** Takes a free port with `answer` behind it. */
const occupy = async (answer: http.RequestListener): Promise<number> => {
  const taken = http.createServer(answer)
  server = taken
  await new Promise<void>((resolve) => taken.listen(0, "127.0.0.1", resolve))
  return (taken.address() as AddressInfo).port
}

const run = (args: ReadonlyArray<string>, port: number): Promise<number | string | null | undefined> =>
  new Promise((resolve) => {
    execFile(process.execPath, [bin, ...args, "--data", dataDir, "--port", String(port)], { timeout: 60_000 }, (error) =>
      resolve(error === null ? 0 : error.code))
  })

/** Recovery reads the engine for every stored run, which creates its database. */
const storeRun = () => {
  fs.writeFileSync(path.join(dataDir, "package.json"), JSON.stringify({ name: "smithers-debugger-data", private: true, type: "module" }))
  fs.mkdirSync(path.join(dataDir, "runs"))
  fs.writeFileSync(
    path.join(dataDir, "runs", "demo-1.json"),
    JSON.stringify({ runId: "demo-1", scriptId: "demo", revision: 1, startedAt: "2026-01-01T00:00:00.000Z", skill: null, retryOf: null })
  )
}

const engineOpened = () => fs.existsSync(path.join(dataDir, "engine.db"))

describe("process ownership", () => {
  it("does not recover runs when serve cannot take the port", async () => {
    storeRun()
    const port = await occupy((_request, response) => response.writeHead(404).end())
    assert.strictEqual(await run(["serve"], port), 1)
    assert.isFalse(engineOpened())
  })

  it("does not recover runs for a one-shot command that drives none", async () => {
    storeRun()
    const port = await occupy((_request, response) => response.writeHead(404).end())
    assert.strictEqual(await run(["script", "guide"], port), 0)
    assert.isFalse(engineOpened())
  })

  it("serves MCP when the debugger it joins cannot change the UI switch", async () => {
    const port = await occupy((request, response) => {
      const health = request.url === "/health"
      response.writeHead(health ? 200 : 500, { "content-type": "application/json" }).end(
        JSON.stringify(health ? { ok: true, name: "smithers-debugger", dataDir } : { ok: false, error: { message: "The command failed" } })
      )
    })
    const client = new Client({ name: "test", version: "0.0.0" })
    try {
      await client.connect(new StdioClientTransport({
        command: process.execPath,
        args: [bin, "--mcp", "--ui", "--data", dataDir, "--port", String(port)]
      }))
      assert.isAbove((await client.listTools()).tools.length, 0)
    } finally {
      await client.close()
    }
  })
})
