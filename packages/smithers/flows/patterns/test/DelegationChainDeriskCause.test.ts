import * as Effect from "effect/Effect"
import { describe, expect, it } from "vitest"
import * as DelegationChain from "../src/DelegationChain.ts"
import { PatternError } from "../src/PatternError.ts"

const original = new PatternError({ code: "invalid_input", message: "bad plan input", cause: "details" })

const failureOf = (stage: "plan" | "derisk") =>
  Effect.runPromise(Effect.flip(DelegationChain.run("ship it", {
    tierOrder: ["small"],
    maxDepth: 1,
    maxDeriskRounds: 1,
    refine: () => Effect.succeed("goal"),
    plan: () => stage === "plan" ? Effect.fail(original) : Effect.succeed({ agent: { goal: "leaf" } }),
    derisk: () => Effect.fail(original),
    execute: { small: () => Effect.succeed("output") },
    review: () => Effect.succeed(true),
    settle: () => Effect.succeed("settled")
  })))

describe("DelegationChain.run derisk failures", () => {
  it.each(["plan", "derisk"] as const)("keeps the PatternError %s failed with as the cause", async (stage) => {
    const error = await failureOf(stage)
    expect(error).toBeInstanceOf(DelegationChain.DelegationError)
    expect(error).toMatchObject({ code: "derisk_failed", path: "root", message: original.message })
    expect(error.cause).toBe(original)
  })
})
