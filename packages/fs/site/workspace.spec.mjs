import { mkdir, readFile, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { test, expect } from "./browser.fixture.mjs"

// Only these disposable, local-folder cases may target the live site.
if (process.env.GROVE_LIVE === "1") test.use({ baseURL: "https://grovefs.org" })

async function checkWelcome(page) {
  await expect(page.locator('#workspace a[href="https://smithers.sh/app"]')).toHaveCount(0)
  await expect(page.locator("#workspace")).not.toContainText(/Cloud terminal|Requires separate Cloud access|Branches and edits stay|Download changes before/)
  await expect(page.getByLabel("Public GitHub repository")).toBeHidden()
  await expect(page.locator(".advanced button")).toBeHidden()
  await expect(page.getByText("Advanced", { exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Choose a folder" })).toBeVisible()
  await expect(page.locator("#workspace-connect")).toBeVisible()
}

async function choose(page, info, files) {
  const root = info.outputPath("orchard")
  await Promise.all(Object.entries(files).map(async ([name, data]) => {
    const path = join(root, name)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, data)
  }))
  const picker = page.waitForEvent("filechooser")
  await page.getByRole("button", { name: "Choose a folder" }).click()
  await (await picker).setFiles(root)
  return root
}

async function fork(page, name) {
  await page.getByRole("button", { name: "Fork branch" }).click()
  await page.getByLabel("New branch name").fill(name)
  await page.getByRole("button", { name: "Create branch" }).click()
  await expect(page.getByLabel("Select branch")).toHaveValue(name)
}

test("folder picker and public repo disclosure work with keyboard on desktop and mobile", async ({ page }) => {
  const requests = []
  await page.route("https://api.github.com/**", route => { requests.push(route.request().method()); return route.abort() })
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 780 })
    await page.goto("/app/")
    await checkWelcome(page)
    const picker = page.waitForEvent("filechooser")
    await page.getByRole("button", { name: "Choose a folder" }).press("Enter")
    expect(await (await picker).element().evaluate(input => input.webkitdirectory)).toBe(true)
    const summary = page.locator(".advanced summary")
    await summary.press("Space")
    await page.keyboard.press("Tab")
    await expect(page.getByLabel("Public GitHub repository")).toBeFocused()
    await expect(page.getByRole("button", { name: "Open repo" })).toBeVisible()
    expect(await page.locator("#grove-space").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    await summary.press("Enter")
    await checkWelcome(page)
  }
  expect(requests).toEqual([])
})

test("offline folder import, nested forks, UTF-8 accounting, download and discard", async ({ page, context, baseURL }, info) => {
  const requests = []
  page.on("request", request => {
    const url = new URL(request.url())
    if (url.protocol === "blob:") return
    const localGet = url.origin === baseURL && request.method() === "GET"
    // Cloudflare adds the performance beacon on the live site only. Keep
    // checking its payload as well as ordinary app traffic for fixture data.
    const beacon = baseURL === "https://grovefs.org" && (
      (url.origin === "https://static.cloudflareinsights.com" && url.pathname.startsWith("/beacon.min.js/") && request.method() === "GET") ||
      (url.origin === baseURL && url.pathname === "/cdn-cgi/rum" && request.method() === "POST"))
    const includesFile = ["src/note.txt", ".git/config", "local-only", "🌱"].some(value =>
      request.url().includes(encodeURIComponent(value)) || request.postData()?.includes(value))
    if (includesFile || !(localGet || beacon)) requests.push({ method: request.method(), host: url.host, includesFile })
  })
  await page.goto("/app/")
  await expect(page.getByRole("heading", { name: "Your workspace" })).toBeVisible()
  await checkWelcome(page)
  await context.setOffline(true)
  const root = await choose(page, info, {
    "README.md": "seed", "src/note.txt": "oak", ".git/config": "local-only", "src/.git/HEAD": "excluded"
  })
  const editor = page.getByLabel("File content")
  const branch = page.getByLabel("Select branch")
  const stats = page.locator("#storage [role=status]")
  await expect(editor).toHaveValue("seed")
  await expect(page.locator(".paths button")).toHaveCount(2)
  const row = page.locator(".paths .g-file").first()
  const glyph = await row.locator("svg").boundingBox()
  const label = await row.locator("span").boundingBox()
  expect(label.x - (glyph.x + glyph.width)).toBeCloseTo(9, 0)
  await page.getByLabel("Find a file").press("Tab")
  await expect(row).toBeFocused()
  await expect(row).toHaveCSS("outline-offset", "-3px")
  await expect(stats).toHaveText("7 B used · 0 B saved")
  await fork(page, "canopy")
  await expect(stats).toHaveText("7 B used · 7 B saved")
  await page.getByRole("button", { name: "src/note.txt" }).click()
  await expect(editor).toHaveValue("oak")
  await editor.fill("🌱")
  await expect(stats).toHaveText("11 B used · 4 B saved")
  await fork(page, "leaf")
  await expect(stats).toHaveText("11 B used · 12 B saved")
  await editor.fill("elm")
  await expect(stats).toHaveText("14 B used · 8 B saved")
  await page.locator("#storage summary").press("Enter")
  await expect(page.locator("#storage dd")).toHaveText(["22 B", "14 B", "4 B", "10 B", "8 B"])
  await page.keyboard.press("Escape")
  await expect(page.locator("#storage summary")).toBeFocused()
  for (const [name, text] of [["main", "oak"], ["canopy", "🌱"], ["leaf", "elm"]]) {
    await branch.selectOption(name)
    await expect(editor).toHaveValue(text)
  }
  const downloaded = page.waitForEvent("download")
  await page.getByRole("button", { name: "Download file" }).click()
  const file = await downloaded
  expect(file.suggestedFilename()).toBe("note.txt")
  expect(await readFile(await file.path(), "utf8")).toBe("elm")
  expect(await readFile(join(root, "src/note.txt"), "utf8")).toBe("oak")
  const back = page.getByRole("button", { name: "← Projects" })
  page.once("dialog", dialog => dialog.dismiss())
  await back.click()
  await expect(editor).toHaveValue("elm")
  page.once("dialog", dialog => dialog.accept())
  await back.click()
  await expect(editor).toHaveCount(0)
  await expect(stats).toHaveText("No project open")
  await expect(page.locator("#storage dd")).toHaveText(["", "", "", "", ""])
  await expect(page.getByRole("button", { name: "Choose a folder" })).toBeEnabled()
  expect(requests).toEqual([])
  await context.setOffline(false)
  await page.reload()
  await expect(page.getByRole("heading", { name: "Your workspace" })).toBeVisible()
  await expect(branch).toHaveCount(0)
})

test("mobile search, empty folders, limits and duplicate branch recovery", async ({ page }, info) => {
  await page.setViewportSize({ width: 360, height: 780 })
  await page.goto("/app/")
  await checkWelcome(page)
  await choose(page, info, { ".git/config": "excluded" })
  await expect(page.getByText(/No files in this project/)).toBeVisible()
  await choose(page, info, {
    "README.md": "original", "image.bin": Buffer.from([0, 1]), "large.txt": "a".repeat(1_000_001),
    "src/leaf.txt": "leaf", "empty.txt": ""
  })
  const editor = page.getByLabel("File content")
  await expect(editor).toHaveValue("original")
  for (const [name, message] of [["image.bin", /binary data/], ["large.txt", /up to 1 MB/]]) {
    await page.getByRole("button", { name }).click()
    await expect(page.locator(".read-status")).toHaveText(message)
    await expect(editor).toBeDisabled()
    await expect(page.getByRole("button", { name: "Download file" })).toBeDisabled()
  }
  await page.getByRole("button", { name: "empty.txt" }).click()
  await expect(editor).toBeEnabled()
  await expect(editor).toHaveValue("")
  const search = page.getByLabel("Find a file")
  await search.fill("absent")
  await expect(page.getByText("No matching files.")).toBeVisible()
  await search.fill("LEAF")
  await expect(page.locator(".paths button")).toHaveCount(1)
  await page.getByRole("button", { name: "src/leaf.txt" }).click()
  await expect(editor).toHaveValue("leaf")
  await page.getByRole("button", { name: "Fork branch" }).click()
  const field = page.getByLabel("New branch name")
  for (const invalid of ["   ", " main "]) {
    await field.fill(invalid)
    await field.press("Enter")
    await expect(field).toHaveJSProperty("validationMessage", "Choose a unique branch name.")
    await expect(page.getByLabel("Select branch")).toHaveValue("main")
  }
  await field.fill(" oak ")
  await field.press("Enter")
  await expect(page.getByLabel("Select branch")).toHaveValue("oak")
  await expect(editor).toHaveValue("leaf")
  expect(await page.locator("#grove-space").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
})

test("a slow GitHub response cannot replace a folder opened and edited in the meantime", async ({ page }, info) => {
  // The public GitHub service cannot guarantee this ordering. Hold the tree
  // until a real folder has been selected, then release it after the first edit.
  const tree = Promise.withResolvers()
  const resume = Promise.withResolvers()
  await page.route("https://api.github.com/**", async route => {
    if (route.request().url().includes("/git/trees/")) {
      tree.resolve()
      await resume.promise
      await route.fulfill({ json: { tree: [{ path: "remote.txt", type: "blob", size: 4, sha: "123" }] } })
    } else await route.fulfill({ json: { default_branch: "trunk" } })
  })
  await page.goto("/app/")
  await page.locator(".advanced summary").click()
  await page.getByLabel("Public GitHub repository").fill("grove/sample")
  const open = page.getByRole("button", { name: "Open repo" })
  // The project picker is detached while editing. Wait for its original
  // submit to settle before checking which workspace survived.
  const button = await open.elementHandle()
  await open.click()
  await tree.promise
  try {
    await choose(page, info, { "README.md": "seed" })
    await expect(page.getByLabel("File content")).toHaveValue("seed")
    await page.getByLabel("File content").fill("my edit")
  } finally {
    resume.resolve()
  }
  await page.waitForFunction(node => !node.disabled, button)
  await expect(page.locator(".branch-bar strong")).toHaveText("orchard")
  await expect(page.getByLabel("File content")).toHaveValue("my edit")
})

test("invalid repositories stay local and failed or truncated imports recover", async ({ page }, info) => {
  const requests = []
  await page.route("https://api.github.com/**", async route => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    requests.push(path)
    if (path.endsWith("/missing")) return route.fulfill({ status: 404, json: {} })
    if (path.endsWith("/huge")) return route.fulfill({ json: { default_branch: "main" } })
    return route.fulfill({ json: { truncated: true, tree: [] } })
  })
  await page.goto("/app/")
  await page.locator(".advanced summary").press("Enter")
  const repo = page.getByLabel("Public GitHub repository")
  const open = page.getByRole("button", { name: "Open repo" })
  for (const invalid of ["orchard", "org/../trees", "org/.", "https://example.org/org/trees"]) {
    await repo.fill(invalid)
    await open.click()
    await expect(page.getByText("Enter a public repo as owner/repository.")).toBeVisible()
  }
  expect(requests).toEqual([])
  await repo.fill("https://github.com/grove/missing.git")
  await open.click()
  await expect(page.getByText(/GitHub couldn’t open/)).toBeVisible()
  await expect(open).toBeEnabled()
  await repo.fill("grove/huge")
  await open.click()
  await expect(page.getByText(/This tree exceeds/)).toBeVisible()
  await expect(open).toBeEnabled()
  expect(requests).toEqual(["/repos/grove/missing", "/repos/grove/huge", "/repos/grove/huge/git/trees/main"])
  await choose(page, info, { "README.md": "restored" })
  await expect(page.getByLabel("File content")).toHaveValue("restored")
})

test("the mobile meter distinguishes no project, zero bytes, edits and reverting a shared version", async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await page.goto("/app/")
  const summary = page.locator("#storage summary")
  const editor = page.getByLabel("File content")
  await expect(summary).toContainText("No project open")
  await choose(page, info, { "README.md": "" })
  await expect(summary).toContainText("0 B used · 0 B saved")
  await fork(page, "seed")
  await editor.fill("oak")
  await fork(page, "tree")
  await expect(summary).toContainText("3 B used · 3 B saved")
  await editor.fill("elm")
  await expect(summary).toContainText("6 B used · 0 B saved")
  await editor.fill("oak")
  await expect(summary).toContainText("3 B used · 3 B saved")
  await page.locator("#grove-space").evaluate(el => el.scrollTo(0, el.scrollHeight))
  await expect(summary).toBeInViewport({ ratio: 1 })
  await summary.click()
  await expect(page.locator("#storage dd")).toHaveText(["6 B", "3 B", "3 B", "0 B", "3 B"])
  await expect(page.locator(".storage-note")).toBeInViewport({ ratio: 1 })
  await expect(page.locator(".storage-limit")).toContainText("can’t measure disk")
  await page.keyboard.press("Escape")
  await page.getByLabel("Select branch").selectOption("main")
  await expect(editor).toHaveValue("")
  await expect(summary).toContainText("3 B used · 3 B saved")
})

