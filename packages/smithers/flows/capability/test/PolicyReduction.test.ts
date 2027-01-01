import { describe, expect, it } from "vitest"
import {
  Capability,
  CapabilityPattern,
  maxMatchWork,
  maxResourceLength,
  type PatternAction
} from "../src/Capability.ts"
import { evaluate } from "../src/evaluate.ts"
import { Rule } from "../src/Rule.ts"
import type { RuleEffect } from "../src/RuleEffect.ts"

const rule = (effect: RuleEffect, action: PatternAction, resource: string): Rule =>
  new Rule({ effect, pattern: new CapabilityPattern({ action, resource }) })

describe("ordered policy reduction", () => {
  it("agrees with two independent reverse lookups for every split of the later rules", () => {
    const request = new Capability({ action: "fs:read", resource: "docs/./draft/../v1.txt" })

    // The normal form is docs/v1.txt. Tabulate the applicable effects directly,
    // independently of the matcher, path normalizer and forward policy scan.
    const choices = (resource: string, applicable: ReadonlyArray<RuleEffect>) =>
      (["allow", "deny", "ask"] as const).map((effect) => ({
        rule: rule(effect, "fs:read", resource),
        decision: applicable.includes(effect) ? effect : undefined
      }))
    const alphabet = [
      ...choices("docs/**", ["allow", "deny", "ask"]), // both forms
      ...choices("docs/./**", ["deny", "ask"]), // written only
      ...choices("docs/v?.txt", ["deny", "ask"]), // normal only
      ...choices("docs/v??.txt", []) // neither
    ]

    // All words of length 0..2, including repetitions. An explicit ask
    // overrides an earlier decision, whereas a word with no match inherits it.
    const words = [
      [],
      ...alphabet.map((a) => [a]),
      ...alphabet.flatMap((a) => alphabet.map((b) => [a, b]))
    ].map((word) => ({
      rules: word.map((entry) => entry.rule),
      last: word.slice().reverse().find((entry) => entry.decision !== undefined)?.decision
    }))

    let checked = 0
    for (const configured of words) {
      for (const later of words) {
        const expected = configured.last === "deny" ? "deny" : later.last ?? configured.last ?? "ask"
        for (let cut = 0; cut <= later.rules.length; cut++) {
          const policy = [configured.rules, later.rules.slice(0, cut), later.rules.slice(cut)]
          const actual = evaluate(policy, request)
          if (actual !== expected) {
            expect.fail(`Expected ${expected}, got ${actual} for ${JSON.stringify(policy)}`)
          }
          checked++
        }
      }
    }
    expect(checked).toBe(71_749) // (1 + 12 + 144) × (1 + 24 + 432)
  })

  it.each(
    [
      [4095, 4097, -1, "allow"],
      [4096, 4096, 0, "allow"],
      [257, 65_281, 1, "deny"]
    ] as const
  )("checks work before ignoring a wildcard grant at %i × %i", (width, length, delta, expected) => {
    // Use unchecked host values only for the two lengths above the schema limit.
    const request = new Capability(
      { action: "net:private", resource: "x".repeat(length) },
      { disableChecks: length > maxResourceLength }
    )
    const grant = rule("allow", "net:private", "*")
    const wildcard = rule("allow", "net:*", "*".repeat(width))
    expect(wildcard.pattern.resource.length * request.resource.length).toBe(maxMatchWork + delta)
    expect(evaluate([[], [grant]], request)).toBe("allow")

    // Only the exact grant applies. The skipped wildcard still has to fit
    // the budget, whether it comes before or after the exact grant.
    expect(evaluate([[], [wildcard]], request)).toBe(delta > 0 ? "deny" : "ask")
    expect(evaluate([[], [wildcard], [grant]], request)).toBe(expected)
    expect(evaluate([[], [grant], [wildcard]], request)).toBe(expected)
  })
})
