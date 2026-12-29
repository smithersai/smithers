import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { chromium } from "playwright"
import { paperTokens } from "../../packages/smithers/ui/src/design/tokens.ts"

const read = path => readFileSync(new URL(path, import.meta.url), "utf8")

test("Bazel follows the OS and Starlight follows the reader", async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH })
  t.after(() => browser.close())
  for (const colorScheme of ["dark", "light"]) {
    const page = await browser.newPage({ offline: true, colorScheme })
    const policy = read("./site/_headers").match(/Content-Security-Policy: (.+)/)[1]
    await page.setContent(read("./site/index.html").replace("<head>",
      `<head><meta http-equiv="Content-Security-Policy" content="${policy}">`))
    const fonts = await page.evaluate(async () => {
      await document.fonts.ready
      return [...document.fonts].filter(face => face.status === "loaded").map(face => face.family)
    })
    assert.deepEqual(fonts.sort(), ["Geist", "GeistMono"])
    // Geist Mono joins "//..." into one shape. Labels must show every character.
    assert.deepEqual(await page.evaluate(() => Array.from(document.querySelectorAll("body *"))
      .filter(node => Array.from(node.childNodes).some(child => child.nodeType === 3 && /--|\/\/|\.\.\./.test(child.data)))
      .filter(node => {
        const style = getComputedStyle(node)
        return style.fontFamily.startsWith("GeistMono") && style.fontVariantLigatures !== "none"
      })
      .map(node => node.textContent)), [])
    const action = await page.locator(".nav .manual").evaluate(a => getComputedStyle(a).backgroundColor)
    assert.equal(action, "rgb(255, 220, 61)")
    for (const width of [320, 768, 1280]) {
      await page.setViewportSize({ width, height: 800 })
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width)
    }
    const colors = await page.evaluate(() => {
      const style = getComputedStyle(document.documentElement)
      return [style.getPropertyValue("--sm-paper").trim(), style.backgroundColor]
    })
    assert.equal(colors[0], paperTokens[colorScheme].paper)
    const theme = colorScheme === "light" ? "dark" : "light"
    await page.setContent(`<!doctype html><html data-theme="${theme}"><style>
      ${read("../site/src/styles/starlight.css")}
      html { background: var(--sl-color-black); color: var(--sl-color-gray-2) }
    </style></html>`)
    const docs = await page.evaluate(() => {
      const style = getComputedStyle(document.documentElement)
      return [style.getPropertyValue("--sl-color-black").trim(), style.backgroundColor]
    })
    assert.equal(docs[0], paperTokens[theme].paper)
    assert.notEqual(docs[1], colors[1])
  }
})

test("chapter links and copy actions work for each example, even without clipboard permission", async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, viewport: { width: 320, height: 640 } })
  await page.setContent(read("./site/index.html"))
  const chapters = page.getByRole("navigation", { name: "On this page" }).getByRole("link")
  assert.equal(await chapters.count(), 4)
  for (const link of await chapters.all()) {
    assert.equal(await link.evaluate(a => document.querySelector(a.hash)?.tagName), "H2")
  }
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", {
    configurable: true, value: { writeText(text) { window.copied = text } }
  }))
  const examples = page.locator("figure.code")
  assert.equal(await examples.count(), 3)
  for (const example of await examples.all()) {
    const button = example.getByRole("button", { name: /^Copy / })
    const pre = example.locator("pre")
    const text = await pre.textContent()
    // Long lines scroll on a phone, so the keyboard has to reach them.
    await pre.focus()
    await page.keyboard.press("ArrowRight")
    await page.waitForFunction(node => node.scrollLeft > 0, await pre.elementHandle())
    await button.click()
    assert.match(await example.getByRole("status").textContent(), /^Copied /)
    const copied = await page.evaluate(() => window.copied)
    assert.equal(copied, await pre.getAttribute("id") === "cli-code"
      ? text.split("\n").filter(line => line.trim() && !line.trim().startsWith("#")).join("\n")
      : text)
  }
  await page.evaluate(() => { navigator.clipboard.writeText = () => Promise.reject(new Error("Denied")) })
  const first = examples.first()
  await first.getByRole("button").click()
  await first.getByRole("button", { name: /^Selected / }).waitFor()
  assert.match(await first.getByRole("status").textContent(), /^Selected /)
  assert.equal(await page.evaluate(() => window.getSelection().toString()), await first.locator("pre").textContent())
})
