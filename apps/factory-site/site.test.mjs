import assert from "node:assert/strict"
import { createServer } from "node:http"
import { after, before, test } from "node:test"
import { chromium } from "playwright"
import { build } from "./build.mjs"

let browser, server, origin

before(async () => {
  const html = await build()
  assert.equal(html, await build())
  assert.doesNotMatch(html, /{{|<script[^>]+src=/)
  const pages = new Map([
    ["/", html],
    ["/tevm", html],
    ["/smithers", await build("smithers")]
  ])
  server = createServer((req, res) => {
    res.writeHead(pages.has(req.url) ? 200 : 404, { "Content-Type": "text/html; charset=utf-8" })
    res.end(pages.get(req.url))
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  origin = "http://127.0.0.1:" + server.address().port
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH })
})

after(async () => {
  await browser?.close()
  server?.close()
})

test("a keyboard user can copy the brief, VibeLang example and offline replay", async () => {
  const page = await browser.newPage({ permissions: ["clipboard-read", "clipboard-write"] })
  const requests = []
  page.on("request", (request) => requests.push(request.url()))
  await page.goto(origin + "/#main")
  assert.equal(await page.locator('.comparison [aria-live="polite"]').count(), 1)
  assert.equal(await page.locator("button[aria-describedby]").count(), 0)
  assert.equal(
    await page.getByRole("heading", { level: 1 }).textContent(),
    "Edit the prompt that wrote the code."
  )
  assert.equal(await page.locator(".preview-link").getAttribute("href"), "#docs")
  assert.match(await page.locator("#why").textContent(), /Both versions passed all 30 protocol cases/)
  assert.match(await page.locator("#try").textContent(), /without a model call/)
  assert.equal(
    await page.getByRole("link", { name: /VibeLang factory/ }).getAttribute("href"),
    "https://factory.smithers.sh/smithersai/vibelang/-/factory"
  )
  for (const href of await page
    .locator('a[href^="#"]')
    .evaluateAll((links) => links.map((link) => link.hash))) {
    assert.equal(await page.locator(href).count(), 1, href)
  }
  await page.locator("#start summary").press("Enter")
  assert.ok(await page.locator("#prompt").isVisible())
  await page.keyboard.press("Escape")
  assert.ok(await page.locator("#prompt").isHidden())
  for (const [id, pattern] of [
    ["prompt", /smithers-factory\/SKILL.md/],
    ["action", /AgentFiles.make/],
    ["commands", /--build --preview/]
  ]) {
    const expected = await page.locator("#" + id).textContent()
    assert.match(expected, pattern)
    assert.doesNotMatch(expected, /--author/)
    const button = page.locator('.snippet button[data-copy-target="' + id + '"]')
    await button.press("Enter")
    await button.getByText("Copied").waitFor()
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), expected)
  }
  assert.deepEqual(requests, [origin + "/"])
})

test("manual copy still works when clipboard permission is denied", async () => {
  const page = await browser.newPage({ permissions: [] })
  await page.goto(origin + "/#main")
  await page.getByRole("button", { name: "Copy starter prompt" }).click()
  await page.getByText("Selected · copy manually").waitFor()
  assert.equal(
    await page.evaluate(() => getSelection().toString()),
    await page.locator("#prompt").textContent()
  )
})

test("the scripted starter prompt wraps with a mouse or keyboard on small screens", async () => {
  const page = await browser.newPage()
  await page.goto(origin + "/#main")
  const summary = page.locator("#start summary.hint")
  await summary.waitFor()
  for (const width of [320, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 840 })
    for (const key of ["Enter", "Escape"]) {
      await summary.press(key)
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width)
    }
  }
  await page.close()
})

