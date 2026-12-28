/**
 * Every link, asset, metadata tag, and prose-style rule on the marketing page passes.
 */
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, "../..")
const siteDir = join(here, "site")
const apiPages = join(root, "apps/site/src/content/docs/docs/reference/api")
const html = readFileSync(join(siteDir, "index.html"), "utf8")

const extractAttrs = (source, attr) =>
  [...source.matchAll(new RegExp(`${attr}="([^"]+)"`, "g"))].map((m) => m[1])

const visibleText = html
  .replace(/<style[\s\S]*?<\/style>/g, " ")
  .replace(/<script[\s\S]*?<\/script>/g, " ")
  .replace(/<[^>]+>/g, " ")

test("the marketing page stays unlisted and shares its Smithers preview card", () => {
  assert.match(html, /<title>[^<]+<\/title>/)
  assert.match(html, /<meta name="robots" content="noindex, nofollow">/)
  assert.match(readFileSync(join(siteDir, "_headers"), "utf8"), /^\/\*\n  X-Robots-Tag: noindex, nofollow$/m)
  assert.doesNotMatch(html, /rel="canonical"|property="og:url"|\["bazel",/)
  const image = "https://smithers.sh/brand-assets/smithers-bazel.png"
  assert.ok(html.includes(`<meta property="og:image" content="${image}">`))
  assert.ok(html.includes(`<meta name="twitter:image" content="${image}">`))
  assert.match(html, /<footer>[^]*href="https:\/\/smithers\.sh\/brand">Brand<\/a>/)
  assert.match(html, /<meta name="twitter:card" content="summary_large_image">/)
})

test("the CLI copy button measures ten commits after a separate warmup", () => {
  const commands = /<pre [^>]*id="cli-code"[^>]*><code>([\s\S]*?)<\/code>/.exec(html)[1]
  assert.match(commands, /11 first-parent commits.*warmup/)
  const intro = readFileSync(join(root, "packages/ci/README.md"), "utf8")
  const replay = /^npx --yes (smithers-ci@\S+ --commits 10)$/m.exec(intro)
  assert.ok(replay, "expected the pinned ten-commit replay in the CI README")
  assert.equal(commands.trim().split("\n").at(-1), `bunx ${replay[1]}`)
})

test("prose avoids em dashes, en dashes, and banned filler phrases", () => {
  assert.doesNotMatch(visibleText, /[—–]/, "page text must not contain em or en dashes")
  assert.doesNotMatch(
    visibleText,
    /\b(seamless|seamlessly|robust|leverage|leveraging|streamline|cutting-edge|empower|groundbreaking|pivotal|delve|tapestry)\b/i,
    "page text must not contain banned marketing/AI filler words"
  )
})

test("every local asset referenced by index.html exists in site/", () => {
  const localRefs = [
    ...extractAttrs(html, "src").map((v) => (v.startsWith("/") ? v : `/${v}`)),
    ...extractAttrs(html, "href").filter((v) => v.startsWith("/") && v !== "/"),
    ...extractAttrs(html, "content").filter((v) => v.startsWith("/"))
  ]
  assert.ok(localRefs.includes("/favicon.svg"))
  assert.ok(existsSync(join(siteDir, "og.png")), "keep the original preview URL working")
  for (const ref of localRefs) {
    const target = join(siteDir, ref.slice(1))
    assert.ok(existsSync(target), `missing local asset ${ref} (${target})`)
  }
})

test("every GitHub smithersai/smithers blob/tree link exists in this repository", () => {
  const hrefs = extractAttrs(html, "href")
  const repoLinks = hrefs.filter((v) => v.startsWith("https://github.com/smithersai/smithers/"))
  assert.ok(repoLinks.length >= 2, "expected repository documentation links")
  for (const url of repoLinks) {
    const match = url.match(/^https:\/\/github\.com\/smithersai\/smithers\/(?:blob|tree)\/main\/(.+)$/)
    assert.ok(match, `unexpected smithers repo URL shape: ${url}`)
    const target = join(root, match[1])
    assert.ok(existsSync(target), `linked repository path does not exist: ${match[1]}`)
  }
})

test("every smithers.sh API doc URL resolves to an .mdx page", () => {
  const hrefs = extractAttrs(html, "href")
  const apiUrls = hrefs.filter((v) => v.startsWith("https://smithers.sh/docs/reference/api/"))
  assert.ok(apiUrls.length >= 1, "expected at least one API doc link")
  for (const url of apiUrls) {
    const match = url.match(/^https:\/\/smithers\.sh\/docs\/reference\/api\/([a-z0-9-]+)\/$/)
    assert.ok(match, `unexpected API doc URL: ${url}`)
    const mdx = join(apiPages, `${match[1]}.mdx`)
    assert.ok(existsSync(mdx), `missing API doc source ${mdx}`)
  }
})
