/**
 * Two heads. `unsafeHead` advances on every derived commit. One verifier per
 * line measures the latest tip when idle (so a backlog is leapfrogged, never
 * verified commit by commit), and `safeHead` moves only by a compare-and-set on
 * epoch, lineage root, strict forward ancestry, `complete(p, current)`, no held
 * lock and no open incident. Revoking a proof returns `safeHead` to the latest
 * untainted earlier anchor and records the disputed commit.
 *
 * @since 1.0.0
 */

import { spineIndex } from "./Commit.ts"
import { keyOf } from "./Evidence.ts"
import { canonicalDigest, sortedUnique } from "./Math.ts"
import type { Requested } from "./ModelEvents.ts"
import type { Proof, ProofSigning, SigningKey, Subject } from "./ModelProof.ts"
import type { SpineEntry, State } from "./ModelState.ts"
import type { Current } from "./Proof.ts"
import { denials, recordOf, revokeTransitive, subjectDigest } from "./Proof.ts"

/**
 * The subject of a spine entry at the line's current epoch.
 *
 * @category heads
 * @since 1.0.0
 * @throws {never}
 */
export const subjectAt = (state: State, entry: SpineEntry): Subject => ({ ...entry.subject, epoch: state.epoch })

/**
 * The authority a proof of `oid` is checked against, or `null` when `oid` is not on the spine.
 *
 * @category heads
 * @since 1.0.0
 * @throws {never}
 */
export const currentFor = (
  state: State,
  oid: string,
  keyring: ReadonlyArray<SigningKey> = []
): Current | null => {
  const entry = state.spine.find((candidate) => candidate.oid === oid)
  if (entry === undefined) return null
  const revoked = new Set(state.revoked)
  const signing = signingFor(state, keyring)
  return {
    subject: subjectAt(state, entry),
    obligations: entry.obligations,
    units: entry.units,
    issuers: state.issuers,
    openTraps: state.openTraps,
    revoked: state.revoked,
    taint: state.taint,
    admissible: state.proofs.filter((proof) => !revoked.has(proof.id)),
    ...(signing === undefined ? {} : { signing })
  }
}

/**
 * The policy a line's proofs are verified under: the line's recorded policy with the secrets of the keyring's keys
 * it names. A key the line does not name never verifies, and one it names that the keyring lacks verifies nothing.
 *
 * @category heads
 * @since 1.0.0
 * @throws {never}
 */
export const signingFor = (state: State, keyring: ReadonlyArray<SigningKey>): ProofSigning | undefined => {
  const policy = state.signing
  if (policy === undefined) return undefined
  const keys = keyring.filter((key) =>
    policy.keys.some((named) => named.issuer === key.issuer && named.keyId === key.keyId)
  )
  return { required: policy.required, keys }
}

/**
 * Advance `unsafeHead` to a newly derived commit.
 *
 * @category heads
 * @since 1.0.0
 * @throws {never}
 */
export const advanceUnsafe = (state: State, oid: string): State => ({
  ...state,
  unsafeHead: oid,
  generation: state.generation + 1
})

/**
 * When the verifier is idle, measure the latest tip; otherwise nothing.
 *
 * @category heads
 * @since 1.0.0
 * @throws {never}
 */
export const schedule = (state: State): { readonly state: State; readonly requests: ReadonlyArray<Requested> } => {
  const tip = state.unsafeHead
  if (
    state.verifying !== null || state.incident !== null || state.headLock !== null || tip === null ||
    tip === state.safeHead?.oid
  ) return { state, requests: [] }
  return measure(state, state.spine.find((candidate) => candidate.oid === tip)!, false, state.seq)
}

/**
 * Make `entry` the one outstanding measurement of the line at its current epoch: the subject a reply's proof must
 * match exactly, and the request asking for it (`fresh` forbids every reused row).
 *
 * @category heads
 * @since 1.0.0
 * @throws {never}
 */
export const measure = (
  state: State,
  entry: SpineEntry,
  fresh: boolean,
  attempt: string | number
): { readonly state: State; readonly requests: ReadonlyArray<Requested> } => {
  const subject = subjectDigest(subjectAt(state, entry))
  const units = entry.units.map((unit) => unit.id)
  const key = keyOf(state, entry.oid, subject, canonicalDigest(units), fresh ? "measure_fresh" : "measure", attempt)
  return {
    state: { ...state, verifying: { oid: entry.oid, key, subject } },
    requests: [{ key, demand: { kind: "measure", subject, units, fresh } }]
  }
}

