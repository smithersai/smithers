/**
 * The attested proof predicate `complete(p, current)` and transitive proof
 * revocation.
 *
 * A proof promotes only when all sixteen conditions hold; an aggregate verdict,
 * an empty required set or `receipt.ok` alone never suffices. Each failed
 * condition is reported by name so a denial is explainable.
 *
 * @since 1.0.0
 */

import { canonicalDigest, compareText, constantTimeEqual, hmacSha256Hex } from "./Math.ts"
import type { Obligation } from "./ModelCore.ts"
import type { Proof, ProofSigning, Result, SigningKey, Subject } from "./ModelProof.ts"
import type { Issuer, PlannedUnit, ProofRecord } from "./ModelState.ts"
import { plannedUnitIds, requiredOf } from "./Obligations.ts"

/**
 * The sixteen conditions of `complete(p, current)`, in evaluation order.
 *
 * @category proof
 * @since 1.0.0
 */
export const PROOF_CONDITIONS = [
  "issuer_authenticated",
  "subject_matches",
  "required_nonempty",
  "no_blockers",
  "no_open_traps",
  "no_unknown_conditions",
  "required_covered",
  "one_row_per_unit",
  "counts_agree",
  "outputs_inputs_agree",
  "receipt_ok_exit_zero",
  "clean_attempts",
  "admissible_rows",
  "no_revoked_evidence",
  "fresh_means_fresh",
  "content_addressed"
] as const

/**
 * One proof condition.
 *
 * @category proof
 * @since 1.0.0
 */
export type ProofCondition = (typeof PROOF_CONDITIONS)[number]

/**
 * A failed condition with what failed.
 *
 * @category proof
 * @since 1.0.0
 */
export interface Denial {
  readonly condition: ProofCondition
  readonly detail: string
}

/**
 * The authority a proof is checked against. `admissible` holds the unrevoked proofs of the line: a reused row must
 * name one of them as its source, and that source must have proved the same unit on the same inputs under the same
 * key and outputs. `signing`, when the line has a signing policy, holds the issuer keys a proof's signature is checked
 * against.
 *
 * @category proof
 * @since 1.0.0
 */
export interface Current {
  readonly subject: Subject
  readonly obligations: ReadonlyArray<Obligation>
  readonly units: ReadonlyArray<PlannedUnit>
  readonly issuers: ReadonlyArray<Issuer>
  readonly openTraps: ReadonlyArray<string>
  readonly revoked: ReadonlyArray<string>
  readonly taint: ReadonlyArray<string>
  readonly admissible: ReadonlyArray<ProofRecord>
  readonly signing?: ProofSigning | undefined
}

/**
 * The attested output digest of an execution that stored and replayed no outputs. A reused row never carries it: a
 * hit replays what its source stored.
 *
 * @category proof
 * @since 1.0.0
 */
export const EMPTY_OUTPUTS: string = canonicalDigest(["outputs", "none"])

const HEX = /^[0-9a-f]{64}$/

/**
 * Whether `value` is a full lowercase hex SHA-256, as a resolved action key or an attested output digest must be.
 *
 * @category proof
 * @since 1.0.0
 * @throws {never}
 */
export const isResolvedDigest = (value: string): boolean => HEX.test(value)

/**
 * Digest of the rows a proof covers (unit, inputs, key, status, outputs), in unit order.
 *
 * @category proof
 * @since 1.0.0
 * @throws {never}
 */
export const coverageOf = (rows: ReadonlyArray<Result>): string =>
  canonicalDigest(
    [...rows].sort((a, b) => compareText(a.unit, b.unit)).map((row) => [
      row.unit,
      row.inputs,
      row.key,
      row.status,
      row.outputs
    ])
  )

/**
 * What every key of a subject is determined by: its tree, planned inputs, graph, plan, tools, platform,
 * environment, rules and trust. Two proofs on one basis ran the same content under the same plan and toolchain, so
 * they must agree on every unit's key.
 *
 * @category proof
 * @since 1.0.0
 * @throws {never}
 */
export const basisOf = (subject: Subject): string =>
  canonicalDigest([
    "basis",
    subject.tree,
    subject.inputs,
    subject.graph,
    subject.plan,
    subject.tools,
    subject.platform,
    subject.env,
    subject.rules,
    subject.trust
  ])

/**
 * The content id of a proof: the canonical digest of everything but `id` and `signature`. The signing key's id is
 * content, so a signature cannot be moved to another key.
 *
 * @category proof
 * @since 1.0.0
 * @throws {never}
 */
export const proofId = (proof: Omit<Proof, "id"> & { readonly id?: string }): string => {
  const { id: _id, signature: _signature, ...body } = proof
  return canonicalDigest(body)
}

/**
 * Sign a proof with `key`: name the key, re-address the proof and attach the `hmacSha256Hex` of its content id.
 *
 * @category signing
 * @since 1.0.0
 * @throws {never}
 */
