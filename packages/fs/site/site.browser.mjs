// node packages/fs/site/build.mjs && node --test packages/fs/site/site.browser.mjs
import assert from "node:assert/strict"
import { globSync, mkdirSync, readFileSync } from "node:fs"
import { createServer } from "node:http"
import { extname, join } from "node:path"
import { after, before, test } from "node:test"
import { chromium } from "playwright"
import { build } from "./build.mjs"
import { paperTokens } from "@smthrs/ui/design"
import { commit, prompt, proof, read } from "./content.mjs"

const dir = import.meta.dirname
const documents = globSync("**/*.md", { cwd: join(dir, "../docs") })
const files = new Map()
const failures = []
const types = { ".mjs": "text/javascript", ".css": "text/css", ".txt": "text/plain", ".png": "image/png", ".woff2": "font/woff2", ".svg": "image/svg+xml", ".webp": "image/webp" }
const server = createServer((req, res) => {
  const file = files.get(req.url === "/app/" ? "/app/index.html" : req.url)
  const type = types[extname(req.url)] ?? "text/html; charset=utf-8"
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
  for (const asset of globSync("{fonts/*.woff2,art/*,og.png,apple-touch-icon.png,*.svg,grove-local.mjs,llms.txt,app/*.mjs,app/*.css,app/index.html}", { cwd: join(dir, "dist") })) {
    const path = "/" + asset
    files.set(path, readFileSync(join(dir, "dist", path)))
  }
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve))
  origin = "http://127.0.0.1:" + server.address().port
  const executablePath = process.env.CHROMIUM_EXECUTABLE_PATH
  browser = await chromium.launch({
    args: ["--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
    executablePath
  })
})
after(async () => {
  await browser?.close()
  server.close()
  assert.deepEqual(failures, [])
})

async function open(t, { freezeTime, ...options } = {}, path = "/") {
  const p = await browser.newPage(options)
  t.after(() => p.close())
  p.setDefaultTimeout(4500)
  p.on("pageerror", e => failures.push(e.message))
  await p.route("**/*", route => {
    const url = new URL(route.request().url())
    if (url.origin === origin && url.pathname === "/api/sessions") return route.fulfill({ status: 503 })
    if (url.origin === origin && (url.pathname === "/app/" || files.has(url.pathname))) return route.continue()
    failures.push(url.href)
    return route.abort()
  })
  if (freezeTime) {
    const now = Date.now()
    await p.clock.install({ time: now })
    await p.clock.pauseAt(now + 1000)
  }
  await p.goto(origin + path)
  await p.evaluate(() => document.fonts.ready)
  return p
}

test("every Grove page previews its own address and Grove artwork", async () => {
  const image = "https://grovefs.org/og.png"
  const response = await fetch(origin + new URL(image).pathname)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get("content-type"), "image/png")
  const source = readFileSync(join(dir, "art/og.png"))
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), source)
  for (const [path, html] of files) {
    if (!path.endsWith("/")) continue
    const url = "https://grovefs.org" + path
    assert.doesNotMatch(html, /Smithers Trees/i)
    assert.match(html, /<title>[^<]*Grove/)
    assert.match(html, /property="og:image:alt" content="Grove /)
    assert.ok(html.includes(`<link rel="canonical" href="${url}">`), path)
    assert.ok(html.includes(`<meta property="og:url" content="${url}">`), path)
    assert.ok(html.includes(`<meta property="og:image" content="${image}">`), path)
    assert.ok(html.includes(`<meta name="twitter:image" content="${image}">`), path)
    assert.ok(html.includes('<meta name="twitter:card" content="summary_large_image">'), path)
  }
})

