import { test, expect } from "./browser.fixture.mjs"

const button = (page, name) => page.getByRole("button", { name, exact: true })
const call = (grove, token, name, args) => grove.rpc("tools/call", { name, arguments: args }, token)

async function requestTab(page, grove) {
  await page.goto("/app/")
  const connect = button(page, "Connect agent")
  await connect.press("Enter")
  await page.locator("[data-hosted]").press("Enter")
  await expect(page.getByText("Waiting for agent", { exact: true })).toBeVisible()
  await page.getByText("View prompt").click()
  const prompt = await page.locator("#prompt").innerText()
  const invite = prompt.match(/[\da-f]{32}-[\da-f]{12}/)?.[0]
  expect(Boolean(invite)).toBe(true)
  const token = await grove.issue()
  const result = await call(grove, token, "connect_grove", { invite })
  const code = page.locator("#pair-code")
  await expect(code).toBeVisible()
  expect((await code.innerText()).replace(" ", "") === result.code).toBe(true)
  return {
    act: (name, args = {}) => call(grove, token, name, { tab: result.tab, ...args }),
    requestAgain: () => call(grove, token, "connect_grove", { invite }),
    code: result.code
  }
}

async function approve(page, agent) {
  await button(page, "Approve match").press("Enter")
  await expect(page.getByText("Approved. Waiting for agent…")).toBeVisible()
  const state = await agent.act("get_grove_state")
  expect(state.paired && state.browserConnected).toBe(true)
  await expect(page.getByRole("dialog")).toBeHidden()
  await expect(button(page, "Manage connected agent")).toBeVisible()
}

test("the Connect agent close icon is centered across phone and desktop layouts", async ({ page }) => {
  for (const [path, width] of [["/", 390], ["/app/", 1280]]) {
    await page.setViewportSize({ width, height: 840 })
    await page.goto(path)
    await button(page, "Connect agent").first().click()
    const dialog = page.getByRole("dialog")
    const close = button(dialog, "Close")
    await close.hover()
    const target = await close.boundingBox()
    const icon = await close.locator("svg").boundingBox()
    expect(target.width).toBeGreaterThanOrEqual(44)
    expect(target.height).toBeGreaterThanOrEqual(44)
    expect(icon.x + icon.width / 2).toBeCloseTo(target.x + target.width / 2, 0)
    expect(icon.y + icon.height / 2).toBeCloseTo(target.y + target.height / 2, 0)
    await close.click()
    await expect(dialog).toBeHidden()
  }
})

test("retry an interrupted approval without changing the code or leaving the workspace", async ({ page, grove }) => {
  const agent = await requestTab(page, grove)
  // Drop one request before the local Worker sees it. The second goes through
  // the real session and must still match the original challenge.
  await page.route("**/approve", route => route.abort("connectionfailed"), { times: 1 })
  await button(page, "Approve match").click()
  await expect(page.getByText("Couldn’t confirm. Try again.")).toBeVisible()
  expect((await agent.act("get_grove_state")).pending).toBe(true)
  expect((await agent.requestAgain()).code === agent.code).toBe(true)
  await approve(page, agent)
  await expect(page).toHaveURL(/\/app\/$/)
  await page.reload()
  await expect(button(page, "Manage connected agent")).toBeVisible()
  await agent.act("show_subtitle", { text: "Saved by sharing" })
  await expect(page.getByRole("status").filter({ hasText: "Saved by sharing" })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.getByText("Saved by sharing")).toBeHidden()
  await expect(button(page, "Choose a folder")).toBeEnabled()
})

test("two approved tabs on the same account keep navigation, captions and disconnect independent", async ({ page, context, grove }) => {
  const second = await context.newPage()
  const [a, b] = await Promise.all([requestTab(page, grove), requestTab(second, grove)])
  await Promise.all([approve(page, a), approve(second, b)])
  await Promise.all([a.act("show_chapter", { chapter: "bank" }), b.act("show_subtitle", { text: "Stay here" })])
  await expect(page.locator("#bank")).toBeInViewport({ ratio: 0.5 })
  await expect(second.getByText("Stay here")).toBeVisible()
  await expect(second).toHaveURL(/\/app\/$/)
  await expect(page.getByText("Stay here")).toHaveCount(0)
  await button(page, "Manage connected agent").click()
  await button(page, "Disconnect").click()
  await expect(page.getByText(/Disconnected/)).toBeVisible()
  expect((await a.act("enter_grove")).error).toContain("No approval")
  expect((await b.act("get_grove_state")).paired).toBe(true)
  await b.act("show_chapter", { chapter: "ferns" })
  await expect(second.locator("#ferns")).toBeInViewport({ ratio: 0.5 })
  await expect(page.locator("#bank")).toBeInViewport({ ratio: 0.5 })
})

