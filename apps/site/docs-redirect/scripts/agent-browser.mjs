// Run with bun from a checkout. Serve exactly the Worker responses on loopback.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { chromium } from "playwright"
import worker from "../src/worker.ts"

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    const url = new URL(request.url)
    return worker.fetch(new Request("https://agent.smithers.sh" + url.pathname + url.search), {})
  }
})
const browser = await chromium.launch()
try {
  const url = server.url.href
  for (const [width, height, colorScheme] of [[1366, 900, "light"], [390, 850, "dark"], [320, 740, "light"], [900, 900, "dark"]]) {
    const page = await browser.newPage({ viewport: { width, height }, colorScheme, reducedMotion: "reduce" })
    const errors = []
    page.on("pageerror", error => errors.push(error.message))
    page.on("console", msg => { if (msg.type() === "error") errors.push(msg.text()) })
    await page.goto(url)
    const content = id => page.locator("#" + id).textContent()
    const advance = async () => {
      await page.focus("#advance")
      await page.keyboard.press("Enter")
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    }
    // The policy, the routes and the names in the stylesheet must all agree for Geist to load.
    assert.deepEqual(await page.evaluate(async () => {
      await document.fonts.ready
      return Array.from(document.fonts, face => face.family + " " + face.status).sort()
    }), ["Geist loaded", "GeistMono loaded"])
    // Geist Mono joins "--" and swallows the space before it.
    assert.deepEqual(await page.evaluate(() => Array.from(document.querySelectorAll("body *"))
      .filter(node => Array.from(node.childNodes).some(child => child.nodeType === 3 && /--|\/\/|\.\.\./.test(child.data)))
      .filter(node => {
        const style = getComputedStyle(node)
        return style.fontFamily.startsWith("GeistMono") && style.fontVariantLigatures !== "none"
      })
      .map(node => node.textContent)), [])
    assert.match(await page.locator("h1 em").evaluate(node => getComputedStyle(node).fontFamily), /^Geist,/)
    assert.equal(await content("testState"), "failed")
    assert.equal(await content("headerState"), "passed")
    assert.equal(await content("value2"), "Missing")
    if (process.env.AGENT_SCREEN_DIR) {
      await page.screenshot({ path: process.env.AGENT_SCREEN_DIR + "/" + width + ".png", fullPage: true })
    }
    await advance()
    assert.equal(await content("testState"), "passed")
    assert.equal(await content("headerState"), "reused")
    assert.equal(await content("value2"), "7")
    await advance()
    assert.match(await content("detail"), /stale/)
    assert.equal(await content("testState"), "failed")
    await advance()
    assert.equal(await content("value1"), 'Say "hi"')
    assert.equal(await content("testState"), "passed")
    await page.fill("#row", '<svg onload=alert()>,x,5')
    assert.equal(await content("value0"), "<svg onload=alert()>")
    assert.equal(await page.locator("td svg").count(), 0)
    await page.click("#restore")
    await page.click("#back")
    assert.equal(await content("testState"), "failed")
    await advance()
    await advance()
    assert.equal(await content("value2"), "Missing")
    await page.click("#sdk")
    assert.match(await content("add"), /@smthrs\/agent/)
    assert.equal(await page.isVisible("#terminalPanel"), false)
    await page.click("#terminal")
    assert.equal(await page.isVisible("#terminalPanel"), true)
    await page.click("#theme")
    assert.notEqual(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme), colorScheme)
    const file = page.waitForEvent("download")
    await page.click("[download]")
    const sample = await file
    assert.equal(sample.suggestedFilename(), "import.test.mjs")
    assert.deepEqual(errors, [])
    await page.close()
    console.log(width, colorScheme, "passed")
  }
  const response = await fetch(url + "import.test.mjs")
  assert.match(response.headers.get("content-disposition"), /attachment/)
  const source = await response.text()
  for (const [revision, failures] of [[0, 2], [1, 1], [2, 0]]) {
    const result = spawnSync("node", ["--input-type=module"], {
      input: source, env: { ...process.env, REVISION: String(revision) }, encoding: "utf8"
    })
    assert.equal(result.status, failures ? 1 : 0, result.stderr + result.stdout)
    assert.match(result.stdout, new RegExp("fail " + failures))
  }
} finally {
  await browser.close()
  server.stop(true)
}
