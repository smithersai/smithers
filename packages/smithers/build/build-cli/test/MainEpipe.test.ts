import { spawn } from "node:child_process"
import { EventEmitter, once } from "node:events"
import { fileURLToPath } from "node:url"
import { describe, expect, it, vi } from "vitest"
import { installEpipeHandler } from "../src/Reporter.ts"

describe("installEpipeHandler", () => {
  it("invokes onPipeClose cleanly on EPIPE errors", () => {
    const stream = new EventEmitter()
    const onPipeClose = vi.fn()
    installEpipeHandler(stream as unknown as NodeJS.WriteStream, onPipeClose)
    const err = Object.assign(new Error("write EPIPE"), { code: "EPIPE" })
    stream.emit("error", err)
    expect(onPipeClose).toHaveBeenCalledTimes(1)
  })

  it("rethrows non-EPIPE stream errors", () => {
    const stream = new EventEmitter()
    const onPipeClose = vi.fn()
    installEpipeHandler(stream as unknown as NodeJS.WriteStream, onPipeClose)
    const err = Object.assign(new Error("ENOSPC"), { code: "ENOSPC" })
    expect(() => stream.emit("error", err)).toThrow("ENOSPC")
    expect(onPipeClose).not.toHaveBeenCalled()
  })
})

describe("the smithers-build process", () => {
  it("exits 0 when the reader of its output goes away", async () => {
    const child = spawn(process.execPath, [fileURLToPath(new URL("../src/main.js", import.meta.url)), "--help"], {
      stdio: ["ignore", "pipe", "pipe"]
    })
    child.stdout.destroy()
    const stderr: Array<Buffer> = []
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk))
    const [code, signal] = await once(child, "close")
    expect({ code, signal, stderr: Buffer.concat(stderr).toString("utf8") }).toEqual({
      code: 0,
      signal: null,
      stderr: ""
    })
  })
})
