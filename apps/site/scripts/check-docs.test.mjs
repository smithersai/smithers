// The docs gate read the way a page author meets it: the real script over a
// small tree of pages, beside this checkout's packages and release roster.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

const site = join(dirname(fileURLToPath(import.meta.url)), "..")
const repo = join(site, "..", "..")

/** Every violation the gate reports over `pages`, by page name. */
const violations = (t, pages) => {
  const root = mkdtempSync(join(tmpdir(), "site-check-docs-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, "apps/site/public"), { recursive: true })
  for (const path of ["packages", ".smithers", "node_modules", "apps/mvp", "apps/site/node_modules"]) {
    symlinkSync(join(repo, path), join(root, path), "dir")
  }
  for (const name of ["app-docs-integration", "catalog-publication", "check-docs", "docs-text", "site-routes", "sync-app-docs"]) {
    cpSync(join(site, `scripts/${name}.mjs`), join(root, `apps/site/scripts/${name}.mjs`))
  }
  writeFileSync(join(root, "apps/site/public/_redirects"), "/docs/old/  /docs/  301\n")
  const docs = join(root, "apps/site/src/content/docs/docs")
  mkdirSync(docs, { recursive: true })
  for (const [name, body] of Object.entries({ index: "Welcome.\n\n## Start\n\nGo.\n", ...pages })) {
    writeFileSync(join(docs, `${name}.md`), `---\ntitle: "${name}"\ndescription: "A page."\n---\n\n${body}`)
  }
  const result = spawnSync(process.execPath, [join(root, "apps/site/scripts/check-docs.mjs")], { encoding: "utf8" })
  const found = result.stderr.split("\n").flatMap((line) => /^ {2}src\/content\/docs\/docs\/(.*)$/.exec(line)?.[1] ?? [])
  assert.equal(result.status, found.length > 0 ? 1 : 0, result.stderr)
  return found
}

test("a link with a title is checked like any other", (t) => {
  assert.deepEqual(violations(t, {
    good: "[Start](/docs/#start \"Begin\") and [old](/docs/old/ 'Moved').\n",
    page: "[A](/docs/missing/ \"Title\") and [B](/docs/#missing 'Title').\n"
  }), ["page.md: link to nowhere: /docs/missing/", "page.md: anchor #missing missing on /docs/"])
})

test("the app's retired marketing routes are not docs routes", (t) => {
  assert.deepEqual(violations(t, { page: "[Price](/pricing/) and [get it](/download/).\n" }), [
    "page.md: link to nowhere: /pricing/",
    "page.md: link to nowhere: /download/"
  ])
})

test("tilde, longer and nested fences are code, and the prose after them is prose", (t) => {
  const tick = "`"
  assert.deepEqual(violations(t, {
    quoted: [
      tick.repeat(4) + "md", tick.repeat(3), "[A](/docs/missing/)", tick.repeat(3), tick.repeat(4), "",
      "~~~md", "# Not a heading \u2014 code", tick.repeat(3), "~~~", "",
      "[Start](/docs/#start)", ""
    ].join("\n"),
    page: [tick.repeat(4) + "md", tick.repeat(3), tick.repeat(4), "", "~~~", "text", "~~~", "", "[A](/docs/missing/)", ""].join("\n")
  }), ["page.md: code fence has no language", "page.md: link to nowhere: /docs/missing/"])
})

test("an import in a tilde fence must resolve to a package", (t) => {
  assert.deepEqual(violations(t, { page: "~~~ts\nimport { Flow } from \"@smthrs/no-such-package\"\n~~~\n" }), [
    "page.md: import does not resolve to a package in this repo: @smthrs/no-such-package"
  ])
})
