import { describe, expect, it } from "@effect/vitest"
import type { ExecutionEvidence } from "@smthrs/targets/ExecutionEvidence"
import * as Effect from "effect/Effect"
import { createHash } from "node:crypto"
import * as Fs from "node:fs"
import * as Path from "node:path"
import { lookupRecords } from "../../src/adapters/Build.ts"
import { fileGenerations, type Ledger, makeCacheAuthority } from "../../src/adapters/Cache.ts"
import { CacheAuthorityError } from "../../src/ports/index.ts"
import { HOST } from "../chain/harness.ts"
import { temp } from "../execution/host.ts"

const hex = (seed: string): string => createHash("sha256").update(seed).digest("hex")

const context = { lineage: "l", epoch: 3, oid: "o", decisionId: "d", obligationOf: (unit: string) => `o-${unit}` }

type Lookup = ExecutionEvidence["lookups"][number]

const evidenceOf = (lookups: ReadonlyArray<Omit<Lookup, "sequence" | "session" | "rule" | "plannedKey">>) => {
  const rows = lookups.map((lookup, sequence) => ({ ...lookup, sequence, session: "s", rule: "Shell.Test" }))
  const evidence: ExecutionEvidence = {
    version: 1,
    session: "s",
    request: hex("request"),
    verb: "ci",
    patterns: [],
    cold: false,
    ok: true,
    receipt: hex("receipt"),
    targets: rows.map((row) => ({
      label: row.label,
      rule: row.rule,
      runStatus: row.outcome === "hit" ? "hit" : "ran",
      status: row.outcome === "hit" ? "reused" : "passed_fresh",
      fresh: row.outcome !== "hit",
      key: row.key,
      plannedKey: row.key,
      inputs: row.inputFingerprint,
      outputs: hex(`out-${row.label}`),
      witness: null,
      dependencies: [],
      durationMs: 1
    })),
    lookups: rows.map((row) => ({ ...row, plannedKey: row.key }))
  }
  return evidence
}

const lookup = (
  label: string,
  overrides: Partial<Lookup>
): Omit<Lookup, "sequence" | "session" | "rule" | "plannedKey"> => ({
  label,
  source: "strict_bazel",
  keyClass: "planned",
  key: hex(`key-${label}`),
  inputFingerprint: hex(`in-${label}`),
  expectedReuse: true,
  outcome: "miss",
  cause: { kind: "first_run", fingerprint: hex(`cause-${label}`) },
  publication: "stored",
  witnessDigest: null,
  ...overrides
})

describe("lookup records from attested evidence", () => {
  it("keep the key, outputs, publication and generation, and signal a result expected to be reused that was not", () => {
    const evidence = evidenceOf([
      lookup("//:refused", {
        cause: { kind: "not_reused", fingerprint: hex("refused") },
        notReusedReason: "records are not in the content store"
      }),
      lookup("//:changed", {
        cause: { kind: "inputs_changed", fingerprint: hex("changed") },
        notReusedReason: "input.txt changed"
      }),
      lookup("//:unstored", {
        expectedReuse: false,
        cause: { kind: "not_reused", fingerprint: hex("unstored") },
        notReusedReason: "nothing confines its run",
        publication: "not_stored",
        notStoredReason: "nothing confines its run",
        notStoredFingerprint: hex("not-stored")
      }),
      lookup("//:hit", {
        outcome: "hit",
        cause: { kind: "expected_hit", fingerprint: hex("hit") },
        publication: "not_applicable"
      })
    ])
    const records = lookupRecords({ ...evidence, generation: "local-3" }, context)
    expect(records.map((record) => [record.target, record.signal?.kind ?? null])).toEqual([
      ["refused", "unexpected_cache_miss"],
      ["changed", null],
      ["unstored", null],
      ["hit", null]
    ])
    expect(records[0]!.signal).toEqual({
      severity: "non_catastrophic",
      kind: "unexpected_cache_miss",
      source: "strict_bazel",
      decisionId: "d",
      epoch: 3,
      oid: "o",
      target: "refused",
      causeFingerprint: hex("refused"),
      notReusedReason: "records are not in the content store",
      detail: "a result expected to be reused was not"
    })
    expect(records[2]).toMatchObject({
      key: hex("key-//:unstored"),
      plannedKey: hex("key-//:unstored"),
      cause: { kind: "not_reused", fingerprint: hex("unstored") },
      publication: "not_stored",
      notStoredFingerprint: hex("not-stored"),
      outputs: hex("out-//:unstored"),
      generation: "local-3"
    })
    expect(records[3]).toMatchObject({ actualOutcome: "hit", notStoredFingerprint: null, outputs: hex("out-//:hit") })
    // Evidence of a run no quarantine fenced names no generation.
    expect(lookupRecords(evidence, context).map((record) => record.generation)).toEqual([null, null, null, null])
  })
})

