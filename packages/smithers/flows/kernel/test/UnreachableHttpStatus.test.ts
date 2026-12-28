import { describe, expect, it } from "vitest"
import { classifyExit, Unreachable } from "../src/Unreachable.ts"

const diagnostics = (status: number) => [
  `fatal: unable to access 'https://host/repo.git/': The requested URL returned error: ${status}`,
  `curl: (22) The requested URL returned error: ${status}`
]

describe("requested URL diagnostics", () => {
  it.each([429, 500, 503].flatMap(diagnostics))("classifies %s", (stderr) => {
    expect(classifyExit(stderr)).toBeInstanceOf(Unreachable)
  })

  it.each([401, 403, 404].flatMap(diagnostics))("leaves %s to its domain", (stderr) => {
    expect(classifyExit(stderr)).toBeUndefined()
  })
})
