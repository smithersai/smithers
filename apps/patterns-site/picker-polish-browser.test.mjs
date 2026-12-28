// Run locally by default. After deployment, repeat the same checks with
// SMITHERS_FLOWS_PUBLIC=1 node --test picker-polish-browser.test.mjs.
// Each test has a fresh browser context. No shared session or provider is needed.
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { chromium } from "playwright"
import { callTool, startStudioWithMcp } from "./tour/studio-host.mjs"

const production = process.env.SMITHERS_FLOWS_PUBLIC === "1"
let host, browser
before(async () => {
  if (production) host = { url: "https://flows.smithers.sh" }
  else {
    await (await import("./build.mjs")).bundle()
    host = await startStudioWithMcp()
  }
  browser = await chromium.launch()
})
after(async () => {
  await browser?.close()
  await host?.close?.()
})

async function editor(t, width, height, colorScheme = "light") {
  const page = await browser.newPage({
    viewport: { width, height }, hasTouch: width < 800, colorScheme, reducedMotion: "reduce"
  })
  t.after(() => page.close())
  page.setDefaultTimeout(production ? 15000 : 5500)
  await page.addInitScript(() => localStorage.setItem("smithers.flows.welcome.v1", "seen"))
  await page.goto(host.url)
  await page.waitForSelector("#world .node")
  await page.evaluate(() => document.fonts.ready)
  return page
}

async function patterns(page) {
  await page.click("#new-flow")
  await page.click("#new-menu [data-action=guide]")
  await page.waitForSelector("#guide[open]")
}

const reachable = locator => locator.evaluate(el => {
  const { top, bottom, left, right } = el.getBoundingClientRect()
  return [top + 4, bottom - 4].every(y => [left + 5, right - 5].every(x => el.contains(document.elementFromPoint(x, y))))
})

for (const [width, height, scheme] of [[320, 568, "dark"], [390, 844, "light"], [1366, 768, "light"]]) {
  test(`a single match is actionable immediately at ${width} in ${scheme} mode`, async t => {
    const page = await editor(t, width, height, scheme)
    await patterns(page)
    await page.fill("#search", "Canary health gate")
    const card = page.locator("#guide .card:visible")
    assert.equal(await card.count(), 1)
    assert.ok(await reachable(card.locator("h3")), "the title is above the fold")
    const open = card.locator("[data-pattern=open]")
    assert.ok(await reachable(open), "open without scrolling")
    assert.ok(await open.evaluate(el => !!(el.compareDocumentPosition(el.closest("article").querySelector(".source a")) & Node.DOCUMENT_POSITION_FOLLOWING)))
    await page.keyboard.press("ArrowDown")
    assert.ok(await open.evaluate(el => el === document.activeElement))
    await page.keyboard.press("ArrowUp")
    assert.ok(await page.locator("#search").evaluate(el => el === document.activeElement))
    await page.keyboard.press("ArrowDown")
    await page.keyboard.press("Enter")
    assert.equal(await page.inputValue("#name"), "Canary health gate")
  })
}

test("a no-match query can be cleared together with filters and preserves the draft", async t => {
  const page = await editor(t, 1366, 768)
  await patterns(page)
  const box = await page.locator("#guide").boundingBox()
  await page.click("[data-topic=marketing]")
  await page.fill("#search", "no such example")
  const cleared = page.locator("#empty button")
  assert.ok(await cleared.isVisible())
  assert.ok(Math.abs((await page.locator("#guide").boundingBox()).height - box.height) < 2)
  await cleared.click()
  assert.equal(await page.inputValue("#search"), "")
  assert.equal(await page.innerText("#visible-count"), "229 patterns")
  assert.equal(await page.getAttribute("[data-topic=all]", "aria-pressed"), "true")
  assert.ok(await page.locator("#search").evaluate(el => el === document.activeElement))
  await page.keyboard.press("Escape")
  assert.equal(await page.inputValue("#name"), "Pull request review")
})

test("laptops keep the agent command in view with a long workflow name", async t => {
  const page = await editor(t, 1280, 720)
  for (const width of [1101, 1181, 1251, 1279, 1280]) {
    await page.setViewportSize({ width, height: 720 })
    await checkHeader(page)
  }
})