test("the recorded run comparison works without scripts and fits small screens", async () => {
  const page = await browser.newPage({ javaScriptEnabled: false, colorScheme: "dark" })
  await page.goto(origin)
  assert.equal(await page.locator("button:visible").count(), 0)
  for (const width of [1320, 1024, 900, 781, 761, 600, 390, 320]) {
    await page.setViewportSize({ width, height: 840 })
    await page.locator("input").first().focus()
    for (const [i, [changed, result]] of [
      [["inbox.swift", "integration.swift"], "Desktop checks passed"],
      [
        ["contracts.rs", "reducer.rs", "inbox.rs", "composer.rs", "workflow.rs", "integration.rs"],
        "6 of 30 protocol tests failed"
      ],
      [["reducer.rs", "integration.rs"], "30 of 30 protocol tests passed"],
      [[], "0 model calls"]
    ].entries()) {
      if (i) await page.keyboard.press("ArrowRight")
      const report = page.locator(".report:visible")
      assert.equal(await report.count(), 1)
      const graph = await page.locator(".step-graph").boundingBox()
      const controls = await page.locator(".controls").boundingBox()
      assert.ok(
        controls.x + controls.width <= graph.x || graph.y + graph.height <= controls.y ||
          controls.y + controls.height <= graph.y,
        "The saved run controls and workflow must not overlap at " + width
      )
      assert.equal(await report.locator(".score span").textContent(), result)
      assert.equal(await report.locator(".score b").textContent(), 7 - changed.length + " cached")
      assert.equal(await report.locator(".sr span").count(), 7)
      const names = await report.locator(".sr span").evaluateAll((items) =>
        items
          .map((item) => item.textContent)
          .filter((name) => name.includes("generated"))
          .map((name) => name.split(" ")[0])
      )
      assert.deepEqual(names, changed)
      const cards = await page.locator(".plates .label").evaluateAll((items) =>
        items.map((item, i) => {
          const sheet = document.querySelector(".sheet.layer" + i)
          const style = getComputedStyle(sheet)
          const highlighted = style.getPropertyValue("--stock") === style.getPropertyValue("--signal")
          const label = item.querySelector("text")
          return {
            highlighted,
            file: [...label.childNodes]
              .filter((part) => !part.tagName || getComputedStyle(part).display !== "none")
              .map((part) => part.textContent)
              .join("")
          }
        })
      )
      assert.equal(cards.length, 7)
      assert.deepEqual(
        cards.filter((card) => card.highlighted).map((card) => card.file),
        changed
      )
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width)
      assert.ok(
        await page
          .locator("h1, .opening, .choices, .score, pre, nav")
          .evaluateAll((items) => items.every((item) => item.scrollWidth <= item.clientWidth + 1)),
        String(width)
      )
    }
    await page.keyboard.press("ArrowRight")
  }
  await page.locator("#start summary").press("Enter")
  await page.keyboard.press("Tab")
  assert.ok(await page.getByRole("region", { name: "Starter prompt" }).isVisible())
  assert.ok(await page.locator("#prompt:focus").isVisible())
  await page.keyboard.press("Tab")
  assert.ok(await page.locator(".after-prompt:focus").isVisible())
  const preview = await page.locator("#prompt").boundingBox()
  const guide = await page.locator(".after-prompt").boundingBox()
  assert.ok(preview.y + preview.height < guide.y)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320)
})

test("the complete Factory guide opens directly and returns to the example without scripts", async () => {
  const page = await browser.newPage({ javaScriptEnabled: false })
  await page.goto(origin + "/#docs")
  const article = page.locator("#docs")
  assert.ok(await article.isVisible())
  assert.equal(await page.getByRole("heading", { level: 1 }).textContent(), "Smithers Factory")
  assert.ok(await page.locator(".visual").isHidden())
  for (const name of ["Skip to content", "Back to top ↑"]) {
    const link = page.getByRole("link", { name, exact: true })
    await link.press("Enter")
    assert.ok(await article.isVisible())
    assert.equal(page.url(), origin + "/#docs")
  }
  assert.equal(await article.locator("svg").count(), 1)
  assert.equal(await article.locator("table").count(), 3)
  assert.match(await article.textContent(), /Expect reuse on all seven steps/)
  assert.equal(await article.locator('a[href^="/docs/"]').count(), 0)
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 800 })
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width)
  }
  await page.getByRole("link", { name: "Back to the example" }).click()
  assert.ok(await page.locator(".visual").isVisible())
  await page.locator(".preview-link").press("Enter")
  assert.ok(await article.isVisible())
})