test("the painted walkthrough includes both modes, the comparison and the agent guide without JavaScript", async t => {
  for (const javaScriptEnabled of [true, false]) {
    const p = await open(t, { javaScriptEnabled, viewport: { width: 1440, height: 900 } })
    assert.equal(await p.locator("h1").textContent(), "Grove")
    assert.match(await p.locator(".pitch .lead").textContent(), /filesystem without copying the filesystem/)
    assert.deepEqual(await p.locator(".chapter a[href^='/docs/']").evaluateAll(nodes => nodes.map(n => n.pathname)), ["/docs/worktrees/", "/docs/quickstart/"])
    assert.match(files.get("/llms.txt").toString(), /create_grove_session/)
    assert.deepEqual(await p.locator(".chapter h2").allTextContents(), [
      "Cheap file systems", "One copy on disk", "70% less disk", "Native Git worktrees", "Room to branch out"
    ])
    assert.deepEqual(await p.locator("#water .drawing text").allTextContents(), ["Main repo", "Local", "Cloud", "Browser"])
    assert.ok(await p.getByRole("img", { name: /on your computer, in the cloud and in your browser/ }).isVisible())
    assert.match(files.get("/llms.txt").toString(), /locally, in the cloud or in the browser/)
    assert.doesNotMatch(await p.locator("main").innerText(), /million years|billion years|algae|spores|The first forests/i)
    await p.locator(".cover [data-connect]").click()
    assert.ok(await p.getByRole("link", { name: "Setup guide", exact: true }).isVisible())
    assert.ok(await p.locator("#connect .direct a").last().isVisible())
    assert.equal(await p.locator("#connect .direct a").last().getAttribute("href"), "/llms.txt")
    await p.getByRole("button", { name: "Close" }).click()
    assert.ok(await p.locator("#connect").isHidden())
    assert.deepEqual(await p.locator(".proof dd b").allTextContents(), ["3.4 GB", "1.0 GB"])
    assert.deepEqual(await p.locator(".proof dd span").allTextContents(), ["1.1 GB each", "0.3 GB each"])
    const [worktree, fs] = await p.locator(".track > div").evaluateAll(bars => bars.map(bar => bar.getBoundingClientRect().width))
    const [before, now] = proof.rows.map(row => row.megabytes)
    assert.ok(Math.abs(fs / worktree - now / before) < .005)
    // The bar and the number must not hide what it costs.
    assert.ok(await p.locator("#ferns").getByText(proof.cost).isVisible())
    assert.equal(await p.locator("[data-connect]:visible").count(), 2)
    assert.deepEqual((await p.locator("header nav a").allTextContents()).map(text => text.trim()), ["Docs", "Star on GitHub"])
  }
})

test("the cover grows on arrival and responds to the pointer without playback controls", async t => {
  const p = await open(t, { freezeTime: true })
  assert.equal(await p.locator(".cover button:not([data-connect]), audio, [data-audio]").count(), 0)
  assert.doesNotMatch(files.get("/"), /new Audio|\.mp3/)
  assert.equal(files.has("/art/grove.mp3"), false)
  await p.waitForSelector(".growing")
  await p.mouse.move(75, 150)
  // Inspect the mask partway through the opening even on slower hosts.
  for (let i = 0; i < 20; i++) await p.clock.fastForward(100)
  assert.match(await p.locator(".panorama").evaluate(node => node.style.transform), /^translate3d\(1/)
  assert.ok(await p.locator(".growth").evaluate(canvas =>
    canvas.width > 0 && canvas.getContext("2d")
      .getImageData(0, Math.floor(canvas.height * .72), canvas.width, 2).data.some(value => value)))
  await p.clock.resume()
  await p.waitForSelector(".growing", { state: "detached", timeout: 12000 })
  await p.mouse.click(125, 285)
  await p.locator(".cover .flurry canvas").first().waitFor()
  assert.ok(await p.locator(".flurry canvas").first().evaluate(canvas =>
    canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data.some(value => value)))
  await p.locator(".cover .flurry").waitFor({ state: "detached" })
  assert.ok(await p.locator(".canopy").evaluate(img => img.naturalWidth > 0 && getComputedStyle(img).visibility === "visible"))
})

test("the pond and water overlap on scroll and separate again at both ends", async t => {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    const p = await open(t, { viewport, hasTouch: true })
    const move = async fraction => p.evaluate(async fraction => {
      const cover = document.querySelector(".cover")
      const plates = document.querySelector(".plates")
      scrollTo({ top: cover.clientHeight * fraction, behavior: "instant" })
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      const edge = cover.getBoundingClientRect().bottom
      const rect = plates.getBoundingClientRect()
      return { overlap: edge - rect.top, bottom: rect.bottom, mask: getComputedStyle(plates).maskImage,
        cue: getComputedStyle(document.querySelector(".explore")).opacity }
    }, fraction)
    const start = await move(0)
    assert.equal(start.overlap, 0)
    assert.equal(start.cue, "1")
    const halfway = await move(.5)
    assert.ok(halfway.overlap > viewport.height * .15)
    assert.ok(halfway.bottom >= viewport.height)
    assert.match(halfway.mask, /gradient/)
    assert.equal(halfway.cue, "0")
    const water = await move(1)
    assert.equal(water.overlap, 0)
    assert.equal(water.mask, "none")
    assert.deepEqual(await move(.5), halfway)
    assert.deepEqual(await move(0), start)
    await p.touchscreen.tap(44, 260)
    await p.locator(".cover .flurry").waitFor()
    await p.emulateMedia({ reducedMotion: "reduce" })
    await p.locator(".cover .flurry").waitFor({ state: "detached" })
    await p.touchscreen.tap(44, 260)
    assert.equal(await p.locator(".flurry").count(), 0)
  }
})

