// Local-only Worker. The OAuth issuer's public key response is replaced in
// Miniflare, so the production verifier and every RPC run with synthetic data.
import assert from "node:assert/strict"
import { test } from "node:test"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { build } from "esbuild"
import { exportJWK, generateKeyPair, SignJWT } from "jose"
import { Miniflare, convertV4MiniflareOptions, Response as WorkerResponse } from "miniflare"
import { chromium } from "playwright"
import { issuer, metadata, metadataPath, resource } from "./oauth.mjs"

test("OAuth discovery, grant isolation, tab approval, refresh, navigation and revocation", async t => {
  const { privateKey, publicKey } = await generateKeyPair("RS256")
  const key = { ...await exportJWK(publicKey), alg: "RS256", kid: "fixture" }
  const issue = (claims = {}) => new SignJWT({
    sub: "user_fixture", sid: "consent", client_id: "client_fixture", aud: resource, iss: issuer,
    exp: Math.floor(Date.now() / 1000) + 300, ...claims
  }).setProtectedHeader({ alg: "RS256", kid: "fixture" }).setIssuedAt().setJti(crypto.randomUUID()).sign(privateKey)
  const bundle = await build({
    entryPoints: [join(import.meta.dirname, "worker.mjs")], bundle: true, write: false,
    format: "esm", platform: "browser", external: ["cloudflare:workers"]
  })
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: bundle.outputFiles[0].text, compatibilityDate: "2026-11-01",
    assets: { routerConfig: { has_user_worker: true }, directory: join(import.meta.dirname, "dist") },
    durableObjects: { GROVE_SESSIONS: { className: "GroveSession", useSQLite: true } },
    ratelimits: {
      MCP_LIMIT: { namespace_id: "71031", simple: { limit: 240, period: 60 } },
      SESSION_LIMIT: { namespace_id: "71032", simple: { limit: 30, period: 60 } }
    },
    outboundService(request) {
      assert.equal(request.url, issuer + "/oauth2/jwks")
      return WorkerResponse.json({ keys: [key] })
    }
  }))
  t.after(() => mf.dispose())
  const { origin } = await mf.ready
  const user = await issue(), other = await issue({ sub: "user_other" })
  async function rpc(method, params, token, status = 200) {
    const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }
    if (token) headers.Authorization = "Bearer " + token
    const response = await fetch(origin + "/mcp", {
      method: "POST", headers, redirect: "error", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
    })
    if (response.status === 500) throw Error((await response.text()).split("\n")[0].slice(0, 154))
    assert.equal(response.status, status, method)
    if (status === 401) assert.ok(response.headers.get("WWW-Authenticate").includes(metadataPath))
    const body = await response.json()
    return body.result?.structuredContent ?? body.result ?? body.error
  }
  for (const path of [metadataPath, "/.well-known/oauth-protected-resource"]) {
    assert.deepEqual(await (await fetch(origin + path)).json(), metadata)
  }
  await rpc("initialize", {}, null, 401)
  for (const claims of [{ aud: "another" }, { iss: "another" }, { exp: 1 }, { sid: undefined }, { sub_profile: "ai_agent" }]) {
    await rpc("tools/list", {}, await issue(claims), 401)
  }
  assert.equal((await rpc("initialize", {}, user)).serverInfo.name, "grove")
  const listed = await rpc("tools/list", {}, user)
  assert.ok(listed.tools.some(tool => tool.name === "connect_grove"))
  const call = (name, args = {}, token = user) => rpc("tools/call", { name, arguments: args }, token)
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
    assert.ok(text.includes("https://grovefs.org/mcp") && text.includes("connect_grove") && text.length < 400)
    assert.ok(text.includes("https://grovefs.org/docs/mcp/"))
    assert.doesNotMatch(text, /Bearer|mcpToken|browserToken|node_repl|Authorization|```/i)
    assert.ok(text === await p.locator("#prompt").textContent())
    const invite = text.match(/[a-f0-9]{32}-[a-f0-9]{12}/)?.[0]
    assert.ok(invite)
    assert.ok(await p.evaluate(() => {
      const saved = JSON.parse(sessionStorage.getItem("grove.tab.v2"))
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
  async function pair(invite) {
    const result = await call("connect_grove", { invite })
    assert.ok(result.tab && result.code)
    return { ...result, call: (name = "get_grove_state", args = {}) => call(name, { ...args, tab: result.tab }) }
  }
  const declined = await pair(invite)
  await compare(declined)
  assert.equal((await declined.call("enter_grove")).pending, true)
  assert.ok(await p.locator("#grove-space").isHidden())
  assert.ok((await call("connect_grove", { invite }, other)).error)
  await p.locator("[data-decline]").click()
  await p.getByText("Waiting for agent", { exact: true }).waitFor()
  assert.ok((await declined.call()).error)
  assert.ok((await call("connect_grove", { invite })).error)
  const replacement = await copy("Codex")
  assert.ok(replacement !== invite)
  const first = await pair(replacement)
  await compare(first)
  await p.reload()
  await compare(first)
  assert.equal((await first.call()).pending, true)
  await p.locator("[data-approve]").click()
  await p.getByText("Approved. Waiting for agent…").waitFor()
  const connected = await call("get_grove_state", { tab: first.tab }, await issue())
  assert.ok(connected.paired && connected.browserConnected)
  assert.ok((await call("connect_grove", { invite: replacement })).error)
  for (const foreign of [other, await issue({ client_id: "other" }), await issue({ sid: "other" })]) {
    assert.ok((await call("enter_grove", { tab: first.tab }, foreign)).error)
  }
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
  assert.ok((await first.call()).error)
  const next = await pair(renewed)
  await compare(next)
  await p.locator("[data-approve]").click()
  await p.getByText("Approved. Waiting for agent…").waitFor()
  assert.equal((await next.call()).paired, true)
  await checkDismissed(p)
  await p.locator("#agent-controls").click()
  await p.locator("[data-disconnect]").click()
  await p.getByText(/Disconnected/).waitFor()
  assert.ok((await next.call()).error)

  const issued = await call("create_grove_session")
  assert.ok(!issued.mcpToken)
  const current = () => call("get_grove_state", { tab: issued.tab })
  assert.equal((await current()).pending, true)
  const phone = await tab(390)
  await phone.goto(issued.browserUrl)
  await phone.locator("#pair-code").waitFor()
  assert.ok((await phone.locator("#pair-code").textContent()).replace(" ", "") === issued.code)
  await phone.locator("[data-approve]").tap()
  await phone.getByText("Approved. Waiting for agent…").waitFor()
  assert.ok((await current()).browserConnected)
  await checkDismissed(phone)
  await phone.locator("#agent-controls").tap()
  assert.ok(phone.url() === origin + "/")
  assert.ok(await phone.locator(".choose").isHidden())
  await phone.locator("[data-disconnect]").tap()
  await phone.getByText(/Disconnected/).waitFor()
  assert.ok((await current()).error)
  assert.deepEqual(errors, [])
})