test("a saved comparison and each guide chapter open directly", async () => {
  const page = await browser.newPage()
  await page.goto(origin + "/#main")
  await page.locator("label:has(#run-language)").click()
  assert.equal(page.url(), origin + "/#run-language")
  await page.reload()
  assert.ok(await page.locator(".report.language").isVisible())
  await page.getByRole("link", { name: /See the test results/ }).click()
  assert.ok(await page.locator("#docs-fix:target").isVisible())
  const chapters = await page.locator(".manual nav a").evaluateAll((links) => links.map((a) => a.hash))
  assert.equal(chapters.length, 6)
  for (const hash of chapters) {
    await page.goto(origin + "/" + hash)
    assert.ok(await page.locator(hash + ":target").isVisible())
    assert.ok(await page.locator(".visual").isHidden())
  }
  await page.setViewportSize({ width: 320, height: 700 })
  await page.locator(".contents summary").press("Enter")
  await page.locator('.contents a[href="#docs-replay"]').click()
  assert.ok(await page.locator("#docs-replay:target").isVisible())
  await page.getByRole("link", { name: "Back to the example" }).click()
  assert.ok(await page.locator(".visual").isVisible())
  await page.goto(origin + "/#run-replay")
  assert.ok(await page.locator(".report.replay").isVisible())
})

test("every saved run opens and can be changed without a script", async () => {
  const page = await browser.newPage({ javaScriptEnabled: false })
  for (const id of ["language", "replay", "fix", "mentions"]) {
    await page.goto(origin + "/#run-" + id)
    await page.reload()
    assert.equal(await page.locator(".report:visible").count(), 1)
    assert.ok(await page.locator(".report." + id).isVisible())
    assert.equal(await page.locator(".choices:visible").count(), 1)
    await page.locator('.permalinks a[href="#run-fix"]').press("Enter")
    assert.ok(await page.locator(".report.fix").isVisible())
  }
})

test("the saved graph exposes actual inputs and language-specific outputs and copies the skill", async () => {
  const page = await browser.newPage({ permissions: ["clipboard-read", "clipboard-write"] })
  await page.goto(origin + "/#main")
  await page.getByRole("button", { name: "Copy skill prompt" }).click()
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), await page.locator("#prompt").textContent())
  assert.equal(await page.locator(".parallel .step").count(), 4)
  for (const [id, generated] of [["mentions", 2], ["language", 6], ["fix", 2], ["replay", 0]]) {
    await page.locator("label:has(#run-" + id + ")").click()
    assert.equal(await page.locator(".step .generated:visible").count(), generated)
    assert.equal(await page.locator(".step .cached:visible").count(), 7 - generated)
    const extension = id === "language" || id === "fix" ? "rs" : "swift"
    for (const [i, name] of ["architecture", "contracts", "reducer", "inbox", "composer", "workflow", "integration"].entries()) {
      const step = page.locator(".step").nth(i)
      await step.locator("summary").press("Enter")
      const text = await step.locator(".step-info").innerText()
      assert.ok(text.includes(i ? "src/" + name + "." + extension : "spec/architecture.md"), text)
      const inputs = ["the product brief", "architecture"][i] ?? (i === 6
        ? "architecture, contracts, reducer, inbox, composer, workflow" : "architecture, contracts")
      assert.ok(text.includes("Reads " + inputs), text)
    }
  }
  await page.setViewportSize({ width: 320, height: 740 })
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320)
  await page.close()
})

test("the opening skill button reveals and selects the prompt on clipboard denial", async () => {
  const page = await browser.newPage({ permissions: [], viewport: { width: 360, height: 740 } })
  await page.goto(origin + "/#main")
  const button = page.getByRole("button", { name: "Copy skill prompt" })
  await button.focus()
  await button.press("Enter")
  await page.locator("#prompt:focus").waitFor({ timeout: 3000 })
  assert.equal(await page.evaluate(() => getSelection().toString()), await page.locator("#prompt").textContent())
  await page.close()
})

