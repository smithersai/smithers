// Pages that can't import the shared stylesheet repeat its colors. Hold every
// copy to the source so a palette change can't leave a page behind.
import assert from "node:assert/strict"
import { globSync, readdirSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import { test } from "node:test"
import { paperTokens } from "../src/design/tokens.ts"
import { paper } from "../ui-styleguide/src/themes/paper.ts"
import { head as browserHead } from "../../src/internal/BrowserPage.ts"
import { theme as reportTheme } from "../../../ci/src/report/Theme.ts"

const root = resolve(import.meta.dirname, "../../../..")
const read = path => readFileSync(resolve(root, path), "utf8")
const themeColor = (html, mode) => {
  const tag = html.match(new RegExp(`<meta name="theme-color"[^>]*\\(prefers-color-scheme: ${mode}\\)[^>]*>`))?.[0]
  return tag?.match(/content="([^"]+)"/)?.[1]
}

const { light, dark } = paperTokens
const heads = {
  "apps/sh/index.html": [light.paper, dark.paper],
  "apps/sh/agents.html": [light.paper, dark.paper],
  "apps/sh/brand.html": [light.paper, dark.paper],
  "apps/sh/ci.html": [light.paper, dark.paper],
  "apps/sh/open-source.html": [light.paper, dark.paper],
  "apps/sh/pricing.html": [light.paper, dark.paper],
  "apps/sh/src/ui/paid-pricing.html": [light.paper, dark.paper],
  "apps/patterns-site/site/index.html": [light.paper, dark.paper],
  "apps/bazel-site/site/index.html": [light.paper, dark.paper],
  "packages/ci/docs/splash/index.html": [light.paper, dark.paper],
  // The Agent header sits on the raised surface.
  "apps/site/docs-redirect/src/agent/Page.ts": [light.surface, dark.surface],
  "apps/mvp/index.html": [paper.light.bg, paper.dark.bg],
}

for (const [path, expected] of Object.entries(heads)) {
  test(`${path} tints the browser with Paper in both color schemes`, () => {
    const html = read(path)
    assert.deepEqual([themeColor(html, "light"), themeColor(html, "dark")], expected)
    // A tag without a media query would override one of the schemes.
    assert.equal(html.match(/<meta name="theme-color"/g).length, 2)
  })
}

test("home screen icons are opaque, so iOS doesn't put the violet mark on black", () => {
  const colorType = path => readFileSync(resolve(root, path))[25]
  assert.equal(colorType("apps/sh/public/icon-maskable-512.png"), 2)
  assert.equal(colorType("apps/site/public/apple-touch-icon.png"), 2)
  for (const path of Object.keys(heads).filter(path => path.startsWith("apps/sh/"))) {
    assert.match(read(path), /<link rel="apple-touch-icon" href="\/icon-maskable-512\.png"/, path)
  }
  for (const path of ["apps/patterns-site/site/index.html", "packages/ci/docs/splash/index.html", "apps/factory-site/build.mjs"]) {
    assert.match(read(path), /<link rel="apple-touch-icon" href="https:\/\/smithers\.sh\/apple-touch-icon\.png"/, path)
  }
  // The Agent policy allows images from its own host only.
  assert.match(read("apps/site/docs-redirect/src/agent/Page.ts"), /<link rel="apple-touch-icon" href="\/apple-touch-icon\.png"/)
})

