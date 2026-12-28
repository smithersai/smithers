import * as os from "node:os"
import * as path from "node:path"
import { describe, expect, it } from "vitest"
import * as Flags from "../src/Flags.ts"

describe("Flags.parse", () => {
  it("takes its own flags out and leaves the command to Incur", () => {
    expect(Flags.parse(["script", "run", "--data", "/tmp/d", "--id", "a", "--port=5001", "--no-ui"], {})).toEqual({
      argv: ["script", "run", "--id", "a"],
      dataDir: "/tmp/d",
      chosen: true,
      port: 5001,
      ui: false,
      mode: "command"
    })
    expect(Flags.parse(["serve", "--ui"], {})).toMatchObject({ mode: "serve", ui: true, port: 4317, chosen: false })
    expect(Flags.parse(["--mcp"], {})).toMatchObject({ mode: "stdio", ui: undefined, argv: ["--mcp"] })
    expect(Flags.parse(["link"], {}).mode).toBe("link")
  })

  it("refuses a flag whose value is missing, so another flag is never taken for it", () => {
    for (const args of [["serve", "--data", "--ui"], ["serve", "--data"], ["serve", "--data="], ["serve", "--port", "--ui"], ["serve", "--port"]]) {
      expect(() => Flags.parse(args, {})).toThrow(/^--(data|port) needs a value$/)
    }
  })

  it("refuses a port that is not one, from a flag or the environment", () => {
    for (const port of ["0", "65536", "abc", "-1", "80.5", "1e3", " 80"]) {
      expect(() => Flags.parse(["serve", "--port", port], {})).toThrow("--port takes a whole number from 1 to 65535")
      expect(() => Flags.parse(["serve"], { SMITHERS_DEBUGGER_PORT: port })).toThrow("SMITHERS_DEBUGGER_PORT takes")
    }
    expect(Flags.parse(["serve"], { SMITHERS_DEBUGGER_PORT: "65535" }).port).toBe(65_535)
    // The flag wins, so a bad variable does not matter.
    expect(Flags.parse(["serve", "--port", "1"], { SMITHERS_DEBUGGER_PORT: "abc" }).port).toBe(1)
  })

  it("reads an empty variable as unset, never as the current directory", () => {
    const flags = Flags.parse(["serve"], { SMITHERS_DEBUGGER_DATA: "", SMITHERS_DEBUGGER_PORT: "" })
    expect(flags).toMatchObject({ dataDir: path.join(os.homedir(), ".smithers", "debugger"), chosen: false, port: 4317 })
    expect(Flags.parse(["serve"], { SMITHERS_DEBUGGER_DATA: "/tmp/e" })).toMatchObject({ dataDir: "/tmp/e", chosen: true })
  })
})
