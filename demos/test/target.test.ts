import { paperTokens } from "@smthrs/ui/design"
import assert from "node:assert/strict"
import { existsSync, globSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, it } from "node:test"
import { buildApiRunnerTape } from "../harness/adapters/api.ts"
import { terminalFont, terminalTheme } from "../harness/brand.ts"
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

describe("terminal recordings", () => {
  const features = resolve(import.meta.dirname, "../features")

  it("maps every terminal color to dark Paper", () => {
    const { name, ...colors } = JSON.parse(terminalTheme) as Record<string, string>
    assert.equal(name, "Smithers Paper")
    assert.equal(Object.keys(colors).length, 20)
    const paper = new Set<string>(Object.values(paperTokens.dark))
    for (const [role, color] of Object.entries(colors)) assert.ok(paper.has(color), `${role} is ${color}`)
    assert.equal(colors["background"], paperTokens.dark.paper)
  })

  it("gives every tape the shared theme and font", () => {
    const tapes = globSync("*/*.tape", { cwd: features })
    assert.ok(tapes.length > 0)
    for (const tape of tapes) {
      const settings = readFileSync(resolve(features, tape), "utf8").match(/^Set (?:Theme|FontFamily) .*$/gm)
      assert.deepEqual(settings, ["Set FontFamily \"{{FONT}}\"", "Set Theme {{THEME}}"], tape)
    }
    const generated = buildApiRunnerTape({ rawVideoPath: "/tmp/raw.mp4", command: "true", banner: "Demo" }).split("\n")
    assert.ok(generated.includes(`Set Theme ${terminalTheme}`))
    assert.ok(generated.includes(`Set FontFamily "${terminalFont}"`))
  })

  it("prints headings and prompts in the brand color, not cyan", () => {
    for (const file of globSync("*/*.{tape,mjs,ts}", { cwd: features })) {
      assert.doesNotMatch(readFileSync(resolve(features, file), "utf8"), /x1b\[(?:1;)?36m|%F\{cyan\}/, file)
    }
  })
})