test("each factory compares actual recorded bytes and exports verified workspaces", async () => {
  const page = await browser.newPage({ permissions: ["clipboard-read", "clipboard-write"] })
  const { readFileSync } = await import("node:fs")
  const errors = []
  page.on("pageerror", (error) => errors.push(error.message))
  await page.goto(origin)
  const app = page.locator("#projects")
  assert.match(await app.locator("h1").innerText(), /tevm-factory/)
  for (const id of ["tevm", "smithers"]) {
    await app.locator('[data-focus="' + id + '"]').press("Enter")
    const { variants } = JSON.parse(readFileSync(new URL("./recordings/" + id + ".json", import.meta.url)))
    await app.locator("h1", { hasText: id + "-factory" }).waitFor()
    await app.locator('[data-focus="nav-code"][aria-current]').waitFor()
    await app.locator('[data-focus="nav-compare"]').click()
    await app.locator('[data-focus="nav-compare"][aria-current]').waitFor()
    assert.equal(await app.locator(".paths a").count(), 3)
    await app.locator('[data-mode="1"]').click()
    assert.equal(
      (await app.locator(".source code").allTextContents()).join("\n"),
      variants[0].steps.at(-1).text.replace(/\n$/, "")
    )
    await app.locator("#verify").click()
    await app.getByText(/26 of 26/).waitFor()
    await app.locator("#run-local").click()
    await app.locator("[data-copy=commands]").click()
    assert.match(await page.evaluate(() => navigator.clipboard.readText()), new RegExp(id + "-factory.git"))
    await page.keyboard.press("Escape")
    await app.locator('[data-focus="nav-files"]').click()
    await app.locator('[data-focus="nav-files"][aria-current]').waitFor()
    assert.equal(await app.locator(".paths a").count(), 13)
    await app.locator(".find input").fill("contracts")
    assert.equal(await app.locator(".paths a:visible").count(), 3)
    await app.locator(".paths a:visible").first().click()
    await page.waitForURL("**/#" + id + "/files/contracts-doc")
    await page.reload()
    await app.getByText(/Identical bytes/).waitFor()
    await app.locator('[data-focus="nav-history"]').click()
    await app.locator(".task").first().waitFor()
    assert.equal(await app.locator(".task").count(), 13)
    await app.locator('[data-focus="nav-checks"]').click()
    for (const [i, v] of variants.entries()) {
      const [download] = await Promise.all([page.waitForEvent("download"), app.locator(".save").nth(i).click()])
      const tar = readFileSync(await download.path())
      let offset = 0
      for (const step of v.steps) {
        assert.equal(tar.toString("utf8", offset, offset + 100).split("\0")[0], step.path)
        const size = parseInt(tar.toString("utf8", offset + 124, offset + 135), 8)
        assert.equal(tar.toString("utf8", offset + 512, offset + 512 + size), step.text)
        offset += 512 + Math.ceil(size / 512) * 512
      }
    }
  }
  const theme = app.locator('[data-focus="theme"]')
  await page.emulateMedia({ colorScheme: "dark" })
  await app.locator('[data-focus="theme"][aria-pressed=true]').waitFor()
  await theme.click()
  await page.emulateMedia({ colorScheme: "light" })
  await page.emulateMedia({ colorScheme: "dark" })
  assert.equal(await theme.getAttribute("aria-pressed"), "false")
  await app.locator('[data-focus="compact"]').click()
  await page.reload()
  assert.equal(await app.locator('[data-focus="compact"]').getAttribute("aria-expanded"), "false")
  await app.locator('[data-focus="compact"]').click()
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 })
    await page.goto(origin + "/#smithers/compare/integration-test")
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width)
  }
  await app.getByText("Apron walkthrough").click()
  await page.locator("#main").waitFor()
  await page.locator("#open-projects").click()
  await app.locator("h1").waitFor()
  assert.deepEqual(errors, [])
  await page.close()
})

test("an altered final newline appears in the diff and fails verification", async () => {
  const page = await browser.newPage()
  const sample = JSON.parse((await import("node:fs")).readFileSync(new URL("./recordings/tevm.json", import.meta.url)))
  const text = sample.variants[0].steps[0].text
  const needle = JSON.stringify(text).replaceAll("<", "\\u003c")
  const html = (await build()).replace(needle, () => JSON.stringify(text.slice(0, -1)).replaceAll("<", "\\u003c"))
  await page.route(origin + "/", (route) => route.fulfill({ contentType: "text/html", body: html }))
  await page.goto(origin + "/#tevm/files/contracts-doc")
  await page.locator(".end-marker").waitFor({ timeout: 3000 })
  await page.locator("#verify").click()
  await page.getByText(/File mismatch in docs\/contracts/).waitFor({ timeout: 3000 })
  await page.close()
})

