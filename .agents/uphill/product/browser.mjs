// Exercise a real report offline, including its round-trip comparison file.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { chromium } from "playwright"

const dir = process.argv[2]
assert(dir, "Pass the directory containing product.html and product.json")
const data = JSON.parse(readFileSync(join(dir, "product.json"), "utf8"))
const total = data.report.categories.flatMap(c => c.metrics).length
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
try {
  for (const [width, colorScheme] of [[1280, "light"], [390, "dark"], [320, "light"]]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme, offline: true, reducedMotion: "reduce" })
    const errors = []
    page.on("pageerror", e => errors.push(e.message))
    page.setDefaultTimeout(5000)
    await page.goto(pathToFileURL(join(dir, "product.html")).href)
    const visible = () => page.locator("details:visible").count()
    const fits = async () => assert(await page.evaluate(() => document.body.scrollWidth <= innerWidth), "Overflow at " + width)
    await fits()
    assert.equal(await page.getByRole("img").count(), 4)
    assert.equal(await visible(), data.report.opportunities.length || total)
    await page.getByRole("button", { name: "Scoring" }).click()
    assert(await page.getByRole("dialog").isVisible())
    await page.keyboard.press("Escape")
    assert(await page.getByRole("dialog").isHidden())
    const ci = page.getByRole("button", { name: /CI feedback/ })
    await ci.focus()
    await page.keyboard.press("Enter")
    assert.equal(await visible(), 3)
    assert.equal(await ci.getAttribute("aria-pressed"), "true")
    const row = page.locator('[data-key="restoreTime"]')
    await row.locator("summary").press("Space")
    assert(await row.getByText(/four-worker simulation/).isVisible())
    await fits()
    await page.getByRole("button", { name: "Clear filter" }).click()
    assert.equal(await visible(), total)
    // Check Chromium's computed names, including desktop-only hidden text.
    const session = await page.context().newCDPSession(page)
    const { nodes } = await session.send("Accessibility.getFullAXTree")
    const names = nodes.filter(n => n.role.value === "DisclosureTriangle").map(n => n.name.value)
    assert.equal(names.length, total)
    for (const name of names) assert.match(name, /Measured\s*[\d.]+.*Target\s*[\d.]+.*Score\s*\d+/, name)
    await session.detach()
    await page.getByRole("button", { name: /Opportunities/ }).click()
    assert.equal(await visible(), data.report.opportunities.length)
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByText("Export JSON").click()])
    const path = await download.path()
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), data)
    const compare = async input => {
      const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByText("Compare", { exact: true }).click()])
      await chooser.setFiles(input)
    }
    await compare(path)
    await page.getByText(/Measured values vs/).waitFor()
    assert.equal(await page.getByText("Unchanged").count(), total)
    const previous = structuredClone(data)
    previous.report.categories[2].metrics[0].value *= 2
    const file = value => ({ name: "test.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(value)) })
    await compare(file(previous))
    await page.getByText("−50.0%").waitFor()
    await fits()
    await compare(file({ ...previous, version: 1 }))
    await page.getByText(/Incompatible report/).waitFor()
    await page.getByRole("button", { name: "Clear", exact: true }).click()
    await compare(file({ ...previous, workload: "mismatch" }))
    await page.getByText(/Incompatible report/).waitFor()
    assert.equal(await page.getByText("Unchanged").count(), 0)
    await page.getByRole("button", { name: "Clear", exact: true }).click()
    await compare(path)
    await page.getByText(/Measured values vs/).waitFor()
    assert.deepEqual(errors, [])
    await page.close()
    console.log("Report passed", width, colorScheme)
  }
} finally {
  await browser.close()
}