test("a tap creates ripples at the contact point in the water", async t => {
  const p = await open(t, { freezeTime: true, hasTouch: true, viewport: { width: 390, height: 844 } })
  const brightPixels = () => p.locator(".shoal").evaluate(canvas => {
    const data = canvas.getContext("2d").getImageData(140, 372, 100, 100).data
    let count = 0
    for (let i = 3; i < data.length; i += 4) if (data[i] > 140) count++
    return count
  })
  await p.evaluate(() => document.querySelector("#water").scrollIntoView({ behavior: "instant" }))
  await p.clock.runFor(100)
  assert.equal(await p.locator("#water").evaluate(el => el.getBoundingClientRect().top), 0)
  const before = await brightPixels()
  await p.touchscreen.tap(190, 422)
  await p.clock.runFor(100)
  assert.ok(await brightPixels() > before + 40)
  await p.clock.runFor(2100)
  assert.equal(await brightPixels(), before)
})

test("editing a shared file only splits the edited branch and undo rejoins it", async t => {
  const p = await open(t, { reducedMotion: "reduce", viewport: { width: 390, height: 844 }, hasTouch: true }, "/#bank")
  const copies = p.locator('#bank image[href="/art/pod.webp"]:visible')
  assert.equal(await copies.count(), 1)
  await p.getByRole("button", { name: "Edit utils.ts" }).tap()
  assert.equal(await copies.count(), 2)
  assert.ok(await p.getByText(/gets a new copy/).isVisible())
  await p.getByRole("button", { name: "Undo edit" }).tap()
  assert.equal(await copies.count(), 1)
  assert.equal(await p.locator("#bank .flurry").count(), 0)
})

test("the shoal moves, pauses and resumes on the water", async t => {
  const p = await open(t, { viewport: { width: 900, height: 600 } }, "/#water")
  await p.locator('.rail a[aria-current][href="#water"]').waitFor()
  await p.locator("#water .lesson.in-view").waitFor()
  assert.deepEqual(await p.locator("#water .shoot").evaluateAll(nodes =>
    nodes.map(node => getComputedStyle(node).animationDelay)), ["0.45s", "0.7s", "0.95s"])
  const water = p.locator(".shoal")
  await p.waitForFunction(() => {
    const canvas = document.querySelector(".shoal")
    return canvas.width > 0 && canvas.getContext("2d")
      .getImageData(0, 0, canvas.width, canvas.height).data.some(value => value)
  })
  const changes = () => water.evaluate(async canvas => {
    const before = canvas.toDataURL()
    // The first tick after resume initializes the clock with zero elapsed time.
    // Allow the next paint to advance, and check every sampled frame when paused.
    for (let frame = 0; frame < 6; frame++) {
      await new Promise(resolve => requestAnimationFrame(resolve))
      if (before !== canvas.toDataURL()) return true
    }
    return false
  })
  await p.mouse.move(200, 130)
  assert.ok(await changes())
  const control = p.locator("[data-swim]")
  await control.click()
  assert.equal(await control.getAttribute("aria-pressed"), "true")
  assert.equal(await p.locator("#water .drawing").evaluate(el => el.getAnimations({ subtree: true }).length), 0)
  await p.mouse.click(680, 180)
  assert.equal(await changes(), false)
  await control.click()
  assert.equal(await control.getAttribute("aria-pressed"), "false")
  assert.ok(await changes())
})

