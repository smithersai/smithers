// Run with Bun. Compare the public site to the checkout with --live.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { chromium } from "playwright"
import worker from "../src/worker.ts"

const live = process.argv.includes("--live")
const server = live ? undefined : Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    const url = new URL(request.url)
    return worker.fetch(new Request("https://agent.smithers.sh" + url.pathname + url.search), {})
  }
})
const browser = await chromium.launch()
try {
  const url = server?.url.href ?? "https://agent.smithers.sh/"
  // Never execute downloaded code. Compare with the checkout, then run only the local source.
  const checked = async (name) => {
    const response = await fetch(url + name, { redirect: "error" })
    const local = await worker.fetch(new Request("https://agent.smithers.sh/" + name), {})
    assert.equal(response.status, 200)
    assert.equal(local.status, 200)
    if (name.endsWith(".mjs")) {
      assert.equal(response.headers.get("content-disposition"), 'attachment; filename="' + name + '"')
    }
    const source = await local.text()
    assert.ok((await response.text()) === source, (name || "Homepage") + " differs from checkout")
    return source
  }
  await checked("")
  // The demo commands exactly as llms.txt lists them, line breaks included.
  const [demoRun] = (await checked("llms.txt")).match(/^dir=[\s\S]*?--demo$/m)
  assert.match(demoRun, /&&\n/)
  const practice = await checked("repair.test.mjs")
  const source = await checked("import.test.mjs")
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
    assert.equal(await page.locator("#previewHint").evaluate(node => node.classList.contains("sr")), false)
    await page.click("#restore")
    assert.equal(await page.locator("#previewHint").evaluate(node => node.classList.contains("sr")), true)
    await page.click("#back")
    assert.equal(await content("testState"), "failed")
    await advance()
    await advance()
    assert.equal(await content("value2"), "Missing")
    await page.click("#sdk")
    assert.match(await content("add"), /@smthrs\/agent/)
    assert.equal(await page.isVisible("#terminalPanel"), false)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await page.click('a[href="#terminal"]')
    assert.match(await content("start"), /--approve ask/)
    assert.equal(await page.locator("#start span").evaluateAll(tokens =>
      tokens.length > 0 && tokens.every(token => token.getClientRects().length === 1)), true)
    assert.match(await content("taskPrompt"), /node --test repair.test.mjs/)
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"])
    for (const id of ["start", "taskPrompt"]) {
      await page.click('[data-target="' + id + '"]')
      await page.waitForSelector('[data-target="' + id + '"][data-copied]')
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), await content(id))
    }
    assert.equal(await page.isVisible("#terminalPanel"), true)
    await page.click("#theme")
    assert.notEqual(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme), colorScheme)
    // Without a model, the caption leads straight to the real demo. Following it opens the section natively,
    // again on the same hash, and lands at its start so the scope, review and setup stay in view.
    const shortcut = page.locator('.caption a[href="#realChecks"]')
    const real = page.locator(".walkthrough:has(#evidence)")
    assert.equal(await shortcut.textContent(), "Run without a model ↓")
    for (const visit of [1, 2]) {
      assert.equal(await real.evaluate(node => node.open), false)
      await shortcut.focus()
      await page.keyboard.press("Enter")
      await page.waitForFunction(() => {
        const target = document.getElementById("realChecks")
        return target.closest("details").open && Math.abs(target.getBoundingClientRect().top) < 1
      })
      assert.equal(await page.evaluate(() => location.hash), "#realChecks")
      for (const selector of ["#realChecks", "#realChecks + p", "#realChecks + p a", '[data-target="evidence"]']) {
        assert.ok(await page.locator(selector).evaluate(node => {
          const rect = node.getBoundingClientRect()
          return rect.height > 0 && rect.top > -1 && rect.bottom < innerHeight + 1
        }), selector + " is outside the viewport on visit " + visit)
      }
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      if (visit === 2) {
        // Copying works from the revealed section. Wait for the mark to clear so the click below is checked on its own.
        await page.focus('[data-target="evidence"]')
        await page.keyboard.press("Enter")
        await page.waitForSelector('[data-target="evidence"][data-copied]')
        assert.equal(await page.evaluate(() => navigator.clipboard.readText()), demoRun)
        await page.waitForSelector('[data-target="evidence"]:not([data-copied])')
      }
      // The summary still toggles. Closing it means the next visit follows a hash that is already set.
      await page.focus(".walkthrough:has(#evidence) summary")
      await page.keyboard.press("Enter")
      assert.equal(await real.evaluate(node => node.open), false)
    }
    await page.click('.walkthrough:has([download="import.test.mjs"]) summary')
    await page.click(".walkthrough:has(#evidence) summary")
    // With both sections open, the demo keeps its line breaks, fits its box and copies exactly what llms.txt lists.
    assert.equal(await page.locator("#evidence").innerText(), demoRun)
    assert.ok(await page.locator("#evidence").evaluate(code => {
      const edge = code.getBoundingClientRect().right + 1
      return Array.from(code.children).every(token => Array.from(token.getClientRects()).every(rect => rect.right <= edge))
        && document.documentElement.scrollWidth <= innerWidth
    }))
    await page.click('[data-target="evidence"]')
    await page.waitForSelector('[data-target="evidence"][data-copied]')
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), demoRun)
    for (const name of ["repair.test.mjs", "import.test.mjs"]) {
      const file = page.waitForEvent("download")
      await page.click('[download="' + name + '"]')
      const sample = await file
      assert.equal(sample.suggestedFilename(), name)
      assert.equal(await sample.failure(), null)
    }
    assert.deepEqual(errors, [])
    await page.close()
    console.log(width, colorScheme, "passed")
  }
  // Only modify the exercise's implementation. The tests must catch both bugs independently.
  const first = practice.replace("return fields.filter(Boolean)", "return fields")
  const fixed = first.replace("return fields", `return fields.map(field => field.replaceAll('""', '"'))`)
  for (const [input, failures] of [[practice, 2], [first, 1], [fixed, 0]]) {
    const result = spawnSync("node", ["--input-type=module"], { input, encoding: "utf8" })
    assert.equal(result.status, failures ? 1 : 0, result.stderr + result.stdout)
    assert.match(result.stdout, /tests 3/)
    assert.match(result.stdout, new RegExp("fail " + failures))
  }
  for (const [revision, failures] of [[0, 2], [1, 1], [2, 0]]) {
    const result = spawnSync("node", ["--input-type=module"], {
      input: source, env: { ...process.env, REVISION: String(revision) }, encoding: "utf8"
    })
    assert.equal(result.status, failures ? 1 : 0, result.stderr + result.stdout)
    assert.match(result.stdout, new RegExp("fail " + failures))
  }
} finally {
  await browser.close()
  server?.stop(true)
}