test("estimates replace each other at rounding boundaries and clear back to the sample", async ({ page, grove }) => {
  const agent = await requestTab(page, grove)
  await approve(page, agent)
  const examples = [
    [["one"], 1000, 999, "<1% saved", "1 B"],
    [["two", "other"], 1000, 1, ">99% saved", "999 B"],
    [["three", "forest", "root"], 2000, 1000, "50% saved", "1 KB"],
    [["last", "twig"], 123, 123, "No overlap", null]
  ]
  for (const [branches, fullBytes, sharedBytes, title, saved] of examples) {
    const result = await agent.act("show_repo_estimate", { branches, fullBytes, sharedBytes })
    expect(result.requested).toBe("ferns")
    await expect(page.locator("#ferns-title")).toHaveText(title)
    await expect(page.locator("#ferns .chapter-label")).toHaveText("Your repo · File estimate")
    await expect(page.locator("#ferns dt")).toHaveText(["Full copies", "Unique content"])
    await expect(page.locator("#ferns .branch-list span")).toHaveText(branches.length === 1 ? ["3 agents on one"] : branches)
    await expect(page.locator("#ferns .measurement p")).toContainText(saved ? "save " + saved + "." : "share no identical")
    await expect(page.locator("#seeds .branch-name")).toHaveCount(branches.length === 2 ? 2 : 3)
  }
  await button(page, "Clear result").click()
  await expect(page.locator("#ferns-title")).toHaveText("70% less disk")
  await expect(page.locator("#ferns .chapter-label")).toHaveText("Disk benchmark · Three agents")
  await expect(page.locator("#bank .branch-name")).toHaveText(["fix-login", "add-tests"])
  await expect(page.locator("#ferns .learn")).toBeFocused()
})

test("cancel a cinematic entrance and re-enter with keyboard and browser history", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" })
  await page.goto("/")
  await page.locator(".pitch [data-connect]").press("Enter")
  await page.locator("#use-browser").press("Enter")
  await expect(page.locator("#passage")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page).toHaveURL(/\/$/)
  await expect(page.locator("#passage")).toBeHidden()
  await page.locator(".pitch [data-connect]").press("Enter")
  await page.locator("#use-browser").press("Enter")
  await expect(page.locator("#workspace")).toBeFocused()
  await expect(button(page, "Choose a folder")).toBeEnabled()
  await page.goBack()
  await expect(page.locator(".pitch [data-connect]")).toBeVisible()
  await page.goForward()
  await expect(page.getByRole("heading", { name: "Your workspace" })).toBeVisible()
  await expect(page.locator("#passage")).toBeHidden()
})

test("the HTTP transport enforces content and byte limits and remains usable after a rejected request", async ({ request, grove }) => {
  const headers = { authorization: "Bearer " + await grove.issue(), "content-type": "application/json" }
  const post = data => request.post("/mcp", { headers, data })
  const wrongType = await request.post("/mcp", { headers: { ...headers, "content-type": "text/plain" }, data: "{}" })
  expect(wrongType.status()).toBe(415)
  // Send literal bytes so Playwright cannot serialize invalid input as a JSON string.
  const malformed = await post(Buffer.from("{"))
  expect(malformed.status()).toBe(400)
  expect((await malformed.json()).error.code).toBe(-32700)
  const ping = JSON.stringify({ jsonrpc: "2.0", id: 0, method: "ping", params: { note: "🌳" } })
  const atLimit = ping + " ".repeat(16384 - Buffer.byteLength(ping))
  expect((await post(Buffer.from(atLimit + " "))).status()).toBe(413)
  const accepted = await post(Buffer.from(atLimit))
  expect(accepted.status()).toBe(200)
  expect(await accepted.json()).toEqual({ jsonrpc: "2.0", id: 0, result: {} })
  const notification = await post({ jsonrpc: "2.0", method: "notifications/initialized" })
  expect(notification.status()).toBe(202)
  expect(await notification.text()).toBe("")
})

test("agent navigation and a repo estimate leave the connected tab's actual file usage intact", async ({ page, grove }) => {
  await page.setViewportSize({ width: 375, height: 780 })
  const agent = await requestTab(page, grove)
  await approve(page, agent)
  await page.locator("#workspace input[type=file]").evaluate(input => {
    const data = new DataTransfer()
    const file = new File(["fern"], "note")
    Object.defineProperty(file, "webkitRelativePath", { value: "tree/note" })
    data.items.add(file)
    input.files = data.files
    input.dispatchEvent(new Event("change"))
  })
  const meter = page.locator("#storage summary")
  await expect(meter).toContainText("4 B used · 0 B saved")
  await button(page, "Fork branch").click()
  await page.getByLabel("New branch name").fill("copy")
  await button(page, "Create branch").click()
  await expect(meter).toContainText("4 B used · 4 B saved")
  await agent.act("show_repo_estimate", { branches: ["one"], fullBytes: 300, sharedBytes: 100 })
  await expect(page.locator("#ferns-title")).toHaveText("67% saved")
  await agent.act("enter_grove")
  await expect(meter).toBeVisible()
  await expect(meter).toContainText("4 B used · 4 B saved")
  await button(page, "Manage connected agent").click()
  await button(page, "Disconnect").click()
  await expect(page.getByText(/Disconnected/)).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(button(page, "Connect agent")).toBeVisible()
  await expect(meter).toContainText("4 B used · 4 B saved")
  await expect(page.getByLabel("Select branch")).toHaveValue("copy")
})