test("reduced motion and chapters work on a phone", async t => {
  const p = await open(t, { permissions: [], reducedMotion: "reduce", viewport: { width: 390, height: 844 }, hasTouch: true })
  assert.equal(await p.locator(".growing").count(), 0)
  assert.equal(await p.locator("[data-swim]").getAttribute("aria-pressed"), "true")
  assert.ok(await p.locator(".canopy").evaluate(img => img.currentSrc.endsWith("/mobile.webp") && img.naturalHeight > img.naturalWidth))
  await p.locator(".explore").tap()
  for (const id of ["water", "bank", "ferns", "seeds", "forest"]) {
    await p.locator('.rail a[aria-current][href="#' + id + '"]').waitFor()
    assert.ok(await p.locator("#" + id + " h2").evaluate(h => {
      const rect = h.getBoundingClientRect()
      return rect.top > 0 && rect.bottom < innerHeight
    }))
    await p.waitForFunction(id => [...document.querySelectorAll(".plates img")].some(img =>
      img.src.endsWith("/" + id + ".webp") && img.naturalWidth > 0 && getComputedStyle(img).opacity === "1"), id)
    if (id === "ferns") {
      const caption = await p.locator(".measurement").boundingBox()
      assert.ok(caption.y > 0 && caption.y + caption.height < 844)
    }
    if (id !== "forest") await p.locator("#" + id + " .next").tap()
  }
  assert.ok(await p.evaluate(() => Math.abs(document.documentElement.scrollHeight - innerHeight - scrollY) < 2))
  assert.equal(await p.locator(".rail > a").count(), 0)
  await p.evaluate(() => scrollTo(0, 0))
  await p.goto(origin + "/#product")
  await p.locator('.rail a[aria-current][href="#water"]').waitFor()
  await p.locator('.rail a[href="#bank"]').click()
  await p.locator('.rail a[aria-current][href="#bank"]').waitFor()
  await p.locator('.rail a[href="#forest"]').tap()
  assert.equal(new URL(p.url()).hash, "#forest")
  await p.locator(".last [data-connect]").tap()
  await p.locator("[data-hosted]").click()
  await p.locator('[data-client="codex"]').tap()
  await p.locator("#prompt").waitFor()
  assert.match(await p.evaluate(() => getSelection().toString()), /Open https:\/\/grovefs.org/)
})

