import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../../../", import.meta.url))
// THIRD_PARTY_NOTICES.md is absent: it names paths in upstream repositories.
const documents = [
  "CONTRIBUTING.md",
  "README.md",
  "RELEASE_SUPPORT.md",
  "SECURITY.md",
  "rust-toolchain.toml"
]

/**
 * The repository files and directories a text names in backticks. A name with
 * a wildcard or a placeholder is a pattern, and `dist` is build output.
 */
const namedPaths = (text: string): ReadonlyArray<string> => [
  ...new Set(
    [...text.matchAll(/`((?:\.github|\.smithers|apps|docs|evals|fuzz|nix|packages|patches|scripts)\/[\w@./-]+)`/g)]
      .map(([, path]) => path!)
      .filter((path) => !path.split("/").includes("dist"))
  )
]

describe("root documents", () => {
  it("reads a path in backticks and skips patterns, placeholders and build output", () => {
    assert.deepEqual(
      namedPaths("`packages/a/b.ts` packages/plain.ts `packages/*/x.ts` `packages/<name>` `packages/a/dist/b.js` `apps/x`"),
      ["packages/a/b.ts", "apps/x"]
    )
  })

  for (const document of documents) {
    it(`${document} names only repository paths that exist`, () => {
      const missing = namedPaths(readFileSync(join(root, document), "utf8")).filter((path) => !existsSync(join(root, path)))
      assert.deepEqual(missing, [])
    })
  }
})
