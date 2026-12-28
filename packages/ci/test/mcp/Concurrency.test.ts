/**
 * The stdio server while a tool call runs: it still reads, answers and cancels. Each command waits for a file the
 * test writes, so nothing here depends on how fast a machine is.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { PassThrough } from "node:stream"
import { expect, it, onTestFinished, vi } from "vitest"
import { serve } from "../../src/mcp/Server.vibe"

type Id = number | string
type Reply = {
  readonly id: Id | null
  readonly result?: { readonly content?: ReadonlyArray<{ readonly text: string }> }
  readonly error?: { readonly code: number; readonly message: string }
}

const wait = { timeout: 60_000, interval: 20 }

/** A server over real Node streams. Its commands run `entry`, which gets the server's directory as its own. */
const start = (entry: string) => {
  const cwd = mkdtempSync(join(tmpdir(), "ci-mcp-concurrent-"))
  const file = join(cwd, "entry.mjs")
  writeFileSync(
    file,
    `import { existsSync, writeFileSync } from "node:fs"
const until = async (name) => { while (!existsSync(name)) await new Promise((next) => setTimeout(next, 10)) }
${entry}`
  )
  const names = ["stdin", "stdout"] as const
  const saved = names.map((name) => [name, Object.getOwnPropertyDescriptor(process, name)!] as const)
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  let text = ""
  stdout.setEncoding("utf8").on("data", (chunk: string) => {
    text += chunk
  })
  Object.defineProperties(process, { stdin: { value: stdin }, stdout: { value: stdout } })
  const done = serve(["--allow-run"], cwd, file, { state: undefined, strict: false })
  onTestFinished(async () => {
    // After a failed case too, no command is left waiting and the server ends.
    for (const name of ["release", "never"]) writeFileSync(join(cwd, name), "")
    stdin.end()
    await done.catch(() => undefined)
    for (const [name, descriptor] of saved) Object.defineProperty(process, name, descriptor)
    rmSync(cwd, { recursive: true, force: true })
  })
  const send = (message: object) => stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n")
  return {
    at: (name: string) => join(cwd, name),
    call: (id: Id, code = "ctx.done(JSON.stringify(await ctx.call('check', {})))") =>
      send({ id, method: "tools/call", params: { name: "smithers_ci", arguments: { code } } }),
    cancel: (requestId: unknown) => send({ method: "notifications/cancelled", params: { requestId } }),
    send,
    end: () => {
      stdin.end()
      return done
    },
    replies: () => text.split("\n").filter((line) => line !== "").map((line) => JSON.parse(line) as Reply)
  }
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

it("answers a ping and refuses a repeated ID while a call runs, and still answers the call after the input ends", async () => {
  const server = start(`writeFileSync("started", ""); await until("release"); console.log(JSON.stringify("finished"))`)
  server.call(1)
  await vi.waitFor(() => expect(existsSync(server.at("started"))).toBe(true), wait)
  server.send({ id: 2, method: "ping" })
  server.call(1)
  await vi.waitFor(() => expect(server.replies()).toHaveLength(2), wait)
  expect(server.replies()).toEqual([
    { jsonrpc: "2.0", id: 2, result: {} },
    { jsonrpc: "2.0", id: 1, error: { code: -32600, message: "Request ID is in use" } }
  ])
  const code = server.end()
  writeFileSync(server.at("release"), "")
  expect(await code).toBe(0)
  const [, , last] = server.replies()
  expect(last?.id).toBe(1)
  expect(JSON.parse(last!.result!.content![0]!.text)).toEqual({ ok: true, exitCode: 0, result: "finished" })
})

it("stops the command of a cancelled call, sends no reply for it, and runs the next call", async () => {
  const server = start(`
if (existsSync("pid")) console.log(JSON.stringify("next"))
else { writeFileSync("pid.part", String(process.pid)); (await import("node:fs")).renameSync("pid.part", "pid"); await until("never") }`)
  server.call("slow")
  server.call("queued")
  server.call("last")
  await vi.waitFor(() => expect(existsSync(server.at("pid"))).toBe(true), wait)
  const pid = Number(readFileSync(server.at("pid"), "utf8"))
  expect(alive(pid)).toBe(true)
  // One that never started, one that is unknown, one with no usable ID, then the one that runs.
  server.cancel("queued")
  server.cancel("unknown")
  server.cancel({})
  server.cancel("slow")
  await vi.waitFor(() => expect(server.replies()).toHaveLength(1), wait)
  expect(await server.end()).toBe(0)
  expect(alive(pid)).toBe(false)
  expect(server.replies().map((reply) => reply.id)).toEqual(["last"])
  expect(server.replies()[0]?.result?.content?.[0]?.text).toContain("next")
})

it("runs calls one at a time, in order, past the most it holds at once", async () => {
  const server = start("")
  const ids = Array.from({ length: 40 }, (_, index) => index)
  for (const id of ids) server.call(id, `ctx.done("${id}")`)
  expect(await server.end()).toBe(0)
  expect(server.replies().map((reply) => [reply.id, reply.result?.content?.[0]?.text]))
    .toEqual(ids.map((id) => [id, String(id)]))
})
