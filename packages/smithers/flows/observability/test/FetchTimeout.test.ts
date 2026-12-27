import { expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as Logger from "effect/Logger"
import * as Metric from "effect/Metric"
import { FetchFailures } from "../src/index.ts"

it.effect("counts a timed out fetch as a network failure and ignores deliberate cancellation", () => {
  const lines: Array<unknown> = []
  const logger = Logger.make(({ message }) => {
    lines.push(message)
  })
  return Effect.gen(function*() {
    const fetch = yield* FetchHttpClient.Fetch
    const url = "https://example.test/items"
    const cancelled = AbortSignal.abort()
    const timeout = AbortSignal.abort(new DOMException("deadline", "TimeoutError"))
    const request = new Request(url, { signal: cancelled })
    const count = (retried: string) =>
      Metric.value(Metric.withAttributes(FetchFailures.failures, {
        route: "/items",
        method: "GET",
        statusClass: "network",
        retried
      })).pipe(Effect.map((state) => state.count))

    yield* Effect.promise(() => expect(fetch(request)).rejects.toBe(cancelled.reason))
    yield* Effect.promise(() => expect(fetch(url, { signal: cancelled })).rejects.toBe(cancelled.reason))
    expect(yield* count("false")).toBe(0)
    expect(lines).toEqual([])
    yield* Effect.promise(() => expect(fetch(request, { signal: timeout })).rejects.toBe(timeout.reason))
    expect(yield* count("false")).toBe(1)
    expect(yield* count("true")).toBe(0)
    // Explicit null clears the Request's aborted signal. A transport failure now counts.
    yield* Effect.promise(() => expect(fetch(request, { signal: null })).rejects.toThrow("unavailable"))
    expect(yield* count("true")).toBe(1)
    yield* Effect.promise(() => expect(fetch(url)).rejects.toThrow("unavailable"))
    expect(yield* count("true")).toBe(2)
    expect(lines).toEqual([["http.request.failed"]])
  }).pipe(
    Effect.provide(FetchFailures.layer({ route: () => "/items" })),
    Effect.provideService(FetchHttpClient.Fetch, async (input, init) => {
      new Request(input, init).signal.throwIfAborted()
      throw new TypeError("unavailable")
    }),
    Effect.provideService(Metric.MetricRegistry, new Map()),
    Effect.provide(Logger.layer([logger]))
  )
})