async function checkHeader(page) {
  await page.fill("#name", "Check the release candidate and compare previous launches with the team")
  await page.keyboard.press("Tab")
  assert.equal(await page.locator("#top [data-action=connect]").innerText(), "Connect agent")
  for (const selector of ["#new-flow", "#play-options", "#top [data-action=connect]", "#top [data-action=export]"]) {
    assert.ok(await reachable(page.locator(selector)), selector)
  }
  assert.equal(await page.locator("#top [data-action=play]").innerText(), "Play")
  assert.equal(await page.locator("#top").evaluate(el => el.scrollWidth - el.clientWidth), 0)
}

test("starter previews use the canvas colors and fit a phone in both themes", async t => {
  for (const scheme of ["light", "dark"]) {
    const page = await editor(t, 320, 640, scheme)
    await patterns(page)
    const steps = page.locator(".starter-steps")
    assert.equal(await steps.count(), 3)
    assert.ok(await steps.evaluateAll(rows => rows.every(row => {
      const colors = Array.from(row.querySelectorAll(".glyph"), el => getComputedStyle(el).backgroundColor)
      return row.scrollWidth <= row.clientWidth && new Set(colors).size >= 3 && !colors.includes("rgba(0, 0, 0, 0)")
    })))
  }
})

test("block search stays accessible after scrolling the library on a phone", async t => {
  const page = await editor(t, 390, 844)
  for (const selector of ["#new-flow", "#top [data-action=play]", "#top [data-action=export]", "#canvas [data-action=library]"]) {
    const control = page.locator(selector)
    assert.ok(await reachable(control), selector)
    assert.ok((await control.boundingBox()).height >= 44, selector)
  }
  await page.tap("#canvas [data-action=library]")
  await page.locator("#library").evaluate(el => { el.scrollTop = el.scrollHeight })
  assert.ok(await page.locator("#library").evaluate(el => el.scrollTop > 100))
  const find = page.locator("#find")
  assert.ok(await reachable(find))
  await find.tap()
  await find.fill("eval")
  assert.ok(await page.locator("#palette .tile:visible").count() > 0)
})

test("compact filters yield to search and focus the clear action for zero matches", async t => {
  const page = await editor(t, 320, 568)
  await patterns(page)
  await page.tap("#filter-toggle")
  await page.tap("[data-topic=marketing]")
  assert.equal(await page.getAttribute("#filter-toggle", "aria-label"), "Filters, 1 applied")
  await page.fill("#search", "Canary health gate")
  assert.ok(await page.isHidden("#facets"))
  await page.keyboard.press("ArrowDown")
  assert.ok(await page.locator("#clear-filters").evaluate(el => el === document.activeElement))
  await page.keyboard.press("Enter")
  assert.equal(await page.innerText("#visible-count"), "229 patterns")
  assert.ok(await page.isHidden("#filter-count"))
})

test("keyboard shortcuts in insert mode keep the existing workflow", async t => {
  const page = await editor(t, 1366, 768)
  const steps = page.locator("#world .node")
  const before = await steps.count()
  await page.locator(".slot:visible").first().click()
  await page.click("#popup [data-action=patterns]")
  await page.fill("#search", "Canary health gate")
  await page.keyboard.press("ArrowDown")
  assert.ok(await page.evaluate(() => document.activeElement.matches("[data-pattern=insert]")))
  await page.keyboard.press("Enter")
  assert.equal(await page.inputValue("#name"), "Pull request review")
  assert.ok(await steps.count() > before)
})

// Check both on-demand bundles. A working editor shell can hide a broken
// dynamic import in the agent authoring service or the browser runtime.
test("an agent can preview a flow without a session", async () => {
  const code = 'return flow("Evidence", ["Logs", "Tests"].map(name => block("agent", name)))'
  const { payload, isError } = await callTool(host.url, "author_flow", { code })
  assert.equal(isError, false, payload.message)
  assert.equal(payload.appliedToStudio, false)
  assert.deepEqual(payload.flow.steps.map(step => step.name), ["Logs", "Tests"])
})

