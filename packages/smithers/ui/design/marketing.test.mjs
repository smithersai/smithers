import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { test } from "node:test"
import { cardDownloads } from "../../../../apps/sh/scripts/brand.mjs"
import { cards, coverArtwork, socialCard } from "./marketing.mjs"

const root = resolve(import.meta.dirname, "../../../..")
const read = path => readFileSync(resolve(root, path))
const meta = (html, name) =>
  html.match(new RegExp(`<meta (?:property|name)="${name}" content="([^"]*)"`))?.[1]
const size = png => {
  assert.equal(png.subarray(1, 4).toString(), "PNG")
  return [png.readUInt32BE(16), png.readUInt32BE(20)]
}

const pages = {
  "apps/sh/agents.html": "agents",
  "apps/sh/brand.html": "brand",
  "apps/sh/open-source.html": "open-source",
  "apps/sh/pricing.html": "cloud",
  "apps/sh/src/ui/paid-pricing.html": "cloud",
  "apps/patterns-site/site/index.html": "flows",
  "apps/site/docs-redirect/src/agent/Page.ts": "agent",
  "apps/bazel-site/site/index.html": "bazel",
  "packages/ci/docs/splash/index.html": "ci",
}

for (const [path, card] of Object.entries(pages)) {
  test(`${path} previews the ${card} card on every network`, () => {
    const html = read(path).toString("utf8")
    const image = `https://smithers.sh/brand-assets/smithers-${card}.png`
    assert.equal(meta(html, "og:image"), image)
    assert.equal(meta(html, "twitter:image"), image)
    assert.equal(meta(html, "twitter:card"), "summary_large_image")
    assert.deepEqual([meta(html, "og:image:width"), meta(html, "og:image:height")], ["1200", "630"])
    assert.ok(meta(html, "og:image:alt"))
    assert.equal(meta(html, "twitter:image:alt"), meta(html, "og:image:alt"))
    assert.ok(meta(html, "og:title"))
  })
}

test("each product publishes one 1200x630 card under 300 KiB, with none left over", () => {
  const folder = "apps/sh/public/brand-assets"
  const published = readdirSync(resolve(root, folder))
    .filter(name => name.endsWith(".png") && !/-(symbol|wordmark|compact)-/.test(name))
  const expected = Object.keys(cards).map(name => `smithers-${name}.png`)
  assert.deepEqual(published.sort(), expected.sort())
  for (const path of [...published.map(name => folder + "/" + name), "apps/sh/public/social-card.png",
    "apps/mvp/public/social-card.png", "apps/site/public/media/og.png"]) {
    assert.deepEqual(size(read(path)), [1200, 630], path)
    assert.ok(read(path).length < 300 * 1024, path)
  }
})

test("the cards ZIP contains exactly the public downloads, byte for byte", () => {
  const zip = resolve(root, "apps/sh/public/brand-assets/smithers-social-cards.zip")
  const files = execFileSync("unzip", ["-Z1", zip], { encoding: "utf8" }).trim().split("\n")
  assert.deepEqual(files, cardDownloads.map(card => card.filename).sort())
  assert.ok(!files.includes("smithers-trees.png"))
  assert.ok(!files.includes("smithers-bazel.png"))
  for (const { path, filename } of cardDownloads) {
    assert.deepEqual(execFileSync("unzip", ["-p", zip, filename]), read("apps/sh/public" + path), filename)
  }
})

test("the docs preview matches the downloadable card", () => {
  assert.deepEqual(read("apps/site/public/media/og.png"), read("apps/sh/public/brand-assets/smithers-docs.png"))
})

test("the first Bazel preview URL serves the current card", () => {
  assert.deepEqual(read("apps/bazel-site/site/og.png"), read("apps/sh/public/brand-assets/smithers-bazel.png"))
})

test("covers keep the approved paths and reach every edge of a 16:9 slide", () => {
  const path = svg => svg.match(/ d='([^']+)'/)[1]
  for (const mode of ["light", "dark"]) {
    const mark = path(read(`packages/smithers/ui/design/logos/primary/mark-${mode}.svg`).toString("utf8"))
    for (const height of [600, 630, 675]) {
      const svg = coverArtwork(mode, height)
      assert.equal(svg.split(mark).length, 3) // The lockup and the large mark.
      assert.ok(svg.includes(`viewBox="0 ${(630 - height) / 2} 1200 ${height}"`))
    }
  }
  assert.ok(socialCard().includes(path(read("packages/smithers/ui/design/logos/primary/Smithers-dark.svg").toString("utf8"))))
})

const render = args =>
  spawnSync(process.execPath, [resolve(root, "apps/site/scripts/render-og.mjs"), ...args], { encoding: "utf8" })

test("--cover writes a slide, a social card or a GitHub preview from plain text", t => {
  const folder = mkdtempSync(join(tmpdir(), "smithers-cover-"))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  for (const [format, mode, expected] of [["slide", "light", [1920, 1080]], ["social", "dark", [1200, 630]],
    ["github", "dark", [1280, 640]]]) {
    const file = join(folder, format + ".png")
    const { status, stderr } = render(["--cover", format, mode, "Build <b>a flow</b>", "Reuse a \"check\" & go.", file])
    assert.equal(status, 0, stderr)
    assert.deepEqual(size(readFileSync(file)), expected)
  }
  const file = join(folder, "long.png")
  const long = render(["--cover", "slide", "dark", "Unbreakable ".repeat(12), "Too long", file])
  assert.notEqual(long.status, 0)
  assert.match(long.stderr, /Shorten the cover text/)
  assert.ok(!existsSync(file))
})

test("--cover rejects incomplete or unknown options before opening a browser", () => {
  for (const args of [["--cover"], ["--cover", "poster", "dark", "A", "B", "c.png"],
    ["--cover", "slide", "sepia", "A", "B", "c.png"], ["--cover", "slide", "dark", " ", "B", "c.png"],
    ["--cover", "slide", "dark", "A", "B", "c.jpg"]]) {
    const { status, stderr } = render(args)
    assert.notEqual(status, 0)
    assert.match(stderr, /Usage: --cover slide\|social\|github light\|dark/)
  }
})
