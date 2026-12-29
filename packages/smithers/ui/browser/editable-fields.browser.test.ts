import { contrastRatioOf } from "@smthrs/ui-styleguide"
import { afterAll, beforeAll, expect, test } from "bun:test"
import { build } from "esbuild"
import { join } from "node:path"
import { type Browser, chromium, type Locator } from "playwright"

let browser: Browser
let bundle: string

beforeAll(async () => {
  const result = await build({
    entryPoints: [join(import.meta.dir, "fixtures/editable-fields.tsx")],
    bundle: true,
    write: false,
    define: { "process.env.NODE_ENV": '"production"' }
  })
  bundle = result.outputFiles[0]!.text
  browser = await chromium.launch({ headless: true })
}, 60_000)

afterAll(async () => {
  await browser?.close()
})

function paint(field: Locator) {
  return field.evaluate((element) => {
    // Resolve color-mix() on the approval panel and translucent forced colors over their actual fills.
    const context = document.createElement("canvas").getContext("2d")!
    function rgb(...layers: string[]) {
      context.clearRect(0, 0, 1, 1)
      for (const color of layers) {
        context.fillStyle = color
        context.fillRect(0, 0, 1, 1)
      }
      const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data
      if (a !== 255) throw new Error(`Missing opaque background for ${layers.join(", ")}`)
      return [r!, g!, b!] as const
    }
    const style = getComputedStyle(element)
    const panel = getComputedStyle(element.closest(".sui-confirm, .sui-card")!).backgroundColor
    const fill = style.backgroundColor
    return {
      panel: rgb(panel),
      fill: rgb(panel, fill),
      edge: rgb(panel, fill, style.borderTopColor),
      border: [style.borderTopStyle, style.borderTopWidth],
      focused: element.matches(":focus-visible"),
      outline: [style.outlineStyle, style.outlineWidth, style.outlineOffset],
      ring: rgb(panel, style.outlineColor),
      shadow: style.boxShadow
    }
  })
}

for (const colorScheme of ["light", "dark"] as const) {
  for (const theme of ["standalone", "auto", colorScheme === "light" ? "dark" : "light"] as const) {
    for (const forcedColors of ["none", "active"] as const) {
      test(`editable fields on ${colorScheme} OS, ${theme}, forced colors ${forcedColors}`, async () => {
        const page = await browser.newPage({ colorScheme, forcedColors, reducedMotion: "reduce" })
        try {
          const themed = theme === "standalone" ? "" : "data-themed"
          const mode = theme === "light" || theme === "dark" ? `data-theme="${theme}"` : ""
          await page.setContent(`<!doctype html><html ${themed} ${mode}><body><div id="root"></div></body></html>`)
          await page.addScriptTag({ content: bundle })
          await page.getByLabel("Note").waitFor()
          if (theme !== "standalone" && forcedColors === "none") {
            const scheme = await page.locator("html").evaluate((root) => getComputedStyle(root).colorScheme)
            expect(scheme).toBe(theme === "auto" ? colorScheme : theme)
          }
          for (const name of ["Search pulls", "Description", "Sort", "Note"]) {
            const field = page.getByLabel(name, { exact: true })
            const rest = await paint(field)
            expect(rest.border, name).toEqual(["solid", "1px"])
            expect(contrastRatioOf(rest.edge, rest.fill), name).toBeGreaterThanOrEqual(3)
            expect(contrastRatioOf(rest.edge, rest.panel), name).toBeGreaterThanOrEqual(3)
            await page.keyboard.press("Tab")
            const focus = await paint(field)
            expect(focus.focused, name).toBe(true)
            expect(focus.outline, name).toEqual(["solid", "2px", "2px"])
            expect(contrastRatioOf(focus.ring, focus.panel), name).toBeGreaterThanOrEqual(3)
            expect(focus.shadow === "none", name).toBe(forcedColors === "active")
          }
          await page.keyboard.type("Reviewed")
          expect(await page.getByLabel("Note").inputValue()).toBe("Reviewed")
        } finally {
          await page.close()
        }
      }, 30_000)
    }
  }
}
