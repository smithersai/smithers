// @vitest-environment happy-dom
import { describe, expect, it } from "vitest"
import { TerminalInput, TerminalKey } from "../src/protocol/TerminalInput.ts"
import { makeFallbackSurface } from "../src/ui/TerminalMount.ts"

const mountSurface = async () => {
  const host = document.createElement("div")
  const surface = await makeFallbackSurface(host, { readOnly: false })
  const position = () => host.querySelector("[data-terminal-cursor]")?.previousSibling?.textContent
  return { host, surface, position }
}

describe("fallback terminal replay", () => {
  it("shows the same text and insertion point at every redraw split", async () => {
    const { host, surface, position } = await mountSurface()
    for (const suffix of ["bc", "界", "\tX", "e\u0301"]) {
      let history = "previous\r\n$ "
      const editor = new TerminalInput({ prompt: "$ ", output: part => { history += part } })
      editor.write("a" + suffix + TerminalKey.home + TerminalKey.right + "!")
      for (let split = 0; split <= history.length; split++) {
        surface.replace(history.slice(0, split))
        surface.write(history.slice(split))
        expect(host.textContent).toBe("previous\n$ a!" + suffix)
        expect(position()).toBe("previous\n$ a!")
      }
    }
    surface.dispose()
  })

  it("discards an overwritten line when the erase sequence spans messages", async () => {
    const { host, surface } = await mountSurface()
    surface.write("kept\r")
    surface.write("\nac\r\x1b[")
    surface.write("2Kabc\x1b[1D")
    expect(host.textContent).toBe("kept\nabc")
    surface.dispose()
  })

  it("forgets partial controls and saved positions on replace and hides the caret for viewers", async () => {
    const { host, surface, position } = await mountSurface()
    surface.write("$ \x1b[sold\r\x1b[")
    surface.replace("2Knew\x1b[u")
    expect(host.textContent).toBe("2Knew")
    expect(position()).toBe("2Knew")
    surface.setReadOnly(true)
    expect(host.querySelector("[data-terminal-cursor]")).toBeNull()
    surface.write("\r\n$ x\x1b[1D")
    surface.setReadOnly(false)
    expect(host.textContent).toBe("2Knew\n$ x")
    expect(position()).toBe("2Knew\n$ ")
    surface.dispose()
  })

  it("keeps scrollback bounded without moving the caret to the end of the suffix", async () => {
    const { host, surface, position } = await mountSurface()
    surface.write("x".repeat(65536) + "\r\n$ a\x1b[s")
    surface.write("界\x1b[u")
    expect(host.textContent).toHaveLength(65536)
    expect(position()).toHaveLength(65535)
    expect(position()?.endsWith("\n$ a")).toBe(true)
    surface.dispose()
  })
})
