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

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" })

/** Line editing for the sandbox backends that execute shell commands over pipes. */
export class TerminalInput {
  readonly #io: LineIo
  #line = ""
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
    let text = ""
    const flush = () => {
      if (!text) return
      const suffix = this.#line.slice(this.#cursor)
      this.#line = this.#line.slice(0, this.#cursor) + text + suffix
      this.#cursor += text.length
      if (suffix) {
        this.#redraw()
      } else {
        this.#io.output(text)
      }
      text = ""
    }
    for (const char of data) {
      const skipLineFeed = this.#afterCr && char === "\n"
      this.#afterCr = char === "\r"
      if (skipLineFeed) continue

      // An unfinished escape must not swallow Ctrl-C, Enter, or the next escape.
      if (char < " " || char === TerminalKey.backspace) this.#escape = ""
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

      if (char === "\t" || (char >= " " && char !== TerminalKey.backspace)) {
        text += char
        continue
      }
      flush()
      if (char === "\r" || char === "\n") {
        const command = this.#line
        if (command.trim() && command !== this.#history.at(-1)) {
          this.#history.push(command)
          if (this.#history.length > 100) this.#history.shift()
        }
        this.#resetLine()
        this.#io.output("\r\n")
        commands.push(command)
      } else if (char === TerminalKey.interrupt) {
        if (this.#cursor !== this.#line.length) this.#edit(TerminalKey.end)
        this.#resetLine()
        this.#io.output(`^C\r\n${this.#io.prompt}`)
      } else if (char === TerminalKey.backspace || char === "\b") {
        this.#cursor = this.#caret()
        if (this.#cursor > 0) {
          this.#erase(this.#previousBoundary(), this.#cursor)
          this.#redraw()
        }
      }
    }
    flush()
    return commands
  }

  #resetLine(): void {
    this.#line = ""
    this.#cursor = 0
    this.#historyIndex = this.#history.length
    this.#draft = ""
  }

  // A read can stop between a base character and a combining suffix already
  // on the line. Keep inserting at the same logical position until
  // an edit, but always paint and move at a complete grapheme boundary.
  #caret(): number {
    return this.#cursor > 0 && this.#cursor < this.#line.length
      ? this.#nextBoundary(this.#cursor - 1)
      : this.#cursor
  }

  #previousBoundary(): number {
    return graphemes.segment(this.#line).containing(this.#cursor - 1)?.index ?? 0
  }

  #nextBoundary(offset: number): number {
    const cluster = graphemes.segment(this.#line).containing(offset)
    return cluster ? cluster.index + cluster.segment.length : this.#line.length
  }

  #erase(start: number, end: number): void {
    this.#line = this.#line.slice(0, start) + this.#line.slice(end)
    // Removing the separator can join two clusters (e.g. regional indicators).
    this.#cursor = start === 0 ? 0 : this.#nextBoundary(start - 1)
  }

  #edit(key: string): void {
    this.#cursor = this.#caret()
    switch (key) {
      case TerminalKey.left:
        this.#cursor = this.#previousBoundary()
        break
      case TerminalKey.right:
        this.#cursor = this.#nextBoundary(this.#cursor)
        break
      case TerminalKey.home:
        this.#cursor = 0
        break
      case TerminalKey.end:
        this.#cursor = this.#line.length
        break
      case TerminalKey.delete:
        this.#erase(this.#cursor, this.#nextBoundary(this.#cursor))
        break
      case TerminalKey.up:
      case TerminalKey.down: {
        const limit = this.#history.length
        const next = Math.min(limit, Math.max(0, this.#historyIndex + (key === TerminalKey.up ? -1 : 1)))
        if (next === this.#historyIndex) return
        if (this.#historyIndex === limit) this.#draft = this.#line
        this.#historyIndex = next
        this.#line = this.#history[next] ?? this.#draft
        this.#cursor = this.#line.length
        break
      }
      default:
        return
    }
    this.#redraw()
  }

  #redraw(): void {
    const line = `\r\x1b[2K${this.#io.prompt}`
    const caret = this.#caret()
    const after = this.#line.slice(caret)
    if (!after) this.#io.output(line + this.#line)
    else if (/^[ -~]+$/.test(after)) this.#io.output(`${line}${this.#line}\x1b[${after.length}D`)
    else {
      // Let the renderer measure tabs, combining marks and wide glyphs in cells.
      const before = this.#line.slice(0, caret)
      this.#io.output(`${line}${before}\x1b[s${after}\x1b[u`)
    }
  }
}