describe("durable cache generations", () => {
  const partition = "partition"
  const stem = hex(partition)

  it.effect("open one generation per quarantine, atomically and once, and fail closed on what cannot be read", () =>
    Effect.gen(function*() {
      const directory = Path.join(temp("generations"), "store")
      const generations = fileGenerations(directory, "local-")
      const first = yield* Effect.promise(() => generations.current(partition))
      expect(first).toEqual({ number: 1, name: "local-1", openedBy: null })
      yield* Effect.promise(() => generations.advance(partition, first, "q1"))
      // A second quarantine advancing from the same generation keeps the one already opened.
      yield* Effect.promise(() => generations.advance(partition, first, "q2"))
      expect(yield* Effect.promise(() => generations.current(partition))).toEqual({
        number: 2,
        name: "local-2",
        openedBy: "q1"
      })
      expect(yield* Effect.promise(() => generations.current("another"))).toMatchObject({ number: 1 })
      expect(Fs.readdirSync(Path.join(directory, ".pending"))).toEqual([])
      // Stray names are not generations.
      Fs.writeFileSync(Path.join(directory, `${stem}-x.json`), "{}")
      Fs.writeFileSync(Path.join(directory, `${stem}-1.json`), "{}")
      Fs.writeFileSync(Path.join(directory, `${stem}-3`), "{}")
      expect((yield* Effect.promise(() => generations.current(partition))).number).toBe(2)
      const failure = (program: () => Promise<unknown>) =>
        Effect.flip(Effect.tryPromise({ try: program, catch: String }))
      Fs.writeFileSync(Path.join(directory, `${stem}-4.json`), JSON.stringify({ by: "" }))
      expect(yield* failure(() => generations.current(partition))).toContain("generation 4 is corrupt")
      Fs.writeFileSync(Path.join(directory, `${stem}-4.json`), "{ torn")
      yield* failure(() => generations.current(partition))
      const file = Path.join(temp("generations"), "file")
      Fs.writeFileSync(file, "")
      yield* failure(() => fileGenerations(file, "local-").current(partition))
      // A store the next generation cannot be linked into fails, leaving no partial file behind.
      const locked = Path.join(temp("generations"), "locked")
      const lockedGenerations = fileGenerations(locked, "local-")
      yield* Effect.promise(() => lockedGenerations.advance(partition, first, "q1"))
      Fs.chmodSync(locked, 0o500)
      const refused = yield* failure(() => lockedGenerations.advance(partition, { ...first, number: 2 }, "q2"))
      Fs.chmodSync(locked, 0o700)
      expect(refused).toMatch(/EACCES|EPERM/)
      expect(Fs.readdirSync(Path.join(locked, ".pending"))).toEqual([])
      expect((yield* Effect.promise(() => lockedGenerations.current(partition))).openedBy).toBe("q1")
    }))

  it.effect("a quarantine whose generation cannot be read or opened fails and stays retryable", () =>
    Effect.gen(function*() {
      const log: Array<string> = []
      const ledger: Ledger = {
        quarantineKey: async (_scope, key) => void log.push(`key:${key}`),
        quarantineGeneration: async (scope) => void log.push(`generation:${scope.generation}`)
      }
      const directory = temp("generations")
      const stored = fileGenerations(directory, "g")
      const authorityOver = (generations: typeof stored) =>
        makeCacheAuthority({
          issuer: HOST,
          generations,
          ledgers: [ledger],
          cleanups: [],
          agent: {
            proposeFix: () => Effect.fail(new CacheAuthorityError({ reason: "unavailable", key: "a" })),
            judge: () => Effect.fail(new CacheAuthorityError({ reason: "unavailable", key: "a" }))
          },
          shadowOf: () => Effect.die("unused")
        })
      const demand = { kind: "quarantineCache" as const, keys: ["k"], trustScope: partition }
      const unreadable = authorityOver({ ...stored, current: () => Promise.reject(new Error("disk")) })
      expect((yield* Effect.flip(unreadable.quarantine("q", demand))).reason).toBe("unavailable")
      expect(log).toEqual([])
      const stuck = authorityOver({ ...stored, advance: () => Promise.reject(new Error("disk")) })
      expect((yield* Effect.flip(stuck.quarantine("q", demand))).reason).toBe("unavailable")
      expect((yield* Effect.promise(() => stored.current(partition))).number).toBe(1)
      // The retry fences again (each tombstone is idempotent) and opens the next generation once.
      yield* authorityOver(stored).quarantine("q", demand)
      yield* authorityOver(stored).quarantine("q", demand)
      expect(log).toEqual(["key:k", "generation:g1", "key:k", "generation:g1"])
      expect(yield* Effect.promise(() => stored.current(partition))).toEqual({ number: 2, name: "g2", openedBy: "q" })
    }))
})
