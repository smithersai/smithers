// Run against a Workers preview with GROVE_TEST_ORIGIN set. Use only sessions
// minted by this test. Never print or send real prompts to an external agent.
import assert from "node:assert/strict"
import { test } from "node:test"
import { chromium } from "playwright"
import { pairGrove } from "./pair-client.mjs"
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
    assert.ok(text.includes("node_repl") && text.includes("Do not install anything"))
    assert.ok(text.includes("close the Connect agent panel"))
    assert.ok(!/Bearer [a-f0-9]|mcpToken|browserToken/i.test(text))
    assert.ok(text === await p.locator("#prompt").textContent())
    const invite = text.match(/"([a-f0-9]{32}-[a-f0-9]{12})"/)?.[1]
    // Verify against our reviewed, local helper. Never execute JS downloaded from a site.
    assert.ok(invite && text.includes('(' + pairGrove.toString() + ')("' + origin + '", "' + invite + '")'))
    assert.ok(await p.evaluate(() => {
      const saved = JSON.parse(sessionStorage.getItem("grove.tab.v1"))
      return !saved.mcpToken && !window.copied.includes(saved.browserToken)
    }))
    return invite
  }
  const invite = await copy("Codex")
  for (const label of ["Claude Code", "Cursor", "Antigravity", "Other agent"]) assert.ok(invite === await copy(label))
  async function compare(agent) {
    await p.locator("#pair-code").waitFor()
    assert.match(agent.code, /^[A-F0-9]{8}$/)
    assert.ok((await p.locator("#pair-code").textContent()).replace(" ", "") === agent.code)
    assert.ok(await p.locator(".choose").isHidden())
  }
  const declined = await pairGrove(origin, invite)
  await compare(declined)
  assert.deepEqual(await declined.call("enter_grove"), { pending: true })
  assert.ok(await p.locator("#grove-space").isHidden())
  await assert.rejects(pairGrove(origin, invite), /New invite/)
  await p.locator("[data-decline]").click()
  await p.getByText("Waiting for agent", { exact: true }).waitFor()
  await assert.rejects(declined.call(), /401/)
  await assert.rejects(pairGrove(origin, invite), /New invite/)
  const replacement = await copy("Codex")
  assert.ok(replacement !== invite)
  const first = await pairGrove(origin, replacement)
  await compare(first)
  await p.reload()
  await compare(first)
  assert.deepEqual(await first.call(), { pending: true })
  await p.locator("[data-approve]").click()
  await p.getByText("Approved. Waiting for agent…").waitFor()
  const connected = await first.wait()
  assert.ok(connected.paired && connected.browserConnected)
  await assert.rejects(pairGrove(origin, replacement), /New invite/)
  const state = token => call("get_grove_state", {}, token)
  async function checkDismissed(page) {
    await page.locator(".pitch [data-connect]").getByText("Enter Grove").waitFor()
    assert.ok(await page.locator("#connect").isHidden())
    assert.ok(await page.locator(".last [data-connect]").getByText("Enter Grove").isVisible())
  }
  await checkDismissed(p)
  assert.equal((await call("enter_grove")).code, -32602)
  assert.equal((await first.call("show_subtitle", { text: "x".repeat(181) })).code, -32602)
  assert.equal((await first.call("show_subtitle", { text: "<i>link</i>" })).code, -32602)
  await first.call("show_subtitle", { text: "Each agent gets a file system." })
  await p.getByText("Each agent gets a file system.", { exact: true }).waitFor()
  await first.call("enter_grove", {})
  await p.locator("#grove-space").waitFor()
  await p.getByRole("button", { name: "Choose local folder" }).waitFor()
  assert.ok(await p.locator("#workspace-connect").isHidden())
  assert.ok(p.url() === origin + "/app/")
  await first.call("clear_subtitle", {})
  await p.locator("#captions").waitFor({ state: "hidden" })
  await p.locator("#back-home").click()
  await p.reload()
  await p.locator(".pitch [data-connect]").getByText("Enter Grove").waitFor()
  await first.call("show_chapter", { chapter: "ferns" })
  await p.waitForFunction(() => Math.abs(document.querySelector("#ferns").getBoundingClientRect().top) < 2)
  assert.equal((await first.call()).chapter, "ferns")
  const estimate = { branches: ["feat/fern", "main"], fullBytes: 10000, sharedBytes: 6000 }
  assert.equal((await call("show_repo_estimate", estimate)).code, -32602)
  for (const invalid of [{ branches: [] }, { branches: ["bad name"] }, { branches: ["a", "b", "c", "d"] },
    { branches: ["x".repeat(97)] }, { sharedBytes: 0 }, { sharedBytes: 10001 }, { fullBytes: 7000.1 }, { extra: true }]) {
    assert.equal((await first.call("show_repo_estimate", { ...estimate, ...invalid })).code, -32602)
  }
  assert.equal((await first.call("show_repo_estimate", estimate)).requested, "ferns")
  await p.getByRole("heading", { name: "40% less disk" }).waitFor()
  assert.deepEqual(await p.locator("#bank .branch-name").allTextContents(), estimate.branches)
  await p.locator("#agent-controls").click()
  await p.locator("[data-rotate]").click()
  await p.getByRole("heading", { name: "70% less disk" }).waitFor()
  await p.getByText("Waiting for agent", { exact: true }).waitFor()
  const renewed = await copy("Codex")
  assert.ok(renewed !== replacement)
  await assert.rejects(first.call(), /401/)
  const next = await pairGrove(origin, renewed)
  await compare(next)
  const confirmation = next.wait()
  await p.locator("[data-approve]").click()
  assert.equal((await confirmation).paired, true)
  await checkDismissed(p)
  await p.locator("#agent-controls").click()
  await p.locator("[data-disconnect]").click()
  await p.getByText(/Disconnected/).waitFor()
  await assert.rejects(next.call(), /401/)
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
