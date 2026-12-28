import { readFileSync } from "node:fs"
import { expect, it } from "vitest"

it("declares a range for every peer it marks optional", () => {
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
    readonly peerDependencies: Record<string, string>
    readonly peerDependenciesMeta: Record<string, unknown>
  }
  expect(Object.keys(manifest.peerDependencies)).toEqual(
    expect.arrayContaining(Object.keys(manifest.peerDependenciesMeta))
  )
})
