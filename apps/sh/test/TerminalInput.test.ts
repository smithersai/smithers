import { spawn } from "node:child_process"
import { once } from "node:events"
import { describe, expect, it } from "vitest"
import { TerminalInput, TerminalKey } from "../src/protocol/TerminalInput.ts"

describe("terminal line editing over a shell pipe", () => {
  it("runs an edited command, recalls it, and discards a line on Ctrl-C", async () => {
    const shell = spawn("/bin/sh", [], { stdio: ["pipe", "pipe", "pipe"] })
    const closed = once(shell, "close")
    let stdout = ""
    let stderr = ""
    shell.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk })
    shell.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk })

    let transcript = ""
    const terminal = new TerminalInput({
      prompt: "$ ",
      output: (data) => { transcript += data },
    })
    const write = (data: string) => {
      for (const command of terminal.write(data)) shell.stdin.write(`${command}\n`)
    }
    const command = "printf 'terminal:%s\\n' 'ab12df' | tr '[:lower:]' '[:upper:]'"
    write(`${command.slice(0, -2)}?'x`)
    write(TerminalKey.backspace)
    write("\x1b[")
    write("D")
    write(TerminalKey.backspace)
    write(`]${TerminalKey.right}\r`)
    write("\n")
    write(`${TerminalKey.up}\r`)
    write(`echo discarded; ${TerminalKey.interrupt}`)
    write("printf 'next:%d\\n' \"$((6 * 7))\"\r")
    shell.stdin.end()

    expect(await closed).toEqual([0, null])
    expect(stderr).toBe("")
    expect(stdout).toBe("TERMINAL:AB12DF\nTERMINAL:AB12DF\nnext:42\n")
    expect(transcript).toContain("^C\r\n$ ")
    expect(transcript).toContain("\r\x1b[2K$ printf")
    expect(transcript).not.toContain("TERMINAL:AB12DF")
  })
})
