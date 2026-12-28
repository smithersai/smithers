import { test } from "node:test"
import assert from "node:assert/strict"
import { checkManifest } from "./workshop-node.mjs"
import { readFileSync } from "node:fs"
import { generate } from "./workshop-source.mjs"

for (const product of ["tevm", "smithers"]) {
  const recording = JSON.parse(readFileSync(new URL("./recordings/" + product + ".json", import.meta.url)))
  for (const variant of recording.variants)
    for (const original of [true, false]) {
      test(
        [
          product,
          variant.profile,
          original ? "pinned" : "generated",
          "detect a missing case despite a clean exit"
        ].join(" "),
        () => {
          const steps = original ? variant.steps : generate(product, variant, {})
          const names = steps
            .filter((step) => step.id.endsWith("-test"))
            .flatMap((step) => Array.from(step.text.matchAll(/^test\("([^"]+)"/gm), (m) => m[1]))
          const inspect = (rows, skip = 0) =>
            checkManifest(
              product,
              variant.profile,
              original,
              rows.map((name, i) => `ok ${i + 1} - ${name}\n`).join("") +
                `# pass ${rows.length}\n# fail 0\n# todo 0\n# skipped ${skip}\n# cancelled 0\n`
            )
          assert.equal(inspect(names).complete, true)
          assert.deepEqual(inspect(names.slice(1)).missing, [names[0]])
          assert.equal(inspect([names[1], ...names.slice(1)]).complete, false)
          assert.equal(inspect(names, 1).complete, false)
        }
      )
    }
}

test("an internal build cannot cover a missing consumer export", async () => {
  const { stageConsumer } = await import("./workshop-node.mjs")
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs")
  const { spawnSync } = await import("node:child_process")
  const { tmpdir } = await import("node:os")
  const dir = mkdtempSync(tmpdir() + "/factory-consumer-")
  try {
    mkdirSync(dir + "/src")
    writeFileSync(dir + "/src/index.mjs", "export const renamed=1")
    writeFileSync(dir + "/settings.json", "{}")
    const file = stageConsumer(dir, "smithers", "default")
    const result = spawnSync(process.execPath, ["--test", "--test-reporter=tap", file], {
      cwd: dir,
      env: {},
      encoding: "utf8"
    })
    assert.equal(result.status, 1)
    assert.match(result.stdout, /does not provide an export named 'execute'/)
    assert.ok(
      checkManifest("smithers", "default", true, result.stdout, true).missing.includes("consumer package contract")
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("generated entry links follow renamed exports and stop on ambiguous symbols", async () => {
  const { bindings } = await import("./lab/behavior.mjs")
  const file = { id: "integration", path: "src/index.mjs", text: "export function original(){}" }
  const core = { files: () => [[file]], current: () => [], settings: () => ({ stride: 1 }) }
  const inspect = () => bindings({ core, id: "tevm", book: {} }, { key: "stride", value: 1 })
  assert.equal(inspect().locations[0].symbol, "original")
  file.text = "\nexport function renamed(){}"
  assert.equal(inspect().locations[0].symbol, "renamed")
  assert.equal(inspect().locations[0].line, 2)
  assert.equal(inspect().review, false)
  file.text += "\nexport function other(){}"
  assert.equal(inspect().review, true)
  file.text = ""
  assert.equal(inspect().review, true)
})
