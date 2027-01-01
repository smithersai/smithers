import type { ExecutionEvidence } from "@smthrs/targets/ExecutionEvidence"
import { describe, expect, it } from "vitest"
import { NO_WITNESS, proofOf, sourceOf } from "../../src/adapters/Build.ts"
import { promote, type Proof, requiredOf, revoke, type State, subjectAt } from "../../src/chain/index.ts"
import { commitAt, d, foldAll, HOST, line, simpleWorld } from "../chain/harness.ts"

const world = simpleWorld(4)

type Settled = "passed_fresh" | "reused" | "failed"

/** Engine evidence for every planned unit of `oid`: each unit's status, resolved key and stored output digest. */
const evidenceOf = (
  state: State,
  oid: string,
  rows: (unit: string) => { readonly status: Settled; readonly key: string; readonly outputs: string | null }
): ExecutionEvidence => {
  const entry = state.spine.find((candidate) => candidate.oid === oid)!
  const targets = entry.units.map((unit) => {
    const row = rows(unit.id)
    return {
      label: `//:${unit.id}`,
      rule: "Shell.Test",
      runStatus: row.status === "reused"
        ? "hit" as const
        : row.status === "failed"
        ? "failed" as const
        : "ran" as const,
      status: row.status,
      fresh: row.status === "passed_fresh",
      key: row.key,
      plannedKey: row.key,
      inputs: d(["engine-inputs", unit.id, row.key]),
      outputs: row.outputs,
      witness: null,
      dependencies: [],
      durationMs: 1
    }
  })
  return {
    version: 1,
    session: `session-${oid}`,
    request: d(["request", oid]),
    verb: "ci",
    patterns: targets.map((target) => target.label),
    cold: false,
    ok: targets.every((target) => target.status !== "failed"),
    receipt: d(["receipt", oid]),
    targets,
    lookups: []
  }
}

const proofAt = (
  state: State,
  oid: string,
  evidence: ExecutionEvidence,
  options: { readonly observed?: boolean; readonly proofs?: State["proofs"] } = {}
): Proof => {
  const entry = state.spine.find((candidate) => candidate.oid === oid)!
  return proofOf(evidence, {
    subject: subjectAt(state, entry),
    units: entry.units,
    required: requiredOf(entry.obligations).map((obligation) => obligation.id),
    issuer: HOST,
    issuedSeq: state.seq,
    fresh: false,
    observed: options.observed === false ? new Map() : new Map(entry.units.map((unit) => [unit.id, unit.inputs])),
    proofs: options.proofs ?? state.proofs
  })
}

const key = (unit: string, oid: string) => d(["key", unit, oid])
const stored = (unit: string) => d(["stored", unit])

describe("proofOf: attested rows and warm-hit promotion", () => {
  const first = foldAll(line(), [commitAt(0), commitAt(1)], world)
  const fresh = evidenceOf(
    first,
    "c1",
    (unit) => ({ status: "passed_fresh", key: key(unit, "c1"), outputs: stored(unit) })
  )
  const p1 = proofAt(first, "c1", fresh)
  const promoted = promote(first, p1)

  it("promotes a fresh run whose rows carry the observed inputs, resolved keys and stored outputs", () => {
    expect(promoted.refused).toEqual([])
    expect(promoted.state.safeHead?.proof).toBe(p1.id)
    expect(p1.rows.every((row) => row.sourceProof === null && row.witness === NO_WITNESS)).toBe(true)
    // Every passing key is on the record, so quarantining any one revokes the proof that produced it.
    expect(promoted.state.proofs[0]!.keys).toEqual(p1.rows.map((row) => row.key).sort())
  })

  it("refuses a run whose inputs were not observed on the executed checkout", () => {
    const unobserved = proofAt(first, "c1", fresh, { observed: false })
    const refused = promote(first, unobserved).refused
    expect(refused.length).toBeGreaterThan(0)
    expect(refused.every((reason) => reason.startsWith("outputs_inputs_agree:") && reason.endsWith(":inputs"))).toBe(
      true
    )
  })

  describe("a warm hit on the next commit", () => {
    const next = foldAll(promoted.state, [commitAt(2)], world)
    const units = next.spine.find((entry) => entry.oid === "c2")!.units.map((unit) => unit.id)
    const reusedUnit = units[0]!
    const warm = evidenceOf(next, "c2", (unit) =>
      unit === reusedUnit
        ? { status: "reused", key: key(unit, "c1"), outputs: stored(unit) }
        : { status: "passed_fresh", key: key(unit, "c2"), outputs: stored(`${unit}-c2`) })

    it("names the proof that produced what it replayed and promotes", () => {
      const p2 = proofAt(next, "c2", warm)
      const hit = p2.rows.find((row) => row.unit === reusedUnit)!
      expect(hit.sourceProof).toBe(p1.id)
      const again = promote(next, p2)
      expect(again.refused).toEqual([])
      expect(again.state.safeHead?.proof).toBe(p2.id)
      expect(again.state.proofs[1]!.sources).toEqual([p1.id])
      // Quarantining the key the source produced revokes both the source and the proof that reused it.
      expect(revoke(again.state, [], [key(reusedUnit, "c1")]).revoked).toEqual([p1.id, p2.id].sort())
    })

    it("finds no source when no unrevoked proof produced that key and output, and the hit is refused", () => {
      expect(proofAt(next, "c2", warm, { proofs: [] }).rows.find((row) => row.unit === reusedUnit)!.sourceProof)
        .toBeNull()
      expect(promote(next, proofAt(next, "c2", warm, { proofs: [] })).refused).toContain(
        `admissible_rows:${reusedUnit}:reused`
      )
      const other = evidenceOf(next, "c2", (unit) =>
        unit === reusedUnit
          ? { status: "reused", key: key(unit, "c1"), outputs: d("a different output") }
          : { status: "passed_fresh", key: key(unit, "c2"), outputs: null })
      const mismatched = proofAt(next, "c2", other)
      expect(mismatched.rows.find((row) => row.unit === reusedUnit)!.sourceProof).toBeNull()
      expect(promote(next, mismatched).refused).toContain(`admissible_rows:${reusedUnit}:reused`)
    })
  })

  it("picks the latest proof of the same trust that proved the unit under the key and outputs", () => {
    const record = (id: string, trust: string) => ({
      id,
      oid: "c",
      epoch: 0,
      trust,
      basis: "b",
      sources: [],
      keys: ["k"],
      proved: [{ unit: "u", inputs: "i", key: "k", outputs: "o" }]
    })
    const proofs = [record("old", "t"), record("new", "t"), record("foreign", "x")]
    expect(sourceOf(proofs, "t", { unit: "u", key: "k", outputs: "o" })).toBe("new")
    expect(sourceOf(proofs, "x", { unit: "u", key: "k", outputs: "o" })).toBe("foreign")
    expect(sourceOf(proofs, "t", { unit: "u", key: "k", outputs: "other" })).toBeNull()
    expect(sourceOf(proofs, "t", { unit: "v", key: "k", outputs: "o" })).toBeNull()
  })
})
