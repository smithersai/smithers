// Rebuild the standalone Grove preview and home-screen icon from local artwork.
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { chromium } from "playwright"
import { lead, read } from "./content.mjs"

const asset = (name, type) =>
  "data:" + type + ";base64," + readFileSync(join(import.meta.dirname, name)).toString("base64")
const forest = asset("art/forest.webp", "image/webp")
const serif = asset("../../../apps/factory-site/fonts/newsreader-latin-standard-italic.woff2", "font/woff2")
const sans = asset("../../ci/scripts/site/fonts/Geist.woff2", "font/woff2")
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 } })
  await page.setContent(`<!doctype html><meta charset="utf-8"><style>
    @font-face { font-family: Newsreader; font-style: italic; font-weight: 200 800; src: url(${serif}) }
    @font-face { font-family: Geist; font-weight: 100 900; src: url(${sans}) }
    body { margin: 0; display: grid; place-items: center; height: 100vh; color: #fff9df; background: #083f37 }
    main { width: 100%; height: 100%; background: radial-gradient(ellipse, #00252ccc, transparent 76%),
      url(${forest}) 50% 56% / cover; text-shadow: 0 3px 24px #002b31; display: grid;
      justify-items: center; align-content: center; text-align: center }
    h1 { margin: 6px 0; font: italic 360 188px/1 Newsreader; padding-right: .06em; letter-spacing: -.041em }
    p { margin: 0; width: 570px; font: 480 30px/1.32 Geist; text-wrap: balance }
    svg { width: 68% }
    main svg { width: 58px }
  </style><main>${read("sprout.svg")}<h1>Grove</h1><p></p></main>`)
  await page.locator("p").evaluate((p, text) => { p.textContent = text }, lead)
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: join(import.meta.dirname, "art/og.png") })
  await page.setViewportSize({ width: 180, height: 180 })
  await page.locator("main").evaluate(main => main.replaceWith(main.querySelector("svg")))
  await page.screenshot({ path: join(import.meta.dirname, "art/apple-touch-icon.png") })
} finally {
  await browser.close()
}