/**
 * Why a decoded proof does not answer the outstanding measurement, as `field` names; empty when it does. The proof
 * must speak about exactly the requested commit, at the line's current epoch, under the very subject (tree,
 * parents, obligations, graph, plan, inputs, tools, platform, environment, rules and trust) the request named.
 * Checked before any promotion or learning, so a reply can never move the safe head to another revision.
 *
 * @category heads
 * @since 1.0.0
 * @throws {never}
 */
export const requestMismatch = (
  state: State,
  verifying: NonNullable<State["verifying"]>,
  proof: Proof
): ReadonlyArray<string> => {
  const out: Array<string> = []
  if (proof.subject.oid !== verifying.oid) out.push("oid")
  if (proof.subject.epoch !== state.epoch) out.push("epoch")
  if (subjectDigest(proof.subject) !== verifying.subject) out.push("subject")
  return out
}

/**
 * Compare-and-set `safeHead` to the proof's commit, or the reasons it may not move. On a line with a signing policy
 * the proof's signature must verify under `keyring`, the host's signing keys, or nothing moves.
 *
 * @category heads
 * @since 1.0.0
 * @throws {never}
 */
export const promote = (
  state: State,
  proof: Proof,
  keyring: ReadonlyArray<SigningKey> = []
): { readonly state: State; readonly refused: ReadonlyArray<string> } => {
  const refused: Array<string> = []
  if (state.headLock !== null) refused.push("locked")
  if (state.incident !== null) refused.push("incident")
  const to = spineIndex(state, proof.subject.oid)
  const from = state.safeHead === null ? -1 : spineIndex(state, state.safeHead.oid)
  // Re-proving the safe head's own commit moves forward only under a newer epoch (a same-oid repair).
  if (to < from || (to === from && state.safeHead?.epoch === state.epoch)) refused.push("not_forward")
  // On a signing line the proof's signature is verified here, before `safeHead` can move.
  const current = currentFor(state, proof.subject.oid, keyring)
  if (current === null) refused.push("off_line")
  else for (const denial of denials(proof, current)) refused.push(`${denial.condition}:${denial.detail}`)
  if (refused.length > 0) return { state, refused }
  const anchor = {
    oid: proof.subject.oid,
    tree: proof.subject.tree,
    proof: proof.id,
    epoch: state.epoch,
    seq: state.seq
  }
  return {
    state: {
      ...state,
      safeHead: anchor,
      anchors: [...state.anchors, anchor],
      proofs: [...state.proofs, recordOf(proof)],
      disputed: state.disputed === proof.subject.oid ? null : state.disputed
    },
    refused: []
  }
}

/**
 * Revoke proofs (and proofs resting on quarantined keys) transitively, and move `safeHead` back if its proof fell.
 *
 * @category heads
 * @since 1.0.0
 * @throws {never}
 */
export const revoke = (
  state: State,
  roots: ReadonlyArray<string>,
  keys: ReadonlyArray<string>
): { readonly state: State; readonly revoked: ReadonlyArray<string> } => {
  const revoked = revokeTransitive(state.proofs, [...state.revoked, ...roots], keys)
  const fallen = new Set(revoked)
  const taint = sortedUnique([...state.taint, ...keys])
  const safe = state.safeHead
  if (safe === null || !fallen.has(safe.proof)) return { state: { ...state, revoked, taint }, revoked }
  const back =
    [...state.anchors].reverse().find((anchor) =>
      !fallen.has(anchor.proof) && spineIndex(state, anchor.oid) >= 0 &&
      spineIndex(state, anchor.oid) < spineIndex(state, safe.oid)
    ) ?? null
  return {
    state: { ...state, revoked, taint, safeHead: back, disputed: safe.oid },
    revoked
  }
}

/**
 * Oids of revoked proofs.
 *
 * @category heads
 * @since 1.0.0
 * @throws {never}
 */
export const revokedOids = (state: State, revoked: ReadonlyArray<string>): ReadonlySet<string> => {
  const ids = new Set(revoked)
  return new Set(state.proofs.filter((proof) => ids.has(proof.id)).map((proof) => proof.oid))
}
