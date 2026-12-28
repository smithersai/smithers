// @vitest-environment node
// Each target's declared inputs name the files its script loads.
import { readFileSync } from "node:fs"
import { join, posix } from "node:path"
import { expect, it } from "vitest"

const app = join(import.meta.dirname, "..")

/** PACKAGE.ts holds no type syntax, so its body runs as JavaScript with recording constructors for its two imports. */
function declaredTargets() {
  const body = readFileSync(join(app, "PACKAGE.ts"), "utf8")
    .replace(/^import .*$/gm, "")
    .replace("export const Package =", "return")
  const same = (value) => value
  const Smithers = { glob: same, file: same, Shell: { Test: same }, VitestBench: same, Package: same }
  return new Function("Smithers", "flowPackage", body)(Smithers, { vibelangFuzzSources: "//fuzz-flow" }).targets
}

const covers = (target, file) => target.data.some((input) => posix.matchesGlob(file, input.replace(/^\/\//, "")))

it("gives every target that loads the Vite configuration its QuickJS module", () => {
  const targets = declaredTargets()
  const names = [
    "typecheck", "test", "coverage", "browserCoverage", "workerd", "workerdCoverage",
    "benchFull", "benchCoverage", "fuzz", "fuzzCoverage",
  ]
  expect(names.filter((name) => !covers(targets[name], "apps/vibelang/quickjs.vite.ts"))).toEqual([])
})

it("gives the test target every file test:proofs runs", () => {
  const { scripts } = JSON.parse(readFileSync(join(app, "package.json"), "utf8"))
  const files = scripts["test:proofs"].match(/verify\/\S+\.cjs/g) ?? []
  expect(files).toContain("verify/inventory_test.cjs")
  expect(files).toContain("verify/landing_test.cjs")
  expect(files).toContain("verify/fuzz_affected_test.cjs")
  expect(files).toContain("verify/browser_unreachable_test.cjs")
  expect(files.filter((file) => !covers(declaredTargets().test, `apps/vibelang/${file}`))).toEqual([])
})
