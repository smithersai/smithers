// From the repo root, run node apps/site/scripts/render-og.mjs to refresh
// the published PNGs. Use --cover for a single private slide or social card.
import { createRequire } from "node:module"
import { readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { cards, coverArtwork, socialCard } from "../../../packages/smithers/ui/design/marketing.mjs"
import { paperTokens } from "../../../packages/smithers/ui/src/design/tokens.ts"

const args = process.argv.slice(2)
const [flag, format, mode, title, description, output] = args
if (args.length && (args.length !== 6 || flag !== "--cover" || !["slide", "social"].includes(format) ||
  !["light", "dark"].includes(mode) || !title.trim() || !output.endsWith(".png"))) {
  throw Error("Usage: --cover slide|social light|dark 'Title' 'Subtitle' path.png")
}

const root = resolve(import.meta.dirname, "../../..")
const { chromium } = createRequire(resolve(root, "apps/sh/package.json"))("@playwright/test")
const face = name => {
  const font = readFileSync(resolve(root, "packages/ci/scripts/site/fonts", name + ".woff2")).toString("base64")
  return `@font-face{font-family:${name};src:url(data:font/woff2;base64,${font});font-weight:100 900}`
}
const fonts = face("Geist") + face("GeistMono")

const browser = await chromium.launch()
try {
  async function render(copy, mode = "dark", slide = false) {
    const width = slide ? 1920 : 1200
    const height = slide ? 1080 : 630
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 })
    const p = paperTokens[mode]
    await page.setContent(`<!doctype html><meta charset="utf-8"><style>
      ${fonts}
      body{margin:0;background:${p.paper};color:${p.ink};font-family:Geist,sans-serif}
      main{position:absolute;top:0;height:${slide ? 675 : 630}px;width:1200px;transform-origin:0 0;transform:scale(${width / 1200})}
      svg{display:block}
      section{position:absolute;top:${slide ? 196 : 174}px;left:70px;width:540px;height:290px;display:grid;align-content:center;gap:22px}
      h1,p{margin:0;text-wrap:balance;overflow-wrap:anywhere}
      h1{font-size:90px;letter-spacing:-.06em;line-height:1.03;font-weight:690}
      p{font-size:35px;letter-spacing:-.03em;line-height:1.22;color:${p.muted};font-weight:450}
      footer{position:absolute;left:72px;bottom:62px;font:500 22px GeistMono,monospace;color:${p.brand}}
    </style><main>${copy ? coverArtwork(mode, slide ? 675 : 630) + "<section><h1></h1><p></p></section><footer></footer>" : socialCard()}</main>`)
    // User copy always stays plain text, including angle brackets and quotes.
    if (copy) await page.evaluate(async ([title, description, domain]) => {
      const heading = document.querySelector("h1")
      heading.textContent = title
      document.querySelector("p").textContent = description
      document.querySelector("footer").textContent = domain
      await document.fonts.ready
      if (Array.from(document.fonts).some(face => face.status !== "loaded")) throw Error("Missing brand font")
      const section = document.querySelector("section")
      const fits = () => section.scrollHeight <= section.clientHeight &&
        heading.scrollHeight <= 2.1 * parseFloat(getComputedStyle(heading).fontSize)
      for (let size = 88; !fits() && size >= 56; size -= 2) heading.style.fontSize = size + "px"
      if (!fits()) throw Error("Shorten the cover text")
    }, copy)
    const png = await page.screenshot({ animations: "disabled" })
    await page.close()
    if (!slide && png.length > 300 * 1024) throw Error("Social card exceeds 300 KiB")
    return png
  }
  if (args.length) {
    writeFileSync(output, await render([title, description, "smithers.sh"], mode, format === "slide"))
  } else {
    const logo = await render()
    for (const app of ["mvp", "sh"]) writeFileSync(resolve(root, "apps", app, "public/social-card.png"), logo)
    for (const [name, copy] of Object.entries(cards)) {
      const path = name === "docs" ? "site/public/media/og.png" : "sh/public/brand-assets/smithers-" + name + ".png"
      const png = await render(copy)
      writeFileSync(resolve(root, "apps", path), png)
      // Links shared before the cards moved to smithers.sh still request this file.
      if (name === "bazel") writeFileSync(resolve(root, "apps/bazel-site/site/og.png"), png)
    }
  }
} finally {
  await browser.close()
}
