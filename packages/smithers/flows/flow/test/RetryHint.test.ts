import { expect, it } from "@effect/vitest"
import * as RetryPolicy from "@smthrs/flow/RetryPolicy"

// Exercise FlowSpec.decideRetry_ge_delay with fractional jitter as well as exact milliseconds.
it("clamps each provider hint between the jittered delay and both limits without reviving stopped retries", () => {
  const policy = RetryPolicy.make({
    initialMs: 2,
    factor: 2,
    maxMs: 6,
    maxAttempts: 5,
    expirationMs: 8,
    jitterRatio: 1
  })
  // The fifth failure spends the final attempt, even when the window also closes.
  for (const [index, backoff] of [2, 4, 6, 6, undefined].entries()) {
    const attempt = index + 1
    for (const elapsedMs of [undefined, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9]) {
      const remaining = elapsedMs === undefined ? Infinity : 8 - elapsedMs
      for (const random of [0, 0.5, 1]) {
        for (let retryAfterMillis = 0; retryAfterMillis <= 9; retryAfterMillis++) {
          const options = { attempt, elapsedMs, random, error: { retryAfterMillis } }
          const decision = RetryPolicy.decide(policy, options)
          const message = JSON.stringify(options)
          if (backoff === undefined) {
            expect(decision, message).toEqual({ _tag: "GiveUp", reason: "exhausted" })
          } else if (remaining < 2) {
            expect(decision, message).toEqual({ _tag: "GiveUp", reason: "expired" })
          } else {
            const floor = random * Math.min(backoff, remaining)
            const ceiling = Math.min(6, remaining)
            const delayMs = Math.max(floor, Math.min(ceiling, retryAfterMillis))
            expect(decision, message).toEqual({ _tag: "RetryAfter", delayMs })
          }
        }
      }
    }
  }
})
