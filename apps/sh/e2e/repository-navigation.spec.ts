import { randomUUID } from "node:crypto"
import { expect, test } from "@playwright/test"
import type { APIRequestContext } from "@playwright/test"

type SandboxInventory = {
  id: string
  kind: string
  repo: { org: string; repo: string; defaultBranch: string } | null
  branch: string
  status: string
}
type HubInventory = { id: string; org: string; name: string }

const inventory = async (request: APIRequestContext) => {
  const [sandboxResponse, hubResponse] = await Promise.all([
    request.get("/api/sandboxes"),
    request.get("/api/hub/v1/repos"),
  ])
  expect(sandboxResponse.status(), "sandbox inventory must be readable").toBe(200)
  expect(hubResponse.status(), "CitC Hub inventory must be readable").toBe(200)
  const sandboxBody = await sandboxResponse.json() as { sandboxes: SandboxInventory[] }
  const hubBody = await hubResponse.json() as { repos: HubInventory[] }
  expect(Array.isArray(sandboxBody.sandboxes)).toBe(true)
  expect(Array.isArray(hubBody.repos)).toBe(true)
  return {
    // Ignore terminal leases/timestamps; inventory identity and lifecycle must not change.
    sandboxes: sandboxBody.sandboxes.map(({ id, kind, repo, branch, status }) =>
      ({ id, kind, repo, branch, status })).sort((a, b) => a.id.localeCompare(b.id)),
    repos: hubBody.repos.map(({ id, org, name }) => ({ id, org, name }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  }
}

test("GH-14: signed-in navigation and reload never add an unadded repository", async ({
  page,
  baseURL,
}, testInfo) => {
  // This known-broken regression may provision resources today. Never run it remotely.
  const local = baseURL && ["127.0.0.1", "localhost", "[::1]"].includes(new URL(baseURL).hostname)
  test.skip(!local, "Local-only regression: never provision production resources")

  const suffix = randomUUID()
  const login = `gh14-${suffix}`
  const org = "gh14-navigation"
  const repo = `unadded-${suffix}`
  const repositoryPath = `/${org}/${repo}`

  // The real dev login sets this browser context's cookie. Do not visit /app:
  // its existing startup behavior would create an unrelated empty sandbox.
  const signIn = await page.request.get(
    `/auth/github?login=${login}&role=maintainer&returnTo=%2F`,
    { maxRedirects: 0 },
  )
  expect(signIn.status()).toBe(302)
  const session = await page.request.get("/api/session")
  expect(session.status()).toBe(200)
  expect(await session.json()).toMatchObject({
    authenticated: true,
    authMode: "dev",
    user: { login },
  })

  const before = await inventory(page.request)
  expect(before.sandboxes.some((s) => s.repo?.org === org && s.repo.repo === repo)).toBe(false)
  expect(before.repos.some((r) => r.org === org && r.name === repo)).toBe(false)

  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(error.message))

  // Await actual page/network completion rather than sleeping or waiting for a
  // sandbox to appear: a fixed implementation must be allowed to leave it absent.
  await page.goto(repositoryPath, { waitUntil: "networkidle" })
  await expect(page).toHaveURL(new URL(repositoryPath, baseURL!).href)
  await expect(page.locator(".sh-shell")).toBeVisible()
  await expect(page.locator(".sh-footer")).toContainText(`@${login}`)
  const afterNavigation = await inventory(page.request)

  await page.reload({ waitUntil: "networkidle" })
  await expect(page).toHaveURL(new URL(repositoryPath, baseURL!).href)
  await expect(page.locator(".sh-shell")).toBeVisible()
  await expect(page.locator(".sh-footer")).toContainText(`@${login}`)
  const afterReload = await inventory(page.request)
  expect(errors, "navigation and reload must render without browser errors").toEqual([])

  await testInfo.attach("GH-14 inventories", {
    body: JSON.stringify({ before, afterNavigation, afterReload }, null, 2),
    contentType: "application/json",
  })

  // TEST-5: only these inventory assertions are expected to fail. Authentication,
  // rendering, API and reload failures above remain ordinary test failures.
  // When GH-14 is fixed, Playwright reports an unexpected pass: remove this marker.
  test.fail(true, "GH-14: route opening currently creates a main sandbox and CitC Hub repo")
  expect.soft(afterNavigation.sandboxes, "navigation must preserve sandbox inventory")
    .toEqual(before.sandboxes)
  expect.soft(afterNavigation.repos, "navigation must preserve CitC Hub inventory")
    .toEqual(before.repos)
  expect.soft(afterReload.sandboxes, "reload must preserve the original sandbox inventory")
    .toEqual(before.sandboxes)
  expect.soft(afterReload.repos, "reload must preserve the original CitC Hub inventory")
    .toEqual(before.repos)
})
