import { describe, expect, expectTypeOf, it } from "vitest"
import type { HostError } from "../src/HostError.ts"
import * as Kernel from "../src/index.ts"

describe("kernel package barrel", () => {
  it("exports every public namespace", () => {
    expect(Object.keys(Kernel).sort()).toEqual([
      "Capability",
      "CapabilitySet",
      "ChildProcessEnvironment",
      "ChildProcessSpawner",
      "CommandLine",
      "ContainedSpawner",
      "FileSystem",
      "GrantEvent",
      "GrantStore",
      "HostServices",
      "HttpClient",
      "Jj",
      "JournalGrantStore",
      "Path",
      "Permission",
      "ProcessConfinement",
      "ProcessLedger",
      "ProcessObservation",
      "Rooted",
      "Unreachable",
      "Workspace"
    ])
  })

  it("exports the HostError type from the barrel", () => {
    expectTypeOf<Kernel.HostError>().toEqualTypeOf<HostError>()
  })
})