test("both direct project URLs and legacy links start on the pinned repository tree", async () => {
  const page = await browser.newPage()
  page.setDefaultTimeout(4000)
  const errors = []
  page.on("pageerror", (error) => errors.push(error.message))
  const app = page.locator("#projects")
  for (const id of ["tevm", "smithers"]) {
    const snapshot = JSON.parse(
      (await import("node:fs")).readFileSync(new URL("./recordings/" + id + "-tree.json", import.meta.url))
    )
    for (const href of ["/#" + id, "/" + id]) {
      assert.equal((await page.goto(origin + href)).status(), 200)
      await app.locator('[data-focus="nav-code"][aria-current]').waitFor()
      assert.match(await app.locator("h1").innerText(), new RegExp(id + "-factory"))
      assert.equal(
        await app.locator(".source-row").count(),
        snapshot.entries.filter((e) => !e.path.includes("/")).length
      )
      assert.equal(await app.locator(".stage-strip a").count(), 5)
      assert.match(await app.locator(".latest").getAttribute("href"), new RegExp("/commit/" + snapshot.revision + "$"))
      assert.match(await app.locator(".myth-intro").innerText(), /Git records/)
    }
    for (const width of [320, 390, 768, 1024, 1360]) {
      await page.setViewportSize({ width, height: 850 })
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width)
      await page.evaluate(() => document.fonts.ready)
      assert.ok(await app.locator(".stage-strip a span").evaluateAll(labels =>
        labels.every((label, i) => i === 0 || label.getBoundingClientRect().left > labels[i - 1].getBoundingClientRect().right)
      ), "Factory stage names stay separate at " + width)
    }
    await app.locator(".clone summary").click()
    assert.match(await app.locator(".clone input").inputValue(), new RegExp(id + "-factory.git"))
    await page.keyboard.press("Escape")
    await app.locator(".source-row .dir").getByText("prompts", { exact: true }).click()
    await app.locator(".pathline").waitFor()
    await app.locator(".dir").getByText("choices").click()
    await app.locator(".pathline", { hasText: "choices" }).waitFor()
    await app.locator(".uplink").click()
    await app.locator(".dir").getByText("choices").waitFor()
    await page.keyboard.press("t")
    await app.locator("#finder input").fill("README.md")
    await app.locator("#finder input").press("Enter")
    await app.locator(".source-code pre").waitFor()
    await page.reload()
    assert.equal(
      await app.locator(".source-code pre").textContent(),
      snapshot.entries.find((e) => e.path === "README.md").text
    )
    await app.locator(".pathline a").first().click()
    await app.getByText("Explore the rules").click()
    await app.locator(".lesson").waitFor()
    await app.locator('[data-focus="nav-code"]').click()
    await app.getByText("Compare two builds").click()
    await app.locator(".paths").waitFor()
  }
  assert.deepEqual(errors, [])
  await page.close()
})

test("the guide stays available if the repository UI cannot initialize", async () => {
  const page = await browser.newPage()
  await page.addInitScript(() => { Element.prototype.attachShadow = undefined })
  await page.goto(origin)
  assert.ok(await page.locator(".opening h1").isVisible())
  await page.close()
})

