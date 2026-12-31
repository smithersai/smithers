import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"
const childPath = fileURLToPath(new URL("./signal-child.ts", import.meta.url))
const [mode, request] = process.argv.slice(2)
if (request !== "signal" && request !== "stdin" && request !== "unhandled") throw new Error("Unknown stop request")
// On Windows kill("SIGTERM") terminates the process even with a handler.
const forced = request === "unhandled" || (request === "signal" && process.platform === "win32")
let timer: ReturnType<typeof setTimeout> | undefined
if (mode === "node") {
  const child = spawn(process.execPath, [childPath, request], { stdio: ["pipe", "pipe", "pipe"] })
  try {
    await new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("Child readiness deadline")), 3_000)
      child.once("error", reject)
      child.stdout.once("data", (bytes) => { assert.equal(bytes.toString().trim(), "ready"); resolve() })
    })
    const ended = new Promise((resolve) => child.once("close", (code, signal) => resolve({ code, signal })))
    if (request === "stdin") child.stdin.end("q")
    else assert.equal(child.kill("SIGTERM"), true)
    assert.deepEqual(await ended, forced ? { code: null, signal: "SIGTERM" } : { code: 23, signal: null })
  } finally { clearTimeout(timer); child.kill("SIGKILL") }
} else if (mode === "bun") {
  const child = Bun.spawn([process.execPath, childPath, request], { stdin: "pipe", stdout: "pipe", stderr: "pipe" })
  try {
    const reader = child.stdout.getReader()
    const ready = await Promise.race([
      reader.read(), new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Child readiness deadline")), 3_000)
      })
    ])
    assert.equal(new TextDecoder().decode(ready.value).trim(), "ready")
    reader.releaseLock()
    if (request === "stdin") {
      child.stdin.write("q")
      await child.stdin.end()
    } else child.kill("SIGTERM")
    assert.equal(await child.exited, forced ? 143 : 23)
    assert.equal(child.signalCode, forced ? "SIGTERM" : null)
  } finally { clearTimeout(timer); child.kill("SIGKILL") }
} else throw new Error("Unknown signal fixture mode")
