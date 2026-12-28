import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { resolve } from "node:path"
import { describe, it } from "node:test"
import {
  demoBrandFiles,
  demoOutputFiles,
  resolveFeatureInput,
  SmithersDemo,
  SmithersDemoCatalog,
  SmithersReviewApp,
  SmithersVerificationMatrix
} from "../harness/target.ts"

describe("SmithersDemo target builder", () => {
  it("declares all 5 canonical output files per demo", () => {
    assert.deepEqual(demoOutputFiles("ci-inventory"), [
      "out/ci-inventory/ci-inventory.mp4",
      "out/ci-inventory/ci-inventory.gif",
      "out/ci-inventory/ci-inventory.vtt",
      "out/ci-inventory/ci-inventory.poster.png",
      "out/ci-inventory/manifest.json"
    ])
  })

  it("lowers file paths and package-scoped globs into Smithers inputs", () => {
    const fileInput = resolveFeatureInput("packages/ci/bin/smithers-ci.mjs")
    assert.ok("_tag" in fileInput && fileInput._tag === "File")
    const groupInput = resolveFeatureInput({
      cwd: "packages/ci",
      globs: ["src/cli/**", "src/inventory/**"]
    })
    assert.equal(typeof groupInput, "object")
  })

  it("creates a cached exclusive Shell.Build target with granular inputs and catalog target", () => {
    const demoTarget = SmithersDemo({
      id: "ci-inventory",
      summary: "Record CI inventory demo",
      featureSrcs: [
        "packages/ci/bin/smithers-ci.mjs",
        { cwd: "packages/ci", globs: ["src/inventory/**"] }
      ]
    })
    assert.ok(demoTarget)

    const catalogTarget = SmithersDemoCatalog({
      demos: [{ id: "ci-inventory", target: demoTarget }]
    })
    assert.ok(catalogTarget)
  })
})

it("preserves prebuilt file inputs by reference", () => {
  const fileInput = resolveFeatureInput("packages/ci/bin/smithers-ci.mjs")
  assert.strictEqual(resolveFeatureInput(fileInput), fileInput)
})

it("resolves bare, ./-prefixed, and //-prefixed paths to equivalent file inputs", () => {
  const fileInput = resolveFeatureInput("packages/ci/bin/smithers-ci.mjs")
  assert.deepEqual(resolveFeatureInput("./packages/ci/bin/smithers-ci.mjs"), fileInput)
  assert.deepEqual(resolveFeatureInput("//packages/ci/bin/smithers-ci.mjs"), fileInput)
})

const inputsOf = (target: object): string => JSON.stringify(Reflect.get(target, Symbol.for("smithers-build/Target")))

it("invalidates recordings and the Review App when the palette, mark or fonts change", () => {
  const demo = SmithersDemo({ id: "ci-inventory", summary: "Record CI inventory demo", featureSrcs: [] })
  const app = SmithersReviewApp({ verificationMatrix: SmithersVerificationMatrix() })
  for (const path of demoBrandFiles) {
    assert.ok(existsSync(resolve(import.meta.dirname, "../..", path)), path)
    for (const target of [demo, app]) assert.ok(inputsOf(target).includes(`"//${path}"`), path)
  }
})