test("the FS site takes its toolbar colors, icon and palette from the CI shell", () => {
  assert.match(read("packages/fs/site/build.mjs"), /^\$\{deviceHead\}$/m)
  assert.doesNotMatch(read("packages/fs/site/fs.css"), /#[\da-f]{3,8}\b(?=[;\s)])/i)
})

test("the Agent stylesheet uses Paper colors and Geist", () => {
  const css = read("apps/site/docs-redirect/src/agent/Style.ts")
  const [night, day] = css.split("export const css")
  for (const [mode, source] of [["dark", night], ["light", day]]) {
    const value = name => source.match(new RegExp(`--${name}:([^;]+);`))?.[1]
    const p = paperTokens[mode], theme = paper[mode]
    assert.deepEqual(
      Object.fromEntries(["paper", "surface", "wash", "ink", "muted", "line", "grid", "focus", "pass", "fail", "reused", "brand"]
        .map(name => [name, value(name)])),
      { paper: theme.bg, surface: p.surface, wash: theme.hover, ink: p.ink, muted: p.muted, line: p.line, grid: p.gridDot,
        focus: p.focus, pass: p.success, fail: p.danger, reused: p.ran, brand: p.brand }, mode)
  }
  assert.ok(day.includes(`--signal:${light.signal};`))
  assert.doesNotMatch(css, /Georgia|Times/)
})

test("the app's first paint, buttons and install manifest use Paper", () => {
  const html = read("apps/mvp/index.html")
  assert.ok(html.includes(`.edge-btn-solid { background: ${light.brand}; color: ${light.onBrand} !important;`))
  assert.equal(html.split(`.edge-btn-solid { background: ${dark.brand}; color: ${dark.onBrand} !important;`).length, 3)
  assert.equal(html.split(`color: ${paper.dark.text}`).length, 5)
  const config = read("apps/mvp/vite.config.ts")
  assert.ok(config.includes(`background_color: "${paper.light.bg}"`))
  assert.ok(config.includes(`theme_color: "${paper.light.bg}"`))
})

// GitHub shows these files without the site's variables, so a reader there sees the fallbacks.
test("docs diagrams fall back to Paper when the site's variables are missing", () => {
  const role = { white: light.ink, black: light.paper, accent: light.brand, "accent-low": "#ecebf8",
    "accent-high": light.brand, "gray-2": light.ink, "gray-3": light.muted, "gray-4": light.muted, "gray-5": light.line,
    "gray-6": light.wash, green: light.success, orange: light.warning, red: light.danger, blue: light.ran }
  const folder = "apps/site/docs/app/diagrams"
  const files = readdirSync(resolve(root, folder)).filter(name => name.endsWith(".svg"))
  assert.ok(files.length > 0)
  for (const name of files) {
    const svg = read(folder + "/" + name)
    for (const [, key, value] of svg.matchAll(/var\(--sl-color-([a-z0-9-]+), ?([^)]+)\)/g)) {
      assert.equal(value, role[key], `${name}: ${key}`)
    }
  }
})

test("app styles use theme variables without their own copy of a color", () => {
  // A copied fallback goes stale unseen, or hides a variable the theme does not define.
  const copies = globSync("apps/mvp/{src,plugins}/**/*.css", { cwd: root }).flatMap(path =>
    (read(path).match(/var\(--[\w-]+, *#[\da-f]{3,8}\)/gi) ?? []).map(use => path + ": " + use))
  assert.deepEqual(copies, [])
})

const variables = css => Object.fromEntries([...css.matchAll(/--([a-z-]+): ?(#[\da-f]{3,8});/g)].map(([, name, value]) => [name, value]))
const mark = read("apps/mvp/scripts/factory/web/mark.svg")
const violet = mark.match(/<svg [^>]*fill="([^"]+)"/)[1]
const lavender = mark.match(/\.smithers-s \{ fill: (#[\da-f]+)/)[1]
const tab = mark.match(/<path class="tab" [^>]*d="([^"]+)"/)[1]

test("the CLI's sign-in and status pages use Paper", () => {
  const [day, night] = browserHead.slice(browserHead.indexOf("<style>")).split("@media (prefers-color-scheme: dark)")
  for (const [css, p, logo] of [[day, light, violet], [night, dark, lavender]]) {
    assert.deepEqual(variables(css), { paper: p.paper, surface: p.surface, ink: p.ink, muted: p.muted, line: p.line,
      brand: p.brand, success: p.success, danger: p.danger, run: p.run, mark: logo })
  }
  assert.deepEqual([themeColor(browserHead, "light"), themeColor(browserHead, "dark")], [light.paper, dark.paper])
})

test("the CI replay report uses Paper", () => {
  const [day, night] = reportTheme(":root").split("@media (prefers-color-scheme:dark)")
  for (const [css, p] of [[day, light], [night, dark]]) {
    const { shadow: _, ...colors } = variables(css)
    assert.deepEqual(colors, { paper: p.paper, surface: p.surface, wash: p.wash, ink: p.ink, muted: p.muted, rule: p.rule,
      line: p.line, focus: p.focus, success: p.success, bad: p.danger, warning: p.warning, run: p.run, ran: p.ran })
  }
})

test("local tools show the compact mark in the browser tab", () => {
  for (const [path, html] of [["CLI pages", browserHead], ["debugger", read("apps/debugger/index.html")],
    ["review walkthrough", read(".smithers/flows/review/src/walkthrough/renderWalkthroughHtml.ts")]]) {
    const icon = decodeURIComponent(html.match(/href="data:image\/svg\+xml,([^"]+)"/)?.[1] ?? html.match(/<svg[^`]*<\/svg>/)[0])
    assert.ok(icon.includes(tab), path)
    assert.ok(icon.includes(violet) && icon.includes(lavender), path)
  }
})

test("release cards use Paper's dark palette", () => {
  const source = read(".smithers/flows/release-support/content.ts")
  const used = new Set(source.slice(source.indexOf("export const renderCard")).match(/#[\da-f]{6}\b/g))
  assert.deepEqual([...used].sort(), [dark.gridDot, dark.paper, dark.brand, dark.ink, dark.signal, dark.muted].sort())
})
