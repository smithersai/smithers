// Run against a Workers preview with GROVE_TEST_ORIGIN set. Use only sessions
// minted by this test. Never print or send real prompts to an external agent.
import assert from "node:assert/strict"
import { test } from "node:test"
import { chromium } from "playwright"
import { existsSync } from "node:fs"

const origin = process.env.GROVE_TEST_ORIGIN
async function call(name, args = {}, token, status = 200) {
  const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }
  if (token) headers.Authorization = "Bearer " + token
  const response = await fetch(origin + "/mcp", {
    method: "POST", headers, redirect: "error",
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })
  })
  assert.equal(response.status, status, name)
  const body = await response.json()
  return body.result?.structuredContent ?? body.error
}

test("pair a browser or an agent, show chapters, rotate and disconnect", { skip: !origin }, async t => {
  const browser = await chromium.launch(process.env.CHROMIUM_EXECUTABLE_PATH
    ? { executablePath: process.env.CHROMIUM_EXECUTABLE_PATH }
    : existsSync(chromium.executablePath()) ? {} : { channel: "chrome" })
  t.after(() => browser.close())
  const errors = []
  async function tab(width) {
    const p = await browser.newPage({ viewport: { width, height: 844 }, reducedMotion: "reduce", hasTouch: true })
    p.setDefaultTimeout(10000)
    p.on("pageerror", err => errors.push(err.name))
    // Test clipboard content in memory without putting credentials on the OS clipboard.
    await p.addInitScript(() => Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async text => { window.copied = text } }
    }))
    return p
  }
  const p = await tab(1440)
  await p.goto(origin)
  await p.locator(".pitch [data-connect]").click()
  await p.getByText("Waiting for agent", { exact: true }).waitFor()
  async function copy(label) {
    await p.getByRole("button", { name: label, exact: true }).click()
    const text = await p.evaluate(() => window.copied)
    assert.ok(text.includes(origin + "/mcp") && text.includes("Do not install anything"))
    assert.ok(text.includes("close the Connect agent panel"))
    assert.ok(text === await p.locator("#prompt").textContent())
    const value = text.match(/Bearer (\S+)/)?.[1]
    assert.ok(value && value !== "TOKEN")
    return value
  }
  const first = await copy("Claude Code")
  for (const label of ["Codex", "Cursor", "Antigravity", "Other agent"]) assert.ok(first === await copy(label))
  const state = token => call("get_grove_state", {}, token)
  assert.equal((await state(first)).browserConnected, true)
  async function checkDismissed(page) {
    await page.locator(".pitch [data-connect]").getByText("Enter Grove").waitFor()
    assert.ok(await page.locator("#connect").isHidden())
    assert.ok(await page.locator(".last [data-connect]").getByText("Enter Grove").isVisible())
  }
  await checkDismissed(p)
  assert.equal((await call("enter_grove")).code, -32602)
  assert.equal((await call("show_subtitle", { text: "x".repeat(181) }, first)).code, -32602)
  assert.equal((await call("show_subtitle", { text: "<i>link</i>" }, first)).code, -32602)
  await call("show_subtitle", { text: "Each agent gets a file system." }, first)
  await p.getByText("Each agent gets a file system.", { exact: true }).waitFor()
  await call("enter_grove", {}, first)
  await p.locator("#grove-space").waitFor()
  await p.locator("[data-login=email]:enabled").waitFor()
  assert.ok(p.url() === origin + "/app/")
  await call("clear_subtitle", {}, first)
  await p.locator("#captions").waitFor({ state: "hidden" })
  await p.locator("#back-home").click()
  await p.reload()
  await p.locator(".pitch [data-connect]").getByText("Enter Grove").waitFor()
  await call("show_chapter", { chapter: "ferns" }, first)
  await p.waitForFunction(() => Math.abs(document.querySelector("#ferns").getBoundingClientRect().top) < 2)
  assert.equal((await state(first)).chapter, "ferns")
  const estimate = { branches: ["feat/fern", "main"], fullBytes: 10000, sharedBytes: 6000 }
  assert.equal((await call("show_repo_estimate", estimate)).code, -32602)
  for (const invalid of [{ branches: [] }, { branches: ["bad name"] }, { branches: ["a", "b", "c", "d"] },
    { branches: ["x".repeat(97)] }, { sharedBytes: 0 }, { sharedBytes: 10001 }, { fullBytes: 7000.1 }, { extra: true }]) {
    assert.equal((await call("show_repo_estimate", { ...estimate, ...invalid }, first)).code, -32602)
  }
  assert.equal((await call("show_repo_estimate", estimate, first)).requested, "ferns")
  await p.getByRole("heading", { name: "40% less disk" }).waitFor()
  assert.deepEqual(await p.locator("#bank .branch-name").allTextContents(), estimate.branches)
  await p.locator("#agent-controls").click()
  await p.locator("[data-rotate]").click()
  await p.getByRole("heading", { name: "70% less disk" }).waitFor()
  await p.getByText("Waiting for agent", { exact: true }).waitFor()
  const next = await copy("Codex")
  assert.ok(next !== first)
  await call("get_grove_state", {}, first, 401)
  assert.equal((await state(next)).paired, true)
  await checkDismissed(p)
  await p.locator("#agent-controls").click()
  await p.locator("[data-disconnect]").click()
  await p.getByText(/Disconnected/).waitFor()
  await call("get_grove_state", {}, next, 401)
  assert.equal((await state()).paired, false)

  const issued = await call("create_grove_session")
  assert.equal((await state(issued.mcpToken)).browserConnected, false)
  const phone = await tab(390)
  await phone.goto(issued.browserUrl)
  await checkDismissed(phone)
  await phone.locator("#agent-controls").tap()
  assert.ok(phone.url() === origin + "/")
  assert.ok(await phone.locator(".choose").isHidden())
  assert.equal((await state(issued.mcpToken)).browserConnected, true)
  await phone.locator("[data-disconnect]").tap()
  await phone.getByText(/Disconnected/).waitFor()
  await call("get_grove_state", {}, issued.mcpToken, 401)
  assert.deepEqual(errors, [])
})
