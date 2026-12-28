import { readFile } from "node:fs/promises"
import { expect, test, type Page } from "@playwright/test"

async function save(page: Page, name: string) {
  const link = page.locator(`a[download][href="/brand-assets/${name}"]`)
  const [download] = await Promise.all([page.waitForEvent("download"), link.click()])
  expect(download.suggestedFilename()).toBe(name)
  const bytes = await readFile(await download.path())
  await download.delete()
  return bytes
}

test("the homepage links to the brand page and its complete logo kit", async ({ page }) => {
  await page.goto("/")
  const brand = page.getByRole("link", { name: "Brand", exact: true })
  await expect(brand).toHaveAttribute("href", "/brand")
  await brand.click()
  await expect(page).toHaveURL(/\/brand$/)
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Brand assets")
  const kit = await save(page, "smithers-logos.zip")
  expect(kit.readUInt32LE()).toBe(0x04034b50)
  expect(kit.includes("smithers-compact-secondary-dark.svg")).toBe(true)
})

for (const style of ["wordmark", "symbol"]) {
  test(`every ${style} download serves the correct artwork`, async ({ page }) => {
    await page.goto("/brand")
    await page.locator(`label:has(input[value="${style}"])`).click()
    await expect(page.locator(".boards a:visible")).toHaveCount(8)
    for (const role of ["primary", "secondary"]) {
      for (const mode of ["light", "dark"]) {
        const stem = `smithers-${style}-${role}-${mode}`
        const vector = await save(page, stem + ".svg")
        const source = style === "wordmark" ? "Smithers" : "mark"
        const path = `../../../packages/smithers/ui/design/logos/${role}/${source}-${mode}.svg`
        expect(vector.toString()).toBe(await readFile(new URL(path, import.meta.url), "utf8"))
        const png = await save(page, stem + ".png")
        expect(png.subarray(1, 4).toString()).toBe("PNG")
        expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual(style === "symbol" ? [1024, 1024] : [1680, 432])
        expect(png[25]).toBe(6) // RGBA
      }
    }
  })
}

test("brand colors copy, type specimens edit and the page fits both themes", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  await page.goto("/brand")
  for (const colorScheme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme })
    for (const width of [320, 768, 1280]) {
      await page.setViewportSize({ width, height: 800 })
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
    }
  }
  await page.getByRole("button", { name: "Copy Violet #6146CA" }).click()
  await expect(page.getByRole("status")).toHaveText("Copied #6146CA")
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("#6146CA")
  for (const name of ["Geist", "Geist Mono"]) {
    const specimen = page.getByLabel(name, { exact: true })
    await specimen.fill("Double Take")
    await expect(specimen).toHaveValue("Double Take")
  }
})

for (const path of ["/", "/pricing"]) {
  test(`${path} shows every character of its commands and links`, async ({ page }) => {
    await page.goto(path)
    // Geist Mono joins "--", "//" and "..." into one shape when ligatures are on.
    const joined = await page.evaluate(() => Array.from(document.querySelectorAll("body *"))
        .filter(node => Array.from(node.childNodes).some(child => child.nodeType === 3 && /--|\/\/|\.\.\./.test((child as Text).data)))
        .filter(node => {
          const style = getComputedStyle(node)
          return style.fontFamily.startsWith("GeistMono") && style.fontVariantLigatures !== "none"
        })
        .map(node => node.textContent))
    expect(joined).toEqual([])
  })
}
