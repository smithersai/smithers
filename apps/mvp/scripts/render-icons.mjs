// Renders the PWA's PNG icons (public/icon-192.png, icon-512.png, icon-maskable-512.png) from public/icon.svg, the
// shared Double Take mark. Run it after icon.svg changes: `node scripts/render-icons.mjs`.
import { chromium } from "@playwright/test"
import { copyFile, readFile } from "node:fs/promises"

const publicDir = new URL("../public/", import.meta.url)
const svg = await readFile(new URL("icon.svg", publicDir), "utf8")
const src = `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`

// A maskable icon fills its square and keeps the mark inside the central 80% safe zone.
const icons = [
  { file: "../../site/src/docs-assets/favicon.png", size: 32, inset: 0, background: "transparent" },
  { file: "../../site/src/docs-assets/logo.png", size: 256, inset: 0, background: "transparent" },
  { file: "../../site/public/apple-touch-icon.png", size: 256, inset: 0.16, background: "#f8f9fc" },
  { file: "../../site/public/icon.png", size: 256, inset: 0, background: "transparent" },
  { file: "../../site/public/favicon.png", size: 32, inset: 0, background: "transparent" },
  { file: "icon-192.png", size: 192, inset: 0, background: "transparent" },
  { file: "icon-512.png", size: 512, inset: 0, background: "transparent" },
  { file: "icon-maskable-512.png", size: 512, inset: 0.2, background: "#f8f9fc" },
]

const browser = await chromium.launch()
try {
  for (const { file, size, inset, background } of icons) {
    const page = await browser.newPage({ viewport: { width: size, height: size }, colorScheme: "light" })
    const mark = Math.round(size * (1 - inset))
    await page.setContent(
      `<body style="margin:0;width:${size}px;height:${size}px;display:grid;place-items:center;background:${background}">` +
        `<img src="${src}" width="${mark}" height="${mark}"></body>`,
    )
    await page.locator("img").evaluate((image) => image.decode())
    await page.screenshot({ path: new URL(file, publicDir).pathname, omitBackground: background === "transparent" })
    if (file.startsWith("icon-")) {
      await copyFile(new URL(file, publicDir), new URL("../../sh/public/" + file, publicDir))
    }
    await page.close()
  }
} finally {
  await browser.close()
}
