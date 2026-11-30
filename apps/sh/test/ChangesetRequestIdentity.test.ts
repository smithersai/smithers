// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest"
import { pendingChangesetRequest, settleChangesetRequest } from "../src/client/LocalStore.ts"

afterEach(() => sessionStorage.clear())

describe("pending changeset input identity", () => {
  it("retains the same request across failure/reload, route changes and other pending inputs until a definite receipt", () => {
    const first = pendingChangesetRequest("person-a", "sandbox-one", "First", null)
    expect(pendingChangesetRequest("person-a", "sandbox-one", "First", first)).toEqual(first)
    expect(pendingChangesetRequest("person-a", "sandbox-one", "First", null)).toEqual(first)
    const other = pendingChangesetRequest("person-a", "sandbox-two", "Other", null)
    expect(other.requestId).not.toBe(first.requestId)
    expect(pendingChangesetRequest("person-a", "sandbox-one", "First", null)).toEqual(first)
    expect(pendingChangesetRequest("person-b", "sandbox-one", "First", first).requestId).not.toBe(first.requestId)
    settleChangesetRequest("person-a", "sandbox-one", "First")
    expect(pendingChangesetRequest("person-a", "sandbox-one", "First", null).requestId).not.toBe(first.requestId)
    expect(pendingChangesetRequest("person-a", "sandbox-two", "Other", null)).toEqual(other)
  })

  it("changing the input creates a separate identity without losing the prior failed request", () => {
    const first = pendingChangesetRequest("person", "sandbox", "First", null)
    const changed = pendingChangesetRequest("person", "sandbox", "Changed", first)
    expect(changed.requestId).not.toBe(first.requestId)
    expect(pendingChangesetRequest("person", "sandbox", "First", null)).toEqual(first)
  })
})
