// node packages/fs/site/build.mjs && node --test packages/fs/site/site.browser.mjs
import assert from "node:assert/strict"
import { existsSync, globSync, mkdirSync, readFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { chromium } from "playwright"
import { build } from "./build.mjs"
import { paperTokens } from "@smthrs/ui/design"
import { commit, prompt, proof, read } from "./content.mjs"

const dir = import.meta.dirname
const documents = globSync("**/*.md", { cwd: join(dir, "../docs") })
const files = new Map()
const failures = []
const server = createServer((req, res) => {
  const file = files.get(req.url)
  const type = req.url.endsWith(".woff2") ? "font/woff2" : req.url.endsWith(".svg") ? "image/svg+xml" : "text/html; charset=utf-8"
  res.writeHead(file ? 200 : 404, { "Content-Type": type })
  res.end(file)
})
let origin, browser
before(async () => {
  const pages = await build()
  for (const [path, html] of pages) {
    const saved = readFileSync(join(dir, "dist", path, "index.html"), "utf8")
    assert.ok(html === saved, path + " is stale. Run node packages/fs/site/build.mjs")
    files.set(path, saved)
  }
  for (const font of ["Geist", "GeistMono"]) {
    const path = "/fonts/" + font + ".woff2"
    files.set(path, readFileSync(join(dir, "dist", path)))
  }
  files.set("/favicon.svg", read("./dist/favicon.svg"))
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve))
  origin = "http://127.0.0.1:" + server.address().port
  const executablePath = process.env.CHROMIUM_EXECUTABLE_PATH
  browser = await chromium.launch({
    args: ["--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
    ...(executablePath ? { executablePath } : existsSync(chromium.executablePath()) ? {} : { channel: "chrome" })
  })
})
after(async () => {
  await browser?.close()
  server.close()
  assert.deepEqual(failures, [])
})

async function open(t, options = {}, path = "/") {
  const p = await browser.newPage(options)
  t.after(() => p.close())
  p.setDefaultTimeout(4500)
  p.on("pageerror", e => failures.push(e.message))
  await p.route("**/*", route => {
    const url = new URL(route.request().url())
    if (url.origin === origin && files.has(url.pathname)) return route.continue()
    failures.push(url.href)
    return route.abort()
  })
  await p.goto(origin + path)
  await p.evaluate(() => document.fonts.ready)
  return p
}

test("the number, the prompt and what it installs show without a click", async t => {
  for (const javaScriptEnabled of [true, false]) {
    const p = await open(t, { javaScriptEnabled, viewport: { width: 1440, height: 900 } })
    assert.equal(await p.locator("h1").textContent(), "Stop copying your repo for every agent")
    assert.equal(await p.locator("#prompt").textContent(), prompt)
    assert.ok(await p.locator("#prompt").isVisible())
    assert.equal(await p.locator("details, dialog, [popover], form, table").count(), 0)
    assert.deepEqual(await p.locator(".proof dd b").allTextContents(), ["3.4 GB", "1.0 GB"])
    assert.deepEqual(await p.locator(".proof dd span").allTextContents(), ["1.1 GB each", "0.3 GB each"])
    const [worktree, fs] = await p.locator(".track > div").evaluateAll(bars => bars.map(bar => bar.getBoundingClientRect().width))
    const [before, now] = proof.rows.map(row => row.megabytes)
    assert.ok(Math.abs(fs / worktree - now / before) < .005)
    // The bar and the number must not hide what it costs.
    assert.ok(await p.locator(".proof").getByText(proof.cost).isVisible())
    assert.equal(await p.locator("[data-copy]:visible").count(), javaScriptEnabled ? 2 : 0)
    assert.deepEqual(await p.locator("header nav a").allTextContents(), ["Docs", "GitHub"])
  }
})

