import { expect } from "@playwright/test"
import type { APIRequestContext } from "@playwright/test"

/** Explicit team provisioning is separate from browser navigation and creates no sandbox. */
export const provisionDemoRepository = async (request: APIRequestContext): Promise<void> => {
  const login = await request.get("/auth/github?login=will&role=maintainer&returnTo=%2F", { maxRedirects: 0 })
  expect(login.status()).toBe(302)
  const inventory = await request.get("/api/hub/v1/repos")
  expect(inventory.status()).toBe(200)
  const { repos } = await inventory.json() as { repos: { org: string; name: string }[] }
  if (repos.some((repo) => repo.org === "smithersai" && repo.name === "smithers")) return
  const provision = await request.post("/api/hub/v1/repos", {
    data: { org: "smithersai", name: "smithers", visibility: "public" },
  })
  expect(provision.status()).toBe(201)
}
