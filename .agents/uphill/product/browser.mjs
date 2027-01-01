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
function rescoreGroup(group) {
  const mean = group.metrics.reduce((sum, m) => sum + m.score, 0) / group.metrics.length
  group.score = mean === 100 ? 100 : Math.min(99, Math.round(mean))
}
function rescoreCost(m) {
  m.score = m.value <= m.target ? 100 : Math.min(99, Math.round(100 * m.target / m.value))
}
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
try {
  for (const [width, colorScheme] of [[1280, "light"], [768, "dark"], [390, "dark"], [320, "light"]]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme, offline: true, reducedMotion: "reduce" })
    const errors = []
    page.on("pageerror", e => errors.push(e.message))
    page.setDefaultTimeout(5000)
    await page.goto(pathToFileURL(join(dir, "product.html")).href)
    const visible = () => page.locator("details:visible").count()
    const fits = async () => assert(await page.evaluate(() =>
      document.body.scrollWidth <= innerWidth &&
      [...document.querySelectorAll("summary, .actual, .target, .gain, .runs")].every(
        el => el.scrollWidth <= el.clientWidth + 1
      )), "Overflow at " + width)
    await fits()
    assert.equal(await page.getByRole("img").count(), 4)
    assert.equal(await visible(), data.report.opportunities.length || total)
    const gaps = page.locator('details[data-gap="true"]')
    assert.deepEqual(await gaps.evaluateAll(rows => rows.map(r => r.dataset.key)),
      data.report.opportunities.map(o => o.metric))
    const measured = page.locator('details[data-key="serial"]')
    const flow = page.getByRole("button", { name: /Flow execution/ })
    const ci = page.getByRole("button", { name: /CI feedback/ })
    await page.locator("#gaps").click()
    for (const [button, group] of [[flow, "execution"], [ci, "ci"]]) {
      await button.click()
      const count = data.report.opportunities.filter(o => o.category === group).length
      assert.equal(await visible(), count)
      assert.equal(await page.locator("#gaps").getAttribute("aria-pressed"), "true")
      assert.equal(await page.locator("#empty").isVisible(), !count)
    }
    await page.locator("#reset").click()
    await page.getByRole("button", { name: /All metrics/ }).click()
    await measured.locator("summary").press("Space")
    assert.equal(await measured.locator(".runs .tick").count(), 3)
    await fits()
    await measured.locator("summary").press("Space")
    await page.getByRole("button", { name: "Scoring" }).click()
    assert(await page.getByRole("dialog").isVisible())
    await page.keyboard.press("Escape")
    assert(await page.getByRole("dialog").isHidden())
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
    for (const name of names) assert.match(name, /Measured\s*[<>]?[\d.]+.*Target\s*[\d.]+.*Score\s*\d+/, name)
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
    assert.deepEqual(await page.locator(".delta").allTextContents(), Array(total).fill("Unchanged"))
    assert.equal(await page.locator(".gauge .change").count(), data.report.categories.length)
    const regressions = page.getByRole("button", { name: /Regressions/ })
    await regressions.click()
    assert.equal(await visible(), 0)
    assert(await page.getByText(/No regressions in this view/).isVisible())
    await page.getByRole("button", { name: "Clear", exact: true }).click()
    assert(await regressions.isHidden())
    assert.equal(await visible(), data.report.opportunities.length)
    assert.equal(await page.locator(".gauge .change").count(), 0)
    assert.equal(await page.locator(".delta:not(:empty)").count(), 0)
    const previous = structuredClone(data)
    const ciGroup = previous.report.categories.find(c => c.name === "ci")
    const time = ciGroup.metrics.find(m => m.name === "restoreTime")
    time.value *= 2
    rescoreCost(time)
    rescoreGroup(ciGroup)
    const file = value => ({ name: "test.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(value)) })
    // Forging both a metric score and the matching average must not create a gauge gain.
    const forged = structuredClone(data)
    const forgedCi = forged.report.categories.find(c => c.name === "ci")
    forgedCi.metrics.find(m => m.name === "restoreTime").score = 0
    rescoreGroup(forgedCi)
    await compare(file(forged))
    await page.getByText(/metric score does not match/).waitFor()
    assert.equal(await page.locator(".gauge .change").count(), 0)
    await page.getByRole("button", { name: "Clear", exact: true }).click()
    // No missed scripted case can round up to a 100% pass rate.
    const impossible = structuredClone(data)
    const agent = impossible.report.categories.find(c => c.name === "agent")
    const output = agent.metrics.find(m => m.name === "output")
    output.value = 100
    output.score = 99
    rescoreGroup(agent)
    await compare(file(impossible))
    await page.getByText(/metric score does not match/).waitFor()
    assert.equal(await page.locator(".gauge .change").count(), 0)
    // A 5.0000004 ms median really can score 99 and export as 5,000,000 ns.
    const boundary = structuredClone(data)
    const boundaryFlow = boundary.report.categories.find(c => c.name === "execution")
    const serial = boundaryFlow.metrics.find(m => m.name === "serial")
    serial.value = serial.target
    serial.samples.fill(serial.target)
    serial.variable = false
    serial.score = 99
    rescoreGroup(boundaryFlow)
    await compare(file(boundary))
    await page.getByText(/Measured values vs/).waitFor()
    const currentCi = data.report.categories.find(c => c.name === "ci")
    const close = structuredClone(data)
    const closeCi = close.report.categories.find(c => c.name === "ci")
    const near = closeCi.metrics.find(m => m.name === "restoreTime")
    near.value += 1e6
    rescoreCost(near)
    rescoreGroup(closeCi)
    await compare(file(close))
    await row.getByText(/<0.1% · improved/).waitFor()
    assert.equal(await row.locator(".comparison").textContent(),
      "Previous " + near.value / 1e9 + " s · Current " + (near.value - 1e6) / 1e9 + " s")
    await compare(file(previous))
    await row.getByText("−50.0% · improved").waitFor()
    const gain = currentCi.score - ciGroup.score
    assert.equal(await ci.locator(".change").textContent(), (gain > 0 ? "+" : gain < 0 ? "−" : "") +
      Math.abs(gain) + (Math.abs(gain) === 1 ? " pt" : " pts"))
    assert.match(await row.locator(".comparison").textContent(), /Previous [\d.]+ s/)
    assert.match(await page.getByRole("status").textContent(), /1 improved/)
    // A slower metric can still meet its target, leaving the gauge unchanged.
    const faster = structuredClone(data)
    const priorCi = faster.report.categories.find(c => c.name === "ci")
    const priorWarm = priorCi.metrics.find(m => m.name === "warm")
    priorWarm.value = Math.min(priorWarm.value, priorWarm.target) / 2
    priorWarm.score = 100
    rescoreGroup(priorCi)
    await compare(file(faster))
    await page.getByText(/1 regressed/).waitFor()
    await regressions.click()
    assert.equal(await visible(), 1)
    assert(await page.locator('[data-key="warm"]').isVisible())
    await ci.click()
    assert.equal(await visible(), 1)
    await fits()
    const busy = structuredClone(previous)
    busy.busy = true
    for (const m of busy.report.categories[0].metrics) {
      m.value *= 2
      m.samples = m.samples.map(n => n * 2)
      rescoreCost(m)
    }
    rescoreGroup(busy.report.categories[0])
    await compare(file(busy))
    await measured.getByText(/uncertain/).waitFor()
    assert.equal(await measured.locator(".delta").getAttribute("data-band"), "same")
    const original = data.report.categories[0]
    if (original.score !== busy.report.categories[0].score &&
        original.metrics.some((m, i) => m.unit === "ns" && m.score !== busy.report.categories[0].metrics[i].score)) {
      assert.match(await flow.locator(".change").textContent(), /uncertain/)
      assert.equal(await flow.locator(".change").getAttribute("data-band"), "same")
    }
    const writes = page.locator('[data-key="transactions"]')
    if (!busy.report.categories[0].metrics.find(m => m.name === "transactions").variable)
      assert.equal(await writes.locator(".delta").getAttribute("data-band"), "good")
    assert.equal(await row.locator(".delta").getAttribute("data-band"), "good")
    await fits()
    await regressions.click()
    assert.equal(await visible(), 0)
    // Busy timings with identical scores cannot hide changes in transaction cost.
    const countsOnly = structuredClone(data)
    countsOnly.busy = true
    const countsGroup = countsOnly.report.categories[0]
    const cost = countsGroup.metrics.find(m => m.name === "transactions")
    cost.value = cost.score > 50 ? cost.target * 4 : cost.target
    cost.samples.fill(cost.value)
    cost.variable = false
    rescoreCost(cost)
    rescoreGroup(countsGroup)
    await compare(file(countsOnly))
    await writes.getByText(/improved|regressed|uncertain/).waitFor()
    if (!original.metrics.find(m => m.name === "transactions").variable) {
      assert.equal(await flow.locator(".change").getAttribute("data-band"),
        original.score > countsGroup.score ? "good" : "poor")
      assert.doesNotMatch(await flow.locator(".change").textContent(), /uncertain/)
    }
    const invalid = structuredClone(previous)
    invalid.report.categories[0].metrics[0].value *= 2
    await compare(file(invalid))
    await page.getByText(/Warm runs do not match/).waitFor()
    assert(await regressions.isHidden())
    await page.getByRole("button", { name: "Clear", exact: true }).click()
    const duplicate = structuredClone(previous)
    duplicate.report.categories[0].metrics.push(duplicate.report.categories[0].metrics[0])
    await compare(file(duplicate))
    await page.getByText(/Incompatible report/).waitFor()
    assert.equal(await page.locator(".gauge .change").count(), 0)
    assert.equal(await page.locator(".delta:not(:empty)").count(), 0)
    await page.getByRole("button", { name: "Clear", exact: true }).click()
    await compare(file({ ...previous, version: 1 }))
    await page.getByText(/Use a v2 JSON export/).waitFor()
    await page.getByRole("button", { name: "Clear", exact: true }).click()
    await compare(file({ ...previous, workload: "mismatch" }))
    await page.getByText(/Hardware, fixtures or scoring differ/).waitFor()
    assert.equal(await page.getByText("Unchanged").count(), 0)
    await page.getByRole("button", { name: "Clear", exact: true }).click()
    await page.locator("#all").click()
    await ci.click()
    assert.equal(await visible(), 3)
    await compare(path)
    await page.getByText(/Measured values vs/).waitFor()
    assert.equal(await visible(), total)
    await page.getByRole("button", { name: "Clear", exact: true }).click()
    assert.equal(await visible(), 3)
    assert.equal(await ci.getAttribute("aria-pressed"), "true")
    assert.deepEqual(errors, [])
    await page.close()
    console.log("Report passed", width, colorScheme)
  }
} finally {
  await browser.close()
}
