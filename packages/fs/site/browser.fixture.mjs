import { test as base, expect } from "@playwright/test"
import { startGrove } from "./grove.fixture.mjs"

export { expect }
export const test = base.extend({
  grove: [async ({}, use) => {
    const grove = await startGrove()
    try {
      await use(grove)
    } finally {
      await grove.close()
    }
  }, { scope: "worker" }],
  baseURL: async ({ grove }, use) => use(grove.origin),
  page: async ({ page }, use) => {
    const errors = []
    page.on("pageerror", error => errors.push(error.message))
    await use(page)
    expect(errors).toEqual([])
  }
})
