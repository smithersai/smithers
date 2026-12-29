import { readFileSync } from "node:fs"
import { expect, it } from "vitest"

// An Effect adapter ships with `effect` at one version, and the adapter's own peer holds an application to it.
// A version here would refuse supported applications: packages/repo-targets/contracts/check-single-effect-version.mjs.
it("declares a range for every optional peer except an Effect adapter, which states none", () => {
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
    readonly peerDependencies: Record<string, string>
    readonly peerDependenciesMeta: Record<string, unknown>
  }
  const optional = Object.keys(manifest.peerDependenciesMeta)
  expect(optional.filter((name) => manifest.peerDependencies[name] === undefined)).toEqual(
    optional.filter((name) => name.startsWith("@effect/"))
  )
  expect(optional).toContain("@effect/vitest")
})
