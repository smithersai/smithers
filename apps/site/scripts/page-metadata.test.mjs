import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { paperTokens } from "../../../packages/smithers/ui/src/design/tokens.ts"

const page = path => readFileSync(new URL(`../dist/${path}`, import.meta.url), "utf8")
const meta = (html, name) => [...html.matchAll(/<meta\b[^>]*>/g)].find(([tag]) => tag.includes(`name="${name}"`) || tag.includes(`property="${name}"`))?.[0]

for (const path of ["demo/index.html", "docs/index.html"]) {
  test(`${path} shares a description and social preview with a resolvable image`, () => {
    const html = page(path)
    for (const name of ["description", "og:title", "og:description", "og:image", "twitter:card", "twitter:image"]) {
      assert.match(meta(html, name) ?? "", /content="[^"\s][^"]*"/, `${name} is populated`)
    }
    assert.match(meta(html, "og:image"), /content="https:\/\/smithers.sh\/media\/og.png"/)
    assert.equal(readFileSync(new URL("../dist/media/og.png", import.meta.url)).subarray(1, 4).toString(), "PNG")
  })
}

for (const path of ["demo/index.html", "404.html", "docs/index.html"]) {
  test(`${path} tints the browser with Paper in both color schemes`, () => {
    const colors = [...page(path).matchAll(/<meta\b[^>]*name="theme-color"[^>]*>/g)].map(([tag]) =>
      [tag.match(/prefers-color-scheme: (\w+)/)?.[1], tag.match(/content="([^"]+)"/)[1]])
    assert.deepEqual(colors, [["light", paperTokens.light.paper], ["dark", paperTokens.dark.paper]])
  })
}

for (const path of ["terms", "privacy", "refunds"]) {
  test(`the built ${path} page carries no internal review note`, () => {
    assert.doesNotMatch(page(`${path}/index.html`), /counsel/i)
  })
}

test("the built demo preserves the space before WORKSPACE.ts", () => {
  assert.match(page("demo/index.html").replace(/<[^>]+>/g, ""), /A root\s+WORKSPACE\.ts declares/)
})

test("the not-found page exposes its existing recovery link as a button", () => {
  const recovery = page("404.html").match(/<a\b[^>]*>Go to the home page<\/a>/)?.[0]
  assert.match(recovery ?? "", /href="\/"/)
  assert.match(recovery, /class="[^"]*\bbtn\b/)
})
