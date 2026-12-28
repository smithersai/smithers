import { readFileSync } from "node:fs"
import { expect, it } from "vitest"

it.each(["examples/quickstart.vibe", "test/quickstart.test.vibe"])(
  "links to %s in the checklist for adding an error code",
  (file) => {
    const guide = readFileSync(new URL("../docs/guides/add-an-error-code.md", import.meta.url), "utf8")
    expect(guide).toContain(`(../../${file})`)
  }
)

it("directs callers to the typed reason and checks the delivery outcome before retrying", () => {
  const overview = readFileSync(new URL("../docs/README.md", import.meta.url), "utf8")
  expect(overview).toContain("use `error.reason` for classification")
  expect(overview).toContain("`Core.IntegrationError.isRetryable`")
  const guide = readFileSync(new URL("../docs/guides/handle-a-failure.md", import.meta.url), "utf8")
  expect(guide).toContain("switch (readSmithersErrorCode(error))")
  const reconcile = guide.indexOf("if (error.details?.[\"outcomeUnknown\"] === true) return reconcileReceipt(error)")
  expect(reconcile).toBeGreaterThanOrEqual(0)
  expect(guide.indexOf("return retryLater(error)")).toBeGreaterThan(reconcile)
  const log = guide.match(/logger\.warn\([\s\S]*?\n\}\)/)?.[0]
  expect(log).toContain("...(Core.IntegrationError.isIntegrationError(error) ? { reason: error.reason } : {})")
  expect(log).toContain("details: error.details")
})

it("limits the documented cross-copy refinement to the checked integration fields", () => {
  const guide = readFileSync(new URL("../docs/guides/raise-an-error.md", import.meta.url), "utf8")
  expect(guide).toContain("import { hasSmithersErrorShape, SmithersError, type SmithersErrorShape }")
  expect(guide).toContain("type IntegrationErrorShape = SmithersErrorShape & {")
  expect(guide).toContain("error is IntegrationErrorShape =>")
  expect(guide).toContain(`Object.getOwnPropertyDescriptor(error, "code")?.value !== "INTEGRATION_ERROR"`)
  expect(guide).not.toContain(`error.code !== "INTEGRATION_ERROR"`)
})

it("catches the tag assigned by the documented subclass", () => {
  const guide = readFileSync(new URL("../docs/concepts/error-shape.md", import.meta.url), "utf8")
  const tag = guide.match(/this\._tag = "([^"]+)"/)?.[1]
  expect(tag).toBeDefined()
  expect(guide).toContain(`Effect.catchTag("${tag}",`)
})
