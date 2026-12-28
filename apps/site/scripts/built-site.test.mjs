import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import test from "node:test"
import {
  ASSET_HEADERS,
  checkAssetHeaders,
  checkBuiltSite,
  checkRoutes,
  releaseReferences
} from "./check-built-site.mjs"
import { readRedirects, redirectOf } from "./site-routes.mjs"

function fixture(t, files) {
  const root = mkdtempSync(join(tmpdir(), "smithers-built-site-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const [name, contents] of Object.entries(files)) {
    const path = join(root, name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, contents)
  }
  return root
}

test("a canonical page alone does not satisfy the versioned URL emitted by the release", (t) => {
  const root = fixture(t, { "changelogs/100-rc0/index.html": "<h1>Release candidate</h1>" })
  const result = checkBuiltSite(root, ["https://smithers.sh/changelogs/1.0.0-rc.0"])
  assert.equal(result.pageCount, 1)
  assert.equal(result.failures.length, 1)
  assert.match(result.failures[0], /missing https:\/\/smithers\.sh\/changelogs\/1\.0\.0-rc\.0/)
})

test("built HTTP aliases resolve release URLs and preserve migration anchors", (t) => {
  const root = fixture(t, {
    "changelogs/100-rc0/index.html": "<h1>Release candidate</h1>",
    "docs/migration/1.0/index.html": "<h2 id=\"rewind\">Rewind</h2>",
    "_redirects": "/changelogs/1.0.0-rc.0 /changelogs/100-rc0/ 301\n/migration/1.0 /docs/migration/1.0/ 301\n"
  })
  const references = ["https://smithers.sh/changelogs/1.0.0-rc.0", "https://smithers.sh/migration/1.0#rewind"]
  assert.deepEqual(checkBuiltSite(root, references).failures, [])
  const missingAnchor = checkBuiltSite(root, ["https://smithers.sh/migration/1.0#removed-heading"])
  assert.equal(missingAnchor.failures.length, 1)
  assert.match(missingAnchor.failures[0], /missing anchor.*\/docs\/migration\/1\.0\/#removed-heading/)
})

test("the first redirect overrides an existing asset and preserves explicit fragment replacements", (t) => {
  const root = fixture(t, {
    "old/index.html": "<h2 id=\"old\">Stale page</h2>",
    "new/index.html": "<h2 id=\"new\">Current page</h2>",
    "_redirects": "/old /new/#new 301\n/old /missing 301\n"
  })
  assert.deepEqual(checkBuiltSite(root, ["/old#old"]).failures, [])
})

test("missing redirect destinations and cycles fail even without a page linking them", (t) => {
  const root = fixture(t, {
    "index.html": "<h1>Home</h1>",
    "_redirects": "/old /missing 301\n/a /b 301\n/b /a 301\n"
  })
  const { failures } = checkBuiltSite(root)
  assert.ok(failures.some((failure) => /missing \/old/.test(failure)))
  assert.ok(failures.some((failure) => /redirect cycle/.test(failure)))
})

test("page links and assets retain their existing checks", (t) => {
  const root = fixture(t, {
    "index.html":
      "<a href=\"/guide#absent\">Guide</a><img src=\"/missing.png\"><a href=\"https://example.com\">External</a>",
    "guide/index.html": "<h2 id=\"present\">Guide</h2>"
  })
  const { failures } = checkBuiltSite(root)
  assert.equal(failures.length, 2)
  assert.ok(failures.some((failure) => /missing anchor \/guide#absent/.test(failure)))
  assert.ok(failures.some((failure) => /missing \/missing\.png/.test(failure)))
})

test("references in single quotes and in a srcset are checked, with their character references read", (t) => {
  const root = fixture(t, {
    "docs/index.html": "<h2 id='present'>Docs</h2><a href='#present'>Here</a><a href='/docs/absent/'>Gone</a>" +
      "<a href=\"/docs/guide/?a=1&#38;b=2\">Query</a><a href=\"/docs/guide/#q&#x26;a\">Heading</a>" +
      "<img srcset=\"/media/one.webp 1x, /media/two.webp 2x\" src='/media/one.webp'>",
    "docs/guide/index.html": "<h2 id=\"q&amp;a\">Q&amp;A</h2>",
    "media/one.webp": "one"
  })
  assert.deepEqual(checkBuiltSite(root).failures, [
    "docs/index.html: missing /docs/absent/ (resolved to /docs/absent/)",
    "docs/index.html: missing /media/two.webp (resolved to /media/two.webp)"
  ])
})

test("a malformed percent escape is one named failure, and every other reference is still checked", (t) => {
  const root = fixture(t, {
    "docs/index.html": "<h2 id=\"present\">Docs</h2><a href=\"/docs/%ZZ/\">Path</a><a href=\"#%E0%A4%A\">Fragment</a>" +
      "<a href=\"/docs/absent/\">Gone</a>"
  })
  assert.deepEqual(checkBuiltSite(root).failures, [
    "docs/index.html: malformed percent escape: /docs/%ZZ/",
    "docs/index.html: malformed percent escape: #%E0%A4%A",
    "docs/index.html: missing /docs/absent/ (resolved to /docs/absent/)"
  ])
})

test("a page or redirect at a path the app answers fails, because production never asks this build for it", (t) => {
  const root = fixture(t, {
    "index.html": "<h1>Landing</h1>",
    "404.html": "<h1>Page not found</h1>",
    "docs/index.html": "<h1>Docs</h1>",
    "pricing/index.html": "<h1>Pricing</h1>",
    "_redirects": "# retired\n/quickstart /docs/ 301\n/docs/old /docs/ 301\n"
  })
  assert.deepEqual(checkRoutes(root).sort(), [
    "_redirects:2: the app answers /quickstart, not this build",
    "index.html: the app answers /index.html, not this build",
    "pricing/index.html: the app answers /pricing/index.html, not this build"
  ])
})

/*
 * A page reaches the same route by four spellings, and the browser resolves
 * all four against the page it read them from. The checker must too: a
 * document-relative href is as broken as the root-relative one it duplicates.
 */
test("every internal URL form resolves against the emitting page, so all four fail alike when the route is missing", (t) => {
  const root = fixture(t, {
    "index.html": "<a href=\"/guide/\">Root-relative</a><a href=\"https://smithers.sh/guide/\">Absolute</a>" +
      "<a href=\"./guide/\">Relative</a><a href=\"guide/index.html\">Bare</a>" +
      "<a href=\"/absent/\">Root-relative</a><a href=\"https://smithers.sh/absent/\">Absolute</a>" +
      "<a href=\"./absent/\">Relative</a><img src=\"absent.png\">",
    "guide/index.html": "<h2 id=\"present\">Guide</h2>"
  })
  assert.deepEqual(checkBuiltSite(root).failures, [
    "index.html: missing /absent/ (resolved to /absent/)",
    "index.html: missing https://smithers.sh/absent/ (resolved to /absent/)",
    "index.html: missing ./absent/ (resolved to /absent/)",
    "index.html: missing absent.png (resolved to /absent.png)"
  ])
})

test("a nested page resolves its own fragments and its sibling paths, and skips what this origin does not serve", (t) => {
  const root = fixture(t, {
    "docs/guide/index.html":
      "<h2 id=\"present\">Guide</h2><a href=\"#present\">This page</a><a href=\"#absent\">This page</a>" +
      "<a href=\"../reference/\">Sibling</a><a href=\"../missing/\">Sibling</a>" +
      "<a href=\"../reference/#present\">Sibling anchor</a><a href=\"../reference/#absent\">Sibling anchor</a>" +
      "<a href=\"mailto:hello@smithers.sh\">Mail</a><a href=\"\">This page</a>",
    "docs/reference/index.html": "<h2 id=\"present\">Reference</h2>"
  })
  assert.deepEqual(checkBuiltSite(root).failures, [
    "docs/guide/index.html: missing anchor #absent (resolved to /docs/guide/index.html#absent)",
    "docs/guide/index.html: missing ../missing/ (resolved to /docs/missing/)",
    "docs/guide/index.html: missing anchor ../reference/#absent (resolved to /docs/reference/#absent)"
  ])
})

test("release URLs use the emitted removal table and exclude canonical verbs and prose punctuation", async (t) => {
  const root = fixture(t, {
    "packages/smithers/src/Unsupported.ts": `
export const migrationUrl = "https://smithers.sh/migration/1.0"
export const removedVerbs = [{ name: "rewind" }, { name: "worktrees", subcommands: ["list"] }, { name: "graph" }, { name: "new-removal" }]
export const removedFlags = [{ anchor: "databases" }]
`,
    "packages/smithers/src/cli/Compatibility.ts":
      `export const legacyArguments = (args) => args[0] === "graph" ? undefined : args`,
    "apps/site/src/data/removed-commands.json": JSON.stringify({
      migrationUrl: "https://smithers.sh/migration/1.0",
      anchors: ["rewind", "worktrees", "databases", "flows", "run-data"]
    }),
    "CHANGELOG.md":
      "See https://smithers.sh/changelogs/1.0.0-rc.0. Older https://smithers.sh/changelogs/0.34.0, also [current](https://smithers.sh/changelogs/1.0.0-rc.0)."
  })
  const references = await releaseReferences(root)
  assert.ok(references.includes("https://smithers.sh/migration/1.0#rewind"))
  assert.ok(references.includes("https://smithers.sh/migration/1.0#worktrees"))
  assert.ok(references.includes("https://smithers.sh/migration/1.0#databases"))
  assert.ok(!references.includes("https://smithers.sh/migration/1.0#graph"))
  assert.ok(references.includes("https://smithers.sh/migration/1.0#new-removal"))
  assert.deepEqual(references.filter((url) => url.includes("/changelogs/")), [
    "https://smithers.sh/changelogs/1.0.0-rc.0",
    "https://smithers.sh/changelogs/0.34.0"
  ])
})

test("social card images are required references, whether emitted by path or by site URL", (t) => {
  const root = fixture(t, {
    "index.html":
      "<meta property=\"og:image\" content=\"https://smithers.sh/media/absent.png\"><meta name=\"twitter:image\" content=\"/media/og.png\">",
    "docs/index.html":
      "<meta property=\"og:image\" content=\"https://cdn.example.com/card.png\"><meta name=\"twitter:image\" content=\"https://smithers.sh/media/og.png\">",
    "media/og.png": "png"
  })
  const { failures } = checkBuiltSite(root)
  assert.deepEqual(failures, [
    "index.html: missing https://smithers.sh/media/absent.png (resolved to /media/absent.png)"
  ])
})

test("the built _headers gives every /_astro chunk a year-long immutable cache", (t) => {
  const root = fixture(t, {
    "_headers": ["# hashed chunks", "/_astro/*", "  Cache-Control: public, max-age=31536000, immutable", ""].join("\n")
  })
  assert.deepEqual(checkAssetHeaders(root), [])
})

test("a _headers without the chunk rule or with a shorter cache fails, naming the header", (t) => {
  assert.deepEqual(checkAssetHeaders(fixture(t, {})), ["_headers: missing the /_astro/* rule"])
  const short = fixture(t, { "_headers": "/_astro/*\n  Cache-Control: public, max-age=60\n" })
  assert.deepEqual(checkAssetHeaders(short), [
    "_headers: /_astro/* must set cache-control: public, max-age=31536000, immutable (got public, max-age=60)"
  ])
})

test("the source public/_headers the build copies into dist already passes, so the build check is not the first to see it", () => {
  const publicDir = resolve(import.meta.dirname, "../public")
  assert.deepEqual(checkAssetHeaders(publicDir), [])
  assert.deepEqual(Object.keys(ASSET_HEADERS), ["cache-control"])
})

test("legacy quickstart and support matrix URLs point to their respective guides", (t) => {
  const text = readFileSync(new URL("../public/_redirects", import.meta.url), "utf8")
  const rules = readRedirects(text)
  const moved = [
    ["/docs/cli-quickstart", "https://smithers.sh/docs/local-quickstart/"],
    [
      "/docs/reference/support-matrix",
      "https://github.com/smithersai/smithers/blob/main/apps/site/docs/reference/support-matrix.md"
    ]
  ]
  for (const [path, target] of moved) {
    for (const source of [path, path + "/"]) assert.equal(redirectOf(rules, source)?.href, target, source)
  }
  assert.match(readFileSync(new URL("../docs/reference/support-matrix.md", import.meta.url), "utf8"), /## Runtimes/)
  const root = fixture(t, {
    "_redirects": moved.flatMap(([path, target]) => [`${path} ${target} 301`, `${path}/ ${target} 301`]).join("\n"),
    "docs/local-quickstart/index.html": "<h2 id=\"install\">Install</h2>"
  })
  assert.deepEqual(
    checkBuiltSite(root, [
      "/docs/cli-quickstart/#install",
      "/docs/reference/support-matrix/#runtimes"
    ]).failures,
    []
  )
})

test("Starlight edit links resolve each page from the site root", () => {
  const config = readFileSync(new URL("../astro.config.mjs", import.meta.url), "utf8")
  const base = config.match(/editLink:\s*\{\s*baseUrl:\s*"([^"]+)"/)?.[1]
  assert.ok(base, "Starlight edit link base")
  // Starlight appends the entire site-relative source path for pages without an editUrl override.
  for (const file of ["src/content/docs/docs/reference/http-api.mdx", "src/content/docs/changelogs/1.0.0-rc.29.md"]) {
    assert.equal(new URL(file, base).href, `https://github.com/smithersai/smithers/edit/main/apps/site/${file}`)
  }
})

test("the built site rejects a repeated Starlight source directory in edit links", (t) => {
  const base = "https://github.com/smithersai/smithers/edit/main/apps/site/src/content/docs/"
  const page = (file) => `<a href="${base}${file}">Edit this page</a>`
  const file = "docs/reference/http-api.mdx"
  const root = fixture(t, { "index.html": page(file) + page("src/content/docs/" + file) })
  assert.deepEqual(checkBuiltSite(root).failures, [
    `index.html: duplicated edit path: ${base}src/content/docs/${file}`
  ])
})

test("built pages reject the retired GitHub App installation URL", (t) => {
  const page = (slug) => `<a href="https://github.com/apps/${slug}/installations/new">Install Smithers</a>`
  assert.deepEqual(checkBuiltSite(fixture(t, { "index.html": page("smithers") })).failures, [
    "index.html: retired GitHub App URL: https://github.com/apps/smithers/installations/new"
  ])
  assert.deepEqual(checkBuiltSite(fixture(t, { "index.html": page("team-install") })).failures, [])
})

test("retired docs URLs reach Install while live page anchors remain checked", (t) => {
  const root = fixture(t, {
    "docs/installation/index.html": "<h2 id=\"install\">Install</h2>",
    "_redirects": "/docs/guides/old/ /docs/installation/ 301\n"
  })
  assert.deepEqual(checkBuiltSite(root, ["/docs/guides/old/#retired-heading"]).failures, [])
  assert.equal(checkBuiltSite(root, ["/docs/installation/#missing"]).failures.length, 1)
})

test("a docs page's Markdown copy reaches its screenshots and linked pages in the build", (t) => {
  const copy =
    "# Flows\n\n![The Flow card](https://smithers.sh/images/docs/flow-card.light.webp)\n\nSee [Quickstart](https://smithers.sh/docs/quickstart/#sign-in) and [GitHub](https://github.com/smithersai/smithers).\n"
  const root = fixture(t, {
    "docs/flows.md": copy,
    "docs/flows/index.html":
      "<link rel=\"alternate\" type=\"text/markdown\" href=\"/docs/flows.md\"><img src=\"/images/docs/flow-card.dark.webp\" alt=\"The Flow card\">",
    "docs/quickstart/index.html": "<h2 id=\"sign-in\">Sign in</h2>",
    "images/docs/flow-card.light.webp": "light",
    "images/docs/flow-card.dark.webp": "dark"
  })
  assert.deepEqual(checkBuiltSite(root).failures, [])
  rmSync(join(root, "images/docs/flow-card.light.webp"))
  rmSync(join(root, "images/docs/flow-card.dark.webp"))
  writeFileSync(join(root, "docs/quickstart/index.html"), "<h2>Sign in</h2>")
  rmSync(join(root, "docs/flows.md"))
  writeFileSync(join(root, "docs/index.md"), copy)
  assert.deepEqual(checkBuiltSite(root).failures.sort(), [
    "docs/flows/index.html: missing /docs/flows.md (resolved to /docs/flows.md)",
    "docs/flows/index.html: missing /images/docs/flow-card.dark.webp (resolved to /images/docs/flow-card.dark.webp)",
    "docs/index.md: missing anchor https://smithers.sh/docs/quickstart/#sign-in (resolved to /docs/quickstart/#sign-in)",
    "docs/index.md: missing https://smithers.sh/images/docs/flow-card.light.webp (resolved to /images/docs/flow-card.light.webp)"
  ])
})

test("origin robots allows crawlers and advertises the sitemap", () => {
  const robots = readFileSync(new URL("../public/robots.txt", import.meta.url), "utf8")
  assert.match(robots, /^User-agent: \*$/m)
  assert.match(robots, /^Allow: \/$/m)
  assert.match(robots, /^Sitemap: https:\/\/smithers\.sh\/sitemap-index\.xml$/m)
  assert.doesNotMatch(robots, /^Disallow: \/$/m)
})

test("the bug door can link to the app-owned report route, but unknown app paths still fail", (t) => {
  const root = fixture(t, {
    "bug/index.html":
      "<a href=\"/app/bugs/report\">Report a bug</a><a href=\"https://smithers.sh/app/bugs/report\">Report</a>"
  })
  const contract = readFileSync(new URL("../../mvp/src/features/bugs/contract.ts", import.meta.url), "utf8")
  assert.match(contract, /export const BUG_FORM_PATH = "\/app\/bugs\/report"/)
  assert.deepEqual(checkBuiltSite(root).failures, [])
  assert.equal(checkBuiltSite(root, ["/app/bugs/missing"]).failures.length, 1)
  assert.equal(checkBuiltSite(root, ["/app/bugs/report#missing"]).failures.length, 1)
})

test("only terminal entry points can be linked as hosted onboarding pages", (t) => {
  const root = fixture(t, {
    "docs/guide/index.html":
      "<a href=\"https://smithers.sh/app\">Open a sandbox</a><a href=\"https://smithers.sh/host\">Host a repo</a>"
  })
  assert.deepEqual(checkBuiltSite(root).failures, [])
  for (const path of ["/app/flows", "/app/settings", "/app#missing", "/host/missing"]) {
    assert.equal(checkBuiltSite(root, [path]).failures.length, 1, path)
  }
})

test("ecosystem links in HTML and Markdown reach the directory served by the main site", (t) => {
  const root = fixture(t, {
    "docs/ecosystem/index.html": "<a href=\"https://smithers.sh/open-source\">Directory</a>",
    "docs/ecosystem.md": "[Directory](https://smithers.sh/open-source)"
  })
  const entry = readFileSync(new URL("../../sh/vite.config.ts", import.meta.url), "utf8")
  assert.match(entry, /resolve\(\s*import\.meta\.dirname,\s*["']open-source\.html["']\s*\)/)
  const page = readFileSync(new URL("../../sh/open-source.html", import.meta.url), "utf8")
  assert.ok(page.includes("{{directory}}"))
  assert.deepEqual(checkBuiltSite(root).failures, [])
  for (const path of ["/open-sources", "/open-source/missing", "/open-source#missing"]) {
    assert.equal(checkBuiltSite(root, [path]).failures.length, 1, path)
  }
})