export const sign = (proof: Omit<Proof, "id" | "signature" | "issuerKeyId">, key: SigningKey): Proof => {
  const body = { ...proof, issuerKeyId: key.keyId }
  const id = proofId(body)
  return { ...body, id, signature: hmacSha256Hex(key.secret, id) }
}

/**
 * Why `p`'s signature does not authenticate its issuer under `signing`, or `null`. Without a policy nothing is
 * checked. Under one, a proof that carries no signature passes only when signing is not required; a signature must
 * come from a key of the proof's own issuer and be the HMAC of the proof's content id recomputed from its content,
 * so a forgery that edits and re-seals a signed proof is refused.
 *
 * @category signing
 * @since 1.0.0
 * @throws {never}
 */
export const verify = (
  p: Proof,
  signing: ProofSigning | undefined
): "missing_signature" | "unknown_key" | "invalid_signature" | null => {
  if (signing === undefined) return null
  if (p.signature === undefined || p.issuerKeyId === undefined) {
    return signing.required || p.signature !== undefined || p.issuerKeyId !== undefined ? "missing_signature" : null
  }
  const key = signing.keys.find((candidate) => candidate.issuer === p.issuer && candidate.keyId === p.issuerKeyId)
  if (key === undefined) return "unknown_key"
  return constantTimeEqual(p.signature, hmacSha256Hex(key.secret, proofId(p))) ? null : "invalid_signature"
}

/**
 * Digest of a subject.
 *
 * @category proof
 * @since 1.0.0
 * @throws {never}
 */
export const subjectDigest = (subject: Subject): string => canonicalDigest(subject)

const SUBJECT_FIELDS = [
  "lineage",
  "epoch",
  "oid",
  "tree",
  "parents",
  "obligations",
  "graph",
  "plan",
  "inputs",
  "tools",
  "platform",
  "env",
  "rules",
  "trust"
] as const

const duplicates = (values: ReadonlyArray<string>): ReadonlyArray<string> =>
  values.filter((value, index) => values.indexOf(value) !== index)

/**
 * Every condition `p` fails against `current`; empty exactly when the proof is complete.
 *
 * @category proof
 * @since 1.0.0
 * @throws {never}
 */
