import { test as base, expect } from "@playwright/test"
import { spawn } from "node:child_process"
import { createInterface } from "node:readline"
import { join } from "node:path"
import { once } from "node:events"

const origin = "https://grovefs.org"
const dist = join(import.meta.dirname, "dist")
const live = process.env.GROVE_LIVE === "1"
const button = (page, name) => page.getByRole("button", { name, exact: true })

// A real MCP stdio client in a fresh process. No persistent agent settings,
// auth provider, cloud relay, installed browser extension or test socket.
const test = base.extend({
  agent: async ({}, use) => {
    const child = spawn("bun", ["--no-env-file", "--no-install", join(dist, "grove-local.mjs")], {
      cwd: dist, env: { PATH: process.env.PATH }, stdio: "pipe"
    })
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
    const done = once(child, "exit")
    let next = 0, diagnostics = 0
    child.stderr.on("data", data => { diagnostics += data.length })
    async function rpc(method, params = {}) {
      const id = method.startsWith("notifications/") ? undefined : ++next
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n")
      if (!id) return
      const response = JSON.parse((await lines.next()).value)
      expect(response.id).toBe(id)
      expect(response.error).toBeUndefined()
      return response.result
    }
    try {
      const init = await rpc("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "local-test", version: "1" } })
      expect(init.serverInfo.name).toBe("grove-local")
      await rpc("notifications/initialized")
      const tools = (await rpc("tools/list")).tools.map(t => t.name)
      expect(tools.sort()).toEqual(["clear_subtitle", "disconnect_grove", "enter_grove", "get_grove_state",
        "show_chapter", "show_subtitle", "start_local_pairing"])
      await use(async (name, args = {}) => {
        const result = await rpc("tools/call", { name, arguments: args })
        return JSON.parse(result.content[0].text)
      })
    } finally {
      child.stdin.end()
      const timeout = setTimeout(() => child.kill(), 3000)
      const [exit] = await done
      clearTimeout(timeout)
      expect(exit).toBe(0)
      expect(diagnostics).toBe(0)
    }
  }
})

async function load(page, permission = true) {
  const other = [], sockets = [], sent = []
  let loaded = false
  if (permission) await page.context().grantPermissions(["local-network-access"], { origin })
  page.on("websocket", socket => {
    sockets.push(socket.url())
    socket.on("framesent", frame => sent.push(frame.payload))
  })
  await page.route("**/*", route => {
    const req = route.request()
    const url = new URL(req.url())
    const asset = req.method() === "GET" && url.origin === origin &&
      /^\/(app\/|app\/[\w-]+\.(css|mjs)|art\/[\w.-]+|fonts\/[\w.-]+|[\w-]+\.svg)$/.test(url.pathname)
    if (!asset) {
      if (!url.host.endsWith("cloudflareinsights.com") && url.pathname !== "/cdn-cgi/rum") other.push(req.resourceType())
      return route.abort()
    }
    if (!loaded && live) return route.continue()
    // Assets needed later by the tour can only come from the local build.
    return route.fulfill({ path: join(dist, url.pathname === "/app/" ? "app/index.html" : url.pathname) })
  })
  await page.goto(origin + "/app/")
  await expect(button(page, "Choose a folder")).toBeVisible()
  loaded = true
  return { other, sockets, sent }
}

async function start(page, agent) {
  const invitation = await agent("start_local_pairing")
  expect(invitation.port).toBeGreaterThan(1023)
  await page.getByLabel("Local port").fill(String(invitation.port))
  await button(page, "Compare code").click()
  const code = page.locator("#pair-code")
  await expect(code).toBeVisible()
  expect((await code.innerText()).replace(" ", "") === invitation.code).toBe(true)
  return invitation
}

test("local stdio MCP guides only the approved tab with all external services blocked", async ({ page, context, agent }) => {
  const sibling = await context.newPage()
  const first = await load(page)
  const second = await load(sibling)
  await button(page, "Connect agent").press("Enter")
  await page.locator("[data-local]").click()
  await expect(page.getByText("Download the helper")).toHaveAttribute("download", "grove-local.mjs")
  expect(first.sockets).toEqual([])
  const invite = await start(page, agent)
  expect((await agent("get_grove_state")).paired).toBe(false)
  expect((await agent("enter_grove")).error).toBeTruthy()
  await page.locator("[data-approve]").evaluate(node => node.click())
  expect(first.sent).toEqual([])
  await button(page, "Approve match").press("Enter")
  await expect(page.locator("#connect")).toBeHidden()
  await expect.poll(() => agent("get_grove_state")).toMatchObject({ paired: true, browserConnected: true, section: "app" })
  expect((await agent("show_repo_estimate")).error).toBeTruthy()
  expect((await agent("show_chapter", { chapter: "other" })).error).toBeTruthy()
  expect((await agent("show_subtitle", { text: "https://example.org" })).error).toBeTruthy()
  await agent("show_subtitle", { text: "One base, private edits" })
  await expect(page.locator("#captions")).toContainText("One base, private edits")
  await expect(sibling.locator("#captions")).toBeHidden()
  await agent("clear_subtitle")
  await expect(page.locator("#captions")).toBeHidden()
  await agent("show_chapter", { chapter: "bank" })
  await expect(page.locator("#bank")).toBeInViewport()
  await expect.poll(async () => (await agent("get_grove_state")).section).toBe("bank")
  await expect(sibling).toHaveURL(origin + "/app/")
  await agent("enter_grove")
  await expect(button(page, "Choose a folder")).toBeVisible()
  await button(page, "Manage connected agent").click()
  await expect(page.getByText("Local agent connected")).toBeVisible()
  await button(page, "Disconnect").click()
  await expect.poll(() => agent("get_grove_state")).toMatchObject({ paired: false, browserConnected: false })
  expect((await agent("show_subtitle", { text: "After disconnect" })).error).toBeTruthy()
  expect(first.sockets).toEqual(["ws://127.0.0.1:" + invite.port + "/grove-local/v1"])
  expect(first.sent.every(x => ["approve", "app", "cover", "water", "bank", "ferns", "seeds", "forest"].includes(x))).toBe(true)
  expect(first.sent).toContain("bank")
  expect(first.other).toEqual([])
  expect(second).toEqual({ other: [], sockets: [], sent: [] })
  expect(await page.evaluate(() => sessionStorage.length)).toBe(0)
})

test("a missing helper, declined invitation and revoked connection all recover locally", async ({ page, agent }) => {
  await page.setViewportSize({ width: 360, height: 730 })
  const audit = await load(page)
  await button(page, "Connect agent").click()
  await page.locator("[data-local]").click()
  await page.getByLabel("Local port").fill("0")
  await button(page, "Compare code").click()
  await expect(page.locator(".connection-status")).toContainText("1024")
  expect(audit.sockets).toEqual([])
  const old = await agent("start_local_pairing")
  await agent("disconnect_grove")
  await page.getByLabel("Local port").fill(String(old.port))
  await button(page, "Compare code").click()
  await expect(page.locator(".connection-status")).toContainText("Check the port")
  await start(page, agent)
  await button(page, "Decline").click()
  await expect.poll(async () => (await agent("get_grove_state")).expiresAt).toBeUndefined()
  await start(page, agent)
  await button(page, "Approve match").click()
  await expect(button(page, "Manage connected agent")).toBeVisible()
  await agent("disconnect_grove")
  await expect(button(page, "Connect agent")).toBeVisible()
  expect(audit.other).toEqual([])
  expect(audit.sockets).toHaveLength(3)
})

test("closing or expiring a comparison never gives access, and reload revokes a grant", async ({ page, agent }) => {
  const audit = await load(page)
  await button(page, "Connect agent").click()
  await page.locator("[data-local]").click()
  await start(page, agent)
  await page.keyboard.press("Escape")
  await expect.poll(async () => (await agent("get_grove_state")).expiresAt).toBeUndefined()
  expect(audit.sent).toEqual([])
  await button(page, "Connect agent").click()
  await page.locator("[data-local]").click()
  await page.clock.install({ time: new Date(Date.now() + 5000) })
  await start(page, agent)
  await page.clock.fastForward(181000)
  await expect(page.locator(".connection-status")).toHaveText(/Code expired/)
  await expect(button(page, "Approve match")).toBeHidden()
  await expect.poll(async () => (await agent("get_grove_state")).expiresAt).toBeUndefined()
  expect(audit.sent).toEqual([])
  await page.clock.setSystemTime(new Date(Date.now() + 5000))
  await start(page, agent)
  await button(page, "Approve match").click()
  await expect(button(page, "Manage connected agent")).toBeVisible()
  await page.reload()
  await expect(button(page, "Connect agent")).toBeVisible()
  await expect.poll(async () => (await agent("get_grove_state")).paired).toBe(false)
  expect(audit.sockets).toHaveLength(3)
  expect(audit.other).toEqual([])
})

test("declined browser permission never falls back to a hosted connection", async ({ page, agent }) => {
  // Empty grants explicitly deny prompts in this test context only.
  await page.context().grantPermissions([], { origin })
  const audit = await load(page, false)
  await button(page, "Connect agent").click()
  await page.locator("[data-local]").click()
  const invite = await agent("start_local_pairing")
  await page.getByLabel("Local port").fill(String(invite.port))
  await button(page, "Compare code").click()
  await expect(page.locator(".connection-status")).toContainText("loopback")
  expect((await agent("get_grove_state")).paired).toBe(false)
  await button(page, "← Connection options").click()
  await expect(page.locator("[data-hosted]")).toBeVisible()
  expect(audit.other).toEqual([])
  expect(audit.sent).toEqual([])
})