test("GitHub metadata deduplicates aliases without fetching extra blobs and missing sizes stay unavailable", async ({ page }) => {
  const reads = []
  const sha = "ce013625030ba8dba906f756967f9e9ca394464a"
  await page.route("https://api.github.com/**", route => {
    const path = new URL(route.request().url()).pathname
    if (path.includes("/git/trees/")) {
      const tree = [{ path: "README.md", type: "blob", size: 6, sha },
        { path: "copy.txt", type: "blob", size: 6, sha },
        { path: "unread.txt", type: "blob", size: path.includes("missing") ? undefined : 8, sha: "b".repeat(40) }]
      return route.fulfill({ json: { tree } })
    }
    if (path.includes("/git/blobs/")) {
      reads.push(path.split("/").at(-1))
      return route.fulfill({ json: { content: "aGVsbG8K" } })
    }
    return route.fulfill({ json: { default_branch: "main" } })
  })
  await page.goto("/app/")
  const meter = page.locator("#storage summary")
  for (const project of ["aliases", "missing"]) {
    await page.locator(".advanced summary").click()
    await page.getByLabel("Public GitHub repository").fill("grove/" + project)
    await page.getByRole("button", { name: "Open repo" }).click()
    await expect(page.getByLabel("File content")).toHaveValue("hello\n")
    if (project === "aliases") {
      await expect(meter).toContainText("14 B used · 6 B saved")
      await meter.click()
      await expect(page.locator("#storage dd")).toHaveText(["20 B", "14 B", "0 B", "14 B", "6 B"])
      await page.keyboard.press("Escape")
      page.once("dialog", dialog => dialog.accept())
      await page.getByRole("button", { name: "← Projects" }).click()
    } else {
      await expect(meter).toContainText("Usage unavailable")
      await meter.click()
      await expect(page.locator("#storage dl")).toBeHidden()
      await expect(page.locator(".storage-info")).toContainText("missing")
    }
  }
  expect(reads).toEqual([sha, sha])
})

