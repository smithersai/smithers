import { describe, expect, it } from "vitest"
import * as Errors from "../src/RegistryError.ts"

describe("registry errors", () => {
  it("formats discovery and registry operation data", () => {
    const cause = new Error("permission denied")
    expect(
      Errors.discoveryError({ code: "read_failed", method: "scan", description: "permission denied", cause })
    ).toMatchObject({
      _tag: "flows/registry/DiscoveryError",
      code: "read_failed",
      module: "Discovery",
      method: "scan",
      message: "read_failed: Discovery.scan: permission denied",
      cause
    })
    expect(Errors.registryError({ code: "not_found", module: "Lookup", method: "get" })).toMatchObject({
      _tag: "flows/registry/RegistryError",
      code: "not_found",
      module: "Lookup",
      method: "get",
      message: "not_found: Lookup.get"
    })
  })

  it("defaults the registry module and omits the separator for an empty description", () => {
    const error = Errors.registryError({
      code: "not_found",
      method: "get",
      description: ""
    })

    expect(error.module).toBe("Registry")
    expect(error.message).toBe("not_found: Registry.get")
  })

  it("retains a structured path without changing the formatted message", () => {
    const discoveryPath = "/project/flows"
    const registryPath = "/project/packs/review/pack.json"
    const discovery = Errors.discoveryError({
      code: "read_failed",
      method: "scan",
      path: discoveryPath,
      description: `source at "${discoveryPath}" could not be read`
    })
    const registry = Errors.registryError({
      code: "invalid_pack",
      module: "Pack",
      method: "read",
      path: registryPath,
      description: `the pack manifest at "${registryPath}" is not valid`
    })

    expect(discovery.path).toBe(discoveryPath)
    expect(discovery.message).toBe(
      `read_failed: Discovery.scan: source at "${discoveryPath}" could not be read`
    )
    expect(registry.path).toBe(registryPath)
    expect(registry.message).toBe(
      `invalid_pack: Pack.read: the pack manifest at "${registryPath}" is not valid`
    )
  })
})

describe("native helper diagnostics", () => {
  it("appends only recognized nested export diagnostics and preserves the cause", () => {
    const cases = [
      {
        cause: { reason: { description: "smithers-jj-export is missing" } },
        suffix: ": smithers-jj-export is missing"
      },
      {
        cause: { reason: { description: "smithers-jj-export is unusable" } },
        suffix: ": smithers-jj-export is unusable"
      },
      {
        cause: { reason: { description: "unrelated failure" } },
        suffix: ""
      },
      {
        cause: { reason: { description: 42 } },
        suffix: ""
      },
      {
        cause: { reason: null },
        suffix: ""
      }
    ]

    for (const { cause, suffix } of cases) {
      const error = Errors.discoveryError({
        code: "read_failed",
        method: "scan",
        description: "source could not be read",
        cause
      })

      expect(error.message).toBe(`read_failed: Discovery.scan: source could not be read${suffix}`)
      expect(error.cause).toBe(cause)

      const loading = Errors.registryError({
        code: "body_unavailable",
        method: "loadBody",
        description: "body could not be read",
        cause
      })
      expect(loading.message).toBe(`body_unavailable: Registry.loadBody: body could not be read${suffix}`)
      expect(loading.cause).toBe(cause)
    }
  })
})
