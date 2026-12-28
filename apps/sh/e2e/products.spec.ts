import { expect, test } from "@playwright/test"

for (const [path, product] of [
  ["/", "Smithers"],
  ["/agents", "Agents"],
  ["/open-source", "Open Source"],
  ["/brand", "Smithers"],
  ["/pricing", "Cloud"],
  ["/cloud", "Cloud"],
] as const) {
  test(`product navigation at ${path} stays on screen and returns focus`, async ({ page }) => {
    await page.route("**/api/session", route => route.fulfill({ json: { user: null } }))
    await page.route("**/api/cloud", route => route.fulfill({ status: 401 }))
    await page.goto(path, { waitUntil: "domcontentloaded" })
    const menu = page.locator("smithers-products")
    const button = menu.getByRole("button", { name: "Smithers products" })
    const nav = menu.getByRole("navigation")
    for (const [width, height] of [[1280, 800], [320, 568], [844, 390]] as const) {
      await page.setViewportSize({ width, height })
      await button.focus()
      await page.keyboard.press("Enter")
      await expect(nav).toBeVisible()
      await expect(nav.getByRole("link")).toHaveCount(9)
      await expect(nav.getByRole("link", { name: /Bazel/i })).toHaveCount(0)
      await expect(nav.locator("[aria-current=true]")).toContainText(product)
      await expect(nav.getByRole("link", { name: /^Factory/ })).toHaveAttribute("href", "https://factory.smithers.sh/")
      await expect(nav.getByRole("link", { name: /^Flows/ })).toHaveAttribute("href", "https://flows.smithers.sh/")
      await expect(nav.getByRole("link", { name: /^Agents/ })).toHaveAttribute("href", "/agents")
      const box = await nav.boundingBox()
      expect(box!.y).toBeGreaterThanOrEqual(0)
      expect(box!.x).toBeGreaterThanOrEqual(0)
      expect(box!.x + box!.width).toBeLessThanOrEqual(width)
      expect(box!.y + box!.height).toBeLessThanOrEqual(height)
      await page.keyboard.press("Tab")
      await expect(nav.getByRole("link").first()).toBeFocused()
      await page.keyboard.press("Escape")
      await expect(nav).toBeHidden()
      await expect(button).toBeFocused()
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
    }
    await button.press("ArrowDown")
    await expect(nav.getByRole("link").first()).toBeFocused()
    await page.keyboard.press("ArrowRight")
    await expect(nav.getByRole("link", { name: /^Flows/ })).toBeFocused()
    await page.keyboard.press("ArrowDown")
    await expect(nav.getByRole("link", { name: /^CI/ })).toBeFocused()
    await page.keyboard.press("End")
    await expect(nav.getByRole("link").last()).toBeFocused()
    await page.keyboard.press("Home")
    await expect(nav.getByRole("link").first()).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(button).toBeFocused()
    await button.click()
    await page.mouse.click(2, 2)
    await expect(nav).toBeHidden()
  })
}
