import * as Schema from "effect/Schema"
import * as Fs from "node:fs/promises"
import { describe, expect, it } from "vitest"
import * as Execution from "../src/Execution.ts"
import * as ExecutionEvidence from "../src/ExecutionEvidence.ts"
import * as Barrel from "../src/index.ts"

const digest = (character: string): string => character.repeat(64)
const key = digest("a")
const planned = digest("b")

const row = {
  label: "//:test",
  rule: "ShellTest",
  runStatus: "ran",
  status: "passed_fresh",
  fresh: true,
  key,
  plannedKey: key,
  inputs: digest("c"),
  outputs: digest("d"),
  witness: null,
  dependencies: [],
  durationMs: 12
} as const

const lookup = {
  sequence: 0,
  session: "probe-1",
  label: "//:test",
  rule: "ShellTest",
  source: "strict_bazel",
  keyClass: "planned",
  key,
  plannedKey: key,
  inputFingerprint: digest("c"),
  expectedReuse: true,
  outcome: "miss",
  cause: { kind: "first_run", fingerprint: digest("e") },
  publication: "stored",
  witnessDigest: null
} as const

const evidence = {
  version: 1,
  session: "probe-1",
  request: digest("1"),
  verb: "ci",
  patterns: ["//:test"],
  cold: false,
  ok: true,
  receipt: digest("2"),
  targets: [row],
  lookups: [lookup]
} as const

const decodes = <S extends Schema.Top>(schema: S) => (value: unknown): boolean => Schema.is(schema)(value)