test("a returning dashboard visitor escapes the old cached home page on both project URLs", async () => {
  const { readFileSync } = await import("node:fs")
  let worker = `
    self.addEventListener("activate", event => event.waitUntil(self.clients.claim()))
    self.addEventListener("fetch", event => {
      if (event.request.mode === "navigate") event.respondWith(new Response("<title>Old homepage</title>", {
        headers: { "Content-Type": "text/html" }
      }))
    })`
  const pages = new Map([
    ["/tevm", await build()],
    ["/smithers", await build("smithers")]
  ])
  const alias = createServer((req, res) => {
    res.setHeader("Cache-Control", "no-store")
    res.setHeader("Content-Type", req.url === "/sw.js" ? "text/javascript" : "text/html")
    res.end(req.url === "/sw.js" ? worker : (pages.get(req.url) ?? "<title>Dashboard</title>"))
  })
  await new Promise((resolve) => alias.listen(0, "127.0.0.1", resolve))
  const base = "http://127.0.0.1:" + alias.address().port
  const context = await browser.newContext()
  try {
    const dashboard = await context.newPage()
    await dashboard.goto(base + "/dashboard")
    await dashboard.evaluate(async () => {
      await navigator.serviceWorker.register("/sw.js")
      await navigator.serviceWorker.ready
      document.title = "Keep dashboard open"
    })
    const page = await context.newPage()
    await page.goto(base + "/smithers")
    assert.equal(await page.title(), "Old homepage")
    worker = readFileSync(new URL("./sw.js", import.meta.url), "utf8")
    await dashboard.evaluate(async () => {
      await (await navigator.serviceWorker.ready).update()
    })
    await page.locator("#projects h1", { hasText: "smithers-factory" }).waitFor({ timeout: 6000 })
    await page.goto(base + "/tevm")
    await page.locator("#projects h1", { hasText: "tevm-factory" }).waitFor({ timeout: 4000 })
    assert.equal(await dashboard.title(), "Keep dashboard open")
    await page.goto(base + "/dashboard")
    assert.equal(await page.title(), "Dashboard")
  } finally {
    await context.close()
    alias.close()
  }
})

test("Factory keeps the chosen Paper theme and a single yellow action across the explorer and guide", async t => {
  const page = await browser.newPage({ colorScheme: "light" })
  t.after(() => page.close())
  await page.goto(origin + "/smithers")
  const color = locator => page.locator(locator).evaluate(el => getComputedStyle(el).backgroundColor)
  const brand = page.getByRole("link", { name: "Brand", exact: true })
  assert.equal(await brand.getAttribute("href"), "https://smithers.sh/brand")
  assert.equal(await color(".edition-actions .primary"), "rgb(255, 220, 61)")
  assert.notEqual(await color(".source-tools .clone summary"), await color(".edition-actions .primary"))
  await page.locator('[data-focus="theme"]').click()
  const night = await color("#projects")
  assert.equal(night, "rgb(20, 21, 33)")
  await page.getByRole("link", { name: "Apron walkthrough" }).click()
  assert.equal(await color("html"), night)
  assert.equal(await brand.getAttribute("href"), "https://smithers.sh/brand")
  assert.equal(await color(".links .sui-button-solid"), "rgb(255, 220, 61)")
  assert.equal(await page.locator(".brand .smithers-s").evaluate(el => getComputedStyle(el).fill), "rgb(189, 170, 255)")
  await page.reload()
  assert.equal(await color("html"), night)
})

test("the explorer and guide share a keyboard accessible product menu", async t => {
  const page = await browser.newPage({ hasTouch: true, colorScheme: "dark" })
  t.after(() => page.close())
  for (const path of ["/smithers", "/#main"]) {
    await page.goto(origin + path)
    const menu = page.locator("smithers-products:visible")
    const button = menu.getByRole("button", { name: "Smithers products" })
    for (const width of [320, 390, 640, 768, 1366]) {
      await page.setViewportSize({ width, height: 720 })
      await button.click()
      const current = menu.locator("[aria-current]")
      assert.equal(await current.getAttribute("href"), "https://factory.smithers.sh/")
      const panel = await menu.locator("nav").boundingBox()
      assert.ok(panel.x >= 0 && panel.x + panel.width <= width)
      await page.keyboard.press("Tab")
      await page.keyboard.press("Escape")
      assert.ok(await button.evaluate(el => el.matches(":focus")))
      assert.ok(await menu.locator("nav").isHidden())
      assert.ok(await menu.evaluate(el => [...el.parentNode.querySelectorAll("a")].filter(a => a.offsetWidth)
        .every(a => a.getBoundingClientRect().right <= innerWidth && a.offsetHeight <= 44)))
    }
  }
})

