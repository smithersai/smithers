import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { execFileSync } from "node:child_process"
import { detectHostTools, probe, PROBES } from "../../src/adapters/HostTools.ts"
import { versionIn } from "../../src/adapters/Toolchains.ts"

const environment = { PATH: String(process.env["PATH"]), HOME: String(process.env["HOME"]) }

describe("the host's tool versions (UR-03)", () => {
  it.effect("asks the node the checks run with, and leaves out what the PATH lacks", () =>
    Effect.gen(function*() {
      const found = yield* detectHostTools(environment)
      expect(found["node"]).toBe(versionIn(execFileSync("node", ["--version"], { encoding: "utf8" })))
      expect(Object.keys(found).every((tool) => PROBES.some(([name]) => name === tool))).toBe(true)
      expect(yield* detectHostTools({ PATH: "" })).toEqual({})
    }))

  it.effect("reads no version from a tool that fails or does not exist", () =>
    Effect.gen(function*() {
      expect(yield* probe("node", ["-e", "process.exit(3)"], environment)).toBeNull()
      expect(yield* probe("node", ["-e", "process.stderr.write('v24.1.0')"], environment)).toBe("24.1.0")
      expect(yield* probe("smithers-no-such-tool", [], environment)).toBeNull()
    }))
})