test("Play runs the selected pattern on its built-in sample", async t => {
  const page = await editor(t, 1366, 768)
  await patterns(page)
  assert.equal(await page.locator(".card:visible").count(), 229)
  await page.click("[data-trigger=installed]")
  assert.equal(await page.locator(".card:visible .ready").count(), 39)
  await page.fill("#search", "Canary health gate")
  await page.click(".card:visible [data-pattern=open]")
  await page.click("#top [data-action=play]")
  await page.waitForSelector('#run-setup[data-runtime="ready"]')
  await page.click("#start-run")
  await page.waitForFunction(() => document.querySelector("#run-status").textContent === "Completed · This browser")
  assert.match(await page.innerText("#playback"), /Blocked · a17c8f2/)
})

test("returning from code preserves a manual camera on a phone", async t => {
  const page = await editor(t, 390, 844)
  const camera = () => page.locator("#world").evaluate(el => el.style.transform)
  const fitted = await camera()
  await page.tap("#canvas [data-action=in]")
  const zoomed = await camera()
  assert.notEqual(zoomed, fitted)
  await page.tap("#more")
  await page.tap("#advanced [data-action=code]")
  await page.waitForSelector("#source:visible")
  await page.keyboard.press("Escape")
  await page.waitForSelector("#source", { state: "hidden" })
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
  assert.equal(await camera(), zoomed)
})

test("insert uses the chosen slot and all steps even on the Evaluators shelf", async t => {
  const page = await editor(t, 1366, 800)
  await page.click("[data-shelf=evaluators]")
  const slot = page.locator('[data-slot="0"]')
  await slot.click()
  const input = page.locator("#popup input[type=search]")
  assert.ok(await input.evaluate(el => el === document.activeElement))
  assert.match(await page.textContent("#popup .heading p"), /On pull request → Review changes/)
  await input.fill("fan out")
  await input.press("ArrowDown")
  assert.equal(await page.getAttribute("#popup :focus", "data-kind"), "fanout")
  assert.deepEqual(await page.locator(".step-lanes span").allTextContents(), ["A", "B"])
  assert.deepEqual(await page.locator(".step-lanes b").allTextContents(), ["Analysis", "Review"])
  await page.keyboard.press("Enter")
  await page.locator("#popup").waitFor({ state: "hidden" })
  assert.match(await page.innerText('[data-node="1"]'), /Fan out/i)
  assert.equal(await page.getAttribute("[data-shelf=evaluators]", "aria-pressed"), "true")
  await page.locator(".slot.route").first().click()
  assert.match(await page.textContent("#popup .heading p"), /→ A → Analysis/)
  await page.keyboard.press("Escape")
  assert.ok(await page.locator(".slot.route:focus").count())
})

test("touch insertion recovers from an empty search and puts Eval first", async t => {
  const page = await editor(t, 320, 568, "dark")
  await page.tap('[data-slot="0"]')
  const input = page.locator("#popup input[type=search]")
  await input.fill("zzz-no-such-block")
  const clear = page.getByRole("button", { name: "Clear search" })
  assert.ok(await reachable(clear))
  await clear.tap()
  assert.equal(await input.inputValue(), "")
  await input.fill("eval")
  const choice = page.locator("#step-results [data-kind=eval]")
  assert.ok(await reachable(choice))
  await choice.tap()
  assert.match(await page.innerText('[data-node="1"]'), /Eval/i)
})

test("returning to search resets the list and pointer previews cannot redirect Enter", async t => {
  const page = await editor(t, 1200, 800)
  await page.click('[data-slot="0"]')
  const search = page.locator("#popup input")
  await search.press("ArrowUp")
  await page.keyboard.press("ArrowDown")
  assert.ok(await search.evaluate(el => document.activeElement === el))
  assert.equal(await page.getAttribute("[data-current].step-choice", "data-kind"), "agent")
  assert.ok(await reachable(page.locator("#step-results button").first()))
  await page.hover("#step-results [data-kind=eval]")
  await search.press("Enter")
  assert.match(await page.innerText('[data-node="1"]'), /AI agent/i)
})

test("the step picker inserts a configurable Code Review at the requested slot", async t => {
  const page = await editor(t, 1366, 800)
  await page.click('[data-slot="0"]')
  await page.fill("#popup input", "code review")
  await page.locator("#step-results [data-component]").filter({ hasText: "Code Review" }).first().click()
  await page.locator('.node.component[data-node="1"]').waitFor()
  await page.locator(".component-facts").waitFor()
})
