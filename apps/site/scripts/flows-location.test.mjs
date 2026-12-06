/**
 * M-49: site-owned copy names a repository's flows at `.smithers/flows/`, never
 * at a root `flows/`. Generated pages follow their package sources, and
 * `generate-llms.mjs --check` holds public/llms*.txt to those sources.
 * The demo shows the canonical TypeScript flow entry point.
 */
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const site = join(dirname(fileURLToPath(import.meta.url)), "..")
const read = (path) => readFileSync(join(site, path), "utf8")
// A root `flows/` path in prose: `flows/<name>/...` or `flows/` in backticks.
const retired = /(?<![.\w/@-])flows\/(?=[<`])/

test("migration paths name .smithers/flows/ for a repository's flows", () => {
  const paths = Object.values(JSON.parse(read("src/data/migration-paths.json")).paths)
  assert.deepEqual(paths.filter((text) => retired.test(text)), [])
  assert.ok(paths.some((text) => text.includes("`.smithers/flows/<name>/flow.mdx`")))
})

test("the hero tree keeps a repository's flows under .smithers/", () => {
  const hero = read("src/components/HeroStage.astro")
  assert.doesNotMatch(hero, /depth: 0, name: "flows\/"/)
  assert.match(hero, /depth: 0, name: "\.smithers\/"[^\n]*\n(?:[^\n]*depth: [1-9][^\n]*\n)*[^\n]*depth: 1, name: "flows\/"/)
})

test("the demo opens a versioned TypeScript flow beside workspace and package declarations", () => {
  const hero = read("src/components/HeroStage.astro")
  assert.match(hero, /\.smithers\/flows\/fix\/flow\.ts/)
  assert.match(hero, /\.smithers\/WORKSPACE\.ts/)
  assert.match(hero, /Smithers\.Package/)
  assert.match(hero, /code: fixSource, active: true/)
  assert.doesNotMatch(hero, /flow\.mdx|Runtime\.Node|Sandbox\.None|LlmLint/)
})
