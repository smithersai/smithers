import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
const source = (path) => readFileSync(new URL(`../../mvp/${path}`, import.meta.url), "utf8")
test("model settings names each tier's job beside its field", () => {
  const view = source("src/features/personal-model/components/PersonalModelSettings.tsx")
  assert.match(view, /TIER_PURPOSE\[tier\]/)
  const copy = source("src/features/personal-model/copy.ts")
  assert.match(copy, /fast: "Chat"/)
  assert.match(copy, /implement: "Coding"/)
  assert.match(copy, /hard: "Plans and reviews"/)
})
test("issue scheduling filters use product words with a visible group label", () => {
  const view = source("src/screens/issues/IssuesScreen.tsx")
  assert.match(view, /aria-label="Schedule"/)
  assert.match(view, />Schedule<\/span>/)
  const copy = source("src/features/issues/lifecycle.ts")
  assert.match(copy, /none: "Unscheduled"/)
})
test("an unreadable docs page points back to the available pages", () => {
  assert.match(source("src/features/docs/contract.ts"), /PAGE_UNREADABLE = "Page unavailable · choose from the list"/)
})

test("the landing states the Smithers 1.0 launch thesis", async () => {
  const { landingCopy } = await import("../src/data/landingCopy.ts")
  assert.equal(landingCopy.eyebrow, "Durable workflows with a build system's cache")
  assert.equal(landingCopy.headline, "Smithers 1.0")
  assert.equal(
    landingCopy.tagline,
    "Edit a coding-agent workflow and keep every completed step whose inputs didn't change. Inspect the plan before paying, resume after a crash, and prove CI speedups at the Linux syscall boundary."
  )
})
