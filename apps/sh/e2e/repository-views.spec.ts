import { expect, test } from "@playwright/test"

test("open the same recording from source or generator and keep a local path on mobile", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 })
  for (const [owner, project] of [["evmts", "tevm"], ["smithersai", "smithers"]] as const) {
    for (const repo of [project, project + "-factory"]) {
      await page.goto("/" + owner + "/" + repo)
      const nav = page.getByRole("navigation", { name: "Repository", exact: true })
      await expect(nav.getByText("Code")).toHaveAttribute("href", "https://github.com/" + owner + "/" + repo)
      await expect(nav.getByText("Factory")).toHaveAttribute("href", "https://factory.smithers.sh/" + project)
      await expect(nav.getByText("Terminal")).toHaveAttribute("href", "#terminal")
      await expect(page.getByText("Recording", { exact: true })).toBeVisible()
      await page.getByText("Contribute from a fork").click()
      await expect(page.locator(".sh-repo-nav code")).toContainText("gh repo fork " + owner + "/" + repo + " --clone")
      await expect(page.locator(".sh-repo-nav code")).toHaveCSS("font-family", /^GeistMono/)
      await expect(page.locator(".sh-repo-nav code")).toHaveCSS("font-variant-ligatures", "none")
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
    }
  }
})

test("open a real public owner and follow its published factory", async ({ page }) => {
  await page.goto("/smithersai/smithers")
  await page.getByRole("link", { name: "smithersai", exact: true }).click()
  await expect(page).toHaveURL(/\/smithersai$/)
  await expect(page.locator(".sh-published").getByRole("link", { name: "smithers-factory" })).toHaveAttribute("href", "https://factory.smithers.sh/smithers")
  await expect(page.getByRole("article").first()).toBeVisible({ timeout: 15_000 })
  const first = page.getByRole("article").first().getByRole("heading")
  const initial = await first.innerText()
  await page.getByRole("button", { name: "Next" }).click()
  await expect(page.getByRole("button", { name: "Previous" })).toBeVisible()
  await expect(first).not.toHaveText(initial)
  await expect(first).toBeVisible({ timeout: 15_000 })
})
