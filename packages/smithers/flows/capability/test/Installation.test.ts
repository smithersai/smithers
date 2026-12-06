import { expect, it } from "@effect/vitest"
import { readFileSync } from "node:fs"

const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))

it.each(["README.md", "docs/README.md", "docs/installation.md", "docs/api.md"])(
  "%s names every runtime dependency and the effect peer range the manifest declares",
  (path) => {
    const document = readFileSync(new URL(`../${path}`, import.meta.url), "utf8")

    for (const name of Object.keys(manifest.dependencies)) {
      expect(document).toContain(`\`${name}\``)
    }
    // Published packages declare a caret peer range starting at the tested Effect release (#4238).
    expect(manifest.peerDependencies.effect).toMatch(/^\^\d+\.\d+\.\d+$/)
    expect(document).toContain(`\`effect@${manifest.peerDependencies.effect}\``)
    expect(document).not.toMatch(/effect[^.\n]*\bpinned\b/)
  }
)