test("the page promises nothing that is not there", async t => {
  const p = await open(t)
  const words = (await p.locator("body").innerText()) + documents.map(name => read("../docs/" + name)).join("\n")
  assert.doesNotMatch(words, /pending|waitlist|sandbox|npx|\$\d|\{\{|\/Users\/(?!you\/)/i)
  // Installation belongs only in the separate, versioned manual guide.
  assert.match(commit, /^[0-9a-f]{40}$/)
  assert.doesNotMatch(prompt, /git clone|checkout|zig build|brew |mcp add/)
  assert.match(prompt, /Add the Grove MCP server to this project/)
  assert.ok(read("../docs/quickstart.md").includes("checkout " + commit))
})

test("pairing closes the picker once and leaves session controls available", async t => {
  const p = await open(t, { reducedMotion: "reduce" })
  await p.route(origin + "/api/sessions", route => route.fulfill({ json: {
    sessionId: "example", browserToken: "browser", invite: "a".repeat(32) + "-" + "b".repeat(12), expiresAt: Date.now() + 60000
  } }))
  let socket
  await p.routeWebSocket("**/api/sessions/example/ws", ws => {
    socket = ws
    ws.send("waiting")
  })
  const toggle = p.locator(".pitch [data-connect]")
  await toggle.click()
  await p.locator("[data-hosted]").click()
  await p.getByText("Waiting for agent", { exact: true }).waitFor()
  await p.locator("#connect summary").click()
  const invitation = await p.locator("#prompt").textContent()
  assert.ok(invitation.includes("https://grovefs.org/mcp") && invitation.includes("connect_grove"))
  assert.ok(invitation.length < 400 && !invitation.includes("node_repl"))
  assert.doesNotMatch(invitation, /Bearer [0-9a-f]|mcpToken|browserToken|PAIR_FUNCTION|INVITE|ORIGIN/)
  socket.send(JSON.stringify({ code: "ABCDEF12", until: Date.now() + 180000 }))
  await p.getByText("ABCD EF12").waitFor()
  assert.ok(await p.locator("[data-approve]").isVisible())
  assert.ok(await p.locator("#prompt").isHidden())
  socket.send("approved")
  await p.getByText("Approved. Waiting for agent…").waitFor()
  socket.send("connected")
  await toggle.getByText("Enter Grove").waitFor()
  assert.ok(await p.locator("#connect").isHidden())
  await p.locator("#agent-controls").click()
  assert.ok(await p.locator("#prompt").isHidden())
  socket.send("connected")
  await p.waitForTimeout(100)
  assert.ok(await p.locator("[data-disconnect]").isVisible())
})

test("a stale code disappears without approving or connecting", async t => {
  const p = await open(t, { reducedMotion: "reduce", viewport: { width: 320, height: 568 } })
  await p.route(origin + "/api/sessions", route => route.fulfill({ json: {
    sessionId: "expire", browserToken: "browser", invite: "a".repeat(32) + "-" + "b".repeat(12), expiresAt: Date.now() + 60000
  } }))
  await p.routeWebSocket("**/api/sessions/expire/ws", ws => {
    ws.send("waiting")
    ws.send(JSON.stringify({ code: "1234ABCD", until: Date.now() - 1000 }))
  })
  await p.locator(".pitch [data-connect]").click()
  await p.locator("[data-hosted]").click()
  await p.getByText(/Code expired/).waitFor()
  assert.ok(await p.locator("[data-approve]").isHidden())
  assert.ok(await p.locator("[data-client=codex]").isVisible())
  assert.ok(await p.locator("#agent-controls").isHidden())
})

test("a paired estimate updates the fern chart and branches, then clears on disconnect", async t => {
  assert.equal(read("dist/compare.py"), read("compare.py"))
  assert.match(read("dist/llms.txt"), /Get permission to run/)
  const p = await open(t, { viewport: { width: 320, height: 568 }, reducedMotion: "reduce" })
  await p.route(origin + "/api/sessions", route => route.fulfill({ json: {
    sessionId: "preview", browserToken: "browser", invite: "a".repeat(32) + "-" + "b".repeat(12), expiresAt: Date.now() + 60000
  } }))
  let socket
  await p.routeWebSocket("**/api/sessions/preview/ws", ws => {
    socket = ws
    ws.send("connected")
  })
  await p.locator(".pitch [data-connect]").click()
  await p.locator("[data-hosted]").click()
  await p.locator(".pitch").getByText("Enter Grove").waitFor()
  const send = (branches, fullBytes, sharedBytes) => socket.send(JSON.stringify({
    estimate: { branches, fullBytes, sharedBytes }
  }))
  const names = ["feature/login", "fix/checkout", "long/" + "x".repeat(90)]
  send(names, 800, 400)
  await p.getByRole("heading", { name: "50% saved" }).waitFor()
  assert.deepEqual(await p.locator(".branch-list span").allTextContents(), names)
  assert.deepEqual(await p.locator("#bank .branch-name").allTextContents(), names.slice(0, 2))
  assert.deepEqual(await p.locator(".proof b").allTextContents(), ["800 B", "400 B"])
  const [full, shared] = await p.locator(".track svg").evaluateAll(bars => bars.map(b => b.getBoundingClientRect().width))
  assert.ok(Math.abs(shared / full - .5) < .002)
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  assert.ok(await p.evaluate(() => !JSON.stringify(sessionStorage).includes("feature/login")))
  await p.getByRole("link", { name: "See branches ↑" }).click()
  await p.locator(".edit-file").click()
  assert.match(await p.locator("#bank p[aria-live]").innerText(), /feature\/login gets a new copy/)
  send(["tiny", "other"], 30, 30)
  await p.getByRole("heading", { name: "No overlap" }).waitFor()
  assert.equal(await p.locator("#seeds .branch-name").count(), 2)
  await p.getByRole("button", { name: "Clear result" }).click()
  assert.equal(await p.locator("#ferns-title").textContent(), "70% less disk")
  assert.equal(await p.locator("#seeds .branch-name").count(), 3)
  send(["main"], 300, 100)
  await p.getByText("3 agents on main").waitFor()
  socket.close({ code: 4003, reason: "Closed" })
  await p.getByRole("heading", { name: "70% less disk" }).waitFor()
  assert.equal(await p.locator(".branch-list").count(), 0)
  assert.deepEqual(await p.locator("#bank .branch-name").allTextContents(), ["fix-login", "add-tests"])
})

test("entering Grove by button and agent supports captions and reduced motion", async t => {
  const p = await open(t, { viewport: { width: 390, height: 844 }, reducedMotion: "reduce" })
  await p.route(origin + "/api/sessions", route => route.fulfill({ json: {
    sessionId: "entrance", browserToken: "browser", invite: "a".repeat(32) + "-" + "b".repeat(12), expiresAt: Date.now() + 60000
  } }))
  let socket
  await p.routeWebSocket("**/api/sessions/entrance/ws", ws => {
    socket = ws
    ws.send("connected")
  })
  await p.locator(".pitch [data-connect]").click()
  await p.locator("[data-hosted]").click()
  await p.locator(".pitch").getByText("Enter Grove").click()
  await p.locator("#grove-space").waitFor()
  assert.equal(await p.locator("#connect").isHidden(), true)
  assert.equal(await p.locator("#passage").isHidden(), true)
  await p.getByRole("button", { name: "Choose a folder" }).waitFor()
  assert.ok(await p.locator("#workspace-connect").isHidden())
  assert.ok(await p.locator("#workspace").isVisible())
  assert.equal(new URL(p.url()).pathname, "/app/")
  socket.send(JSON.stringify({ subtitle: "Welcome to your workspace" }))
  await p.getByText("Welcome to your workspace").waitFor()
  await p.getByRole("button", { name: "Dismiss subtitle" }).click()
  assert.ok(await p.locator("#captions").isHidden())
  await p.locator("#agent-controls").click()
  assert.ok(await p.locator("[data-disconnect]").isVisible())
  await p.keyboard.press("Escape")
  await p.locator("#back-home").click()
  await p.emulateMedia({ reducedMotion: "no-preference" })
  socket.send("app")
  await p.locator("#passage").waitFor()
  await p.locator("#grove-space").waitFor()
  socket.send("water")
  await p.locator('.rail a[aria-current][href="#water"]').waitFor()
  assert.ok(await p.locator("#grove-space").isHidden())
})

test("direct entry opens the workspace without loading a login flow", async t => {
  const p = await browser.newPage({ reducedMotion: "reduce" })
  t.after(() => p.close())
  p.setDefaultTimeout(4500)
  p.on("pageerror", e => failures.push(e.message))
  const app = "https://grovefs.org/app/"
  const html = readFileSync(join(dir, "dist/app/index.html"))
  let authLoads = 0
  await p.route("**/*", route => {
    const url = new URL(route.request().url())
    if (url.origin !== "https://grovefs.org") return route.abort()
    if (url.pathname === "/app/") return route.fulfill({ contentType: "text/html", body: html })
    if (url.pathname.includes("/authkit-")) {
      authLoads++
      return route.abort()
    }
    const body = files.get(url.pathname)
    return body ? route.fulfill({ contentType: types[extname(url.pathname)], body }) : route.abort()
  })
  await p.goto(app)
  const folder = p.getByRole("button", { name: "Choose a folder" })
  await folder.waitFor()
  assert.equal(authLoads, 0)
  assert.equal(await p.getByRole("button", { name: "Sign in" }).count(), 0)
  assert.ok(await p.locator("#workspace-connect").isVisible())
})

test("the browser workspace opens without an account or agent and edits branches locally", async t => {
  const p = await open(t, { viewport: { width: 390, height: 844 }, reducedMotion: "reduce" })
  const loginRequests = []
  p.on("request", r => {
    if (/authkit|workos/.test(r.url())) loginRequests.push(r.resourceType())
  })
  await p.locator(".pitch [data-connect]").click()
  await p.locator("#use-browser").click()
  await p.getByText("Your workspace", { exact: true }).waitFor()
  assert.equal(new URL(p.url()).pathname, "/app/")
  assert.ok(await p.locator("#workspace-connect").isVisible())
  assert.deepEqual(loginRequests, [])
  await p.locator("#workspace-connect").click()
  await p.locator("[data-hosted]").click()
  await p.getByText("Live pairing unavailable").waitFor()
  assert.ok(await p.locator("#use-browser").isHidden())
  await p.keyboard.press("Escape")
  assert.ok(await p.locator('#workspace input[type=file]').isHidden())
  await p.locator('#workspace input[type=file]').evaluate(input => {
    const file = new File(["original"], "notes.txt")
    Object.defineProperty(file, "webkitRelativePath", { value: "garden/notes.txt" })
    const files = new DataTransfer()
    files.items.add(file)
    input.files = files.files
    input.dispatchEvent(new Event("change"))
  })
  const editor = p.getByRole("textbox", { name: "File content" })
  await p.waitForFunction(() => document.querySelector("#workspace textarea")?.value === "original")
  await p.getByRole("button", { name: "Fork branch" }).click()
  await p.getByLabel("New branch name").fill("sapling")
  await p.getByRole("button", { name: "Create branch" }).click()
  await p.getByText(/8 B used · 8 B saved/).waitFor()
  await editor.fill("changed")
  await p.getByLabel("Select branch").selectOption("main")
  await p.waitForFunction(() => document.querySelector("#workspace textarea").value === "original")
  await p.getByLabel("Select branch").selectOption("sapling")
  await p.waitForFunction(() => document.querySelector("#workspace textarea").value === "changed")
  assert.ok(await p.locator("#grove-space").evaluate(el => el.scrollWidth <= innerWidth))
})

test("both entry points offer the guide when live pairing is unavailable", async t => {
  const p = await open(t)
  await p.evaluate(() => Object.defineProperty(navigator, "clipboard", {
    value: { writeText: async text => { window.copied = text } }
  }))
  await p.keyboard.press("Tab")
  assert.ok(await p.locator(".skip:focus").count())
  await p.keyboard.press("Enter")
  await p.keyboard.press("Tab")
  assert.ok(await p.locator(".pitch [data-connect]:focus").count())
  await p.keyboard.press("Enter")
  await p.locator("[data-hosted]").click()
  await p.getByText("Live pairing unavailable").waitFor()
  await p.getByRole("button", { name: "Claude Code" }).press("Enter")
  const publicPrompt = await p.evaluate(() => window.copied)
  assert.match(publicPrompt, /grovefs.org\/llms.txt/)
  assert.doesNotMatch(publicPrompt, /Authorization|TOKEN/)
  await p.keyboard.press("Escape")
  await p.evaluate(() => window.copied = "")
  await p.locator(".last [data-connect]").click()
  await p.locator("[data-hosted]").click()
  await p.getByRole("button", { name: "Cursor" }).click()
  assert.equal(await p.locator(".flurry").count(), 0)
  assert.equal(await p.evaluate(() => window.copied), publicPrompt)
})

test("title, subtitle and Connect agent appear in order unless motion is reduced", async t => {
  const p = await open(t)
  const [first, last, subtitle, connect] = await p.locator("h1 span:first-child, h1 span:last-child, .pitch .lead, .pitch .local-actions")
    .evaluateAll(nodes => nodes.map(node => {
      const style = getComputedStyle(node)
      return [parseFloat(style.animationDelay), parseFloat(style.animationDuration)]
    }))
  assert.ok(first[0] < last[0] && last[1] > 0)
  assert.ok(last[0] + last[1] <= subtitle[0] + .001 && subtitle[1] > 0)
  assert.ok(subtitle[0] + subtitle[1] < connect[0] && connect[1] > 0)
  await p.emulateMedia({ reducedMotion: "reduce" })
  assert.ok(await p.locator("h1 span, .pitch .lead, .pitch .local-actions, .pitch .twig").evaluateAll(nodes => nodes.every(node =>
    getComputedStyle(node).animationName === "none" && getComputedStyle(node).opacity === "1")))
})

test("hover keeps both Connect agent faces stable while their decorations move", async t => {
  const p = await open(t)
  for (const target of [".cover", ".last"]) {
    const button = p.locator(target + " [data-connect]")
    const face = () => button.evaluate(el => {
      const svg = getComputedStyle(el.querySelector(".leaf"))
      const style = getComputedStyle(el)
      return [style.backgroundColor, svg.filter, svg.zIndex, svg.opacity]
    })
    await p.mouse.move(5, 5)
    const idle = await face()
    assert.deepEqual(idle, ["rgba(0, 0, 0, 0)", "none", "auto", "1"])
    await button.hover()
    assert.deepEqual(await face(), idle)
    await p.mouse.move(5, 5)
    assert.deepEqual(await face(), idle)
  }
})

test("every page has the Grove name and icon, and code shows every character", async t => {
  const p = await open(t)
  for (const path of [...files.keys()].filter(path => path.endsWith("/"))) {
    await p.goto(origin + path)
    for (const scheme of ["light", "dark"]) {
      assert.equal(await p.locator(`meta[name=theme-color][media*=${scheme}]`).getAttribute("content"), paperTokens[scheme].paper, path)
    }
    assert.equal(await p.locator("link[rel=apple-touch-icon]").getAttribute("href"), "/apple-touch-icon.png", path)
    assert.equal(await p.locator("header .logo").innerText(), "Grove")
    assert.equal(await p.locator("header .logo svg.product-symbol").count(), 1)
    assert.doesNotMatch(await p.locator("header").innerText(), /smithers/i)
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

const productRepo = "https://github.com/smithersai/grove"
const sfsRepo = "https://github.com/smithersai/sfs"
const benchmark = sfsRepo + "/blob/main/bench/results.md"

test("Grove’s star and docs link to the product while SFS retains its source and benchmark links", async t => {
  const p = await open(t)
  for (const width of [390, 1280]) {
    await p.setViewportSize({ width, height: 780 })
    await p.goto(origin + "/")
    const star = p.getByRole("link", { name: "Star on GitHub", exact: true })
    assert.ok(await star.isVisible())
    assert.equal(await star.getAttribute("href"), productRepo)
    assert.equal(await p.getByRole("link", { name: /How we measured/ }).getAttribute("href"), benchmark)
    await p.goto(origin + "/docs/")
    const github = p.locator("header").getByRole("link", { name: "GitHub", exact: true })
    assert.ok(await github.isVisible())
    assert.equal(await github.getAttribute("href"), productRepo)
  }
  await p.goto(origin + "/docs/storage/")
  assert.equal(await p.getByRole("link", { name: "SFS core" }).getAttribute("href"), sfsRepo)
  await p.goto(origin + "/docs/quickstart/")
  assert.ok((await p.locator("main").innerText()).includes("git clone " + sfsRepo + " "))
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
    assert.equal(await p.locator("header nav a").last().getAttribute("href"), productRepo, path)
    const ids = await p.locator("[id]").evaluateAll(nodes => nodes.map(n => n.id))
    assert.equal(ids.length, new Set(ids).size, path)
    for (const url of await p.locator("a").evaluateAll(nodes => nodes.map(n => n.href))) urls.add(url)
  }
  for (const href of urls) {
    const url = new URL(href)
    if (url.origin !== origin) {
      assert.ok([productRepo, sfsRepo, benchmark, sfsRepo + "/blob/main/src/ws/agents.md",
        "https://github.com/smithersai/hub"].includes(href), href)
    } else {
      assert.equal((await p.goto(href))?.status() ?? 200, 200)
      if (url.hash) assert.equal(await p.locator(url.hash).count(), 1, href)
    }
  }
})

test("responsive geometry, zero load shift and screenshots", async t => {
  const p = await open(t)
  const widths = [320, 360, 375, 390, 480, 560, 561, 640, 760, 761, 768, 860, 861, 1024, 1071, 1280, 1440, 1920]
  for (const path of [...files.keys()].filter(path => path.endsWith("/"))) {
    for (const width of widths) {
      await p.setViewportSize({ width, height: width === 390 ? 844 : 900 })
      await p.goto(origin + path)
      await p.evaluate(() => document.fonts.ready)
      const issues = await p.evaluate(() => {
        const bad = []
        if (document.documentElement.scrollWidth > innerWidth) bad.push("page overflow")
        for (const node of document.querySelectorAll("h1, h2, .local-actions, .proof, dt, dd, nav, td, pre, .table-wrap")) {
          if (node.clientWidth && node.scrollWidth > node.clientWidth + 1) bad.push(node.outerHTML.slice(0, 120))
        }
        if (document.querySelector(".pitch") && document.querySelector("h1").getBoundingClientRect().height >
            2.1 * parseFloat(getComputedStyle(document.querySelector("h1")).lineHeight)) bad.push("headline wrap")
        const button = document.querySelector(".pitch [data-connect]"), number = document.querySelector(".proof dl")
        if (button && button.getBoundingClientRect().bottom > innerHeight) bad.push("button below fold")
        const box = button?.getBoundingClientRect()
        if (box && Math.abs(box.x + box.width / 2 - document.documentElement.clientWidth / 2) > 1) bad.push("button off center")
        if (number) {
          const hero = document.querySelector(".cover").getBoundingClientRect()
          const foot = document.querySelector(".explore").getBoundingClientRect()
          if (hero.height !== innerHeight || foot.bottom > hero.bottom || box?.bottom > foot.top) bad.push("cover fit")
          if (number.getBoundingClientRect().bottom > document.querySelector("#ferns").getBoundingClientRect().bottom) bad.push("clipped benchmark")
        }
        const ending = document.querySelector("#forest")
        if (ending && Math.abs(ending.getBoundingClientRect().bottom + scrollY - document.documentElement.scrollHeight) > 1) bad.push("content below forest")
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