describe("ExecutionEvidence", () => {
  it("ships beside Execution as its own entry, without changing the receipt ABI", async () => {
    const manifest = JSON.parse(await Fs.readFile(new URL("../package.json", import.meta.url), "utf8")) as {
      readonly exports: Readonly<Record<string, unknown>>
    }
    expect(manifest.exports["./ExecutionEvidence"]).toBe("./src/ExecutionEvidence.ts")
    // The root entry stays the authoring surface alone.
    expect(Object.keys(Barrel)).toEqual(["Smithers"])
    const receipt = { ok: true, counts: { hit: 0, ran: 1, failed: 0, skipped: 0 }, results: [] }
    expect(Schema.decodeUnknownSync(Execution.Receipt)(receipt)).toEqual(receipt)
    // A receipt never carries the sidecar; the sidecar never replaces it.
    expect(Schema.decodeUnknownSync(Execution.Receipt)({ ...receipt, evidence })).toEqual(receipt)
  })

  it("decodes complete evidence and maps every receipt status", () => {
    expect(Schema.decodeUnknownSync(ExecutionEvidence.ExecutionEvidence)(evidence)).toEqual(evidence)
    expect(Execution.TargetStatus.literals.map(ExecutionEvidence.statusOf)).toEqual([
      "reused",
      "passed_fresh",
      "failed",
      "skipped",
      "cancelled"
    ])
  })

  it("rejects blank, abbreviated and non-hex resolved keys", () => {
    const is = decodes(ExecutionEvidence.TargetExecutionEvidence)
    expect(is(row)).toBe(true)
    for (const bad of ["", key.slice(0, 16), key.toUpperCase(), `${key}0`, "z".repeat(64)]) {
      expect(is({ ...row, key: bad }), bad).toBe(false)
      expect(is({ ...row, plannedKey: bad }), bad).toBe(false)
      expect(decodes(ExecutionEvidence.CacheLookupEmission)({ ...lookup, key: bad }), bad).toBe(false)
    }
    expect(Schema.is(ExecutionEvidence.ResolvedKey)(key)).toBe(true)
  })

  it("refuses target rows whose status, freshness and outputs disagree", () => {
    const is = decodes(ExecutionEvidence.TargetExecutionEvidence)
    expect(is({ ...row, status: "reused" })).toBe(false)
    expect(is({ ...row, fresh: false })).toBe(false)
    expect(is({ ...row, runStatus: "hit", status: "reused", fresh: false })).toBe(true)
    expect(is({ ...row, runStatus: "hit", status: "reused", fresh: false, outputs: null })).toBe(false)
    expect(is({ ...row, outputs: null, witness: digest("f") })).toBe(false)
    expect(is({ ...row, outputs: null })).toBe(true)
    expect(is({ ...row, runStatus: "failed", status: "failed", fresh: false, outputs: null })).toBe(true)
    expect(is({ ...row, durationMs: -1 })).toBe(false)
  })

  it("decodes per-attempt evidence whose last attempt settled the target", () => {
    const is = decodes(ExecutionEvidence.TargetExecutionEvidence)
    const pass = { attempt: 1, status: "passed_fresh", exitCode: 0, durationMs: 12 } as const
    expect(is({ ...row, attempts: [pass] })).toBe(true)
    // A failed attempt discarded before a passing one is recorded, not hidden.
    const flaky = [{ attempt: 1, status: "failed", exitCode: 1, durationMs: 4 }, { ...pass, attempt: 2 }]
    expect(Schema.decodeUnknownSync(ExecutionEvidence.TargetExecutionEvidence)({ ...row, attempts: flaky }))
      .toEqual({ ...row, attempts: flaky })
    const reused = { ...row, runStatus: "hit", status: "reused", fresh: false }
    expect(is({ ...reused, attempts: [{ attempt: 1, status: "reused", exitCode: null, durationMs: 0 }] })).toBe(true)
    const failed = { ...row, runStatus: "failed", status: "failed", fresh: false, outputs: null }
    expect(is({ ...failed, attempts: [{ attempt: 1, status: "failed", exitCode: null, durationMs: 3 }] })).toBe(true)
    expect(
      Schema.decodeUnknownSync(ExecutionEvidence.ExecutionEvidence)({
        ...evidence,
        targets: [{ ...row, attempts: [pass] }]
      }).targets[0]!.attempts
    ).toEqual([pass])
  })

  it.each(
    [
      ["no attempts", "passed_fresh", [], "a target with attempts has at least one"],
      [
        "a final attempt that contradicts the row",
        "passed_fresh",
        [{ attempt: 1, status: "failed", exitCode: 2 }],
        "the last attempt is failed, not passed_fresh"
      ],
      ["a green row ending red", "passed_fresh", [
        { attempt: 1, status: "passed_fresh", exitCode: 0 },
        { attempt: 2, status: "failed", exitCode: 1 }
      ], "the last attempt is failed, not passed_fresh"],
      ["attempts out of order", "passed_fresh", [
        { attempt: 2, status: "failed", exitCode: 1 },
        { attempt: 1, status: "passed_fresh", exitCode: 0 }
      ], "attempt 1 is numbered 2"],
      [
        "a pass with a nonzero exit",
        "passed_fresh",
        [{ attempt: 1, status: "passed_fresh", exitCode: 3 }],
        "attempt 1 passed unclean"
      ],
      [
        "a failure with a zero exit",
        "failed",
        [{ attempt: 1, status: "failed", exitCode: 0 }],
        "attempt 1 failed cleanly"
      ]
    ] as const
  )("refuses %s", (_name, status, attempts, problem) => {
    const timed = attempts.map((attempt) => ({ ...attempt, durationMs: 1 }))
    expect(ExecutionEvidence.attemptsProblem(status, timed)).toBe(problem)
    const base = status === "failed" ? { ...row, runStatus: "failed", status, fresh: false, outputs: null } : row
    expect(decodes(ExecutionEvidence.TargetExecutionEvidence)({ ...base, attempts: timed })).toBe(false)
    expect(decodes(ExecutionEvidence.ExecutionEvidence)({ ...evidence, targets: [{ ...base, attempts: timed }] }))
      .toBe(false)
  })

  it("refuses malformed attempt entries", () => {
    const is = decodes(ExecutionEvidence.TargetAttempt)
    const pass = { attempt: 1, status: "passed_fresh", exitCode: 0, durationMs: 1 }
    expect(is(pass)).toBe(true)
    expect(is({ ...pass, attempt: 0 })).toBe(false)
    expect(is({ ...pass, attempt: 1.5 })).toBe(false)
    expect(is({ ...pass, durationMs: -1 })).toBe(false)
    expect(is({ ...pass, status: "flaky" })).toBe(false)
    expect(is({ ...pass, exitCode: 0.5 })).toBe(false)
  })

  it("refuses lookup rows whose cause, keys, reasons or publication contradict them", () => {
    const is = decodes(ExecutionEvidence.CacheLookupEmission)
    expect(is(lookup)).toBe(true)
    const causes = ExecutionEvidence.CacheLookupCauseKind.literals
    for (const kind of causes) {
      const outcome = ExecutionEvidence.outcomeOf(kind)
      const explained = kind === "inputs_changed" || kind === "not_reused"
      const consistent = {
        ...lookup,
        outcome,
        cause: { kind, fingerprint: digest("e") },
        publication: outcome === "hit" ? "not_applicable" : "stored",
        ...(explained ? { notReusedReason: "src/a.ts changed" } : {})
      }
      expect(is(consistent), kind).toBe(true)
      for (const other of ExecutionEvidence.CacheLookupOutcome.literals) {
        if (other !== outcome) expect(is({ ...consistent, outcome: other }), `${kind} as ${other}`).toBe(false)
      }
    }
    expect(is({ ...lookup, notReusedReason: "src/a.ts changed" })).toBe(false)
    expect(is({ ...lookup, cause: { kind: "inputs_changed", fingerprint: digest("e") } })).toBe(false)
    expect(is({ ...lookup, keyClass: "resolved_at_run" })).toBe(false)
    expect(is({ ...lookup, keyClass: "resolved_at_run", plannedKey: planned })).toBe(true)
    expect(is({ ...lookup, plannedKey: planned })).toBe(false)
    expect(is({ ...lookup, publication: "not_stored" })).toBe(false)
    expect(is({ ...lookup, publication: "not_stored", notStoredReason: "the cache could not store it" })).toBe(false)
    expect(
      is({
        ...lookup,
        publication: "not_stored",
        notStoredReason: "the cache could not store it",
        notStoredFingerprint: digest("9")
      })
    ).toBe(true)
    expect(is({ ...lookup, notStoredReason: "x", notStoredFingerprint: digest("9") })).toBe(false)
    expect(
      is({
        ...lookup,
        outcome: "hit",
        cause: { kind: "expected_hit", fingerprint: digest("e") },
        publication: "stored"
      })
    ).toBe(false)
    expect(is({ ...lookup, cause: { kind: "guess", fingerprint: digest("e") } })).toBe(false)
    expect(is({ ...lookup, surplus: true })).toBe(true)
    // A fenced publication stored nothing, and carries its reason and fingerprint like an unstored one.
    expect(is({ ...lookup, publication: "fenced" })).toBe(false)
    expect(
      is({
        ...lookup,
        publication: "fenced",
        notStoredReason: "a quarantine fenced its key",
        notStoredFingerprint: digest("9")
      })
    ).toBe(true)
    expect(ExecutionEvidence.CachePublication.literals).toEqual(["stored", "not_stored", "fenced", "not_applicable"])
  })

  it("names every contradiction between targets and lookups", () => {
    const problem = ExecutionEvidence.evidenceProblem
    expect(problem(evidence)).toBeUndefined()
    expect(problem({ ...evidence, targets: [row, row] })).toBe("//:test has two evidence rows")
    expect(problem({ ...evidence, lookups: [{ ...lookup, session: "probe-2" }] })).toBe(
      "lookup 0 belongs to another session"
    )
    expect(problem({ ...evidence, lookups: [{ ...lookup, sequence: 1 }] })).toBe("lookup 0 is out of sequence")
    expect(problem({ ...evidence, lookups: [{ ...lookup, label: "//:other" }] })).toBe(
      "//:other was looked up but never settled"
    )
    expect(problem({ ...evidence, lookups: [lookup, { ...lookup, sequence: 1 }] })).toBe("//:test has two lookups")
    expect(problem({ ...evidence, lookups: [{ ...lookup, key: digest("7") }] })).toBe(
      "//:test was looked up under another key"
    )
    expect(problem({ ...evidence, lookups: [{ ...lookup, rule: "Other" }] })).toBe(
      "//:test was looked up under another key"
    )
    const hit = {
      ...lookup,
      outcome: "hit",
      cause: { kind: "expected_hit", fingerprint: digest("e") },
      publication: "not_applicable"
    } as const
    expect(problem({ ...evidence, lookups: [hit] })).toBe("//:test hit is not its reuse")
    const reused = { ...row, runStatus: "hit", status: "reused", fresh: false } as const
    expect(problem({ ...evidence, targets: [reused], lookups: [] })).toBe("//:test was reused without a lookup")
    expect(problem({ ...evidence, targets: [reused], lookups: [hit] })).toBeUndefined()
    expect(problem({ ...evidence, cold: true })).toBe("//:test read the cache in a cold execution")
    expect(problem({ ...evidence, cold: true, targets: [reused], lookups: [hit] })).toBe(
      "//:test read the cache in a cold execution"
    )
    const bypassed = {
      ...lookup,
      outcome: "bypassed",
      cause: { kind: "cold_bypass", fingerprint: digest("e") }
    } as const
    expect(problem({ ...evidence, cold: true, lookups: [bypassed] })).toBeUndefined()
    expect(Schema.is(ExecutionEvidence.ExecutionEvidence)({ ...evidence, cold: true })).toBe(false)
    expect(Schema.is(ExecutionEvidence.ExecutionEvidence)({ ...evidence, version: 2 })).toBe(false)
  })

  it("attests a cold execution only when its counted cache reads are zero", () => {
    const problem = ExecutionEvidence.evidenceProblem
    const bypassed = {
      ...lookup,
      outcome: "bypassed",
      cause: { kind: "cold_bypass", fingerprint: digest("e") }
    } as const
    const cold = { ...evidence, cold: true, lookups: [bypassed] }
    expect(problem({ ...cold, cacheReads: 0 })).toBeUndefined()
    expect(problem({ ...cold, cacheReads: 1 })).toBe("a cold execution read the cache 1 time")
    expect(problem({ ...cold, cacheReads: 2 })).toBe("a cold execution read the cache 2 times")
    // A warm execution may read as often as it likes.
    expect(problem({ ...evidence, cacheReads: 5 })).toBeUndefined()
    const is = decodes(ExecutionEvidence.ExecutionEvidence)
    expect(is({ ...cold, cacheReads: 0 })).toBe(true)
    expect(is({ ...cold, cacheReads: 1 })).toBe(false)
    expect(is({ ...evidence, cacheReads: -1 })).toBe(false)
    expect(is({ ...evidence, cacheReads: 1.5 })).toBe(false)
  })

  it("refuses a cold bypass in a warm execution and a stored publication without its output", () => {
    const problem = ExecutionEvidence.evidenceProblem
    const bypassed = {
      ...lookup,
      outcome: "bypassed",
      cause: { kind: "cold_bypass", fingerprint: digest("e") }
    } as const
    expect(problem({ ...evidence, lookups: [bypassed] })).toBe(
      "//:test bypassed the cache for a cold execution that is not cold"
    )
    // A rule that reuses nothing bypasses in any execution.
    const notCacheable = { ...bypassed, cause: { kind: "not_cacheable", fingerprint: digest("e") } } as const
    expect(problem({ ...evidence, lookups: [notCacheable] })).toBeUndefined()
    expect(problem({ ...evidence, targets: [{ ...row, outputs: null }] })).toBe(
      "//:test was stored without the output it stored"
    )
    const fenced = {
      ...lookup,
      publication: "fenced",
      notStoredReason: "a quarantine fenced its key",
      notStoredFingerprint: digest("9")
    } as const
    expect(problem({ ...evidence, targets: [{ ...row, outputs: null }], lookups: [fenced] })).toBeUndefined()
  })
})
