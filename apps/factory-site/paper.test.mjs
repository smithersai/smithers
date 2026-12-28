import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { build } from "./build.mjs"

test("Factory ships Paper, Newsreader and all four Apron comparisons offline", async () => {
  const html = await build()
  const paper = readFileSync(new URL("../../packages/smithers/ui/design/paper.css", import.meta.url), "utf8")
  assert.match(html, /<html [^>]*class="sm-paper"/)
  assert.match(html, /<smithers-products current="factory"><\/smithers-products>/)
  const image = "https://smithers.sh/brand-assets/smithers-factory.png"
  assert.ok(html.includes(`<meta property="og:image" content="${image}">`))
  assert.ok(html.includes(`<meta name="twitter:image" content="${image}">`))
  assert.match(html, /<meta name="twitter:card" content="summary_large_image">/)
  assert.equal(html.split(paper).length, 2)
  assert.match(html, /@font-face\{font-family:Newsreader/)
  assert.doesNotMatch(html, /<link[^>]*rel="stylesheet"|@import|<script[^>]+src=/)
  const primary = html.match(/<button [^>]*sui-button-solid[^>]*>.*?<\/button>/s)?.[0]
  assert.match(primary, /data-copy-target="prompt" hidden>/)
  assert.match(primary, /Copy skill prompt/)
  assert.equal(html.match(/<b [^>]*sui-badge-success[^>]*>\d cached/g)?.length, 4)
  assert.match(html, /\.step \{[^}]*background: var\(--sm-surface\)/)
  assert.match(html, /<svg [^>]*class="plates"/)
  for (const id of ["mentions", "language", "fix", "replay"]) {
    assert.ok(html.includes('id="run-' + id + '"'))
    assert.ok(html.includes('input[value="' + id + '"]:checked'))
  }
})

test("reject a recording when an output or a required gate changes", async () => {
  const { validate } = await import("./explorer.mjs")
  const r = JSON.parse(readFileSync(new URL("./recordings/tevm.json", import.meta.url)))
  r.variants[0].checks.acceptance = false
  assert.throws(() => validate("tevm", r))
  r.variants[0].checks.acceptance = true
  const altered = structuredClone(r)
  altered.variants[0].demo.restored = "0x2a"
  assert.throws(() => validate("tevm", altered))
  altered.variants[0] = { ...r.variants[1], profile: "default" }
  assert.throws(() => validate("tevm", altered), /distinct outputs/)
  r.variants[1].steps[0].text += "!"
  assert.throws(() => validate("tevm", r), /contracts.md/)
})
