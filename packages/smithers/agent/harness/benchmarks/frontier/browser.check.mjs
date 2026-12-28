import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { chromium } from "playwright"
import { render } from "./report.ts"

const run = JSON.parse(readFileSync(new URL("latest.json", import.meta.url), "utf8"))
const partial = { ...run, batches: run.batches.filter(b => b.name === "gsm8k" && b.start === 10) }
const html = render([run, partial])
const browser = await chromium.launch({ executablePath: process.env.CHROME })
try {
  const page = await browser.newPage()
  const errors = []
  page.on("pageerror", e => errors.push(e.message))
  page.on("request", r => { if (/^https?:/.test(r.url())) errors.push(r.url()) })
  for (const width of [1360, 1024, 390, 320]) {
    await page.setViewportSize({ width, height: 800 })
    await page.emulateMedia({ colorScheme: width === 390 || width === 1024 ? "dark" : "light" })
    await page.setContent(html)
    await page.evaluate(() => document.fonts.ready)
    assert.equal(await page.locator(".row").count(), 18)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await page.getByRole("button", { name: "Smithers", exact: true }).click()
    assert.equal(await page.locator(".row").count(), 3)
    await page.getByRole("button", { name: "Public", exact: true }).click()
    assert.equal(await page.locator(".row").count(), 15)
    await page.getByRole("button", { name: "Score", exact: true }).click()
    assert.match(await page.locator(".row").first().innerText(), /Disambiguation/)
    await page.locator("#search").fill("no matches")
    assert.equal(await page.locator(".row").count(), 0)
    await page.locator("#search").fill("GSM8K")
    await page.locator(".row").press("Enter")
    assert.equal(await page.locator("#chart a").count(), 2)
    assert.equal(await page.locator("#cases i").count(), 1319)
    await page.locator("summary").click()
    assert.match(await page.locator("#ids").innerText(), /gsm8k\//)
    if (width <= 800) {
      await page.keyboard.press("Escape")
      assert.equal(await page.locator("#detail").isVisible(), false)
      assert.equal(await page.locator(".row:focus").count(), 1)
    }
    const download = page.waitForEvent("download")
    await page.locator("#export").click()
    const csv = readFileSync(await (await download).path(), "utf8")
    assert.match(csv, /GPT-4/)
    assert.equal(csv.split("\r\n").length, 2)
    await page.locator("#history").selectOption("1")
    await page.locator(".row").click()
    assert.equal(await page.locator("#chart a").count(), 0)
    assert.equal(await page.locator("#cases .pending").count(), 1279)
    assert.equal(await page.locator("#state").innerText(), "Partial")
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await page.goto("about:blank")
  }
  assert.deepEqual(errors, [])
  console.log("Browser checks passed at 1360, 1024, 390 and 320 px")
} finally {
  await browser.close()
}