test("Smithers repository replay shows the failed rule, repair and downloadable target map", async (t) => {
  const page = await browser.newPage({ permissions: ["clipboard-read", "clipboard-write"] })
  t.after(() => page.close())
  page.setDefaultTimeout(5000)
  const errors = []
  page.on("pageerror", (e) => errors.push(e.message))
  const app = page.locator("#projects")
  await page.goto(origin + "/tevm")
  assert.equal(await app.locator(".repo-invite").count(), 0)
  await page.goto(origin + "/smithers")
  await app.locator(".repo-invite").press("Enter")
  const next = app.locator('[data-focus="next-run"]')
  const current = (key) => app.locator('[data-run="' + key + '"]').waitFor()
  await current("cold")
  const manifest = app.locator(".repo-manifest")
  assert.equal(await manifest.count(), 0)
  const select = app.locator("#repo-lookup")
  await select.selectOption("packages/ci/docs/getting-started/quickstart.md")
  assert.equal(await app.locator(".repo-lookup output").innerText(), "//packages/ci:testReplay")
  await app.getByText(/5 of 5 output hashes/).waitFor()
  await next.click()
  await current("warm")
  assert.match(await app.locator(".repo-meta").innerText(), /5 of 5 reused/)
  await next.press("Enter")
  await current("direct")
  assert.match(await app.locator(".repo-alert").innerText(), /12 missing/)
  assert.match(await manifest.locator(".ins code").innerText(), /collect direct/)
  assert.equal(await app.locator('[data-download="files"]').count(), 0)
  assert(await app.locator('[data-rule="impact"]').isDisabled())
  const download = async (selector) => {
    const pending = page.waitForEvent("download")
    await app.locator(selector).click()
    return (await pending).path()
  }
  const { readFileSync } = await import("node:fs")
  const failed = JSON.parse(readFileSync(await download('.repo-actions [data-download="stack"]'), "utf8"))
  assert.equal(failed.changes[2].spec, "collect direct")
  await next.click()
  await current("repair")
  await app.locator(".repo-restored").waitFor()
  assert.equal(await manifest.count(), 0)
  assert((await app.locator(".source .ins").count()) >= 12)
  await app.locator("#repo-diff").click()
  assert.equal(await app.locator(".source .ins").count(), 0)
  await next.click()
  await current("target")
  assert.equal(await manifest.locator(".line:visible").count(), 2)
  assert.match(await manifest.locator(".del code").innerText(), /index by path/)
  assert.match(await manifest.locator(".ins code").innerText(), /index by target/)
  await manifest.locator("summary").press("Enter")
  assert.equal(await manifest.locator(".line:visible").count(), 0)
  await manifest.locator("summary").press("Enter")
  await select.selectOption("//packages/smithers/migrate:test")
  assert.equal(await app.locator(".repo-lookup output a").count(), 14)
  assert.match(await app.locator(".repo-meta").innerText(), /4 of 5 reused/)
  const tar = await download('[data-download="files"]')
  const { execFileSync } = await import("node:child_process")
  const read = (path) => execFileSync("tar", ["-xOf", tar, path], { encoding: "utf8" })
  assert.equal(JSON.parse(read("stack.json")).changes[4].spec, "index by target")
  assert.match(read("impact.mjs"), /^export const byTarget = /)
  const { createHash } = await import("node:crypto")
  const { run, base } = JSON.parse(read("receipt.json"))
  for (const [i, { output }] of JSON.parse(read("stack.json")).changes.entries())
    assert.equal(createHash("sha256").update(read(output)).digest("hex"), run.rows[i].digest)
  await app.locator("#repo-local").click()
  await app.locator("#repo-copy").click()
  const commands = await page.evaluate(() => navigator.clipboard.readText())
  const commits = [...commands.matchAll(/git fetch --depth=1 origin ([a-f0-9]{40})\n/g)].map((m) => m[1])
  assert.equal(commits.length, 2)
  assert.notEqual(commits[0], base)
  assert.equal(commits[1], base)
  assert.ok(commands.indexOf(commits[0]) < commands.indexOf("setup.mjs"))
  assert.ok(commands.indexOf("setup.mjs") < commands.indexOf(base))
  assert.ok(commands.indexOf(base) < commands.indexOf("--stack"))
  assert.match(await app.locator("#repo-command").innerText(), /Outputs → Files changed/)
  await page.keyboard.press("Escape")
  await app.locator('[data-rule="onboarding"]').click()
  assert.match(await app.locator(".repo-output .bar").innerText(), /onboarding.json/)
  await page.goBack()
  await current("repair")
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 })
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width)
  }
  assert.deepEqual(errors, [])
})