test("a homepage left open across deployment can still open a folder without the new header", async ({ page }, info) => {
  await page.goto("/")
  // The previous shell has already run. Only the lazily imported editor will be new.
  await page.locator("#storage").evaluate(el => el.remove())
  await page.route("**/api/sessions", route => route.abort())
  await page.locator(".pitch [data-connect]").click()
  await page.locator("#use-browser").click()
  await expect(page.getByRole("heading", { name: "Your workspace" })).toBeVisible()
  await choose(page, info, { "README.md": "wood" })
  await fork(page, "second")
  await expect(page.locator(".worktree-desk > [role=status]")).toContainText("4 B used · 4 B saved")
  await expect(page.getByLabel("File content")).toHaveValue("wood")
})

test("GitHub import and blob failures offer scoped retries without losing edits", async ({ page }) => {
  let status = "network"
  let retry = 0
  await page.route("https://api.github.com/**", route => {
    const path = new URL(route.request().url()).pathname
    if (status === "network") return route.abort("internetdisconnected")
    if (status === "denied") return route.fulfill({ status: 403, json: { message: "private detail" } })
    if (status === "limited") return route.fulfill({ status: 403, headers: {
      "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.ceil(Date.now() / 1000) + 600),
      "access-control-expose-headers": "x-ratelimit-remaining,x-ratelimit-reset"
    }, json: { message: "private detail" } })
    if (path.endsWith("/other")) {
      retry++
      if (retry === 1) return route.fulfill({ status: 429, headers: {
        "retry-after": "90", "access-control-expose-headers": "retry-after"
      }, json: { message: "private detail" } })
      if (retry === 2) return route.abort("connectionfailed")
      if (retry === 3) return route.fulfill({ status: 404, json: {} })
    }
    if (path.includes("/blobs/")) return route.fulfill({ json: { content: "c2VlZA==" } })
    if (path.includes("/trees/")) return route.fulfill({ json: { tree: [
      { path: "README.md", type: "blob", size: 4, sha: "readme" },
      { path: "next.txt", type: "blob", size: 4, sha: "other" }
    ] } })
    return route.fulfill({ json: { default_branch: "main" } })
  })
  await page.goto("/app/")
  await page.locator(".advanced summary").click()
  await page.getByLabel("Public GitHub repository").fill("grove/check")
  const open = page.getByRole("button", { name: "Open repo" })
  for (const [value, text] of [["network", /connection/], ["denied", /denied access/], ["limited", /request limit.*after .*\d/]]) {
    status = value
    await open.click()
    await expect(page.locator(".desk [role=status]")).toHaveText(text)
    await expect(page.locator(".desk [role=status]")).toContainText("local folder")
    await expect(page.locator(".desk")).not.toContainText("private detail")
  }
  status = "ok"
  await open.click()
  const editor = page.getByLabel("File content")
  await expect(editor).toHaveValue("seed")
  await editor.fill("my local changes")
  await page.getByRole("button", { name: "next.txt" }).click()
  for (const text of [/request limit.*after .*\d/, /connection/, /couldn’t find this file/]) {
    await expect(page.locator(".read-status")).toHaveText(text)
    await expect(page.locator(".read-status")).toContainText("edits remain")
    await expect(page.locator(".read-status")).not.toContainText("private detail")
    await page.getByRole("button", { name: "Try again" }).click()
  }
  await expect(editor).toHaveValue("seed")
  await page.getByRole("button", { name: "README.md" }).click()
  await expect(editor).toHaveValue("my local changes")
  expect(retry).toBe(4)
})

