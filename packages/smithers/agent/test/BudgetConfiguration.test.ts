import { Effect, Layer } from "effect"
import { TestClock } from "effect/testing"
import { describe, expect, it } from "vitest"
import * as Budget from "../src/Budget.ts"

const expectInvalid = async <A>(effect: Effect.Effect<A, Budget.ConfigurationError>, field: string) => {
  const error = await Effect.runPromise(Effect.flip(effect))
  expect(error).toBeInstanceOf(Budget.ConfigurationError)
  expect(error.message).toContain(field)
}

describe("budget configuration", () => {
  const invalid = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1]
  const unsafe = Number.MAX_SAFE_INTEGER + 1

  it.each([...invalid, 0.5, unsafe])(
    "rejects tokens.max=%s during construction",
    (max) => expectInvalid(Budget.make({ tokens: { max } }), "tokens")
  )

  it.each(invalid)(
    "rejects usd.max=%s during construction",
    (max) => expectInvalid(Budget.make({ usd: { max } }), "usd")
  )

  it.each(invalid)(
    "rejects latency.maxMillis=%s during layer acquisition",
    (maxMillis) => expectInvalid(Effect.scoped(Layer.build(Budget.layer({ latency: { maxMillis } }))), "maxMillis")
  )

  for (const field of ["maxRuns", "recoveryEntries"] as const) {
    it.each([...invalid, 0, 1.5, unsafe])(
      `rejects ${field}=%s`,
      (value) => expectInvalid(Budget.make({}, { [field]: value }), field)
    )
  }

  for (const field of ["tokens", "latency", "usd"] as const) {
    it(`rejects an unknown ${field} exceeded policy from a JavaScript caller`, () => {
      const limit = field === "latency" ? { maxMillis: 1 } : { max: 1 }
      const policy = { [field]: { ...limit, onExceeded: "ignore" } }
      return expectInvalid(Budget.make(policy), "onExceeded")
    })
  }

  for (const scope of ["tokens", "latency", "usd"] as const) {
    for (const method of ["check", "reserve", "admitReading"] as const) {
      for (const onExceeded of ["fail", "skip-remaining", "warn", "park"] as const) {
        it(`enforces a zero ${scope} ceiling for ${method} with ${onExceeded}`, async () => {
          await Effect.runPromise(
            Effect.gen(function*() {
              const policy: Budget.Policy = scope === "latency"
                ? { latency: { maxMillis: 0, onExceeded } }
                : scope === "tokens"
                ? { tokens: { max: 0, onExceeded } }
                : { usd: { max: 0, onExceeded } }
              const budget = yield* Budget.make(policy)
              const verdict = yield* Effect.scoped(budget[method]("first"))
              expect(verdict).toMatchObject({
                _tag: onExceeded === "warn" ? "warn" : "refuse",
                exceeded: { scope, max: 0, used: 0, onExceeded }
              })
            }).pipe(Effect.provide(TestClock.layer()))
          )
        })
      }
    }
  }

  it("accepts fractional milliseconds and dollars and an empty reporting policy", async () => {
    await Effect.runPromise(Effect.gen(function*() {
      yield* Budget.make({ latency: { maxMillis: 0.5 }, usd: { max: 0.01 } }, { maxRuns: 1, recoveryEntries: 1 })
      const reporting = yield* Budget.make({})
      expect((yield* Effect.scoped(reporting.reserve("first")))._tag).toBe("proceed")
    }))
  })

  it("captures validated policy values instead of retaining mutable caller objects", async () => {
    await Effect.runPromise(Effect.gen(function*() {
      const policy = { tokens: { max: 1_000, onExceeded: "fail" as Budget.OnExceeded } }
      const budget = yield* Budget.make(policy)
      policy.tokens.max = Number.NaN
      policy.tokens.onExceeded = "warn"
      yield* budget.record("paid", { totalTokens: 600 })
      expect((yield* Effect.scoped(budget.reserve("next")))._tag).toBe("refuse")
    }))
  })

  it("identifies misspelled fields in place of the intended ceiling", async () => {
    await expectInvalid(Budget.make({ token: { max: 10 } } as Budget.Policy), "token")
    await expectInvalid(Budget.make({ tokens: { max: 10, onExceed: "fail" } } as Budget.Policy), "onExceed")
    await expectInvalid(Budget.make({}, { maxRun: 1 } as Budget.Options), "maxRun")
  })
})
