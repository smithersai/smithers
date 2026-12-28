/**
 * Renders public/media/og.png, the 1200x630 social card that Base.astro
 * references from og:image and twitter:image. The card uses the site's dark
 * palette from src/styles/site.css so it reads as the same brand as the page.
 * Playwright's Chromium comes from apps/mvp's own @playwright/test dependency.
 *
 * Usage: node scripts/render-og.mjs
 */
import { createRequire } from "node:module"
import { readFileSync, statSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { resolve } from "node:path"

const here = fileURLToPath(new URL(".", import.meta.url))
const root = resolve(here, "../../..")
const mvpRequire = createRequire(resolve(root, "apps/mvp/package.json"))
const { chromium } = mvpRequire("@playwright/test")

const OUT = resolve(here, "../public/media/og.png")
const SIZE = { width: 1200, height: 630 }
const MAX_BYTES = 300 * 1024
const icon = readFileSync(resolve(here, "../public/favicon.svg")).toString("base64")

const geist = readFileSync(resolve(root, "packages/ci/scripts/site/fonts/Geist.woff2")).toString("base64")
const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  @font-face { font-family: Geist; src: url(data:font/woff2;base64,${geist}); font-weight:100 900; }
  html, body { margin: 0; width: ${SIZE.width}px; height: ${SIZE.height}px; }
  body {
    background: #141521;
    color: #f5f4ff;
    font-family: Geist, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
    -webkit-font-smoothing: antialiased;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    padding: 72px 84px;
    box-sizing: border-box;
  }
  .mark { display: flex; align-items: center; gap: 20px; font-size: 40px; font-weight: 600; letter-spacing: -0.01em; }
  .mark img { width: 56px; height: 56px;  }
  h1 { margin: 0; font-size: 104px; line-height: 1.02; letter-spacing: -0.035em; font-weight: 700; }
  h1 em { font-style: normal; color: #ffdc3d; }
  .domain { font-family: Geist, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 34px; font-weight: 500; color: #8badc1; }
</style>
</head>
<body>
  <div class="mark"><img src="data:image/svg+xml;base64,${icon}" alt="" /> Smithers</div>
  <h1>Build <em>durable</em> flows</h1>
  <div class="domain">smithers.sh</div>
</body>
</html>`

const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: SIZE, deviceScaleFactor: 1, colorScheme: "dark" })
  await page.setContent(html, { waitUntil: "load" })
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: OUT, type: "png", clip: { x: 0, y: 0, ...SIZE } })
} finally {
  await browser.close()
}
const bytes = statSync(OUT).size
if (bytes > MAX_BYTES) throw new Error(`${OUT} is ${bytes} bytes, above the ${MAX_BYTES} byte budget`)
console.log(`render-og: wrote ${OUT} (${SIZE.width}x${SIZE.height}, ${bytes} bytes)`)