test("local read recovery separates permission failures, binary data and UTF-8", async ({ page }, info) => {
  await page.goto("/app/")
  await page.evaluate(() => {
    const read = File.prototype.arrayBuffer
    let once = true
    File.prototype.arrayBuffer = function () {
      if (once && this.name === "README.md") {
        once = false
        return Promise.reject(new DOMException("private details", "NotReadableError"))
      }
      return read.call(this)
    }
  })
  await choose(page, info, { "README.md": "ok", "invalid.txt": Buffer.from([255]), "valid.txt": "�" })
  await expect(page.locator(".read-status")).toHaveText(/local file.*readable/)
  await expect(page.locator(".read-status")).not.toContainText("private details")
  await page.getByRole("button", { name: "Try again" }).click()
  const editor = page.getByLabel("File content")
  await expect(editor).toHaveValue("ok")
  await editor.fill("retained")
  await page.getByRole("button", { name: "invalid.txt" }).click()
  await expect(page.locator(".read-status")).toHaveText(/isn’t valid UTF-8/)
  await expect(page.getByRole("button", { name: "Try again" })).toBeHidden()
  await page.getByRole("button", { name: "valid.txt", exact: true }).click()
  await expect(editor).toHaveValue("�")
  await page.getByRole("button", { name: "README.md" }).click()
  await expect(editor).toHaveValue("retained")
})
