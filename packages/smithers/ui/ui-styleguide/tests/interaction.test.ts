import { expect, test } from "bun:test"
import { chromium } from "playwright"
import { workflowUiStyles } from "../src/index.ts"

for (const forcedColors of ["none", "active"] as const) {
  test(`solid keyboard outlines with forced colors ${forcedColors}`, async () => {
    const browser = await chromium.launch({ headless: true })
    try {
      for (const colorScheme of ["light", "dark"] as const) {
        const page = await browser.newPage({ colorScheme, forcedColors, reducedMotion: "reduce" })
        await page.setContent(`<!doctype html><style>${workflowUiStyles}</style>
          <main style="padding:12px">
            <a class="doc-link" href="#">Guide</a>
            <button class="button">Open</button>
            <input type="text" aria-label="Title">
          </main>`)
        for (const selector of ["a", "button", "input"]) {
          await page.keyboard.press("Tab")
          const outline = await page.locator(selector).evaluate((element) => {
            const style = getComputedStyle(element)
            return [element.matches(":focus-visible"), style.outlineStyle, style.outlineWidth, style.outlineColor]
          })
          expect(outline.slice(0, 3), selector).toEqual([true, "solid", "2px"])
          expect(outline[3], selector).not.toBe("rgba(0, 0, 0, 0)")
        }
        await page.close()
      }
    } finally {
      await browser.close()
    }
  }, 60_000)
}

test("disabled buttons keep their resting appearance on hover", async () => {
  const browser = await chromium.launch({ headless: true })
  try {
    const page = await browser.newPage({ reducedMotion: "reduce" })
    for (const classes of ["button", "secondary", "primary", "button primary", "danger", "button danger"]) {
      await page.mouse.move(300, 200)
      await page.setContent(`<!doctype html><style>${workflowUiStyles}</style>
        <button class="${classes}" disabled>Open</button>`)
      const button = page.locator("button")
      const paint = () =>
        button.evaluate(async (element) => {
          await Promise.all(element.getAnimations().map((animation) => animation.finished))
          const style = getComputedStyle(element)
          return [style.backgroundColor, style.borderTopColor, style.boxShadow]
        })
      const resting = await paint()
      await button.hover()
      expect(await button.evaluate((element) => element.matches(":hover:disabled"))).toBe(true)
      expect(await paint(), classes).toEqual(resting)
    }
  } finally {
    await browser.close()
  }
}, 60_000)

test("plain link hover and focus yield to host styles", async () => {
  const browser = await chromium.launch({ headless: true })
  try {
    const page = await browser.newPage()
    await page.setContent(`<!doctype html><style>${workflowUiStyles}</style><a href="#">Guide</a>`)
    const link = page.locator("a")
    await page.keyboard.press("Tab")
    await link.hover()
    const paint = () =>
      link.evaluate((element) => {
        const style = getComputedStyle(element)
        return [element.matches(":hover:focus-visible"), style.textDecorationLine, style.outlineStyle]
      })
    expect(await paint()).toEqual([true, "underline", "solid"])
    await page.addStyleTag({ content: "a { text-decoration:none; outline:3px dashed currentColor; }" })
    expect(await paint()).toEqual([true, "none", "dashed"])
  } finally {
    await browser.close()
  }
}, 60_000)
