export const TerminalKey = {
  backspace: "\x7f",
  interrupt: "\x03",
  left: "\x1b[D",
  right: "\x1b[C",
  up: "\x1b[A",
  down: "\x1b[B",
  home: "\x1b[H",
  end: "\x1b[F",
  delete: "\x1b[3~",
} as const

interface LineIo {
  readonly prompt: string
  readonly output: (data: string) => void
}

/** Line editing for the sandbox backends that execute shell commands over pipes. */
export class TerminalInput {
  readonly #io: LineIo
  #line: Array<string> = []
  #cursor = 0
  #escape = ""
  #afterCr = false
  readonly #history: Array<string> = []
  #historyIndex = 0
  #draft = ""

  constructor(io: LineIo) {
    this.#io = io
  }

  write(data: string): ReadonlyArray<string> {
    const commands: Array<string> = []
    let echo = ""
    const flush = () => {
      if (echo) this.#io.output(echo)
      echo = ""
    }
    for (const char of data) {
      if (this.#escape || char === "\x1b") {
        flush()
        this.#escape += char
        if (this.#escape === "\x1b" || this.#escape === "\x1b[" || this.#escape === "\x1bO") continue
        if (this.#escape.length < 16 && /^\x1b\[[0-?]*[ -/]*$/.test(this.#escape)) continue
        const key = this.#escape.replace(/^\x1bO/, "\x1b[")
        this.#escape = ""
        this.#edit(key)
        continue
      }

      const skipLineFeed = this.#afterCr && char === "\n"
      this.#afterCr = char === "\r"
      if (skipLineFeed) continue
      if (char === "\r" || char === "\n") {
        flush()
        const command = this.#line.join("")
        if (command.trim() && command !== this.#history.at(-1)) {
          this.#history.push(command)
          if (this.#history.length > 100) this.#history.shift()
        }
        this.#resetLine()
        this.#io.output("\r\n")
        commands.push(command)
      } else if (char === TerminalKey.interrupt) {
        flush()
        this.#resetLine()
        this.#io.output(`^C\r\n${this.#io.prompt}`)
      } else if (char === TerminalKey.backspace || char === "\b") {
        if (this.#cursor > 0) {
          flush()
          this.#line.splice(--this.#cursor, 1)
          this.#redraw()
        }
      } else if (char >= " " || char === "\t") {
        const append = this.#cursor === this.#line.length
        this.#line.splice(this.#cursor++, 0, char)
        if (append) echo += char
        else this.#redraw()
      }
    }
    flush()
    return commands
  }

  #resetLine(): void {
    this.#line = []
    this.#cursor = 0
    this.#historyIndex = this.#history.length
    this.#draft = ""
  }

  #edit(key: string): void {
    switch (key) {
      case TerminalKey.left:
        this.#cursor = Math.max(0, this.#cursor - 1)
        break
      case TerminalKey.right:
        this.#cursor = Math.min(this.#line.length, this.#cursor + 1)
        break
      case TerminalKey.home:
        this.#cursor = 0
        break
      case TerminalKey.end:
        this.#cursor = this.#line.length
        break
      case TerminalKey.delete:
        this.#line.splice(this.#cursor, 1)
        break
      case TerminalKey.up:
      case TerminalKey.down: {
        const limit = this.#history.length
        const next = Math.min(limit, Math.max(0, this.#historyIndex + (key === TerminalKey.up ? -1 : 1)))
        if (next === this.#historyIndex) return
        if (this.#historyIndex === limit) this.#draft = this.#line.join("")
        this.#historyIndex = next
        this.#line = Array.from(this.#history[next] ?? this.#draft)
        this.#cursor = this.#line.length
        break
      }
      default:
        return
    }
    this.#redraw()
  }

  #redraw(): void {
    const tail = this.#line.length - this.#cursor
    this.#io.output(`\r\x1b[2K${this.#io.prompt}${this.#line.join("")}${tail > 0 ? `\x1b[${tail}D` : ""}`)
  }
}
