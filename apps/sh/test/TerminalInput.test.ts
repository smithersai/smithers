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

describe("editing across input boundaries", () => {
  const editor = () => {
    const output: string[] = []
    return { terminal: new TerminalInput({ prompt: "$ ", output: data => output.push(data) }), output }
  }

  it("never loses Ctrl-C, Enter, Backspace or a fresh escape to a partial key", () => {
    for (const prefix of ["\x1b", "\x1bO", "\x1b[", "\x1b[1;"]) {
      const { terminal, output } = editor()
      terminal.write("pending" + prefix)
      expect(terminal.write(TerminalKey.interrupt + "\r")).toEqual([""])
      expect(output).toContain("^C\r\n$ ")
      expect(terminal.write("next" + prefix + "\r")).toEqual(["next"])
      expect(terminal.write("ax" + prefix + TerminalKey.backspace + "\r")).toEqual(["a"])
      expect(terminal.write("ac" + prefix + TerminalKey.left + "b\r")).toEqual(["abc"])
    }
  })

  it("only coalesces an immediately adjacent CRLF, at every split point", () => {
    const keys = "echo a\r\n" + TerminalKey.up + "\r" + TerminalKey.up + "\n"
    for (let split = 0; split <= keys.length; split++) {
      const { terminal } = editor()
      const commands = [...terminal.write(keys.slice(0, split)), ...terminal.write(keys.slice(split))]
      expect(commands).toEqual(["echo a", "echo a", "echo a"])
    }
  })

  it("moves and erases entire graphemes, including recalled lines", () => {
    const { left, right, backspace, delete: del, up, home } = TerminalKey
    for (const glyph of ["界", "e\u0301", "👩🏽‍💻", "🇧🇷"]) {
      const { terminal } = editor()
      for (const codePoint of "a" + glyph + "b") terminal.write(codePoint)
      expect(terminal.write(left + left + "x\r")).toEqual(["ax" + glyph + "b"])
      expect(terminal.write(up + left + backspace + "\r")).toEqual(["axb"])
      expect(terminal.write("a" + glyph + "b" + home + right + del + "\r")).toEqual(["ab"])
      expect(terminal.write(glyph + "b" + home + right + "x\r")).toEqual([glyph + "xb"])
    }
  })

  it("keeps the caret outside clusters formed by deletion", () => {
    const { terminal } = editor()
    const { left, backspace, delete: del } = TerminalKey
    for (const keys of [left + backspace, left + left + del]) {
      expect(terminal.write("🇺x🇸" + keys + "!\r")).toEqual(["🇺🇸!"])
    }
  })

  it("keeps inserting before an existing combining mark across reads", () => {
    const { home, backspace, left } = TerminalKey
    for (const chunks of [["ab"], ["a", "b"]]) {
      const { terminal, output } = editor()
      terminal.write("\u0301x" + home)
      for (const chunk of chunks) terminal.write(chunk)
      expect(output.at(-1)).toBe("\r\x1b[2K$ ab\u0301x\x1b[1D")
      expect(terminal.write("\r")).toEqual(["ab\u0301x"])
    }
    for (const [key, command] of [[backspace, "x"], [left + "b", "ba\u0301x"]] as const) {
      const { terminal } = editor()
      terminal.write("\u0301x" + home + "a")
      expect(terminal.write(key + "\r")).toEqual([command])
    }
  })

  it("moves to the end before echoing an interrupt", () => {
    const { terminal, output } = editor()
    terminal.write("abcd" + TerminalKey.home + TerminalKey.interrupt)
    expect(output.join("")).toMatch(/\r\x1b\[2K\$ abcd\^C\r\n\$ $/)
  })

  it("redraws once per insertion and leaves cell measurement to the terminal for non-ASCII tails", () => {
    for (const suffix of ["界b", "\tX", "e\u0301"]) {
      const { terminal, output } = editor()
      terminal.write("a" + suffix + TerminalKey.home + TerminalKey.right)
      const before = output.length
      const paste = "abc".repeat(1000)
      terminal.write(paste)
      expect(output.slice(before)).toEqual(["\r\x1b[2K$ a" + paste + "\x1b[s" + suffix + "\x1b[u"])
      expect(terminal.write("\r")).toEqual(["a" + paste + suffix])
    }
  })
})
