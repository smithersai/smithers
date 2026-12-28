import * as Cause from "effect/Cause"
import * as Exit from "effect/Exit"
import { expect, it } from "vitest"
import { bound, record, site, withinState } from "../src/internal/FailureDiagnostic.ts"
import * as HostReflection from "../src/internal/HostReflection.ts"

it("bounds a lost receipt as an unknown external outcome without changing the tagged defect", () => {
  const tag = "@smthrs/flow/IrreversibleRetryRequiresIdempotencyKey"
  const failure = { tag, message: "[object]", attempts: 1, retryable: false }
  expect(bound(failure)).toEqual({ ...failure, message: expect.stringContaining("may have completed") })
  expect(bound({ ...failure, tag: "other", message: tag }).message).toBe(tag)
})

it("never runs a proxy trap on portable hosts without native proxy detection", () => {
  let reads = 0
  const value = new Proxy({ executionId: "run", attempts: 1 }, {
    getOwnPropertyDescriptor() {
      reads++
      throw new Error("untrusted metadata")
    }
  })
  expect(site(value, HostReflection.make(undefined))).toBeUndefined()
  expect(reads).toBe(0)
  expect(site(value)).toBeUndefined()
  expect(reads).toBe(0)
})

it("answers nothing when a host that vouched for a value turns out to be wrong", () => {
  let reads = 0
  const value = new Proxy({ executionId: "run", attempts: 1 }, {
    getOwnPropertyDescriptor() {
      reads++
      throw new Error("untrusted metadata")
    }
  })
  // A supplied reflection that calls a proxy plain: the read is contained.
  expect(site(value, { ...HostReflection.host, isProxy: () => false })).toBeUndefined()
  expect(reads).toBe(1)
})

it("ignores inherited and accessor coordinates and normalizes invalid attempt counts", () => {
  let reads = 0
  expect(site({
    executionId: "run",
    attempts: 0,
    get action() {
      reads++
      throw new Error("untrusted getter")
    }
  }))
    .toEqual({ executionId: "run", attempts: null })
  expect(reads).toBe(0)
  for (const attempts of [null, NaN, Infinity, -1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
    expect(site({ executionId: "run", attempts })).toEqual({ executionId: "run", attempts: null })
  }
  expect(site({ executionId: "run", attempts: "1" })).toBeUndefined()
  expect(site(Object.create({ executionId: "inherited", attempts: 1 }))).toBeUndefined()
  expect(site({ executionId: "run", attempts: 2, action: "step", nodeId: "node" }))
    .toEqual({ executionId: "run", attempts: 2, action: "step", nodeId: "node" })
})

it("keeps optional coordinates without manufacturing a primary failure", () => {
  const coordinates = { executionId: "run", attempts: 2, action: "step" }
  expect(JSON.parse(withinState("{\"version\":1}", undefined, [coordinates])))
    .toEqual({ version: 1, failureSites: [coordinates] })
  expect(bound({ tag: "Refused", message: "refused", attempts: null, retryable: false }))
    .toEqual({ tag: "Refused", message: "refused", attempts: null, retryable: false })
})

it("does not invent a primary failure for an empty failure cause", () => {
  expect(record(Exit.failCause(Cause.empty), "empty")).toBeUndefined()
})
