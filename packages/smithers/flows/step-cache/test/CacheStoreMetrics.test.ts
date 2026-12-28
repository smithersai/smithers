/**
 * The cache counters: lookups and recordings land in the registry the caller
 * provided, keyed by the outcome the store actually resolved.
 */
import { describe, expect, it } from "@effect/vitest"
import type { DurableWriter } from "@smthrs/database"
import * as TestDatabase from "@smthrs/database/test/TestDatabase"
import * as Effect from "effect/Effect"
import * as Metric from "effect/Metric"
import * as Option from "effect/Option"
import type * as SqlClient from "effect/sql/SqlClient"
import { TestClock } from "effect/testing"
import { CacheStore } from "../src/CacheStore.ts"
import * as CacheStoreLive from "../src/CacheStore.ts"
import * as CacheStoreMetrics from "../src/CacheStoreMetrics.ts"
import * as CombinedCacheStore from "../src/CombinedCacheStore.ts"
import * as Migrations from "../src/Migrations.ts"

const migrated = <A, E>(
  effect: Effect.Effect<A, E, DurableWriter.DurableWriter | SqlClient.SqlClient | CacheStore>
) =>
  effect.pipe(
    Effect.provide(CacheStoreLive.layer),
    Effect.provide(Migrations.layer),
    Effect.provide(TestDatabase.layer),
    Effect.provideService(Metric.MetricRegistry, new Map())
  )

const count = (metric: Metric.Metric<number, Metric.CounterState<number>>) =>
  Effect.map(Metric.value(metric), (state) => state.count)

const entry = {
  keyDigest: "digest-metrics",
  result: { output: "ok" },
  meta: { source: "recorded" },
  createdAtMs: 10,
  recordedRunId: "run-1",
  recordedEventSeq: 7
} as const

describe("CacheStoreMetrics", () => {
  it.effect("counts misses, hits, and every put outcome through the provided registry", () =>
    Effect.gen(function*() {
      yield* migrated(Effect.gen(function*() {
        const store = yield* CacheStore

        expect(yield* store.get(entry.keyDigest)).toMatchObject({ _tag: "None" })
        expect(yield* store.put(entry)).toEqual({ _tag: "Inserted" })
        expect(yield* store.get(entry.keyDigest)).toMatchObject({ _tag: "Some" })
        expect(yield* store.put(entry)).toEqual({ _tag: "ExistingSame" })
        expect(yield* store.put({ ...entry, result: { output: "different" } })).toEqual({ _tag: "Conflict" })

        expect(yield* count(CacheStoreMetrics.miss)).toBe(1)
        expect(yield* count(CacheStoreMetrics.hit)).toBe(1)
        expect(yield* count(CacheStoreMetrics.put.Inserted)).toBe(1)
        expect(yield* count(CacheStoreMetrics.put.ExistingSame)).toBe(1)
        expect(yield* count(CacheStoreMetrics.put.Conflict)).toBe(1)
        // The unattributed handles aggregate nothing on their own; every update
        // carried an outcome attribute.
        expect(yield* count(CacheStoreMetrics.lookups)).toBe(0)
        expect(yield* count(CacheStoreMetrics.puts)).toBe(0)
      }))
    }))

  it.effect("registers a remote-served lookup as a local miss plus its write-back", () =>
    Effect.gen(function*() {
      yield* migrated(Effect.gen(function*() {
        const local = yield* CacheStore
        // The shared tier holds the entry and updates no counters of its own,
        // which is what makes a two-tier hit rate read low: the numbers below
        // are the contract an operator's dashboard is built on.
        const remote: CacheStoreLive.Service = {
          get: () => Effect.succeed(Option.some(entry)),
          put: () => Effect.succeed({ _tag: "ExistingSame" }),
          evict: () => Effect.succeed(false),
          sweepExpired: () => Effect.succeed(0)
        }
        const combined = CombinedCacheStore.make({ local, remote })

        expect(Option.isSome(yield* combined.get(entry.keyDigest))).toBe(true)

        expect(yield* count(CacheStoreMetrics.miss)).toBe(1)
        expect(yield* count(CacheStoreMetrics.hit)).toBe(0)
        expect(yield* count(CacheStoreMetrics.put.Inserted)).toBe(1)
        // The write-back made it local, so the next lookup is the hit the
        // first one was not.
        expect(Option.isSome(yield* combined.get(entry.keyDigest))).toBe(true)
        expect(yield* count(CacheStoreMetrics.hit)).toBe(1)
      }))
    }))

  const recordedBy = { runId: entry.recordedRunId, eventSeq: entry.recordedEventSeq }
  const fresh = { ...entry, createdAtMs: 5000 }
  const maxAgeMs = 1000

  it.effect.each([
    { name: "cold bounded hit", selector: { maxAgeMs }, stale: false, shared: true, misses: 2, hits: 0 },
    { name: "expired head", selector: { maxAgeMs }, stale: true, shared: true, misses: 1, hits: 1 },
    { name: "fenced import", selector: { recordedBy }, stale: false, shared: true, misses: 1, hits: 1 },
    { name: "absent exact record", selector: { recordedBy, maxAgeMs }, stale: false, shared: false, misses: 2, hits: 0 }
  ])(
    "counts each local SQL read for a $name",
    ({ selector, stale, shared, misses, hits }) =>
      migrated(Effect.gen(function*() {
        const local = yield* CacheStore
        if (stale) yield* local.put({ ...entry, recordedRunId: "older" })
        yield* TestClock.adjust("5 seconds")
        const answer = shared ? Option.some(fresh) : Option.none<CacheStoreLive.CacheEntry>()
        const remote = CacheStoreLive.makeNoop({ get: () => Effect.succeed(answer) })
        const combined = CombinedCacheStore.make({ local, remote })
        expect(yield* combined.get(entry.keyDigest, selector)).toEqual(answer)
        expect(yield* count(CacheStoreMetrics.miss)).toBe(misses)
        expect(yield* count(CacheStoreMetrics.hit)).toBe(hits)
        expect(yield* count(CacheStoreMetrics.put.Inserted)).toBe(Number(stale) + Number(shared))
      }))
  )

  it.effect("keeps the expired head when the local tier cannot import a replacement", () =>
    migrated(Effect.gen(function*() {
      const local = yield* CacheStore
      yield* local.put(entry)
      yield* TestClock.adjust("5 seconds")
      const remote = CacheStoreLive.makeNoop({ get: () => Effect.succeed(Option.some(fresh)) })
      const combined = CombinedCacheStore.make({ local: { ...local, importHead: undefined }, remote })
      expect(yield* combined.get(entry.keyDigest, { maxAgeMs })).toEqual(Option.some(fresh))
      expect(yield* local.get(entry.keyDigest)).toEqual(Option.some(entry))
      expect(yield* count(CacheStoreMetrics.put.Inserted)).toBe(1)
    })))

  it.effect("still refuses an expired exact record that appears during a read without write-back", () =>
    migrated(Effect.gen(function*() {
      const local = yield* CacheStore
      yield* TestClock.adjust("5 seconds")
      const remote = CacheStoreLive.makeNoop({ get: () => local.put(entry).pipe(Effect.as(Option.some(fresh))) })
      const combined = CombinedCacheStore.make({ local: { ...local, importHead: undefined }, remote })
      expect(yield* combined.get(entry.keyDigest, { recordedBy, maxAgeMs })).toEqual(Option.none())
      expect(yield* local.get(entry.keyDigest)).toEqual(Option.some(entry))
    })))
})