test("the page promises nothing that is not there", async t => {
  const p = await open(t)
  const words = (await p.locator("body").innerText()) + documents.map(name => read("../docs/" + name)).join("\n")
  assert.doesNotMatch(words, /pending|waitlist|sandbox|npx|\$\d|\{\{|\/Users\/(?!you\/)/i)
  // A moving branch would install code that nobody tested with this page.
  assert.match(commit, /^[0-9a-f]{40}$/)
  assert.ok(prompt.includes("checkout " + commit))
  assert.ok(read("../docs/quickstart.md").includes("checkout " + commit))
})

test("both buttons copy the prompt, by mouse and keyboard", async t => {
  const p = await open(t, { permissions: ["clipboard-read", "clipboard-write"] })
  await p.keyboard.press("Tab")
  assert.ok(await p.locator(".skip:focus").count())
  await p.keyboard.press("Enter")
  await p.keyboard.press("Tab")
  assert.ok(await p.locator(".pitch [data-copy]:focus").count())
  await p.keyboard.press("Enter")
  await p.getByRole("button", { name: "Copied" }).waitFor()
  assert.equal(await p.evaluate(() => navigator.clipboard.readText()), prompt)
  await p.evaluate(() => navigator.clipboard.writeText(""))
  const last = p.locator(".last [data-copy]")
  await last.click()
  await last.getByText("Copied").waitFor()
  assert.equal(await p.evaluate(() => navigator.clipboard.readText()), prompt)
  await last.getByText("Copy install prompt").waitFor()
})

test("a refused clipboard selects the prompt and never says that it copied", async t => {
  const p = await open(t, { permissions: [] })
  await p.locator(".pitch [data-copy]").click()
  await p.getByText("Press ⌘C to copy").waitFor()
  assert.equal(await p.evaluate(() => getSelection().toString()), prompt)
  assert.equal(await p.getByText("Copied").count(), 0)
})

test("every page has the Smithers toolbar colors and icon, and code shows every character", async t => {
  const p = await open(t)
  for (const path of [...files.keys()].filter(path => path.endsWith("/"))) {
    await p.goto(origin + path)
    for (const scheme of ["light", "dark"]) {
      assert.equal(await p.locator(`meta[name=theme-color][media*=${scheme}]`).getAttribute("content"), paperTokens[scheme].paper, path)
    }
    assert.equal(await p.locator("link[rel=apple-touch-icon]").count(), 1, path)
    // Geist Mono joins -- and // unless ligatures are off or letters are spaced.
    const joined = await p.locator("pre, code").evaluateAll(nodes => nodes.filter(node => {
      const style = getComputedStyle(node)
      return style.fontVariantLigatures !== "none" && ["normal", "0px"].includes(style.letterSpacing)
    }).map(node => node.textContent))
    assert.deepEqual(joined, [], path)
  }
})

test("docs preserve every code example, table row, current page and mobile navigation", async t => {
  const p = await open(t, { javaScriptEnabled: false, viewport: { width: 390, height: 844 } }, "/docs/")
  for (const file of documents) {
    const route = "/docs/" + (file === "README.md" ? "" : file.replace(/\.md$/, "/"))
    await p.goto(origin + route)
    const markdown = read("../docs/" + file)
    const headings = [...markdown.replace(/^```[^]*?^```$/gm, "").matchAll(/^#{1,3} (.+)$/gm)].map(m => m[1].replaceAll("`", ""))
    assert.deepEqual(await p.locator(".docs :is(h1,h2,h3)").allTextContents(), headings, file)
    const examples = [...markdown.matchAll(/^```[^\n]*\n([\s\S]*?)\n```$/gm)].map(m => m[1])
    assert.deepEqual(await p.locator(".docs pre").allTextContents(), examples, file)
    await p.locator(".jump summary").press("Space")
    assert.equal(await p.locator(".jump [aria-current=page]:visible").getAttribute("href"), route)
    assert.equal(await p.locator(".jump a:visible").count(), documents.length)
  }
  await p.goto(origin + "/docs/how-it-works/")
  await p.getByRole("link", { name: "sfs add" }).click()
  assert.match(await p.locator(":target").innerText(), /^sfs add/)
})

test("every local link resolves, external destinations match and pages fit 200 KB", async t => {
  const p = await open(t)
  const urls = new Set()
  for (const [path, html] of files) {
    if (!path.endsWith("/")) continue
    const bytes = Buffer.byteLength(html + files.get("/favicon.svg"))
    assert.ok(bytes < 200000, path + " " + bytes)
    t.diagnostic(path + " " + bytes + " bytes excluding fonts, uncompressed")
    await p.goto(origin + path)
    assert.equal(await p.locator("main h1").count(), 1)
    const ids = await p.locator("[id]").evaluateAll(nodes => nodes.map(n => n.id))
    assert.equal(ids.length, new Set(ids).size, path)
    for (const url of await p.locator("a").evaluateAll(nodes => nodes.map(n => n.href))) urls.add(url)
  }
  for (const href of urls) {
    const url = new URL(href)
    if (url.origin !== origin) {
      assert.match(href, /^https:\/\/github\.com\/smithersai\/(sfs|hub)(\/blob\/main\/(bench\/results|src\/ws\/agents)\.md)?$/)
    } else {
      assert.equal((await p.goto(href))?.status() ?? 200, 200)
      if (url.hash) assert.equal(await p.locator(url.hash).count(), 1, href)
    }
  }
})

test("responsive geometry, zero load shift and screenshots", async t => {
  const p = await open(t)
  const widths = [360, 375, 390, 480, 560, 561, 640, 760, 761, 768, 860, 861, 1024, 1071, 1280, 1440, 1920]
  for (const path of [...files.keys()].filter(path => path.endsWith("/"))) {
    for (const width of widths) {
      await p.setViewportSize({ width, height: width === 390 ? 844 : 900 })
      await p.goto(origin + path)
      await p.evaluate(() => document.fonts.ready)
      const issues = await p.evaluate(() => {
        const bad = []
        if (document.documentElement.scrollWidth > innerWidth) bad.push("page overflow")
        for (const node of document.querySelectorAll("h1, h2, .local-actions, .terminal, .proof, dt, dd, nav, td, pre, .table-wrap")) {
          if (node.clientWidth && node.scrollWidth > node.clientWidth + 1) bad.push(node.outerHTML.slice(0, 120))
        }
        if (document.querySelector(".pitch") && document.querySelector("h1").getBoundingClientRect().height >
            2.1 * parseFloat(getComputedStyle(document.querySelector("h1")).lineHeight)) bad.push("headline wrap")
        const button = document.querySelector(".pitch [data-copy]"), number = document.querySelector(".proof dl")
        if (button && button.getBoundingClientRect().bottom > innerHeight) bad.push("button below fold")
        const box = button?.getBoundingClientRect()
        if (box && Math.abs(box.x + box.width / 2 - document.documentElement.clientWidth / 2) > 1) bad.push("button off center")
        if (number && [390, 1440].includes(innerWidth) && number.getBoundingClientRect().bottom > innerHeight) bad.push("number below fold")
        for (const label of document.querySelectorAll(".diagram svg text")) {
          if (parseFloat(getComputedStyle(label).fontSize) * label.getScreenCTM().a < 12) bad.push("small label " + label.textContent)
        }
        return bad
      })
      assert.deepEqual(issues, [], path + " " + width + " " + issues)
      if ([390, 768, 1440].includes(width)) {
        // Measure at the real viewport before fullPage changes the capture surface.
        await p.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
        const cls = await p.evaluate(() => new Promise(resolve => {
          const observer = new PerformanceObserver(() => {})
          observer.observe({ type: "layout-shift", buffered: true })
          const shifts = observer.takeRecords()
          observer.disconnect()
          resolve(shifts.reduce((n, entry) => n + entry.value, 0))
        }))
        assert.equal(cls, 0, path + " at " + width + "px, CLS " + cls)
        const prefix = path.slice(1).replaceAll("/", "-")
        mkdirSync(join(dir, "screenshots"), { recursive: true })
        await p.screenshot({ fullPage: true, path: join(dir, "screenshots", prefix + width + ".png") })
      }
    }
  }
})
