import { mkdir, readFile, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { test, expect } from "./browser.fixture.mjs"

// Only these disposable, local-folder cases may target the live site.
if (process.env.GROVE_LIVE === "1") test.use({ baseURL: "https://grovefs.org" })

async function choose(page, info, files) {
  const root = info.outputPath("orchard")
  await Promise.all(Object.entries(files).map(async ([name, data]) => {
    const path = join(root, name)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, data)
  }))
  const picker = page.waitForEvent("filechooser")
  await page.getByRole("button", { name: "Choose local folder" }).click()
  await (await picker).setFiles(root)
  return root
}

async function fork(page, name) {
  await page.getByRole("button", { name: "Fork branch" }).click()
  await page.getByLabel("New branch name").fill(name)
  await page.getByRole("button", { name: "Create branch" }).click()
  await expect(page.getByLabel("Select branch")).toHaveValue(name)
}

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
  await context.setOffline(true)
  const root = await choose(page, info, {
    "README.md": "seed", "src/note.txt": "oak", ".git/config": "local-only", "src/.git/HEAD": "excluded"
  })
  const editor = page.getByLabel("File content")
  const branch = page.getByLabel("Select branch")
  const stats = page.locator(".worktree-desk > p")
  await expect(editor).toHaveValue("seed")
  await expect(page.locator(".paths button")).toHaveCount(2)
  await expect(stats).toHaveText("7 B of file content · 0 B saved by sharing")
  await fork(page, "canopy")
  await expect(stats).toHaveText("7 B of file content · 7 B saved by sharing")
  await page.getByRole("button", { name: "src/note.txt" }).click()
  await expect(editor).toHaveValue("oak")
  await editor.fill("🌱")
  await expect(stats).toHaveText("11 B of file content · 4 B saved by sharing")
  await fork(page, "leaf")
  await expect(stats).toHaveText("11 B of file content · 12 B saved by sharing")
  await editor.fill("elm")
  await expect(stats).toHaveText("14 B of file content · 8 B saved by sharing")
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
  await expect(page.getByRole("button", { name: "Choose local folder" })).toBeEnabled()
  expect(requests).toEqual([])
  await context.setOffline(false)
  await page.reload()
  await expect(page.getByRole("heading", { name: "Your workspace" })).toBeVisible()
  await expect(branch).toHaveCount(0)
})

test("mobile search, empty folders, limits and duplicate branch recovery", async ({ page }, info) => {
  await page.setViewportSize({ width: 360, height: 780 })
  await page.goto("/app/")
  await choose(page, info, { ".git/config": "excluded" })
  await expect(page.getByText("No files in this project.")).toBeVisible()
  await choose(page, info, {
    "README.md": "original", "image.bin": Buffer.from([0, 1]), "large.txt": "a".repeat(1_000_001),
    "src/leaf.txt": "leaf", "empty.txt": ""
  })
  const editor = page.getByLabel("File content")
  await expect(editor).toHaveValue("original")
  for (const [name, message] of [["image.bin", /cannot be displayed/], ["large.txt", /under 1 MB/]]) {
    await page.getByRole("button", { name }).click()
    await expect(editor).toHaveValue(message)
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