export const denials = (p: Proof, current: Current): ReadonlyArray<Denial> => {
  const out: Array<Denial> = []
  const deny = (condition: ProofCondition, detail: string) => out.push({ condition, detail })
  if (!current.issuers.some((issuer) => issuer.id === p.issuer && issuer.capabilities.includes("proof"))) {
    deny("issuer_authenticated", p.issuer)
  }
  const unsigned = verify(p, current.signing)
  if (unsigned !== null) deny("issuer_authenticated", unsigned)
  for (const field of SUBJECT_FIELDS) {
    if (canonicalDigest(p.subject[field]) !== canonicalDigest(current.subject[field])) deny("subject_matches", field)
  }
  const required = requiredOf(current.obligations)
  if (required.length === 0) deny("required_nonempty", "empty")
  for (const obligation of required) {
    if (obligation.blocker !== null) deny("no_blockers", `${obligation.id}:${obligation.blocker}`)
    if (obligation.condition === "unknown") deny("no_unknown_conditions", obligation.id)
  }
  for (const trap of current.openTraps) deny("no_open_traps", trap)
  const expectedIds = new Set(required.map((obligation) => obligation.id))
  for (const id of duplicates(p.required)) deny("required_covered", `duplicate:${id}`)
  for (const id of p.required) if (!expectedIds.has(id)) deny("required_covered", `extra:${id}`)
  for (const id of expectedIds) if (!p.required.includes(id)) deny("required_covered", `missing:${id}`)
  const planned = new Map(current.units.map((unit) => [unit.id, unit]))
  for (const unit of plannedUnitIds(current.obligations)) {
    if (!planned.has(unit)) deny("required_covered", `unplanned:${unit}`)
  }
  const rowUnits = p.rows.map((row) => row.unit)
  for (const unit of duplicates(rowUnits)) deny("one_row_per_unit", `duplicate:${unit}`)
  for (const unit of rowUnits) if (!planned.has(unit)) deny("one_row_per_unit", `extra:${unit}`)
  for (const unit of planned.keys()) if (!rowUnits.includes(unit)) deny("one_row_per_unit", `missing:${unit}`)
  if (p.receipt.units !== p.rows.length) deny("counts_agree", `receipt:${p.receipt.units}:results:${p.rows.length}`)
  if (p.coverage !== coverageOf(p.rows)) deny("counts_agree", "coverage")
  if (!p.receipt.ok) deny("receipt_ok_exit_zero", "receipt")
  if (p.processExit !== 0) deny("receipt_ok_exit_zero", `processExit:${p.processExit}`)
  const revoked = new Set(current.revoked)
  const taint = new Set(current.taint)
  const sources = new Map(current.admissible.map((record) => [record.id, record]))
  const basis = basisOf(p.subject)
  const settled = current.admissible.filter((record) =>
    record.basis === basis && record.trust === p.subject.trust && !revoked.has(record.id)
  )
  const owners = new Map<string, Set<string>>()
  for (const row of p.rows) owners.set(row.key, new Set([...(owners.get(row.key) ?? []), row.unit]))
  for (const row of p.rows) {
    const unit = planned.get(row.unit)
    if (unit !== undefined && row.inputs !== unit.inputs) deny("outputs_inputs_agree", `${row.unit}:inputs`)
    if (!isResolvedDigest(row.key)) deny("outputs_inputs_agree", `${row.unit}:key`)
    else if (owners.get(row.key)!.size > 1) deny("outputs_inputs_agree", `${row.unit}:key_collision`)
    if (!isResolvedDigest(row.outputs) || (row.status === "reused" && row.outputs === EMPTY_OUTPUTS)) {
      deny("outputs_inputs_agree", `${row.unit}:outputs`)
    }
    const drifted = settled.some((record) =>
      record.proved.some((proved) => proved.unit === row.unit && proved.key !== row.key)
    )
    if (drifted) deny("outputs_inputs_agree", `${row.unit}:key_drift`)
    if (row.exit !== 0) deny("receipt_ok_exit_zero", `${row.unit}:${row.exit}`)
    const mixed = row.tries.length === 0 || !row.tries.every((attempt) => attempt === "pass")
    const passing = row.status === "passed_fresh" || row.status === "reused"
    if ((passing && mixed) || row.status === "cancelled" || taint.has(row.key)) deny("clean_attempts", row.unit)
    const source = row.sourceProof === null ? undefined : sources.get(row.sourceProof)
    const hit = row.status === "reused" && source !== undefined && !revoked.has(source.id) &&
      source.trust === p.subject.trust &&
      source.proved.some((proved) =>
        proved.unit === row.unit && proved.inputs === row.inputs && proved.key === row.key &&
        proved.outputs === row.outputs
      )
    if (row.status !== "passed_fresh" && !hit) deny("admissible_rows", `${row.unit}:${row.status}`)
    if (row.sourceProof !== null && revoked.has(row.sourceProof)) deny("no_revoked_evidence", row.unit)
    if (p.fresh && row.status !== "passed_fresh") deny("fresh_means_fresh", row.unit)
  }
  if (revoked.has(p.id)) deny("no_revoked_evidence", p.id)
  if (p.id !== proofId(p)) deny("content_addressed", p.id)
  return out
}

/**
 * `complete(p, current)`: the proof is attested, matches the current subject and proves all of `Q(C)`.
 *
 * @category proof
 * @since 1.0.0
 * @throws {never}
 */
export const complete = (p: Proof, current: Current): boolean => denials(p, current).length === 0

/**
 * The record a promoted proof leaves: the proofs it reused, every key it passed or reused under (so quarantining
 * any of them revokes it) and each unit it proved, which a later hit must match.
 *
 * @category revocation
 * @since 1.0.0
 * @throws {never}
 */
export const recordOf = (p: Proof): ProofRecord => {
  const passing = p.rows.filter((row) => row.status === "passed_fresh" || row.status === "reused")
  return {
    id: p.id,
    oid: p.subject.oid,
    epoch: p.subject.epoch,
    trust: p.subject.trust,
    basis: basisOf(p.subject),
    sources: [...new Set(p.rows.flatMap((row) => row.sourceProof === null ? [] : [row.sourceProof]))].sort(
      compareText
    ),
    keys: [...new Set(passing.map((row) => row.key))].sort(compareText),
    proved: [...passing].sort((a, b) => compareText(a.unit, b.unit)).map((row) => ({
      unit: row.unit,
      inputs: row.inputs,
      key: row.key,
      outputs: row.outputs
    }))
  }
}

/**
 * Every proof revoked by revoking `roots` or quarantining `keys`, transitively through reused evidence.
 *
 * @category revocation
 * @since 1.0.0
 * @throws {never}
 */
export const revokeTransitive = (
  proofs: ReadonlyArray<ProofRecord>,
  roots: ReadonlyArray<string>,
  keys: ReadonlyArray<string>
): ReadonlyArray<string> => {
  const revoked = new Set(roots)
  const poisoned = new Set(keys)
  let changed = true
  while (changed) {
    changed = false
    for (const proof of proofs) {
      if (revoked.has(proof.id)) continue
      if (proof.sources.some((source) => revoked.has(source)) || proof.keys.some((key) => poisoned.has(key))) {
        revoked.add(proof.id)
        changed = true
      }
    }
  }
  return [...revoked].sort(compareText)
}
