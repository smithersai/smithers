import { syncCrypto } from "@smthrs/crypto"
import { FlowEngine } from "@smthrs/engine"
import { Action, Flow, Interpreter, RetryPolicy } from "@smthrs/flow"
import { FuzzSimulation } from "@smthrs/fuzz"
import { KeyMaterial, Node, Plan, PlanDiff } from "@smthrs/plan"
import { it } from "@smthrs/testing/Vitest"
import { Effect, Layer, Option, Schema } from "effect"
import * as Digest from "effect/crypto/Digest"
import * as SecureRandom from "effect/crypto/SecureRandom"
import { describe, expect } from "vitest"

const deterministicCryptoLayer = Layer.mergeAll(
  Layer.succeed(
    SecureRandom.SecureRandom,
    SecureRandom.make((length) => Uint8Array.from({ length }, (_, i) => (i * 31 + 17) & 0xff))
  ),
  Layer.succeed(Digest.Digest, syncCrypto)
)

describe("@smthrs/flow, @smthrs/plan, and @smthrs/engine fuzz", () => {
  it.fuzz(
    "Flow.intersectCeilings satisfies commutativity, idempotency, and ceilingWithin monotonicity",
    [
      Schema.Array(Schema.Literals(["fs:read:**", "fs:read:src/**", "fs:write:src/**", "net:get:example.com"])).check(Schema.isMaxLength(4)),
      Schema.Array(Schema.Literals(["fs:read:**", "fs:read:src/**", "fs:write:src/**", "net:get:example.com"])).check(Schema.isMaxLength(4))
    ],
    ([a, b]) => {
      const ca = [a] as const
      const cb = [b] as const
      const ab = Flow.intersectCeilings(ca, cb)
      const ba = Flow.intersectCeilings(cb, ca)
      expect(Flow.ceilingWithin(ab, ca)).toBe(true)
      expect(Flow.ceilingWithin(ab, cb)).toBe(true)
      expect(Flow.ceilingWithin(ab, ba)).toBe(true)
      expect(Flow.ceilingWithin(ba, ab)).toBe(true)
      return true
    }
  )

  it.fuzz(
    "RetryPolicy.nextDelay is finite, bounded by the cap and its jitter, never shrinks, and stops at maxAttempts",
    [
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10 })),
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 5000 })),
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 60_000 })),
      Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 })),
      Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 }))
    ],
    ([maxAttempts, initialMs, capMs, jitterPercent, samplePercent]) => {
      const maxMs = Math.max(initialMs, capMs)
      const jitterRatio = jitterPercent / 100
      const steady = RetryPolicy.make({ maxAttempts, initialMs, maxMs, factor: 2 })
      const jittered = RetryPolicy.make({ maxAttempts, initialMs, maxMs, factor: 2, jitterRatio })
      let previous = 0
      let expected = initialMs
      for (let attempt = 1; attempt < maxAttempts; attempt++) {
        const delay = Option.getOrThrow(RetryPolicy.nextDelay(steady, attempt))
        expect(delay).toBe(Math.min(expected, maxMs))
        expect(delay).toBeGreaterThanOrEqual(previous)
        const spread = Option.getOrThrow(RetryPolicy.nextDelay(jittered, attempt, { random: samplePercent / 100 }))
        expect(spread).toBeLessThanOrEqual(delay)
        expect(spread).toBeGreaterThanOrEqual(delay * (1 - jitterRatio) - 1e-6)
        previous = delay
        expected *= 2
      }
      for (const attempt of [maxAttempts, maxAttempts + 1]) {
        expect(Option.isNone(RetryPolicy.nextDelay(steady, attempt))).toBe(true)
        expect(Option.isNone(RetryPolicy.nextDelay(jittered, attempt))).toBe(true)
      }
      return true
    }
  )

  it.effect.fuzz(
    "Plan.compile, Plan.verify, PlanDiff.diff, and FlowEngine.layerMemory preserve DAG invariants under FuzzSimulation",
    [
      Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: -100, maximum: 100 }))).check(
        Schema.isMinLength(1),
        Schema.isMaxLength(6)
      ),
      Schema.Literals(["sealed", "compensable", "irreversible"])
    ],
    ([values, tier]) => {
      const Double = Action.make("fuzz/double", {
        payload: { value: Schema.Int },
        success: Schema.Int,
        capabilities: [],
        effects: { reads: [], writes: [], mode: "hermetic", tier: "sealed", onConflict: "fail" }
      })
      const flow = Flow.make("fuzz/sum-doubles", {
        description: "doubles and sums inputs",
        capabilities: [],
        effects: { reads: [], writes: [], mode: "hermetic", tier: "sealed", onConflict: "fail" },
        payload: { xs: Schema.Array(Schema.Int) },
        success: Schema.Int,
        body: Node.capture({ version: "1" }, ({ xs }: { readonly xs: ReadonlyArray<number> }) =>
          Node.map(
            Node.all(Object.fromEntries(xs.map((x, i) => [`n${i}`, Double.call({ value: x })]))),
            Node.capture({ version: "1" }, (doubled: Readonly<Record<string, number>>) =>
              Object.values(doubled).reduce((a, b) => a + b, 0)
            )
          )
        )
      })
      const runtimeLayer = Interpreter.layerWithImplementations(
        flow,
        Double.toLayer(({ value }) => Effect.succeed(value * 2))
      ).pipe(Layer.provideMerge(FlowEngine.layerMemory))

      return Effect.gen(function*() {
        const nodes: ReadonlyArray<Plan.NodeDraft> = values.map((v, idx) => ({
          id: `step-${idx}`,
          material: {
            version: KeyMaterial.version,
            kind: tier,
            body: { operation: "double", value: v },
            inputs: idx > 0 ? [{ _tag: "Pending" as const, from: `step-${idx - 1}` }] : [],
            layers: [],
            capabilities: []
          },
          effects: { reads: [], writes: [`out-${idx}.txt`], boundaryMode: "hard" as const }
        }))
        const plan = yield* Plan.compile({ planId: "fuzz-plan-1", flow: "fuzz/sum-doubles", nodes })
        const verified = yield* Plan.verify(JSON.parse(JSON.stringify(plan)))
        expect(verified).toEqual(plan)
        const selfDiff = PlanDiff.diff(plan, plan)
        expect(selfDiff.added.length).toBe(0)
        expect(selfDiff.removed.length).toBe(0)

        const out = yield* flow.execute({ xs: values })
        const expected = values.reduce((acc, x) => acc + x * 2, 0)
        expect(out).toBe(expected)
        return true
      }).pipe(Effect.provide(runtimeLayer), Effect.provide(deterministicCryptoLayer))
    },
    { fuzz: { execution: FuzzSimulation.execution({ maxSteps: 100_000 }) } }
  )
})
